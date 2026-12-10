"""Build a read-only WeList search database from an official MusicBrainz snapshot."""

import argparse
import csv
from contextlib import closing
import hashlib
import io
import json
import re
import sqlite3
import tarfile
import time
from pathlib import Path


BATCH_SIZE = 20_000
COLUMNS = {"recording_mbid", "recording_name", "artist_credit_name", "release_mbid", "score"}
SNAPSHOT = re.compile(r"musicbrainz-canonical-dump-(\d{8}-\d{6})\.tar\.zst")
MBID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def checksum(archive: Path, checksum_file: Path) -> str:
    expected = checksum_file.read_text(encoding="ascii").split()[0].lower()
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise ValueError("Invalid SHA-256 checksum file")
    with archive.open("rb") as source:
        actual = hashlib.file_digest(source, "sha256").hexdigest()
    if actual != expected:
        raise ValueError("Archive SHA-256 mismatch")
    return actual


def import_rows(archive: Path, db: sqlite3.Connection) -> tuple[int, int]:
    with tarfile.open(archive, mode="r:zst") as stream:
        for member in stream:
            if Path(member.name).name != "canonical_musicbrainz_data.csv" or not member.isfile():
                continue
            with io.TextIOWrapper(stream.extractfile(member), encoding="utf-8-sig", newline="") as source:
                return insert_rows(csv.DictReader(source), db)
    raise ValueError("The archive is missing canonical_musicbrainz_data.csv")


def insert_rows(rows: csv.DictReader, db: sqlite3.Connection) -> tuple[int, int]:
    if not COLUMNS.issubset(rows.fieldnames or []):
        raise ValueError("Unexpected MusicBrainz CSV schema")
    batch = []
    inserted = skipped = 0
    insert = "INSERT INTO recordings(mbid, title, artist, release_mbid, score) VALUES (?, ?, ?, ?, ?)"
    for row in rows:
        mbid = row["recording_mbid"]
        title = row["recording_name"]
        artist = row["artist_credit_name"]
        release = row["release_mbid"]
        if not mbid or not MBID.fullmatch(mbid) or not title or not artist:
            skipped += 1
            continue
        batch.append((mbid, title, artist, release if release and MBID.fullmatch(release) else None,
                      float(row["score"] or 0)))
        if len(batch) == BATCH_SIZE:
            db.executemany(insert, batch)
            db.commit()
            inserted += len(batch)
            batch.clear()
            if inserted % 1_000_000 == 0:
                print(f"Imported {inserted:,} rows", flush=True)
    db.executemany(insert, batch)
    db.commit()
    return inserted + len(batch), skipped


def build(archive: Path, checksum_file: Path, output_dir: Path) -> dict:
    match = SNAPSHOT.fullmatch(archive.name)
    if not match:
        raise ValueError("Use the official dated .tar.zst snapshot filename")
    snapshot = match[1]
    started = time.monotonic()
    digest = checksum(archive, checksum_file)
    print(f"Verified {archive.name}", flush=True)
    return write_index(output_dir / f"catalog-{snapshot}.sqlite", snapshot, digest,
                       lambda db: import_rows(archive, db), started)


def write_index(final: Path, snapshot: str, digest: str, load_recordings, started: float) -> dict:
    final.parent.mkdir(parents=True, exist_ok=True)
    if final.exists():
        raise FileExistsError(f"Catalog already exists: {final}")
    temporary = final.with_suffix(".sqlite.building")
    # Reserve this build name without overwriting another in-progress build.
    temporary.touch(exist_ok=False)
    completed = False
    try:
        with closing(sqlite3.connect(temporary)) as db:
            db.executescript("""
                PRAGMA journal_mode=OFF;
                PRAGMA synchronous=OFF;
                PRAGMA cache_size=-262144;
                CREATE TABLE recordings (
                    id INTEGER PRIMARY KEY, mbid TEXT NOT NULL, title TEXT NOT NULL,
                    artist TEXT NOT NULL, release_mbid TEXT, score REAL NOT NULL,
                    alternate_title TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE catalog_metadata (
                    snapshot TEXT NOT NULL, archive_sha256 TEXT NOT NULL, row_count INTEGER NOT NULL
                );
            """)
            count, skipped = load_recordings(db)
            if not count:
                raise ValueError("The snapshot contains no usable recordings")
            print(f"Building FTS5 index for {count:,} rows", flush=True)
            db.executescript("""
                CREATE VIRTUAL TABLE recording_search USING fts5(
                    title, artist, alternate_title, content='recordings', content_rowid='id',
                    tokenize='unicode61 remove_diacritics 2', prefix='3 4'
                );
                INSERT INTO recording_search(recording_search) VALUES ('rebuild');
            """)
            db.execute("INSERT INTO catalog_metadata VALUES (?, ?, ?)", (snapshot, digest, count))
            db.commit()
            print("Checking SQLite and FTS5 integrity", flush=True)
            if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("SQLite integrity check failed")
            db.execute("INSERT INTO recording_search(recording_search, rank) VALUES ('integrity-check', 1)")
            db.commit()
        temporary.rename(final)
        completed = True
        report = {
            "snapshot": snapshot, "archiveSha256": digest, "rows": count, "skipped": skipped,
            "databaseBytes": final.stat().st_size, "buildSeconds": round(time.monotonic() - started, 1),
            "integrity": "ok",
        }
        final.with_suffix(".json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        return report
    finally:
        if not completed:
            temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--sha256", type=Path, help="Defaults to the archive name plus .sha256")
    parser.add_argument("--output", type=Path, default=Path(".catalog.local"))
    args = parser.parse_args()
    print(json.dumps(build(args.archive, args.sha256 or Path(f"{args.archive}.sha256"), args.output), indent=2))
