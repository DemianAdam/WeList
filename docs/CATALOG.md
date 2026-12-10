# Home-hosted MusicBrainz catalog

WeList uses an ASP.NET Core 10 catalog service with a read-only SQLite FTS5 index. Cloudflare Pages and Convex run the guest app and DJ booth. The Windows PC handles searches through a named Cloudflare Tunnel. [MusicBrainz CC0 canonical data](https://musicbrainz.org/doc/Canonical_MusicBrainz_data)

## Check coverage in a full core export

The December 3 canonical snapshot matched 16 of the 30 fixture songs. Use the dated `mbdump.tar.bz2` and `SHA256SUMS` from the same MusicBrainz core export to check whether the full database can reach 27. The check verifies the archive, stages the selected schema 31 tables on the SSD, and reports recording IDs, release tracks, ISRCs and ambiguous candidates. It runs before building a larger search index. [Official core exports](https://data.metabrainz.org/pub/musicbrainz/data/fullexport/) · [MusicBrainz data license](https://musicbrainz.org/doc/About/Data_License)

```powershell
$tables = Join-Path ([IO.Path]::GetTempPath()) 'welist-core-20261202-002233-tables'
$coverage = '.catalog.local/core-20261202-002233/coverage.json'
python catalog/qualify_core.py .catalog.local/core-20261202-002233/mbdump.tar.bz2 --tables $tables --report $coverage
```

Review the `review` entries against official release information. For qualification, make a working copy of the fixture with `reviewedRecordingTrackId` set to `musicbrainz:<recording MBID>` for each confirmed recording and `null` for each unconfirmed query. Pass it with `--fixture`. A title and artist match alone can identify a different recording. Preserve the original query, title, and artist in the working copy.

After the coverage report confirms at least 27 recordings, build a new version on the SSD. The builder checks that the coverage report belongs to the same export. The core index includes recording titles, full credits and alternate track titles from official releases.

```powershell
$output = Join-Path ([IO.Path]::GetTempPath()) 'welist-core-20261202-002233-index'
python catalog/build_core.py --tables $tables --coverage $coverage --output $output
```

Use the resulting `.sqlite` file in the local qualifier. Keep hosted staging on hold until the local index passes the chart and performance gates.

### Test an export locally before it qualifies

Use `--diagnostic` with the same prepared tables and coverage report to build a local test index below the coverage gate. The builder still checks the report against the verified export and checks SQLite and full-text integrity. Its `catalog-core-diagnostic-*` filename and snapshot label identify it as a test build.

```powershell
$diagnostic = Join-Path ([IO.Path]::GetTempPath()) 'welist-core-20261202-002233-diagnostic'
python catalog/build_core.py --diagnostic --tables $tables --coverage $coverage --output $diagnostic
```

Set `Catalog__Database` to the diagnostic file’s absolute path, set `Catalog__Port` to `8788`, and use a temporary `Catalog__Token`. Start the local API and run `scripts/qualify-snapshot.mjs` with `--database` pointing to that file and `--origin http://127.0.0.1:8788`. Use `--output .catalog.local/core-20261202-002233/diagnostic` to keep these results beside the raw coverage report. Diagnostics run on localhost. The release build and hosted staging still require qualification.

## Build and qualify a snapshot

1. Use Python 3.14 and the .NET 10 SDK. Download the dated MusicBrainz `.tar.zst` and matching `.sha256` file into `.catalog.local`. Keep their official filenames. The December 3, 2026 snapshot is about 2.4 GB compressed. [Official snapshot](https://data.metabrainz.org/pub/musicbrainz/canonical_data/musicbrainz-canonical-dump-20261203-080003/)
2. From the repository root, build the index and the API. The importer publishes a versioned SQLite file and its JSON build report after verifying integrity.

   ```powershell
   python catalog/import_snapshot.py .catalog.local/musicbrainz-canonical-dump-20261203-080003.tar.zst
   dotnet build catalog/WeList.Catalog.csproj -c Release
   python catalog/test_catalog.py
   ```

   Use `--output` to build on an SSD when the repository is on a mechanical drive. Qualify the database on the drive that will serve the event. Use the final `.sqlite` path in the search and service setup commands below.

3. In a local PowerShell terminal, set `Catalog__Database` to the full path of the built SQLite file. Generate a random 32-byte hex token or read the service token from your secret store into `Catalog__Token`. Start the local API and run the qualifier in a second terminal with the same token. Load input and reports go into the ignored `.catalog.local` folder.

   ```powershell
   dotnet catalog/bin/Release/net10.0/WeList.Catalog.dll
   ```

   ```powershell
   node scripts/qualify-snapshot.mjs --database .catalog.local/catalog-20261203-080003.sqlite
   ```

4. Require at least 27 of 30 correct Argentina recordings in the top five. Use `--fixture` with the working copy containing the reviewed recording IDs for final qualification. Check title, artist, prefix, accent and punctuation examples. The qualifier records failures, p95, and elapsed time for 3,000 local calls at 50 searches per second. A coverage miss or a latency failure holds the hosted rollout.

## Argentina Top 200 supplement

Pin a complete, dated Spotify Argentina daily chart and keep its source and chart track links in the review. Search all 200 chart entries against the snapshot before deciding which recordings need additions. Verify the exact releases and credits against official release or label sources. Record an evidence URL for each accepted match and a reason for each unresolved row. Use the existing 30-song fixture as a separate regression and ask the DJ for 20 additional rehearsal searches outside both sets.

Set `Catalog__Supplement` to the absolute path of the verified JSON supplement. The file contains `version`, `snapshot` (the exact name reported by `/health/ready`), and `tracks`. Each track has a stable UUID `id`, `title`, `artist`, an HTTPS evidence URL in `source`, and an optional `musicBrainzMbid` for a verified exact recording. Supplement-only rows use `welist:<id>` and the music icon. A verified MBID uses the existing MusicBrainz identity. Keep independently released recordings distinct, including remixes and live versions. A malformed supplement or a mismatched snapshot stops service startup.

Use `--suite top200` with the local and hosted qualifiers. The input is a JSON object with `chartDate` (`YYYY-MM-DD`), HTTPS `source`, and 200 `tracks` in rank order. Each track has `rank`, `query`, `title`, `artist`, and `reviewedRecordingTrackId` with an exact `welist:` or `musicbrainz:` ID plus HTTPS `evidence`, or `null` plus a `reason`. A null ID always counts as a miss. Use `--suite rehearsal` with an ordinary 20-entry fixture array for the DJ set. Run the original 30-song check separately.

```powershell
node scripts/qualify-snapshot.mjs --database <snapshot.sqlite> --supplement <supplement.json> --suite top200 --fixture <review.json>
npm run test:catalog -- --provider musicbrainz --suite top200 --file <review.json> --requests-per-minute <approved-rpm>
```

Require 180 exact top-five matches out of 200, 27 of 30 in the regression, and passing release load results. Local qualification checks the supplement hash against authenticated readiness and includes supplement searches in the generated 3,000-query workload. Compare the snapshot and supplement hashes in staging readiness with the local report before and after the 700-guest run. Keep the combined bundle fixed during the event. Retire supplement entries between events when their exact MusicBrainz recordings qualify, and preserve existing event requests and votes.

## Host on Windows and connect staging

1. Publish with `dotnet publish catalog/WeList.Catalog.csproj -c Release -o .catalog.local/service`. From an elevated PowerShell 7 terminal, run `./catalog/install-windows-service.ps1 -Database <verified-snapshot.sqlite> -Supplement <verified-supplement.json>`. The installer creates or updates the automatic `WeListCatalog` service, sets restart recovery, and preserves its bearer token on subsequent runs. The file `.catalog.local/service/appsettings.Production.json` is restricted to the operator, administrators, and the service account. For the notebook, provide the same token via `-TokenFile` from a protected file. The API binds to `127.0.0.1:8787`. [Windows Service instructions](https://learn.microsoft.com/en-us/aspnet/core/host-and-deploy/windows-service?view=aspnetcore-10.0)
2. Create a named, remotely managed tunnel in the Cloudflare dashboard. Add the published route `catalog.welist.com.ar` to `http://127.0.0.1:8787`. Run the dashboard's Windows service installer for `cloudflared` in an elevated shell. Keep the connector token in the Cloudflare setup flow. Confirm the host rejects requests without the catalog's separate bearer token. [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/)
3. On **isolated staging**, deploy this checkout and set `CATALOG_PROVIDER=musicbrainz`, `CATALOG_MARKET=AR`, `CATALOG_LICENSE_CONFIRMED=true` for the CC0 snapshot, `MUSICBRAINZ_SOURCE=snapshot`, and `MUSICBRAINZ_API_ORIGIN=https://catalog.welist.com.ar`. Put the catalog bearer token in `MUSICBRAINZ_SNAPSHOT_TOKEN`. Start with `CATALOG_REQUESTS_PER_MINUTE=3000` and `MUSICBRAINZ_BURST_CAPACITY=100` for the planned workload. Set `MUSICBRAINZ_COVERS_ENABLED=true` to display archive thumbnails under the existing operator decision.
4. Publish the staging frontend at `https://pilot.welist.com.ar`, with its preview build and Auth site URL set to staging. Follow the [staging guide](TESTING.md) and pass `--snapshot-workload .catalog.local/workload.json` to the full load run. Keep each guest's usual QR and verify the latest production release passes the gates before promoting a matching backend and frontend.

Check the deployment class and remaining usage in the Convex dashboard before the full run. The S16 class permits 1,000 concurrent sessions total. For the 700-guest matrix, confirm headroom for the DJ booth, operator, and any other sessions. Use staging measurements to determine whether the deployment class can sustain the workload. [Convex deployment limits](https://docs.convex.dev/production/state/limits#deployment-classes)

## Event operations

- Before each event, keep the home PC on Ethernet, powered and awake. Verify readiness after a reboot and check an uncached guest search, Instagram app switching and voting on a physical iPhone and Android.
- Preload the notebook with the same verified database and service build. Leave its Cloudflare connector stopped. During rehearsal, stop the home connector and start the notebook's catalog and same-tunnel connector while tethered to mobile data. Verify a fresh search reaches the notebook and repeat the expected catalog load on that connection. Use the notebook as backup only if it passes. If expansion is unavailable, leave the guest QR in place so existing requests can still be voted for.
- Refresh snapshots between events. Build and qualify a new file alongside the current one, then point the service at it and restart. Verify readiness and a fresh query. To roll back, restore the previous path and restart.
