import type { VoteResult, ArchiveResult } from "../contracts/commands";
import { ConvexError, type Infer } from "convex/values";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { session } from "../sessions/access";
import { live } from "../events/access";
import { rate } from "../platform/rateLimits";
import { requireAdmin } from "../platform/authorization";
import { success, failure } from "../contracts/results";
import { current } from "../events/access";
import { addEventMetrics } from "../events/metrics";
import { normalizeTerm } from "../music/search/normalization";
import type { Doc, Id } from "../_generated/dataModel";
import type { PaginationOptions } from "convex/server";
import { catalogConfig, catalogOfTrack, visibleArtwork } from "../music/catalog";
import type {
  boothRequestsArgs,
  leaderboardArgs,
  leaderboardPageArgs,
  requestOrVoteArgs,
  setArchivedArgs,
} from "./validators";

export function requestTrack(r: Doc<"requests">) {
  const {
    _id,
    trackId,
    title,
    artist,
    url,
    provider,
    votes,
    archived,
    removedAt,
  } = r;
  return {
    _id,
    trackId,
    title,
    artist,
    artwork: visibleArtwork(r),
    url,
    provider,
    votes,
    archived,
    removedAt,
  };
}

export async function findRequest(
  ctx: QueryCtx,
  eventId: Id<"events">,
  trackId: string,
) {
  const lookup = (id: string) =>
    ctx.db
      .query("requests")
      .withIndex("event_track", (q) =>
        q.eq("eventId", eventId).eq("trackId", id),
      )
      .unique();
  const exact = await lookup(trackId);
  if (exact) return exact;
  if (trackId.startsWith("spotify:")) {
    const legacy = await lookup(trackId.slice("spotify:".length));
    return legacy?.url?.startsWith("https://open.spotify.com/track/")
      ? legacy
      : null;
  }
  return /^[a-zA-Z0-9]{22}$/.test(trackId)
    ? await lookup(`spotify:${trackId}`)
    : null;
}

const pageOptions = (options: PaginationOptions) => ({
  ...options,
  numItems: Math.min(100, Math.max(1, options.numItems)),
  maximumRowsRead: 500,
  maximumBytesRead: 1024 * 1024,
});

export async function leaderboardPage(
  ctx: QueryCtx,
  { eventId, paginationOpts }: Infer<typeof leaderboardPageArgs>,
) {
  const event = await current(ctx);
  if (event?._id !== eventId || event.status !== "live")
    return { page: [], isDone: true, continueCursor: "" };
  return boothOrGuestPage(ctx, eventId, false, paginationOpts);
}

export async function boothRequests(
  ctx: QueryCtx,
  { eventId, archived, paginationOpts }: Infer<typeof boothRequestsArgs>,
) {
  await requireAdmin(ctx);
  return boothOrGuestPage(ctx, eventId, archived, paginationOpts);
}

async function boothOrGuestPage(
  ctx: QueryCtx,
  eventId: Doc<"events">["_id"],
  archived: boolean,
  options: PaginationOptions,
) {
  const result = await ctx.db
    .query("requests")
    .withIndex("rank_order", (q) =>
      q
        .eq("eventId", eventId)
        .eq("archived", archived)
        .gt("rankScore", undefined),
    )
    .paginate(pageOptions(options));
  return { ...result, page: result.page.map(requestTrack) };
}
export async function leaderboard(
  ctx: QueryCtx,
  { eventId, limit }: Infer<typeof leaderboardArgs>,
) {
  const event = await current(ctx);
  if (event?._id !== eventId || event.status !== "live") return [];
  const count = Number.isFinite(limit)
    ? Math.min(1000, Math.max(50, Math.trunc(limit)))
    : 50;
  const rows = await ctx.db
    .query("requests")
    .withIndex("rank_order", (q) =>
      q.eq("eventId", eventId).eq("archived", false).gt("rankScore", undefined),
    )
    .take(count);
  return rows.map(
    ({
      creator: _creator,
      rankScore: _rankScore,
      searchText: _searchText,
      ...r
    }) => ({ ...r, artwork: visibleArtwork(r) }),
  );
}

export async function requestOrVote(
  ctx: MutationCtx,
  { token, eventId, trackId }: Infer<typeof requestOrVoteArgs>,
): Promise<VoteResult> {
  const guest = await session(ctx, token, "guest");
  await live(ctx, eventId);
  if (!(await rate(ctx, "vote:" + guest._id, 10)))
    return failure("RATE_LIMITED");
  const p = await ctx.db
    .query("participation")
    .withIndex("event_guest", (q) =>
      q.eq("eventId", eventId).eq("guestId", guest._id),
    )
    .unique();
  if (!p?.unlocked) return failure("GATE_REQUIRED");
  const request = await findRequest(ctx, eventId, trackId);
  if (request) {
    const existing = await ctx.db
      .query("votes")
      .withIndex("unique", (q) =>
        q
          .eq("guestId", guest._id)
          .eq("eventId", eventId)
          .eq("requestId", request._id),
      )
      .unique();
    if (existing) return failure("DUPLICATE");
    if (request.archived) return failure("ARCHIVED");
  }
  if (p.used >= 3) return failure("EXHAUSTED");
  let requestId = request?._id;
  const requestIsUncounted = request?.rankScore === undefined;
  if (!request) {
    const track = await ctx.db
      .query("eventTracks")
      .withIndex("event_track", (q) =>
        q.eq("eventId", eventId).eq("trackId", trackId),
      )
      .unique();
    if (!track || track.expiresAt < Date.now()) return failure("INVALID_TRACK");
    const provider = catalogOfTrack(track);
    if (provider && catalogConfig()?.provider !== provider)
      return failure("INVALID_TRACK");
    const {
      _id,
      _creationTime,
      expiresAt: _expiresAt,
      eventId: _eventId,
      searchText: _searchText,
      ...metadata
    } = track;
    requestId = await ctx.db.insert("requests", {
      ...metadata,
      eventId,
      creator: guest._id,
      votes: 1,
      rankScore: -1,
      searchText: normalizeTerm(metadata.title + " " + metadata.artist),
      archived: false,
    });
  } else {
    const votes = request.votes + 1;
    await ctx.db.patch(request._id, {
      votes,
      rankScore: -votes,
      searchText:
        request.searchText ??
        normalizeTerm(request.title + " " + request.artist),
    });
  }
  await ctx.db.insert("votes", {
    eventId,
    guestId: guest._id,
    requestId: requestId!,
  });
  const used = p.used + 1;
  await ctx.db.patch(p._id, { used, metricsCounted: true });
  await addEventMetrics(
    ctx,
    eventId,
    guest._id,
    { ...p, used },
    p.metricsCounted ? p : null,
    Number(requestIsUncounted),
  );
  return success(null);
}

export async function setArchived(
  ctx: MutationCtx,
  { eventId, requestId, undo }: Infer<typeof setArchivedArgs>,
): Promise<ArchiveResult> {
  await requireAdmin(ctx);
  await live(ctx, eventId);
  const request = await ctx.db.get(requestId);
  if (!request || request.eventId !== eventId)
    throw new ConvexError({ code: "INVALID_REQUEST" });
  if (undo) {
    if (
      !request.archived ||
      !request.removedAt ||
      Date.now() - request.removedAt > 10000
    )
      return failure("UNDO_EXPIRED");
    await ctx.db.patch(requestId, { archived: false, removedAt: undefined });
  } else if (!request.archived)
    await ctx.db.patch(requestId, { archived: true, removedAt: Date.now() });

  return success(null);
}
