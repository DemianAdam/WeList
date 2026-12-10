// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  matchMusicBrainzRecording,
  qualificationFixture,
} from "../scripts/catalog-matching.mjs";
import {
  assertStaging,
  bounded,
  evaluate,
  isReleaseWorkload,
  measure,
  observeCheckpoints,
  paceBatches,
  requireOk,
  summarize,
} from "../scripts/load-core.mjs";

it("prefers the full credit and leaves same-credit versions for review", () => {
  const fixture = { title: "Aprenderás A Llorar", artist: "Los Palmeras" };
  const track = { ...fixture, trackId: "musicbrainz:original" };
  const duet = { ...track, artist: "Los Palmeras & Los Nocheros" };
  const alternate = { ...track, trackId: "musicbrainz:alternate" };
  expect(matchMusicBrainzRecording([duet, track], fixture)).toEqual(track);
  expect(
    matchMusicBrainzRecording([track, alternate], fixture),
  ).toBeUndefined();
  expect(
    matchMusicBrainzRecording([track, alternate], {
      ...fixture,
      reviewedRecordingTrackId: alternate.trackId,
    }),
  ).toEqual(alternate);
});

const valid = () => ({
  records: [{ kind: "session", ok: true, ms: 100 }],
  sessionSuccesses: 1,
  expectedSessions: 1,
  finalVotes: 3,
  expectedVotes: 3,
  arrivals: [100],
  expectedObservations: 1,
});

