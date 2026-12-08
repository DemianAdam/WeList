"use node";
import type {
  SearchResult,
  SearchLease,
  SearchTrack,
  SearchCode,
  SearchSource,
} from "../../contracts/music";
import type { TrackMetadata } from "../validators";
import { getAccessToken, searchTracks } from "../spotify/client.node";
import { catalogConfig } from "../catalog";
import { searchMassiveMusic } from "../massivemusic.node";
import { musicBrainzTimeoutMs, searchMusicBrainz } from "../musicbrainz.node";
import { normalizeTerm, uniqueTracks } from "./normalization";
import type { Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { ActionCtx } from "../../_generated/server";
import { success, failure } from "../../contracts/results";
import type { localActionArgs, searchArgs } from "./validators";
export async function localSearch(
  ctx: ActionCtx,
  { token, eventId, term }: Infer<typeof localActionArgs>,
): Promise<SearchResult> {
  const key = normalizeTerm(term);
  if (key.length < 2 || key.length > 100)
    return success({ tracks: [], source: "local" });
  const permit = await ctx.runMutation(
    internal.music.search.mutations.localSearchPermit,
    {
      token,
      eventId,
    },
  );
  if (permit.error) return failure(permit.error);
  const requested = await ctx.runQuery(
    internal.music.search.queries.localSearch,
    {
      eventId,
      term: key,
    },
  );
  const cached = await ctx.runQuery(
    internal.music.search.queries.cachedSongSearch,
    {
      eventId,
      term: key,
    },
  );
  console.log(cached.length ? "song_cache_hit" : "song_cache_miss");
  if (cached.some((track) => track.provider === "musicbrainz"))
    musicBrainzMetric("event_cache_hit");
  return success({
    tracks: uniqueTracks([...requested, ...cached]),
    source: "local",
  });
}

export async function search(
  ctx: ActionCtx,
  { token, eventId, term, force }: Infer<typeof searchArgs>,
): Promise<SearchResult> {
  const normalized = normalizeTerm(term);
  if (normalized.length < 2 || normalized.length > 100)
    return success({ tracks: [], source: "local" });
  const permit = await ctx.runMutation(
    internal.music.search.mutations.searchPermit,
    {
      token,
      eventId,
    },
  );
  if (permit.error) return failure(permit.error);
  const requested = await ctx.runQuery(
    internal.music.search.queries.localSearch,
    {
      eventId,
      term: normalized,
    },
  );
  const cached = await ctx.runQuery(
    internal.music.search.queries.cachedSongSearch,
    {
      eventId,
      term: normalized,
    },
  );
  console.log(cached.length ? "song_cache_hit" : "song_cache_miss");
  const local = uniqueTracks([
    ...requested,
    ...cached.filter((t) => !requested.some((r) => r.trackId === t.trackId)),
  ]);
  const config = catalogConfig();
  if (local.length >= 5 && !force) {
    console.log("song_cache_threshold_hit");
    if (config?.provider === "musicbrainz") musicBrainzMetric("local_hit");
    return success({ tracks: local, source: "local" });
  }
  if (!config) return degraded(local, "SEARCH_NOT_CONFIGURED");
  const catalog = config.provider;
  const cacheCatalog =
    config.provider === "musicbrainz" && config.source === "snapshot"
      ? "musicbrainz-snapshot"
      : catalog;
  const key = `${eventId}:${cacheCatalog}:${config.market}:${normalized}`;
  const merge = async (
    tracks: TrackMetadata[],
    source: SearchSource,
  ): Promise<SearchResult> => {
    const visible = await ctx.runQuery(
      internal.music.search.queries.visibleProviderTracks,
      { eventId, tracks },
    );
    return success({
      tracks: uniqueTracks([
        ...local,
        ...visible.filter((t) => !local.some((r) => r.trackId === t.trackId)),
      ]),
      source,
    });
  };
  const owner = crypto.randomUUID();
  let acquired: SearchLease;
  const deadline =
    Date.now() +
    (catalog === "musicbrainz" ? musicBrainzTimeoutMs + 250 : 28000);
  do {
    acquired = await ctx.runMutation(
      internal.music.search.mutations.searchLease,
      {
        key,
        owner,
        eventId,
        catalog,
      },
    );
    if (acquired.error) {
      if (catalog === "musicbrainz") musicBrainzMetric(acquired.error);
      return degraded(local, acquired.error);
    }
    if (acquired.tracks) {
      if (catalog === "musicbrainz") musicBrainzMetric("cache_hit");
      return await merge(acquired.tracks, "cache");
    }
    if (!acquired.waiting) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  if (acquired.waiting) {
    if (catalog === "musicbrainz") musicBrainzMetric("lease_timeout");
    return degraded(local, "SEARCH_UNAVAILABLE");
  }
  const started = Date.now();
  try {
    let token = acquired.provider?.token;
    let expiresAt = acquired.provider?.expiresAt ?? 0;
    if (
      config.provider === "spotify" &&
      (!token || expiresAt < Date.now() + 60000)
    ) {
      const credentials = await getAccessToken(
        process.env.SPOTIFY_CLIENT_ID!,
        process.env.SPOTIFY_CLIENT_SECRET!,
      );
      ({ token, expiresAt } = credentials);
      await ctx.runMutation(internal.music.spotify.mutations.saveProvider, {
        ...credentials,
        catalog,
        blockedUntil: 0,
      });
    }
    const response =
      config.provider === "spotify"
        ? await searchTracks(token!, normalized, config.market)
        : config.provider === "musicbrainz"
          ? await searchMusicBrainz(normalized, config)
          : await searchMassiveMusic(
              normalized,
              config.market,
              config.usageTypes,
              process.env.MASSIVEMUSIC_API_KEY!,
            );
    if (catalog === "musicbrainz")
      musicBrainzMetric(response.kind, Date.now() - started);
    if (response.kind === "quota") {
      await ctx.runMutation(internal.music.spotify.mutations.setQuota, {
        owner,
        catalog,
        exhausted: true,
      });
      return degraded(local, "QUOTA_EXCEEDED");
    }
    if (response.kind === "cooldown") {
      await ctx.runMutation(internal.music.spotify.mutations.saveProvider, {
        catalog,
        token,
        expiresAt,
        blockedUntil: Date.now() + response.retryAfterMs,
      });
      return degraded(local, "SEARCH_UNAVAILABLE");
    }
    const tracks = response.tracks;
    const saved = await ctx.runMutation(
      internal.music.search.mutations.cacheSearch,
      {
        key,
        owner,
        eventId,
        tracks,
      },
    );
    if (!saved) return degraded(local, "SEARCH_UNAVAILABLE");
    await ctx.runMutation(internal.music.spotify.mutations.setQuota, {
      owner,
      catalog,
      exhausted: false,
      unavailable: false,
    });
    return await merge(tracks, catalog);
  } catch {
    console.warn("catalog_search_failure", catalog);
    if (catalog === "musicbrainz") {
      musicBrainzMetric("error", Date.now() - started);
      await ctx.runMutation(internal.music.spotify.mutations.saveProvider, {
        catalog,
        expiresAt: 0,
        blockedUntil: Date.now() + 5000,
      });
      return degraded(local, "SEARCH_UNAVAILABLE");
    }
    await ctx.runMutation(internal.music.spotify.mutations.setQuota, {
      owner,
      catalog,
      exhausted: false,
      unavailable: true,
    });
    return degraded(local, "SEARCH_UNAVAILABLE");
  } finally {
    await ctx.runMutation(internal.music.search.mutations.releaseSearchLease, {
      key,
      owner,
      catalog,
    });
  }
}

function musicBrainzMetric(outcome: string, latencyMs?: number) {
  console.log(
    JSON.stringify({ metric: "musicbrainz_search", outcome, latencyMs }),
  );
}

function degraded(tracks: SearchTrack[], code: SearchCode): SearchResult {
  return success({ tracks, source: "local", warning: { code } });
}
