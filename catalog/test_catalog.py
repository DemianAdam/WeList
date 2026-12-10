import csv
from contextlib import closing
import hashlib
import io
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
import subprocess
import tarfile
import tempfile
import time
import unittest
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import NAMESPACE_URL, uuid5

from build_core import build_core
from import_snapshot import build
from qualify_core import qualify


class CatalogTest(unittest.TestCase):
    def test_core_preflight_matches_release_track_titles(self):
        with tempfile.TemporaryDirectory(prefix="welist-core-") as work:
            directory = Path(work)
            archive = directory / "mbdump.tar.bz2"
            song = "a906e51d-841b-40d1-9242-61192f321d99"
            live = "c31a5e2b-0bf8-32e0-8aeb-ef4ba9973932"
            release = "48140466-cff6-3222-bd55-63c27e43190d"
            rows = {
                "artist_credit": [(7, "Soda Stereo", 1, 1, "", 0, song)],
                "recording": [
                    (1, song, "Alternate recording title", 7, 200000, "", 0, "", "f"),
                    (2, live, "De música ligera (en vivo)", 7, 250000, "en vivo", 0, "", "f"),
                ],
                "track": [
                    (1, song, 1, 6, 1, 1, "De música ligera", 7, 200000, 0, "", "f"),
                    (2, live, 2, 9, 1, 1, "De música ligera", 7, 250000, 0, "", "f"),
                ],
                "medium": [(6, 10, 1, 1, "", 0, "", 1, song), (9, 11, 1, 1, "", 0, "", 1, live)],
                "release": [
                    (10, release, "Canción Animal", 7, 8, 1, 1, 1, 1, "", "", 0, 0, ""),
                    (11, song, "En vivo", 7, 8, 1, 1, 1, 1, "", "", 0, 0, ""),
                ],
                "release_country": [(10, 1, 1990, 8, 7)],
                "release_group": [(8, release, "Canción Animal", 7, 1, "", 0, "")],
                "release_unknown_country": [],
                "isrc": [(1, 1, "ARF019000001", 0, "")],
            }
            extra_tracks = [{"query": f"Test recording {i}", "title": f"Test recording {i}",
                             "artist": "Soda Stereo"} for i in range(26)]
            rows["recording"].extend(
                (i + 3, uuid5(NAMESPACE_URL, item["title"]), item["title"], 7, 200000, "", 0, "", "f")
                for i, item in enumerate(extra_tracks)
            )
            with tarfile.open(archive, "w:bz2") as dump:
                members = {"SCHEMA_SEQUENCE": b"31\n", "TIMESTAMP": b"2026-12-02 00:22:33.1+00\n"}
                for name, values in rows.items():
                    members[f"mbdump/{name}"] = "".join(
                        "\t".join(str(field) for field in row) + "\n" for row in values
                    ).encode("utf-8")
                for name, contents in members.items():
                    member = tarfile.TarInfo(name)
                    member.size = len(contents)
                    dump.addfile(member, io.BytesIO(contents))
            fixture = directory / "fixture.json"
            original = {"query": "De Música Ligera Soda Stereo", "title": "De Música Ligera", "artist": "Soda Stereo"}
            fixture.write_text(json.dumps([
                original,
                *({"query": f"Missing {i}", "title": f"Missing {i}", "artist": "Soda Stereo"} for i in range(29))
            ]), encoding="utf-8")
            sums = directory / "SHA256SUMS"
            sums.write_text(f"{'a' * 64} *mbdump-derived.tar.bz2\n", encoding="ascii")
            report = directory / "core-coverage.json"
            with self.assertRaisesRegex(ValueError, "Expected one published SHA-256"):
                qualify(archive, sums, fixture, directory / "tables", report)
            sums.write_text(f"{hashlib.sha256(archive.read_bytes()).hexdigest()} *mbdump.tar.bz2\n", encoding="ascii")
            result = qualify(archive, sums, fixture, directory / "tables", report)
            self.assertEqual(result["matches"], 1)
            self.assertFalse(result["passed"])
            self.assertEqual(result["results"][0]["match"], song)
            self.assertEqual(result["results"][0]["candidates"][0]["isrcs"], ["ARF019000001"])
            self.assertEqual(result["results"][1]["status"], "missing")

            with self.assertRaisesRegex(ValueError, "requires confirmed coverage"):
                build_core(directory / "tables", report, directory)

            mismatched = directory / "other-coverage.json"
            mismatched.write_text(json.dumps({**result, "archiveSha256": "0" * 64}), encoding="utf-8")
            for diagnostic in (False, True):
                with self.assertRaisesRegex(ValueError, "different core export"):
                    build_core(directory / "tables", mismatched, directory, diagnostic=diagnostic)
            diagnostic_index = build_core(directory / "tables", report, directory / "diagnostic", diagnostic=True)
            self.assertEqual(diagnostic_index["snapshot"], "core-diagnostic-20261202-002233")
            self.assertEqual(diagnostic_index["rows"], 28)

            fixture.write_text(json.dumps([
                original, *extra_tracks,
                *({"query": f"Missing {i}", "title": f"Missing {i}", "artist": "Soda Stereo"} for i in range(3)),
            ]), encoding="utf-8")
            self.assertTrue(qualify(archive, sums, fixture, directory / "tables", report)["passed"])
            built = build_core(directory / "tables", report, directory)
            self.assertEqual(built["rows"], 28)
            database = directory / f"catalog-{built['snapshot']}.sqlite"
            with closing(sqlite3.connect(database)) as db:
                found = db.execute("""
                    SELECT recordings.mbid, recordings.release_mbid FROM recording_search
                    JOIN recordings ON recordings.id = recording_search.rowid
                    WHERE recording_search MATCH 'alternate_title:"de musica ligera"'
                """).fetchall()
            self.assertIn((song, release), found)

    def test_import_and_serve_snapshot(self):
        executable = Path(__file__).parent / "bin/Release/net10.0/WeList.Catalog.dll"
        self.assertTrue(executable.is_file(), "Build the catalog in Release mode first")
        with tempfile.TemporaryDirectory(prefix="welist-catalog-") as work:
            directory = Path(work)
            archive = directory / "musicbrainz-canonical-dump-20261203-080003.tar.zst"
            checksum = Path(f"{archive}.sha256")
            release = "48140466-cff6-3222-bd55-63c27e43190d"
            song = "a906e51d-841b-40d1-9242-61192f321d99"
            live = "c31a5e2b-0bf8-32e0-8aeb-ef4ba9973932"
            csv_data = io.StringIO(newline="")
            writer = csv.writer(csv_data)
            writer.writerow(["recording_mbid", "recording_name", "artist_credit_name", "release_mbid", "score"])
            writer.writerow([song, "De Música Ligera", "Soda Stereo", release, 1])
            writer.writerow([live, "De Música Ligera (en vivo)", "Soda Stereo", "", 2])
            writer.writerow(["invalid", "", "", "", ""])
            contents = csv_data.getvalue().encode("utf-8")
            member = tarfile.TarInfo("canonical/canonical_musicbrainz_data.csv")
            member.size = len(contents)
            with tarfile.open(archive, "w:zst") as output:
                output.addfile(member, io.BytesIO(contents))
            checksum.write_text("0" * 64)
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                build(archive, checksum, directory)
            self.assertFalse(list(directory.glob("*.building")))
            checksum.write_text(hashlib.sha256(archive.read_bytes()).hexdigest())
            report = build(archive, checksum, directory)
            self.assertEqual(report["rows"], 2)
            self.assertEqual(report["skipped"], 1)
            database = directory / f'catalog-{report["snapshot"]}.sqlite'
            supplement = directory / "argentina.json"
            supplemental_id = "2c7fdebf-8e33-4a20-aace-e6dc44ab03a4"
            supplement.write_text(json.dumps({
                "version": "test-v1",
                "snapshot": report["snapshot"],
                "tracks": [
                    {"id": supplemental_id, "title": "De Música Ligera (Remix)", "artist": "Soda Stereo",
                     "source": "https://example.com/remix"},
                    {"id": str(uuid5(NAMESPACE_URL, song)), "musicBrainzMbid": song,
                     "title": "De Música Ligera", "artist": "Soda Stereo", "source": "https://example.com/single"},
                ],
            }), encoding="utf-8")
            token = secrets.token_hex(32)
            with socket.socket() as available:
                available.bind(("127.0.0.1", 0))
                port = available.getsockname()[1]
            env = dict(os.environ, Catalog__Database=str(database.resolve()), Catalog__Token=token,
                       Catalog__Port=str(port), Catalog__Supplement=str(supplement.resolve()))
            with subprocess.Popen(["dotnet", str(executable)], env=env, stdout=subprocess.DEVNULL) as server:
                try:
                    ready = self.wait_ready(server, port, token)
                    self.assertEqual(ready["archiveSha256"], report["archiveSha256"])
                    self.assertEqual(ready["supplementVersion"], "test-v1")
                    self.assertEqual(ready["supplementSha256"], hashlib.sha256(supplement.read_bytes()).hexdigest())
                    with self.assertRaises(HTTPError) as unauthorized:
                        self.request(port, "/v1/search", "wrong", "Soda")
                    self.assertEqual(unauthorized.exception.code, 401)
                    unauthorized.exception.close()
                    exact = self.request(port, "/v1/search", token, "De musica ligera")
                    self.assertEqual(exact["recordings"][0]["recordingMbid"], song)
                    self.assertEqual(sum(row["recordingMbid"] == song for row in exact["recordings"]), 1)
                    remix = self.request(port, "/v1/search", token, "Soda Stereo musica ligera remi")["recordings"][0]
                    self.assertEqual(remix["supplementId"], supplemental_id)
                    self.assertIsNone(remix["recordingMbid"])
                    prefix = self.request(port, "/v1/search", token, 'Soda músic* "')
                    self.assertEqual(prefix["recordings"][0]["releaseMbid"], release)
                    self.assertEqual(self.request(port, "/v1/search", token, "!!!")["recordings"], [])
                finally:
                    server.terminate()
                    server.wait(timeout=10)

            mismatched = json.loads(supplement.read_text(encoding="utf-8"))
            mismatched["snapshot"] = "wrong-snapshot"
            supplement.write_text(json.dumps(mismatched), encoding="utf-8")
            invalid = subprocess.run(["dotnet", str(executable)], env=env, capture_output=True, timeout=10)
            self.assertNotEqual(invalid.returncode, 0)
            self.assertIn(b"The supplement targets a different catalog snapshot", invalid.stderr)

    @staticmethod
    def request(port, path, token, query=None):
        data = json.dumps({"query": query}).encode() if query is not None else None
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        with urlopen(Request(f"http://127.0.0.1:{port}{path}", data, headers), timeout=2) as response:
            return json.load(response)

    def wait_ready(self, server, port, token):
        deadline = time.monotonic() + 10
        while server.poll() is None and time.monotonic() < deadline:
            try:
                return self.request(port, "/health/ready", token)
            except URLError:
                time.sleep(0.1)
        self.fail("Catalog API did not start")


if __name__ == "__main__":
    unittest.main()
