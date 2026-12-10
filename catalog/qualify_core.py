"""Check WeList's Argentina fixture against a verified MusicBrainz core export."""

import argparse
from collections import defaultdict
from difflib import SequenceMatcher
import hashlib
import json
from pathlib import Path
import re
from shutil import copyfileobj
import tarfile
import unicodedata

from import_snapshot import MBID


# PostgreSQL COPY column counts for MusicBrainz schema 31.
TABLES = {
    "artist_credit": 7, "isrc": 5, "medium": 9, "recording": 9,
    "release": 14, "release_country": 5, "release_group": 8, "release_unknown_country": 4, "track": 12,
}
SCHEMA = b"31"
COPY_ESCAPES = {"\\": "\\", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v"}
WORD = re.compile(r"[^\W_]+")
VERSION = re.compile(r"\b(?:remix|rmx|en vivo|live|version|edit|acustic\w*|instrumental)\b")
MIN_MATCHES = 27


def verified_checksum(archive: Path, sums: Path) -> str:
    entries = [line.split(maxsplit=1) for line in sums.read_text(encoding="ascii").splitlines()]
    candidates = [entry[0] for entry in entries if len(entry) == 2 and entry[1].lstrip("*") == archive.name]
    if len(candidates) != 1 or not re.fullmatch(r"[0-9a-fA-F]{64}", candidates[0]):
        raise ValueError(f"Expected one published SHA-256 for {archive.name}")
    with archive.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if digest != candidates[0].lower():
        raise ValueError("Core archive SHA-256 mismatch")
    return digest


def prepare_tables(archive: Path, directory: Path, digest: str) -> dict:
    manifest = directory / "source.json"
    selected = {f"mbdump/{table}": table for table in TABLES}
    selected["SCHEMA_SEQUENCE"] = "SCHEMA_SEQUENCE"
    selected["TIMESTAMP"] = "TIMESTAMP"
    if manifest.exists():
        metadata = json.loads(manifest.read_text(encoding="utf-8"))
        if (metadata["archiveSha256"] == digest and metadata["schema"] == int(SCHEMA)
                and all((directory / name).is_file() for name in selected.values())):
            return metadata
        raise ValueError("Table directory belongs to a different or incomplete archive")

    directory.mkdir(parents=True, exist_ok=True)
    remaining = set(selected)
    with tarfile.open(archive, "r|bz2", bufsize=1024 * 1024) as dump:
        for entry in dump:
            name = entry.name.removeprefix("./")
            if name not in remaining or not entry.isfile():
                continue
            print(f"Reading core member {name} ({entry.size:,} bytes)", flush=True)
            with dump.extractfile(entry) as source, (directory / selected[name]).open("wb") as output:
                copyfileobj(source, output, 1024 * 1024)
            remaining.remove(name)
            if not remaining:
                break
    if remaining:
        raise ValueError(f"Missing export members: {', '.join(sorted(remaining))}")
    if (directory / "SCHEMA_SEQUENCE").read_bytes().strip() != SCHEMA:
        raise ValueError("Unsupported MusicBrainz schema sequence")
    metadata = {
        "archiveSha256": digest,
        "schema": int(SCHEMA),
        "exportTimestamp": (directory / "TIMESTAMP").read_text(encoding="ascii").strip(),
    }
    manifest.write_text(json.dumps(metadata), encoding="utf-8")
    return metadata


def rows(directory: Path, table: str):
    print(f"Checking {table}", flush=True)
    with (directory / table).open("rb", buffering=1024 * 1024) as source:
        for number, line in enumerate(source, 1):
            fields = line.rstrip(b"\r\n").split(b"\t")
            if len(fields) != TABLES[table]:
                raise ValueError(f"Unexpected COPY row shape in {table} at line {number}")
            yield fields


def copy_text(field: bytes) -> str:
    if field == b"\\N":
        return ""
    return re.sub(r"\\(.)", lambda match: COPY_ESCAPES.get(match[1], match[1]), field.decode("utf-8"))


def comparable(value: str) -> str:
    if value.isascii():
        return " ".join(WORD.findall(value.lower()))
    folded = unicodedata.normalize("NFKD", value.casefold())
    bare = "".join(char for char in folded if not unicodedata.category(char).startswith("M"))
    return " ".join(WORD.findall(bare))


def title_keys(value: str) -> set[str]:
    # Atypical punctuation and an edit/version marker can be stored in separate fields.
    titles = {comparable(value), comparable(re.sub(r"[-#*'’]", "", value))}
    base = re.split(r"\s[-–—]\s|\s*\(", value, maxsplit=1)[0]
    titles.add(comparable(base))
    return titles - {""}


def credit_matches(credit: str, artist: str) -> bool:
    return f" {artist} " in f" {credit} " or f" {artist.replace(' ', '')} " in f" {credit} "


def plausible_title(keys: set[str], expected: set[str]) -> bool:
    if keys & expected:
        return True
    # Surface censored spellings and close metadata variants for review only.
    return any(len(title) >= 14 and abs(len(candidate) - len(title)) <= 6
               and candidate[:3] == title[:3]
               and SequenceMatcher(None, candidate, title).ratio() >= 0.88
               for title in expected for candidate in keys)


def collect(directory: Path, fixture: list[dict]) -> list[dict]:
    by_artist = defaultdict(set)
    for index, item in enumerate(fixture):
        by_artist[comparable(item.get("leadArtist", item["artist"]))].add(index)
    credit_ids = {}
    for credit_id, name, *_ in rows(directory, "artist_credit"):
        name = copy_text(name)
        normalized = comparable(name)
        indices = {index for artist, matching in by_artist.items()
                   if credit_matches(normalized, artist) for index in matching}
        if indices:
            credit_ids[credit_id] = (name, indices)

    expected = [title_keys(item["title"]) for item in fixture]
    candidates = defaultdict(dict)
    variants = defaultdict(set)
    for _, _, recording_id, _, _, _, title, credit, _, _, _, data_track in rows(directory, "track"):
        if credit not in credit_ids or data_track == b"t":
            continue
        _, indices = credit_ids[credit]
        keys = title_keys(copy_text(title))
        for index in indices:
            if plausible_title(keys, expected[index]):
                variants[recording_id].add(index)

    details = {}
    for recording_id, gid, title, credit, duration, comment, _, _, video in rows(directory, "recording"):
        if video == b"t" or (credit not in credit_ids and recording_id not in variants):
            continue
        gid = gid.decode("ascii")
        if not MBID.fullmatch(gid):
            raise ValueError("Invalid recording MBID")
        title, comment = copy_text(title), copy_text(comment)
        name, indices = credit_ids.get(credit, (None, set()))
        keys = title_keys(title) | title_keys(f"{title} {comment}")
        matching_indices = {index for index in indices if plausible_title(keys, expected[index])}
        matching_indices.update(variants.get(recording_id, ()))
        if not matching_indices:
            continue
        detail = {"recordingMbid": gid, "title": title, "artist": name,
                  "durationMs": int(duration) if duration != b"\\N" else None,
                  "disambiguation": comment, "isrcs": [], "releases": []}
        details[recording_id] = detail
        for index in matching_indices:
            candidates[index][gid] = detail

    # Collect releases of plausible candidates regardless of differences in their track titles or credits.
    media = defaultdict(list)
    for _, _, recording_id, medium_id, _, _, title, credit, _, _, _, data_track in rows(directory, "track"):
        if recording_id in details and data_track != b"t":
            name = credit_ids.get(credit, (None, set()))[0]
            media[medium_id].append((recording_id, copy_text(title), name))
    releases = defaultdict(list)
    for medium_id, release_id, *_ in rows(directory, "medium"):
        if medium_id in media:
            releases[release_id].extend(media[medium_id])
    first_year = {}
    for table in ("release_country", "release_unknown_country"):
        year_index = 2 if table == "release_country" else 1
        for entry in rows(directory, table):
            release_id, year = entry[0], entry[year_index]
            if release_id in releases and year != b"\\N":
                first_year[release_id] = min(int(year), first_year.get(release_id, int(year)))
    for release_id, gid, title, _, _, status, *_ in rows(directory, "release"):
        for recording_id, track_title, credit in set(releases.get(release_id, ())):
            details[recording_id]["releases"].append({
                "mbid": gid.decode("ascii"), "title": copy_text(title), "trackTitle": track_title,
                "trackArtist": credit, "year": first_year.get(release_id), "official": status == b"1",
            })
    for _, recording_id, isrc, *_ in rows(directory, "isrc"):
        if recording_id in details:
            details[recording_id]["isrcs"].append(isrc.decode("ascii"))
    return [assess(item, list(candidates[index].values())) for index, item in enumerate(fixture)]


def assess(item: dict, candidates: list[dict]) -> dict:
    title, artist = comparable(item["title"]), comparable(item["artist"])
    lead = comparable(item["leadArtist"]) if item.get("leadArtist") else None
    exact, lead_matches = [], []
    for candidate in candidates:
        recording_version = VERSION.search(comparable(f"{candidate['title']} {candidate['disambiguation']}"))
        titles = [(candidate["title"], candidate["artist"], candidate["disambiguation"])]
        titles.extend((release["trackTitle"], release["trackArtist"], release["title"])
                      for release in candidate["releases"])
        for name, credit, context in titles:
            if comparable(name) != title or not credit:
                continue
            # A competing version needs release evidence and human review.
            if not VERSION.search(title) and (recording_version or VERSION.search(comparable(context))):
                continue
            credit = comparable(credit)
            if credit == artist:
                exact.append(candidate["recordingMbid"])
            elif lead and (credit == lead or credit.startswith(f"{lead} ")):
                lead_matches.append(candidate["recordingMbid"])
    matches = sorted(set(exact or lead_matches))
    if "reviewedRecordingTrackId" in item:
        reviewed = item["reviewedRecordingTrackId"]
        matches = [row["recordingMbid"] for row in candidates if f"musicbrainz:{row['recordingMbid']}" == reviewed]
    return {"query": item["query"], "match": matches[0] if len(matches) == 1 else None,
            "status": "confirmed" if len(matches) == 1 else "review" if candidates else "missing",
            "candidates": candidates}


def qualify(archive: Path, sums: Path, fixture_path: Path, directory: Path, report_path: Path) -> dict:
    fixture = json.loads(fixture_path.read_text(encoding="utf-8-sig"))
    if len(fixture) != 30 or len({item["query"] for item in fixture}) != 30:
        raise ValueError("Expected the 30 distinct Argentina chart queries")
    digest = verified_checksum(archive, sums)
    print(f"Verified core archive {digest}", flush=True)
    metadata = prepare_tables(archive, directory, digest)
    results = collect(directory, fixture)
    matches = sum(result["match"] is not None for result in results)
    report = {**metadata, "matches": matches, "required": MIN_MATCHES,
              "passed": matches >= MIN_MATCHES, "results": results}
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Core coverage: {matches}/{len(results)} confirmed recordings ({MIN_MATCHES} required)", flush=True)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--checksums", type=Path)
    parser.add_argument("--fixture", type=Path, default=Path("docs/fixtures/spotify-argentina-top-30-2026-11-23.json"))
    parser.add_argument("--tables", type=Path, required=True, help="Scratch directory for selected core tables, ideally on an SSD")
    parser.add_argument("--report", type=Path, default=Path(".catalog.local/core-coverage.json"))
    args = parser.parse_args()
    result = qualify(args.archive, args.checksums or args.archive.with_name("SHA256SUMS"), args.fixture, args.tables, args.report)
    raise SystemExit(0 if result["passed"] else 1)
