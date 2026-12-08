import type { Id } from "../_generated/dataModel";
import { ConvexError } from "convex/values";
import type { QueryCtx } from "../_generated/server";
export async function current(ctx: QueryCtx) {
  const venue = await ctx.db
    .query("venue")
    .withIndex("key", (q) => q.eq("key", "pilot"))
    .unique();
  return venue?.current ? await ctx.db.get(venue.current) : null;
}

export async function live(ctx: QueryCtx, eventId: Id<"events">) {
  const event = await current(ctx);
  if (!event || event.status !== "live" || event._id !== eventId)
    throw new ConvexError({ code: "EVENT_CLOSED" });
  return event;
}
