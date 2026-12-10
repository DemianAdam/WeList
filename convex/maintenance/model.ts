import type { Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { MutationCtx } from "../_generated/server";
import type { eventCacheArgs, runArgs } from "./validators";
import { metricShards } from "../events/metrics";
export async function eventCache(
  ctx: MutationCtx,
  { eventId }: Infer<typeof eventCacheArgs>,
) {
  const event = await ctx.db.get(eventId);
  if (event?.status === "live") return;
  let pending = false;
  for (const table of ["eventTracks", "cache", "searchLeases"] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex("event", (q) => q.eq("eventId", eventId))
      .take(100);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === 100) pending = true;
  }
  if (pending)
    await ctx.scheduler.runAfter(0, internal.maintenance.mutations.eventCache, {
      eventId,
    });
}

export async function purgeEndedEvents(ctx: MutationCtx) {
  const events = await ctx.db
    .query("events")
    .withIndex("status_ended_at", (q) =>
      q
        .eq("status", "ended")
        .gt("endedAt", undefined)
        .lt("endedAt", Date.now() - 30 * 86400000),
    )
    .take(5);
  let remaining = events.length === 5;
  for (const event of events) {
    let pending = false;
    for (const table of ["votes", "requests", "participation"] as const) {
      const rows = await ctx.db
        .query(table)
        .withIndex("event", (q) => q.eq("eventId", event._id))
        .take(100);
      for (const row of rows) await ctx.db.delete(row._id);
      if (rows.length === 100) pending = true;
    }
    if (pending) remaining = true;
    else {
      const metrics = await ctx.db
        .query("eventMetrics")
        .withIndex("event_shard", (q) => q.eq("eventId", event._id))
        .take(metricShards);
      for (const row of metrics) await ctx.db.delete(row._id);
      const venue = await ctx.db
        .query("venue")
        .withIndex("key", (q) => q.eq("key", "pilot"))
        .unique();
      if (venue?.current === event._id)
        await ctx.db.patch(venue._id, { current: undefined });
      await ctx.db.delete(event._id);
    }
  }
  if (remaining)
    await ctx.scheduler.runAfter(
      1000,
      internal.maintenance.mutations.purgeEndedEvents,
      {},
    );
}

export async function run(ctx: MutationCtx, _args: Infer<typeof runArgs>) {
  await purgeEndedEvents(ctx);
  for (const table of [
    "sessions",
    "tracks",
    "eventTracks",
    "cache",
    "searchLeases",
  ] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex("expiresAt", (q) => q.lt("expiresAt", Date.now()))
      .take(100);
    for (const row of rows) await ctx.db.delete(row._id);
  }
  for (const row of await ctx.db
    .query("limits")
    .withIndex("resetAt", (q) => q.lt("resetAt", Date.now()))
    .take(100))
    await ctx.db.delete(row._id);
}
