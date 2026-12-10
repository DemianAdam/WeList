import { api, internal } from "../convex/_generated/api.js";
import { ConvexClient, ConvexHttpClient } from "convex/browser";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import {
  assertStaging,
  bounded,
  evaluate,
  isReleaseWorkload,
  measure,
  observeCheckpoints,
  paceBatches,
  requireOk,
  sleep,
  summarize,
} from "./load-core.mjs";
import {
  validateSnapshotQueries,
  snapshotSearchesPerSecond,
} from "./snapshot-workload.mjs";

const { values } = parseArgs({
  options: {
    "i-understand-staging": { type: "boolean" },
    scenario: { type: "string", default: "all" },
    repeats: { type: "string", default: "3" },
    "hold-seconds": { type: "string", default: "300" },
    "latency-ms": { type: "string", default: "2000" },
    "delivery-ms": { type: "string", default: "2000" },
    "paced-guests": { type: "string", default: "500" },
    "burst-guests": { type: "string", default: "500" },
    "connected-guests": { type: "string", default: "100" },
    "musicbrainz-requests-per-minute": { type: "string" },
    "snapshot-workload": { type: "string" },
    output: { type: "string", default: "test-results/session-load" },
  },
});
const url = process.env.WELIST_STAGING_URL;
const key = process.env.WELIST_STAGING_DEPLOY_KEY;
const numeric = (name) => {
  const n = Number(values[name]);
  if (!Number.isSafeInteger(n) || n <= 0) throw Error(`Invalid --${name}`);
  return n;
};
const repeats = numeric("repeats"),
  holdMs = numeric("hold-seconds") * 1000;
const sizes = {
  paced: numeric("paced-guests"),
  burst: numeric("burst-guests"),
  connected: numeric("connected-guests"),
  recovery: 20,
  legacy: 5,
};
const thresholds = {
  latencyMs: numeric("latency-ms"),
  deliveryMs: numeric("delivery-ms"),
};
const musicbrainzRpm =
  values["musicbrainz-requests-per-minute"] === undefined
    ? null
    : numeric("musicbrainz-requests-per-minute");
if (values["snapshot-workload"] && musicbrainzRpm !== null)
  throw Error(
    "Choose either the snapshot workload or the hosted MusicBrainz workload.",
  );
const snapshotWorkload = values["snapshot-workload"]
  ? validateSnapshotQueries(
      JSON.parse(await readFile(values["snapshot-workload"], "utf8")),
    )
  : [];
