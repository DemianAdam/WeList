# Cloud setup — WeList

## 1. Create the Convex project

Run `npx convex dev` and create **WeList**. The CLI creates the deployment configuration and `_generated` bindings. The backend uses the checked-in Convex-generated bindings in `convex/_generated/`. Run `npx convex codegen` after endpoint changes and commit the generated output. This refreshes local bindings without deploying the application. See [architecture](ARCHITECTURE.md) for module ownership and the coordinated endpoint migration.

Use a fresh production deployment and a separate disposable staging deployment; do not use the existing personal development deployment for staging. Never commit `.env` files or secrets. `npm run typecheck` checks the backend independently of generated bindings.

## 2. Configure Convex Auth and server secrets

Share the direct URL `https://app.welist.com.ar/dj-booth` with the DJ and ask them to bookmark it. The guest page does not link to the booth; the URL itself is not a security credential.

WeList uses Convex Auth for the single DJ account `admin@welist.local`. Public signup is disabled. Deploy the backend first, configure Convex Auth's `JWT_PRIVATE_KEY`, `JWKS`, and `SITE_URL` for the deployment (see https://labs.convex.dev/auth/setup), and explicitly provision the DJ. An existing account has no DJ rights until this is done.

Obtain a deployment admin key from the Convex dashboard. In a private PowerShell session set `$env:WELIST_CONVEX_URL` to the exact deployment URL and `$env:WELIST_DEPLOY_KEY` to its admin key, then run `npm run admin:setup`. The command generates and displays a new DJ password once; save it in a password manager. It sends the password directly to an internal Convex action using the deployment key. Never commit, share, or expose that key. Clear the environment variables afterward.

For password recovery, rerun the same command against the intended deployment. It resets the password, invalidates existing sessions, and explicitly authorizes the account. During reprovisioning access is revoked until the operation finishes. If interrupted, rerun it. Provision development and production separately. The obsolete `admin:secret` hash and gateway secret are not used.

In the Convex dashboard, set:

| Variable                       | Value                                                                     |
| ------------------------------ | ------------------------------------------------------------------------- |
| `SPOTIFY_CLIENT_ID`            | Spotify developer app client ID                                           |
| `SPOTIFY_CLIENT_SECRET`        | Spotify developer app client secret                                       |
| `SPOTIFY_REQUESTS_PER_MINUTE`  | Start at 120; tune to the granted provider quota                          |
| `GUEST_SESSIONS_PER_MINUTE`    | Token-bucket refill per minute; default 1,000                             |
| `GUEST_SESSION_BURST_CAPACITY` | Maximum accumulated capacity; defaults to refill rate                     |
| `GUEST_SESSION_LIMIT_SHARDS`   | Shards, default 64; positive integer at most 256, capped by rate/capacity |

Spotify credentials must **never** have a `VITE_` prefix. They stay in Convex actions. New browsers generate a cryptographically random 256-bit anonymous credential and register it with Convex; only its SHA-256 digest is stored on the backend. Pending registration survives reloads and retries with the same credential, without extending expiry or spending additional capacity when reused. The legacy server-issued-token endpoint remains compatible and shares the same admission bucket. Convex Auth owns DJ sessions.

Admission settings must be positive integers; malformed explicit values fail closed with `CONFIGURATION_ERROR`. Token-bucket capacity accumulates during quiet periods and refills continuously: this is intentionally not a strict calendar-minute ceiling. Install dependencies and deploy the backend/component before the new frontend. Existing sessions and vote budgets remain valid. A frontend rollback can keep using the legacy endpoint. Old guest-session counters are unused and expire through the existing cleanup job.

## 3. Configure Cloudflare Pages

Create a Pages project using the GitHub repository, with production branch `main`, build command `npm run build:hosted`, build output `dist`, and Node 22 or newer (set `NODE_VERSION` in both environments). Disable automatic production deployments in Pages. Use a staging preview for validation and promote the approved revision in the release window. The existing `vercel.json` remains available for Vercel; Pages uses `public/_headers` for equivalent security headers and its default SPA fallback for `/dj-booth`.

Attach `app.welist.com.ar` in Pages' custom domains settings and follow the displayed DNS instructions at the domain's DNS provider. Confirm HTTPS is active before sharing the address. For a subdomain, Cloudflare documents a CNAME to the Pages project; use the exact target shown by the dashboard. See [custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/).