it("requires a disposition for each chart rank and never infers an unresolved match", () => {
  const trackId = "welist:2c7fdebf-8e33-4a20-aace-e6dc44ab03a4";
  const reviewed = {
    rank: 1,
    query: "Canción La Banda",
    title: "Canción",
    artist: "La Banda",
    reviewedRecordingTrackId: trackId,
    evidence: "https://example.com/release",
  };
  const pending = {
    ...reviewed,
    reviewedRecordingTrackId: null,
    reason: "The recording version remains unresolved.",
  };
  const chart = {
    chartDate: "2026-12-08",
    source: "https://example.com/chart",
    tracks: [
      reviewed,
      ...Array.from({ length: 199 }, (_, index) => ({
        ...pending,
        rank: index + 2,
      })),
    ],
  };
  expect(qualificationFixture(chart, "top200")).toMatchObject({
    count: 200,
    required: 180,
  });
  expect(matchMusicBrainzRecording([{ trackId }], reviewed)).toEqual({
    trackId,
  });
  expect(matchMusicBrainzRecording([{ trackId }], pending)).toBeUndefined();
  chart.tracks[1].reason = "";
  expect(() => qualificationFixture(chart, "top200")).toThrow("200");
});
describe("load runner acceptance", () => {
  it("requires 700 guests in each scenario for a mixed catalog release workload", () => {
    const workload = {
      repeats: 3,
      holdMs: 300000,
      scenarios: ["paced", "burst", "connected"],
      sizes: { paced: 700, burst: 700, connected: 700 },
      thresholds: { latencyMs: 2000, deliveryMs: 2000 },
      mixedCatalog: true,
    };
    expect(isReleaseWorkload(workload)).toBe(true);
    for (const scenario of workload.scenarios) {
      expect(
        isReleaseWorkload({
          ...workload,
          sizes: { ...workload.sizes, [scenario]: 699 },
        }),
      ).toBe(false);
    }
  });
  it("uses the shared redacting recorder for registration diagnostics", async () => {
    const records = [];
    const operationId = "12345678-1234-4234-8234-123456789abc";
    await measure(
      records,
      "session",
      () => ({ ok: true, data: { reused: true } }),
      100,
      {
        operationId,
        attempt: 2,
        bootstrapToken: "secret",
        password: "private",
      },
    );
    expect(records).toMatchObject([
      { operationId, attempt: 2, outcome: "REUSED", ok: true },
    ]);
    expect(JSON.stringify(records)).not.toMatch(
      /secret|private|bootstrapToken|password/,
    );
  });
  it("never hides raw failures behind recovery injection metadata", () => {
    const failed = {
      ...valid(),
      scenario: "burst",
      records: [{ kind: "session", ok: false, ms: 1, expectedInjection: true }],
    };
    expect(evaluate(failed)).toContain("Unexpected operation failures");
    expect(evaluate({ ...failed, scenario: "recovery" })).not.toContain(
      "Unexpected operation failures",
    );
  });
  it("launches at the requested rate without waiting for slow operations", async () => {
    let time = 0;
    const launches = [];
    await paceBatches(
      3,
      1000,
      (index, offset) => {
        launches.push([index, offset]);
        return new Promise(() => {});
      },
      {
        now: () => time,
        wait: async (ms) => {
          time += ms;
        },
      },
    );
    expect(launches).toEqual([
      [0, 0],
      [1, 1000],
      [2, 2000],
    ]);
  });
  it("refuses disabled staging and non-test events", () => {
    expect(() =>
      assertStaging(false, {
        name: "Synthetic staging load test",
        status: "live",
      }),
    ).toThrow("disabled");
    expect(() =>
      assertStaging(true, { name: "Real party", status: "live" }),
    ).toThrow("synthetic");
    expect(() =>
      assertStaging(true, {
        name: "Synthetic staging load test",
        status: "ended",
      }),
    ).toThrow();
  });
  it("bounds stalled operations and records timeouts", async () => {
    const records = [];
    await expect(
      measure(records, "session", () => new Promise(() => {}), 10),
    ).rejects.toThrow("timeout");
    expect(records).toMatchObject([{ ok: false, error: "TIMEOUT" }]);
    await expect(bounded(() => Promise.resolve(7), 50)).resolves.toBe(7);
  });
  it("counts rejected mutation responses as failures, even after successful retries", async () => {
    const result = valid();
    await expect(
      measure(result.records, "vote", () =>
        requireOk({ ok: false, error: { code: "EXHAUSTED" } }),
      ),
    ).rejects.toThrow();
    await measure(result.records, "vote", () =>
      requireOk({ ok: true, data: null }),
    );
    expect(evaluate(result)).toContain("Unexpected operation failures");
  });
  it("fails incorrect vote totals and missing observations", () => {
    expect(evaluate({ ...valid(), finalVotes: 2 })).toContain(
      "Incorrect final vote total",
    );
    expect(evaluate({ ...valid(), arrivals: [] })).toContain(
      "Missing subscription observations",
    );
  });
  it("fails latency violations and subscription errors", () => {
    expect(
      evaluate({ ...valid(), arrivals: [31000], subscriptionErrors: 1 }),
    ).toHaveLength(3);
    expect(
      evaluate({
        ...valid(),
        records: [{ kind: "session", ok: true, ms: 2001 }],
      }),
    ).toContain("session p95 exceeds 2000ms");
    expect(evaluate(valid())).toEqual([]);
  });
  it("requires all planned snapshot searches within the p95 target", () => {
    const result = { ...valid(), expectedCatalogSearches: 2 };
    expect(evaluate(result)).toContain("Missing successful snapshot searches");
    result.records.push(
      { kind: "musicbrainz-search", ok: true, ms: 1500 },
      { kind: "musicbrainz-search", ok: true, ms: 2100 },
    );
    expect(evaluate(result)).toEqual(["Catalog search p95 exceeds 2000ms"]);
    result.records.at(-1).ms = 2000;
    expect(evaluate(result)).toEqual([]);
  });
  it("counts coalesced updates once per client and checkpoint", () => {
    const seen = new Set(),
      arrivals = [];
    const checkpoints = [
      { total: 20, started: 10 },
      { total: 40, started: 20 },
    ];
    observeCheckpoints(checkpoints, seen, 40, 100, arrivals);
    observeCheckpoints(checkpoints, seen, 40, 200, arrivals);
    expect(arrivals).toEqual([90, 80]);
    expect(summarize([]).p95Ms).toBeNull();
    expect(summarize([3, 1, 2]).p95Ms).toBe(3);
  });
});