const musicbrainzQueries =
  musicbrainzRpm === null
    ? []
    : JSON.parse(
        await readFile(
          new URL(
            "../docs/fixtures/spotify-argentina-top-30-2026-11-23.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ).map(({ query }) => query);
const scenarios =
  values.scenario === "all"
    ? ["burst", "paced", "connected"]
    : values.scenario.split(",");
if (
  scenarios.some(
    (s) => !["paced", "burst", "connected", "recovery", "legacy"].includes(s),
  )
)
  throw Error("Unknown scenario");
let revision = "unknown";
try {
  revision = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
} catch {
  /* report unknown */
}
const report = {
  startedAt: new Date().toISOString(),
  revision,
  url: url ?? null,
  thresholds,
  settings: {
    repeats,
    holdMs,
    scenarios,
    sizes,
    musicbrainzRpm,
    snapshotSearches: snapshotWorkload.length,
  },
  releaseWorkload: isReleaseWorkload({
    repeats,
    holdMs,
    scenarios,
    sizes,
    thresholds,
    mixedCatalog: musicbrainzRpm !== null || snapshotWorkload.length > 0,
  }),
  runs: [],
  cleanup: "not attempted",
};
await mkdir(values.output, { recursive: true });
const reportPath = `${values.output}/${report.startedAt.replaceAll(/[:.]/g, "-")}.json`;
const save = () => writeFile(reportPath, JSON.stringify(report, null, 2));
let http,
  admin,
  verified = false;
const query = (name, args = {}) => bounded(() => http.query(name, args));
const activeClients = new Set();

async function run(scenario, repeat) {
  const result = {
    scenario,
    repeat,
    records: [],
    sessionSuccesses: 0,
    expectedSessions: sizes[scenario],
    arrivals: [],
  };
  report.runs.push(result);
  const started = performance.now(),
    tokens = [],
    clients = [],
    unsubscribes = [];
  const checkpointDeliveries = [];
  try {
    assertStaging(
      await query(api.operations.staging.enabled),
      await query(api.events.queries.currentEvent),
    );
    if (
      snapshotWorkload.length &&
      !(await query(api.operations.staging.snapshotCatalogEnabled))
    )
      throw Error(
        "Snapshot load requires an enabled self-hosted staging catalog.",
      );
    const seeded = await bounded(() =>
      admin.mutation(internal.operations.staging.seed, {}),
    );
    const event = await query(api.events.queries.currentEvent);
    assertStaging(await query(api.operations.staging.enabled), event);
    if (event._id !== seeded.eventId) throw Error("Event changed during setup");
    result.eventId = event._id;
    const issue = async (ordinal) => {
      const args = {
        bootstrapToken: randomBytes(32).toString("hex"),
        operationId: randomUUID(),
      };
      let token;
      if (scenario === "legacy") {
        token = await measure(
          result.records,
          "session",
          async () => {
            const value = await http.mutation(
              api.sessions.mutations.issueSession,
              {},
              { skipQueue: true },
            );
            if (!value.ok)
              throw Object.assign(Error("Session rejected"), {
                data: value.error,
              });
            return value.data.token;
          },
          30000,
          { operationId: args.operationId, attempt: 1 },
        );
        const reused = await http.mutation(
          api.sessions.mutations.registerSession,
          { ...args, bootstrapToken: token },
          { skipQueue: true },
        );
        if (!reused.ok || !reused.data.reused)
          throw Error("Legacy identity incompatible");
      } else {
        const attempts = scenario === "recovery" ? 2 : 1;
        for (let attempt = 1; attempt <= attempts; attempt++) {
          try {
            await measure(
              result.records,
              "session",
              async () => {
                if (scenario === "recovery" && attempt === 1 && ordinal >= 10)
                  throw Object.assign(new TypeError("fetch failed"), {
                    expectedInjection: true,
                  });
                const value = await http.mutation(
                  api.sessions.mutations.registerSession,
                  args,
                  { skipQueue: true },
                );
                if (!value.ok)
                  throw Object.assign(Error("Registration rejected"), {
                    data: value.error,
                  });
                if (scenario === "recovery" && attempt === 1)
                  throw Object.assign(new TypeError("fetch failed"), {
                    expectedInjection: true,
                  });
                if (
                  scenario === "recovery" &&
                  value.data.reused !== ordinal < 10
                )
                  throw Error("Unexpected recovery identity");
                return value;
              },
              30000,
              { operationId: args.operationId, attempt },
            );
            token = args.bootstrapToken;
            break;
          } catch (error) {
            if (
              scenario !== "recovery" ||
              error.expectedInjection !== true ||
              attempt !== 1
            )
              throw error;
          }
        }
        if (!token) throw Error("Registration missing");
      }
      tokens.push(token);
      result.sessionSuccesses++;
    };
    const issuanceStart = performance.now(),
      issuance = [];
    for (let i = 0; i < result.expectedSessions; i++) {
      if (scenario === "paced")
        await sleep(
          Math.max(
            0,
            issuanceStart + (i * 60000) / sizes.paced - performance.now(),
          ),
        );
      issuance.push(issue(i).catch(() => {}));
    }
    await Promise.all(issuance);
    result.uniqueSessions = new Set(tokens).size;
    result.issuanceElapsedMs = performance.now() - issuanceStart;
    if (result.uniqueSessions !== result.sessionSuccesses)
      throw Error("Duplicate session tokens");
    if (scenario === "recovery") {
      result.initialInjectedFailures = result.records.filter(
        (r) => r.expectedInjection,
      ).length;
      const audit = await bounded(() =>
        admin.query(internal.operations.staging.auditSessions, {
          hashes: tokens.map((t) =>
            createHash("sha256").update(t).digest("hex"),
          ),
        }),
      );
      result.recoveryAudit = audit;
      if (
        result.initialInjectedFailures !== 20 ||
        audit.sessions !== 20 ||
        audit.distinctSessions !== 20
      )
        throw Error("Recovery audit failed");
    }
    if (scenario === "legacy" || scenario === "recovery") return;
    if (snapshotWorkload.length)
      result.expectedCatalogSearches = snapshotWorkload.length;
    if (tokens.length !== result.expectedSessions)
      throw Error("Mixed workload requires all sessions");
    const clientCount = Math.min(tokens.length, sizes.connected);
    const waves = Math.ceil((clientCount * 3) / 20);
    result.expectedVotes = clientCount * 3;
    result.expectedObservations = waves * clientCount;
    const checkpoints = [],
      observed = Array.from({ length: clientCount }, () => new Set()),
      ready = [];
    for (let i = 0; i < clientCount; i++) {
      const client = new ConvexClient(url, {
        unsavedChangesWarning: false,
        logger: false,
      });
      clients.push(client);
      activeClients.add(client);
      for (const [name, args, update] of [
        [
          api.events.queries.currentEvent,
          {},
          (e) => {
            if (e?._id !== event._id || e.status !== "live")
              result.subscriptionErrors = (result.subscriptionErrors ?? 0) + 1;
          },
        ],
        [
          api.participation.queries.participation,
          { token: tokens[i], eventId: event._id },
          () => {},
        ],
        [
          api.requests.queries.leaderboardPage,
          {
            eventId: event._id,
            paginationOpts: { cursor: null, numItems: 50 },
          },
          ({ page }) =>
            observeCheckpoints(
              checkpoints,
              observed[i],
              page.reduce((sum, r) => sum + r.votes, 0),
              performance.now(),
              checkpointDeliveries,
            ),
        ],
      ]) {
        ready.push(
          measure(
            result.records,
            "subscribe",
            () =>
              new Promise((resolve, reject) => {
                unsubscribes.push(
                  client.onUpdate(
                    name,
                    args,
                    (value) => {
                      update(value);
                      resolve();
                    },
                    () => {
                      result.subscriptionErrors =
                        (result.subscriptionErrors ?? 0) + 1;
                      reject(Error("Subscription failed"));
                    },
                  ),
                );
              }),
          ),
        );
      }
    }
    await Promise.all(ready);
    const holdStart = performance.now();
    await Promise.all(
      clients.map(async (client, i) => {
        const args = { token: tokens[i], eventId: event._id };
        for (const extra of [{ profile: 0, confirm: false }, { confirm: true }])
          await measure(result.records, "gate", async () =>
            requireOk(
              await client.mutation(api.participation.mutations.updateGate, {
                ...args,
                ...extra,
              }),
            ),
          );
      }),
    );
    const votes = [],
      searches = [];
    const providerSearch = async (index, term) => {
      try {
        await measure(result.records, "musicbrainz-search", async () => {
          const data = requireOk(
            await clients[index % clientCount].action(
              api.music.search.actions.search,
              {
                token: tokens[index % clientCount],
                eventId: event._id,
                term,
                force: true,
              },
            ),
          ).data;
          if (data.source !== "musicbrainz" || data.warning)
            throw Object.assign(
              Error("Expected an uncached MusicBrainz response"),
              {
                data: {
                  code: data.warning?.code ?? "UNEXPECTED_SEARCH_SOURCE",
                },
              },
            );
        });
      } catch {
        // The measurement records the failure and the run still checks votes.
      }
    };
    const upstreamSearches = async () => {
      if (snapshotWorkload.length) {
        const pending = [];
        await paceBatches(
          snapshotWorkload.length,
          1000 / snapshotSearchesPerSecond,
          (index) =>
            pending.push(providerSearch(index, snapshotWorkload[index])),
        );
        await Promise.all(pending);
        return;
      }
      for (const [index, term] of musicbrainzQueries.entries()) {
        const started = performance.now();
        await providerSearch(index, term);
        if (index < musicbrainzQueries.length - 1)
          await sleep(
            Math.max(0, 60000 / musicbrainzRpm - (performance.now() - started)),
          );
      }
    };
    const searchWave = () =>
      Promise.allSettled(
        clients.map((client, i) =>
          measure(result.records, "cached-search", async () => {
            const response = await client.mutation(
              api.music.search.mutations.localSearch,
              {
                token: tokens[i],
                eventId: event._id,
                term: "synthetic",
              },
            );
            if (
              !response.ok ||
              response.data.warning ||
              !response.data.tracks.length
            )
              throw Object.assign(Error("Cached search failed"), {
                data: response.ok
                  ? {
                      code: response.data.warning?.code ?? "EMPTY_LOCAL_SEARCH",
                    }
                  : response.error,
              });
          }),
        ),
      );
    result.voteBatchOffsetsMs = [];
    const providerSearches = upstreamSearches();
    await paceBatches(waves, 1000, (batch, offsetMs) => {
      const batchStart = performance.now();
      const size = Math.min(20, result.expectedVotes - batch * 20);
      result.voteBatchOffsetsMs.push(offsetMs);
      checkpoints.push({ total: batch * 20 + size, started: batchStart });
      if (batch % 15 === 0) searches.push(searchWave());
      votes.push(
        Promise.allSettled(
          Array.from({ length: size }, (_, j) => {
            const ordinal = batch * 20 + j,
              i = ordinal % clientCount;
            return measure(result.records, "vote", async () =>
              requireOk(
                await clients[i].mutation(
                  api.requests.mutations.requestOrVote,
                  {
                    token: tokens[i],
                    eventId: event._id,
                    trackId: `staging-song-${(i + Math.floor(ordinal / clientCount)) % 10}`,
                  },
                ),
              ),
            );
          }),
        ),
      );
    });
    await Promise.all([...votes, ...searches, providerSearches]);
    const deadline = performance.now() + 30000;
    while (
      performance.now() < deadline &&
      checkpointDeliveries.length < result.expectedObservations
    )
      await sleep(100);
    let nextProgress = holdStart;
    while (scenario === "connected" && performance.now() < holdStart + holdMs) {
      const tick = performance.now();
      await searchWave();
      await sleep(
        Math.max(
          0,
          Math.min(
            15000 - (performance.now() - tick),
            holdStart + holdMs - performance.now(),
          ),
        ),
      );
      if (performance.now() >= nextProgress) {
        console.log(
          JSON.stringify({
            scenario,
            repeat,
            phase: "connected hold",
            elapsedSeconds: Math.round((performance.now() - holdStart) / 1000),
            observations: checkpointDeliveries.length,
            failedOperations: result.records.filter((r) => !r.ok).length,
          }),
        );
        nextProgress = performance.now() + 60000;
      }
    }
    result.connectedElapsedMs = performance.now() - holdStart;
    result.finalVotes = (
      await query(api.requests.queries.leaderboardPage, {
        eventId: event._id,
        paginationOpts: { cursor: null, numItems: 50 },
      })
    ).page.reduce((sum, row) => sum + row.votes, 0);
    await Promise.all(
      tokens.slice(0, clientCount).map((token) =>
        measure(result.records, "verify-participation", async () => {
          const p = await query(api.participation.queries.participation, {
            token,
            eventId: event._id,
          });
          if (p.used !== 3 || new Set(p.votes).size !== 3)
            throw Error("Incorrect guest budget");
        }),
      ),
    );
  } catch {
    result.error =
      "Scenario setup or execution failed; inspect operation counts and staging logs";
  } finally {
    result.arrivals = checkpointDeliveries;
    unsubscribes.forEach((unsubscribe) => unsubscribe());
    await Promise.allSettled(
      clients.map((client) => bounded(() => client.close())),
    );
    clients.forEach((client) => activeClients.delete(client));
    result.elapsedMs = performance.now() - started;
    result.throughputPerSecond =
      result.records.filter((r) => r.ok).length / (result.elapsedMs / 1000);
    result.latency = Object.fromEntries(
      [...new Set(result.records.map((r) => r.kind))].map((kind) => [
        kind,
        summarize(
          result.records
            .filter((r) => r.kind === kind && r.ok)
            .map((r) => r.ms),
        ),
      ]),
    );
    result.failures = evaluate(result, thresholds);
    if (result.error) result.failures.push(result.error);
    result.passed = result.failures.length === 0;
    await save();
    console.log(
      JSON.stringify({
        scenario,
        repeat,
        passed: result.passed,
        failures: result.failures,
      }),
    );
  }
}

async function disableFlag() {
  try {
    const response = await fetch(`${url}/api/update_environment_variables`, {
      method: "POST",
      headers: {
        Authorization: `Convex ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        changes: [{ name: "WELIST_STAGING_LOAD_TEST", value: "false" }],
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok || (await query(api.operations.staging.enabled)))
      throw Error("Cleanup failed");
    return "staging flag disabled and verified";
  } catch {
    return "FAILED: manually disable WELIST_STAGING_LOAD_TEST on the isolated deployment";
  }
}

let interrupting = false;
async function interrupt() {
  if (interrupting) return;
  interrupting = true;
  report.error =
    "Run interrupted; incomplete scenarios are not passing results";
  await Promise.allSettled(
    [...activeClients].map((client) => bounded(() => client.close())),
  );
  if (verified) report.cleanup = await disableFlag();
  report.finishedAt = new Date().toISOString();
  await save();
  process.exit(130);
}
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

try {
  if (!url || !key || !values["i-understand-staging"])
    throw Error("Missing explicit staging configuration");
  if (!/^https:\/\/[a-z0-9-]+\.convex\.cloud$/.test(url))
    throw Error("Expected explicit staging cloud origin");
  http = new ConvexHttpClient(url, { logger: false });
  admin = new ConvexHttpClient(url, { logger: false });
  admin.setAdminAuth(key);
  assertStaging(
    await query(api.operations.staging.enabled),
    await query(api.events.queries.currentEvent),
  );
  verified = true;
  for (const scenario of scenarios)
    for (let repeat = 1; repeat <= repeats; repeat++) {
      if (report.runs.length) await sleep(61000);
      await run(scenario, repeat);
    }
} catch {
  report.error =
    "Staging preflight failed: require WELIST_STAGING_URL, WELIST_STAGING_DEPLOY_KEY, --i-understand-staging, enabled flag and live synthetic event";
} finally {
  if (verified) report.cleanup = await disableFlag();
  report.finishedAt = new Date().toISOString();
  await save();
  console.log(`Load report: ${reportPath}`);
  if (
    report.error ||
    report.runs.some((r) => !r.passed) ||
    report.cleanup.startsWith("FAILED")
  )
    process.exitCode = 1;
}