Configure build variables separately for production and preview, then trigger fresh builds:

| Variable | Production | Preview |
| --- | --- | --- |
| `NODE_VERSION` | `22` | `22` |
| `VITE_DATA_MODE` | `convex` | `convex` |
| `VITE_CONVEX_URL` | Fresh production `.convex.cloud` URL | Disposable staging `.convex.cloud` URL; never production |
| `VITE_PUBLIC_URL` | `https://app.welist.com.ar` | Omit so each preview QR uses its own origin |

Set production Convex Auth `SITE_URL` to `https://app.welist.com.ar`. Set the staging deployment's `SITE_URL` to its stable staging origin, not production. Use a stable staging branch URL if authentication requires a fixed origin, and verify login there. Configure distinct Auth keys, Spotify credentials, and DJ passwords for each deployment. `VITE_` values are public build-time configuration; backend credentials must only be set in Convex.

Deploy the backend to the selected staging deployment first and verify the preview uses that exact deployment. Deploy the backend to the fresh production deployment with `npx convex deploy` after checking the selected Convex project, then publish the production frontend. Never point a preview at production, even temporarily. Hosted builds reject missing Convex mode or an invalid Convex origin. Production hosting also requires the HTTPS public QR origin.

For each release, record the Git SHA of the green CI run and deploy that checkout to isolated staging. Archive the browser, catalog and load reports for the same revision. Before promoting, confirm that the planned event fits the workload that passed and that the DJ completed the device rehearsal. During a window with no live event, deploy the backend from the approved checkout, finish the read-model backfill and publish the hosted build from that checkout. Retain the previous backend and hosted artifact for paired rollback. Verify the QR destination, response headers and DJ login before the client starts an event.

After deploying the new schema to each environment, run `npx convex run requests/mutations:backfillReadModels '{}'` against that environment. The mutation queues further bounded batches when needed. Run `npx convex run requests/mutations:backfillReadModels '{"checkOnly":true}'` until it reports `complete: true` before serving the new frontend. These pages and metrics depend on the backfill. Existing requests, vote budgets, and guest sessions are kept. For production, explicitly select the production deployment when running both commands.

Guest session creation and admin login go directly to Convex. Guest issuance is rate-limited globally; Convex Auth handles password hashing, sessions, and token refresh for the administrator.

When starting an event, configure one required Instagram profile. A second profile may be left blank; guests must visit every profile that was configured before confirming participation. The profile list is frozen when the event starts.

## 4. Configure and qualify the catalog

Catalog expansion defaults to disabled. Existing requested songs remain usable. Set one server-side `CATALOG_PROVIDER` per deployment, `CATALOG_MARKET=AR` for Argentina, and `CATALOG_REQUESTS_PER_MINUTE` to the agreed sustained budget. Keep provider credentials on the Convex deployment. Set `CATALOG_LICENSE_CONFIRMED=true` only after confirming commercial access for the deployment, including retention and any artwork rights the provider supplies.

