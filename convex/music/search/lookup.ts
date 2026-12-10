import type { Infer } from "convex/values";
import type { QueryCtx } from "../../_generated/server";
import { live } from "../../events/access";
import { findRequest, requestTrack } from "../../requests/model";
import { catalogConfig, catalogOfTrack, visibleArtwork } from "../catalog";
import { uniqueTracks } from "./normalization";
import type {
  cachedSongSearchArgs,
  visibleProviderTracksArgs,
  localSearchArgs,
} from "./validators";
export async function cachedSongSearch(
  ctx: QueryCtx,
  { eventId, term }: Infer<typeof cachedSongSearchArgs>,
) {
  await live(ctx, eventId);
  const rows = await ctx.db
    .query("eventTracks")
    .withSearchIndex("search", (q) =>
      q.search("searchText", term).eq("eventId", eventId),
    )
    .take(100);
  const terms = term.split(/\s+/).filter(Boolean);
  const valid = rows.filter(
    (row) =>
      row.expiresAt > Date.now() &&
      terms.every((part) =>
        row.searchText.split(/\s+/).some((word) => word.startsWith(part)),
      ),
  );
  const requests = await Promise.all(
    valid.map((row) => findRequest(ctx, eventId, row.trackId)),
  );
  const enabled = catalogConfig()?.provider;
  return valid.flatMap((row, i) =>
    requests[i]?.archived
      ? []
      : requests[i]
        ? [requestTrack(requests[i]!)]
        : catalogOfTrack(row) && catalogOfTrack(row) !== enabled
          ? []
          : [
              {
                trackId: row.trackId,
                title: row.title,
                artist: row.artist,
                artwork: visibleArtwork(row),
                provider: row.provider,
                url: row.url,
                votes: 0,
              },
            ],
  );
}

export async function visibleProviderTracks(
  ctx: QueryCtx,
  { eventId, tracks }: Infer<typeof visibleProviderTracksArgs>,
) {
  await live(ctx, eventId);
  const requests = await Promise.all(
    tracks.map((track) => findRequest(ctx, eventId, track.trackId)),
  );
  return tracks.flatMap((track, i) =>
    requests[i]?.archived
      ? []
      : requests[i]
        ? [requestTrack(requests[i]!)]
        : [{ ...track, artwork: visibleArtwork(track), votes: 0 }],
  );
}

export async function localSearch(
  ctx: QueryCtx,
  { eventId, term }: Infer<typeof localSearchArgs>,
) {
  await live(ctx, eventId);
  const rows = await ctx.db
    .query("requests")
    .withSearchIndex("title_artist", (q) =>
      q.search("searchText", term).eq("eventId", eventId).eq("archived", false),
    )
    .take(10);
  return rows.map(requestTrack);
}

export async function localResults(
  ctx: QueryCtx,
  args: Infer<typeof localSearchArgs>,
) {
  const [requested, cached] = await Promise.all([
    localSearch(ctx, args),
    cachedSongSearch(ctx, args),
  ]);
  return uniqueTracks([...requested, ...cached]);
}
