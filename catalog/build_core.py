"""Build a release or local diagnostic index from a verified MusicBrainz core export."""

import argparse
from datetime import datetime
import json
from pathlib import Path
import time

from import_snapshot import MBID, write_index
from qualify_core import MIN_MATCHES, SCHEMA, copy_text, rows


def load_core(tables: Path, db) -> tuple[int, int]:
    db.executescript("""
        PRAGMA temp_store=FILE;
        PRAGMA temp.cache_size=-131072;
        CREATE TEMP TABLE credits (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
        CREATE TEMP TABLE release_groups (id INTEGER PRIMARY KEY, kind INTEGER);
        CREATE TEMP TABLE releases (id INTEGER PRIMARY KEY, mbid TEXT, group_id INTEGER, official INTEGER);
        CREATE TEMP TABLE dates (release_id INTEGER PRIMARY KEY, year INTEGER NOT NULL);
        CREATE TEMP TABLE media (id INTEGER PRIMARY KEY, release_id INTEGER);
        CREATE TEMP TABLE tracks (recording_id INTEGER NOT NULL, medium_id INTEGER NOT NULL, title TEXT NOT NULL);
    """)
    db.executemany("INSERT INTO credits VALUES (?, ?)",
                   ((int(row[0]), copy_text(row[1])) for row in rows(tables, "artist_credit")))
    db.executemany("INSERT INTO release_groups VALUES (?, ?)",
                   ((int(row[0]), int(row[4]) if row[4] != b"\\N" else None)
                    for row in rows(tables, "release_group")))
    db.executemany("INSERT INTO releases VALUES (?, ?, ?, ?)",
                   ((int(row[0]), row[1].decode("ascii"), int(row[4]), row[5] == b"1")
                    for row in rows(tables, "release")))
    for table, year_index in (("release_country", 2), ("release_unknown_country", 1)):
        db.executemany("""
            INSERT INTO dates VALUES (?, ?) ON CONFLICT(release_id) DO UPDATE
            SET year=min(dates.year, excluded.year)
        """, ((int(row[0]), int(row[year_index])) for row in rows(tables, table)
              if row[year_index] != b"\\N"))
    db.executemany("INSERT INTO media VALUES (?, ?)",
                   ((int(row[0]), int(row[1])) for row in rows(tables, "medium")))
    db.commit()

    input_count = 0

    def recording_rows():
        nonlocal input_count
        for row in rows(tables, "recording"):
            input_count += 1
            mbid, title = row[1].decode("ascii"), copy_text(row[2])
            if row[8] != b"t" and title.strip() and MBID.fullmatch(mbid):
                yield int(row[0]), mbid, title, int(row[3])

    db.executemany("""
        INSERT INTO recordings(id, mbid, title, artist, release_mbid, score)
        SELECT ?1, ?2, ?3, credits.name, NULL, 9999 FROM credits
        WHERE credits.id = ?4 AND trim(credits.name) <> ''
    """, recording_rows())
    db.commit()
    db.executemany("INSERT INTO tracks VALUES (?, ?, ?)",
                   ((int(row[2]), int(row[3]), copy_text(row[6])) for row in rows(tables, "track")
                    if row[11] != b"t"))
    db.commit()

    print("Selecting cover releases and alternate track titles", flush=True)
    # These temporary joins keep the working tables out of the published SQLite file.
    # Core values for release status and primary type come from MusicBrainz schema 31.
    db.executescript("""
        CREATE TEMP TABLE release_preference AS
        SELECT releases.id AS release_id, releases.mbid, releases.official,
               COALESCE(dates.year, 9999) AS year,
               ROW_NUMBER() OVER (
                   ORDER BY releases.official DESC,
                            CASE release_groups.kind WHEN 2 THEN 0 WHEN 1 THEN 1 ELSE 2 END,
                            COALESCE(dates.year, 9999), releases.id
               ) AS priority
        FROM releases LEFT JOIN release_groups ON release_groups.id = releases.group_id
        LEFT JOIN dates ON dates.release_id = releases.id;
        CREATE UNIQUE INDEX release_preference_by_id ON release_preference(release_id);
        CREATE UNIQUE INDEX release_preference_by_priority ON release_preference(priority);

        CREATE TEMP TABLE chosen_tracks AS
        SELECT tracks.recording_id, MIN(release_preference.priority) AS priority,
               MIN(CASE WHEN release_preference.official THEN release_preference.year END) AS year,
               GROUP_CONCAT(DISTINCT CASE
                   WHEN release_preference.official AND tracks.title <> recordings.title COLLATE NOCASE
                   THEN tracks.title END) AS alternate_titles
        FROM tracks JOIN media ON media.id = tracks.medium_id
        JOIN release_preference ON release_preference.release_id = media.release_id
        JOIN recordings ON recordings.id = tracks.recording_id
        GROUP BY tracks.recording_id;

        UPDATE recordings
        SET release_mbid = release_preference.mbid,
            score = COALESCE(chosen_tracks.year, 9999),
            alternate_title = COALESCE(substr(chosen_tracks.alternate_titles, 1, 1000), '')
        FROM chosen_tracks JOIN release_preference ON release_preference.priority = chosen_tracks.priority
        WHERE recordings.id = chosen_tracks.recording_id;
    """)
    count = db.execute("SELECT count(*) FROM recordings").fetchone()[0]
    return count, input_count - count


def build_core(tables: Path, coverage: Path, output: Path, *, diagnostic: bool = False) -> dict:
    started = time.monotonic()
    source = json.loads((tables / "source.json").read_text(encoding="utf-8"))
    report = json.loads(coverage.read_text(encoding="utf-8"))
    if any(source[key] != report.get(key) for key in ("archiveSha256", "exportTimestamp", "schema")):
        raise ValueError("Coverage report refers to a different core export")
    results = report["results"]
    if source["schema"] != int(SCHEMA) or len(results) != 30 or len({item["query"] for item in results}) != 30:
        raise ValueError("Expected a 30-query coverage report for the supported MusicBrainz schema")
    matches = sum(bool(MBID.fullmatch(item.get("match") or "")) for item in results)
    if not diagnostic and (report.get("passed") is not True or matches < MIN_MATCHES):
        raise ValueError(f"Core build requires confirmed coverage of {MIN_MATCHES} of 30 songs")
    prefix = "core-diagnostic-" if diagnostic else "core-"
    snapshot = prefix + datetime.fromisoformat(source["exportTimestamp"]).strftime("%Y%m%d-%H%M%S")
    return write_index(output / f"catalog-{snapshot}.sqlite", snapshot, source["archiveSha256"],
                       lambda db: load_core(tables, db), started)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tables", type=Path, required=True)
    parser.add_argument("--coverage", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True, help="Versioned catalog destination on the SSD")
    parser.add_argument("--diagnostic", action="store_true", help="Build a local-only test index below the release coverage gate")
    args = parser.parse_args()
    print(json.dumps(build_core(args.tables, args.coverage, args.output, diagnostic=args.diagnostic), indent=2))