- For the hosted MusicBrainz API, confirm commercial access, pricing, limits, credentials, and permission for the staging workload with MetaBrainz. Set `CATALOG_PROVIDER=musicbrainz`, `MUSICBRAINZ_SOURCE=hosted`, `MUSICBRAINZ_API_ORIGIN` to the agreed HTTPS origin, `MUSICBRAINZ_CONTACT` to a monitored email or HTTPS URL, and `MUSICBRAINZ_BURST_CAPACITY` to the allowed burst. Set `MUSICBRAINZ_BEARER_TOKEN` only if the agreement specifies bearer authentication. The hosted adapter uses `/ws/2/recording`. [MetaBrainz contact](https://metabrainz.org/contact)
- For the Windows-hosted MusicBrainz snapshot, use the [local catalog runbook](CATALOG.md). It covers the ASP.NET Core service, Cloudflare Tunnel, staging and notebook recovery.
- Enable Cover Art Archive thumbnails with `MUSICBRAINZ_COVERS_ENABLED=true` for the approved client configuration. The CC0 metadata license covers core data. The archive provides images under its separate policy and grants no commercial display rights. Setting the variable to `false` hides MusicBrainz thumbnails on new reads and searches while preserving votes, metadata and provider access. Reload an open page to verify the change. [Cover Art Archive policy](https://musicbrainz.org/doc/Cover_Art_Archive)
- For MassiveMusic, set `CATALOG_PROVIDER=massivemusic`, `MASSIVEMUSIC_API_KEY`, and the vendor-agreed `MASSIVEMUSIC_USAGE_TYPES`. Confirm display, storage, budget, territory and peak request limits before qualifying the deployment. [MassiveMusic API](https://docs.massivemusic.com/reference/track-search)
- For an approved separate private deployment, set `CATALOG_PROVIDER=spotify`, `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`. Client-credentials search uses the configured market. Confirm the app's quota, use and retention, then run the Spotify smoke check. The bundled white Spotify wordmark comes from the official logo package. Review its in-context display when qualifying the deployment. [Spotify Developer Policy](https://developer.spotify.com/policy) · [Design guidelines](https://developer.spotify.com/documentation/design)

The query cache lasts 60 seconds. Event search metadata expires after 24 hours or is cleared when the event ends. Requested-track metadata stays with event history through the 30-day retention window. Qualify those periods with the provider before enabling it. Configure a fresh client deployment for mixed use so it starts with its own provider and data. Existing deployments migrating to a different catalog should end the old event before switching and handle the retained artifacts according to their provider agreement.

A provider failure leaves existing requests available. The booth displays the catalog status. The DJ can authorize one probe after the provider reports exhausted quota. In Convex logs or a log drain, filter JSON messages by `metric=musicbrainz_search`. Count cache and local hits, cooldowns, quota denials and errors by `outcome`. Calculate upstream latency percentiles from events with `latencyMs`. Events omit search terms and keys.

## 5. Pilot validation

For current commands, separate staging credentials, three repeated traffic scenarios, thresholds and cleanup, follow [TESTING.md](TESTING.md). The load command now requires `WELIST_STAGING_DEPLOY_KEY` as well as `WELIST_STAGING_URL`, reseeds each scenario, and disables the staging flag afterward.

Use a separate disposable staging deployment. Rehearse from the [DJ guide](DJ_GUIDE.md). Deploy the code to staging, set `WELIST_STAGING_LOAD_TEST=true` **only on staging**, and call the internal `operations/staging:seed` function using deployment administrator credentials. Follow the testing guide to run browser checks, provider smoke and the guarded load runner sequentially. The load runner tests 500 arrivals over a minute, a separate 500-request burst and 100 connected guests casting 300 votes, with three repeats of each scenario and explicit pass/fail thresholds. Never enable the guard on production or an existing personal development deployment. Staging data is synthetic; verify the flag is disabled after testing.

- Test with iOS Safari and Android Chrome on actual phones, including Instagram installed/not installed, denied popups, and return navigation. No focus listener grants access.
- Confirm your permanent QR resolves to the public origin, never localhost.
- Test drops in connectivity; observe pending operations, reconnects, expired sessions, and event closure during pending writes. No durable offline replay queue exists.
- Recheck Convex Auth session refresh and guest session rate limits against the deployed deployment.
- Exercise at least 500 actual new guest session issuances in one minute, including a burst of concurrent requests, and monitor failures, write contention, latency and Convex usage. The configured ceiling alone does not guarantee throughput.
- Verify simultaneous last-vote attempts, duplicate requests, removal and Undo using two real guest browsers.
- Run a 100-client WebSocket load exercise in staging with 20 attempted votes/second. Measure server-confirmed mutation latency and subscription arrival latency separately. Emulator concurrency tests do not validate this throughput.
- Collect DJ feedback manually. Profile clicks are not follows, removed songs are not necessarily played, and browser sessions are not people.

## Retention and limits

An hourly cron removes ended-event data older than 30 days in bounded batches and cleans expired sessions, cached metadata and rate-limit windows. Large datasets may take several cron runs to drain. Active events are not automatically ended. The guest ranking and booth track lists use cursor pagination, and song requests use an event-scoped text index. Provider-scoped IDs preserve distinct recordings. Legacy Spotify IDs still resolve existing requests.

Guest-session admission uses `@convex-dev/rate-limiter` with synchronous transactional consumption and configurable sharding. The default is a 1,000-credit capacity, a 1,000/minute refill, and 64 shards. Successful reuse of an existing credential skips admission entirely. More shards or a maintained component alone do not establish throughput; use the measured results and acceptance thresholds before release.

This pilot has no payments, playback integration, user accounts, verified follow checks, or multi-venue tenancy.
