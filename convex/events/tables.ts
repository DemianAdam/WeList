import { defineTable } from "convex/server";
import { v } from "convex/values";
export const tables = {
  venue: defineTable({
    key: v.string(),
    current: v.optional(v.id("events")),
  }).index("key", ["key"]),
  eventMetrics: defineTable({
    eventId: v.id("events"),
    shard: v.number(),
    participants: v.number(),
    profileClicks: v.array(v.number()),
    unlocked: v.number(),
    exhausted: v.number(),
    votes: v.number(),
    requests: v.number(),
  }).index("event_shard", ["eventId", "shard"]),
  events: defineTable({
    name: v.string(),
    profiles: v.array(v.string()),
    status: v.union(v.literal("live"), v.literal("ended")),
    endedAt: v.optional(v.number()),
  })
    .index("status", ["status"])
    .index("endedAt", ["endedAt"])
    .index("status_ended_at", ["status", "endedAt"]),
};
