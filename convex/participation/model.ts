import type { GateResult } from "../contracts/commands";
import type { Infer } from "convex/values";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { session } from "../sessions/access";
import { live } from "../events/access";
import { success, failure } from "../contracts/results";
import { addEventMetrics } from "../events/metrics";
import { requestTrack } from "../requests/model";
import type { participationArgs, updateGateArgs } from "./validators";
export async function participation(
  ctx: QueryCtx,
  { token, eventId }: Infer<typeof participationArgs>,
) {
  const guest = await session(ctx, token, "guest");
  const p = await ctx.db
    .query("participation")
    .withIndex("event_guest", (q) =>
      q.eq("eventId", eventId).eq("guestId", guest._id),
    )
    .unique();
  const votes = await ctx.db
    .query("votes")
    .withIndex("guest_event", (q) =>
      q.eq("guestId", guest._id).eq("eventId", eventId),
    )
    .collect();
  const tracks = await Promise.all(votes.map((v) => ctx.db.get(v.requestId)));
  return {
    clicks: [0, 1].filter((index) => p?.clicks.includes(index)),
    unlocked: p?.unlocked ?? false,
    used: p?.used ?? 0,
    votes: tracks.flatMap((t) => (t ? [t.trackId] : [])),
    votedTracks: tracks.flatMap((t) => (t ? [requestTrack(t)] : [])),
  };
}

export async function updateGate(
  ctx: MutationCtx,
  { token, eventId, profile, confirm }: Infer<typeof updateGateArgs>,
): Promise<GateResult> {
  const guest = await session(ctx, token, "guest");
  const event = await live(ctx, eventId);
  if (
    !confirm &&
    (profile === undefined ||
      !Number.isInteger(profile) ||
      profile < 0 ||
      profile >= event.profiles.length)
  )
    return failure("INVALID_PROFILE");
  const p = await ctx.db
    .query("participation")
    .withIndex("event_guest", (q) =>
      q.eq("eventId", eventId).eq("guestId", guest._id),
    )
    .unique();
  const clicks = event.profiles.flatMap((_, index) =>
    index === (!confirm ? profile : undefined) || p?.clicks.includes(index)
      ? [index]
      : [],
  );
  if (confirm && clicks.length !== event.profiles.length)
    return failure("GATE_REQUIRED");
  const unlocked = p?.unlocked === true || confirm;
  if (
    p?.metricsCounted &&
    p.unlocked === unlocked &&
    p.clicks.length === clicks.length &&
    clicks.every((index) => p.clicks.includes(index))
  )
    return success(null);

  const updates = { clicks, unlocked, metricsCounted: true };
  const used = p?.used ?? 0;
  if (p) await ctx.db.patch(p._id, updates);
  else
    await ctx.db.insert("participation", {
      eventId,
      guestId: guest._id,
      used,
      ...updates,
    });
  await addEventMetrics(
    ctx,
    eventId,
    guest._id,
    { ...updates, used },
    p?.metricsCounted ? p : null,
  );
  return success(null);
}
