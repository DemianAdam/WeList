import { readFile, writeFile, mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { paceBatches, summarize } from "./load-core.mjs";
import { comparable, matchMusicBrainzRecording } from "./catalog-matching.mjs";
import {
  snapshotQueries,
  snapshotSearchesPerSecond,
} from "./snapshot-workload.mjs";

const { values } = parseArgs({
  options: {
    database: { type: "string" },
    fixture: {
      type: "string",
      default: "docs/fixtures/spotify-argentina-top-30-2026-11-23.json",
    },
    origin: { type: "string", default: "http://127.0.0.1:8787" },
    output: { type: "string", default: ".catalog.local" },
    "quality-only": { type: "boolean" },
  },
});
const token = process.env.Catalog__Token;
if (
  !values.database ||
  !/^[a-f0-9]{64}$/i.test(token ?? "") ||
  !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(values.origin)
)
  throw Error("Supply --database, a loopback origin and Catalog__Token.");

const fixtures = JSON.parse(await readFile(values.fixture, "utf8"));
if (!Array.isArray(fixtures) || fixtures.length !== 30)
  throw Error("Expected the 30-song Argentina fixture.");
const headers = {
  Authorization: `Bearer ${token}`,
  "Content-Type": "application/json",
};
const ready = await fetch(`${values.origin}/health/ready`, {
  headers,
  signal: AbortSignal.timeout(2000),
});
if (!ready.ok)
  throw Error(`Catalog readiness failed with HTTP ${ready.status}.`);
const report = {
  snapshot: await ready.json(),
  quality: [],
  variants: [],
  load: null,
  passed: false,
};

async function search(query) {
  const started = performance.now();
  const response = await fetch(`${values.origin}/v1/search`, {
    method: "POST",
    headers,
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw Error(`HTTP_${response.status}`);
  const { recordings } = await response.json();
  return { recordings, ms: performance.now() - started };
}

for (const fixture of fixtures) {
  let result;
  try {
    result = await search(fixture.query);
  } catch (error) {
    report.quality.push({
      query: fixture.query,
      match: null,
      candidates: [],
      error: failureReason(error),
    });
    continue;
  }
  const { recordings, ms } = result;
  const candidates = recordings.slice(0, 5);
  const match = matchMusicBrainzRecording(
    candidates.map((recording) => ({
      ...recording,
      trackId: `musicbrainz:${recording.recordingMbid}`,
    })),
    fixture,
  );
  report.quality.push({
    query: fixture.query,
    match: match?.recordingMbid ?? null,
    candidates,
    ms,
  });
}
report.matches = report.quality.filter(({ match }) => match).length;
for (const query of [
  "De Música Ligera",
  "Soda Stereo",
  "musica soda",
  "soda musica liger",
  "musica ligera! soda",
]) {
  let recordings;
  try {
    ({ recordings } = await search(query));
  } catch (error) {
    report.variants.push({ query, found: false, error: failureReason(error) });
    continue;
  }
  report.variants.push({
    query,
    found: recordings.some(
      (track) =>
        comparable(track.artist).includes("soda stereo") &&
        (query === "Soda Stereo" ||
          comparable(track.title) === "de musica ligera"),
    ),
  });
}
await mkdir(values.output, { recursive: true });
const save = () =>
  writeFile(
    `${values.output}/qualification.json`,
    JSON.stringify(report, null, 2),
  );
await save();

if (!values["quality-only"]) {
  const queries = snapshotQueries(values.database, report.snapshot);
  await writeFile(`${values.output}/workload.json`, JSON.stringify(queries));
  const latencies = [];
  const failures = {};
  const failureSamples = [];
  const pending = [];
  const started = performance.now();
  await paceBatches(
    queries.length,
    1000 / snapshotSearchesPerSecond,
    (index) => {
      pending.push(
        search(queries[index])
          .then(({ ms }) => latencies.push(ms))
          .catch((error) => {
            const reason = failureReason(error);
            failures[reason] = (failures[reason] ?? 0) + 1;
            if (failureSamples.length < 20)
              failureSamples.push({ query: queries[index], reason });
          }),
      );
    },
  );
  await Promise.all(pending);
  report.load = {
    requests: queries.length,
    elapsedMs: performance.now() - started,
    failures,
    failureSamples,
    ...summarize(latencies),
  };
}
report.passed =
  report.matches >= 27 &&
  report.variants.every(({ found }) => found) &&
  (values["quality-only"] ||
    (report.load.count === report.load.requests && report.load.p95Ms <= 2000));
await save();
console.log(
  JSON.stringify({
    matches: report.matches,
    variants: report.variants,
    load: report.load,
    passed: report.passed,
  }),
);
if (!report.passed) process.exitCode = 1;

function failureReason(error) {
  return /^HTTP_\d{3}$/.test(error.message) ? error.message : error.name;
}
