import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import { setup, unlock } from "../support/backend";
import { expectData } from "../support/results";

const recordingId = "a906e51d-841b-40d1-9242-61192f321d99";
const coverId = "48140466-cff6-3222-bd55-63c27e43190d";
const albumId = "c31a5e2b-0bf8-32e0-8aeb-ef4ba9973932";
const trackId = `musicbrainz:${recordingId}`;
const artwork = `https://coverartarchive.org/release-group/${coverId}/front-250`;
const searchApi = api.music.search.actions.search;

beforeEach(() => {
  vi.stubEnv("CATALOG_PROVIDER", "musicbrainz");
  vi.stubEnv("MUSICBRAINZ_SOURCE", "hosted");
  vi.stubEnv("CATALOG_LICENSE_CONFIRMED", "true");
  vi.stubEnv("CATALOG_MARKET", "AR");
  vi.stubEnv("CATALOG_REQUESTS_PER_MINUTE", "1");
  vi.stubEnv("MUSICBRAINZ_BURST_CAPACITY", "1");
  vi.stubEnv("MUSICBRAINZ_API_ORIGIN", "https://musicbrainz.org");
  vi.stubEnv("MUSICBRAINZ_CONTACT", "catalog@example.com");
  vi.stubEnv("MUSICBRAINZ_COVERS_ENABLED", "true");
  vi.stubEnv("MUSICBRAINZ_BEARER_TOKEN", "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("uses the snapshot service only with its dedicated token and preserves request metadata", async () => {
  const { t, eventId } = await setup();
  vi.stubEnv("MUSICBRAINZ_SOURCE", "snapshot");
  vi.stubEnv("MUSICBRAINZ_API_ORIGIN", "https://catalog.welist.com.ar");
  vi.stubEnv("MUSICBRAINZ_CONTACT", "");
  vi.stubEnv("MUSICBRAINZ_SNAPSHOT_TOKEN", "");
  vi.stubEnv("MUSICBRAINZ_BEARER_TOKEN", "hosted-only");
  const fetcher = vi.fn(async (_url: URL, _options: RequestInit) =>
    Response.json({
      recordings: [
        {
          recordingMbid: recordingId,
          title: "Mi canción",
          artist: "La Banda",
          releaseMbid: coverId,
        },
        {
          supplementId: albumId,
          title: "Mi canción (remix)",
          artist: "La Banda",
          releaseMbid: coverId,
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const args = { token: "guest", eventId, term: "mi canción" };
  expect(expectData(await t.action(searchApi, args))).toMatchObject({
    warning: { code: "SEARCH_NOT_CONFIGURED" },
  });
  expect(fetcher).not.toHaveBeenCalled();
  const secret = "1".repeat(64);
  vi.stubEnv("MUSICBRAINZ_SNAPSHOT_TOKEN", secret);
  const result = expectData(await t.action(searchApi, args));
  expect(result).toMatchObject({
    source: "musicbrainz",
    tracks: [
      {
        trackId,
        artwork: `https://coverartarchive.org/release/${coverId}/front-250`,
      },
      {
        trackId: `welist:${albumId}`,
        provider: "musicbrainz",
        title: "Mi canción (remix)",
      },
    ],
  });
  expect(result.tracks[1]).not.toHaveProperty("artwork");
  expect(result.tracks[1]).not.toHaveProperty("url");
  const [[url, options]] = fetcher.mock.calls;
  expect(url.href).toBe("https://catalog.welist.com.ar/v1/search");
  expect(options).toMatchObject({ method: "POST", redirect: "error" });
  expect(new Headers(options.headers).get("Authorization")).toBe(
    `Bearer ${secret}`,
  );
  expect(JSON.parse(String(options.body))).toEqual({ query: args.term });
  await unlock(t, eventId);
  expect(
    (
      await t.mutation(api.requests.mutations.requestOrVote, {
        token: "guest",
        eventId,
        trackId,
      })
    ).ok,
  ).toBe(true);
  expect(
    await t.query(api.requests.queries.leaderboard, { eventId, limit: 50 }),
  ).toMatchObject([{ trackId, votes: 1 }]);
  const supplementTrackId = `welist:${albumId}`;
  expect(
    (
      await t.mutation(api.requests.mutations.requestOrVote, {
        token: "guest",
        eventId,
        trackId: supplementTrackId,
      })
    ).ok,
  ).toBe(true);
  expect(
    await t.query(api.requests.queries.leaderboard, { eventId, limit: 50 }),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ trackId: supplementTrackId, votes: 1 }),
    ]),
  );
});

it("searches title and credited artist, coalesces misses, and keeps the same request when covers are disabled", async () => {
  const { t, eventId } = await setup();
  const recording = {
    id: recordingId,
    title: "Mi Canción",
    "artist-credit": [
      { name: "La Banda", joinphrase: " feat. " },
      { name: "Invitada" },
    ],
    releases: [
      {
        status: "Official",
        "release-group": { id: albumId, "primary-type": "Album" },
      },
      {
        status: "Official",
        "release-group": { id: coverId, "primary-type": "Single" },
      },
    ],
  };
  const fetcher = vi.fn(async (_url: URL, _options: RequestInit) => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return Response.json({
      recordings: [
        { ...recording, id: albumId, title: "Mi canción en vivo" },
        recording,
        recording,
      ],
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const term = 'mi canción la banda + * "';
  const results = await Promise.all(
    ["guest", "other"].map(async (token) =>
      expectData(await t.action(searchApi, { token, eventId, term })),
    ),
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [[url, options]] = fetcher.mock.calls;
  expect(url.pathname).toBe("/ws/2/recording");
  expect(url.searchParams.get("query")).toContain(
    '(recording:"canción"^2 OR artist:"canción")',
  );
  expect(url.searchParams.get("query")).not.toMatch(/country:|\*|\+/);
  expect(new Headers(options.headers).get("User-Agent")).toBe(
    "WeList/1.0 (catalog@example.com)",
  );
  for (const result of results) {
    expect(result.tracks).toHaveLength(2);
    expect(result.tracks[0]).toMatchObject({
      trackId,
      provider: "musicbrainz",
      artist: "La Banda feat. Invitada",
      artwork,
      url: `https://musicbrainz.org/recording/${recordingId}`,
    });
  }
  expect(
    expectData(
      await t.action(searchApi, {
        token: "other",
        eventId,
        term: "other query",
      }),
    ),
  ).toMatchObject({ warning: { code: "RATE_LIMITED" } });
  expect(fetcher).toHaveBeenCalledTimes(1);

  await unlock(t, eventId);
  expect(
    (
      await t.mutation(api.requests.mutations.requestOrVote, {
        token: "guest",
        eventId,
        trackId,
      })
    ).ok,
  ).toBe(true);
  vi.stubEnv("MUSICBRAINZ_COVERS_ENABLED", "false");
  const cached = expectData(
    await t.action(searchApi, { token: "other", eventId, term }),
  );
  expect(cached.source).toBe("cache");
  expect(
    cached.tracks.find((track) => track.trackId === trackId)?.artwork,
  ).toBeUndefined();
  vi.stubEnv("CATALOG_PROVIDER", "disabled");
  const rows = await t.query(api.requests.queries.leaderboard, {
    eventId,
    limit: 50,
  });
  expect(rows[0]).toMatchObject({ trackId, votes: 1 });
  expect(rows[0].artwork).toBeUndefined();
  await unlock(t, eventId, "other");
  expect(
    (
      await t.mutation(api.requests.mutations.requestOrVote, {
        token: "other",
        eventId,
        trackId,
      })
    ).ok,
  ).toBe(true);
});

it("keeps local songs available during upstream throttling and honors Retry-After", async () => {
  const { t, admin, eventId } = await setup();
  await unlock(t, eventId);
  await t.mutation(api.requests.mutations.requestOrVote, {
    token: "guest",
    eventId,
    trackId: "song0",
  });
  const fetcher = vi.fn(
    async () =>
      new Response(null, { status: 503, headers: { "Retry-After": "20" } }),
  );
  vi.stubGlobal("fetch", fetcher);
  const args = { eventId, term: "song", force: true };
  for (const token of ["guest", "other"]) {
    const result = expectData(await t.action(searchApi, { ...args, token }));
    expect(result.warning?.code).toBe("SEARCH_UNAVAILABLE");
    expect(result.tracks[0]).toMatchObject({ trackId: "song0", votes: 1 });
  }
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(await admin.query(api.music.spotify.queries.providerStatus, {})).toBe(
    "unavailable",
  );
});
