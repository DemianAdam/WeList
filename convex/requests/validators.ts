import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
export const leaderboardArgs = v.object({
  eventId: v.id("events"),
  limit: v.number(),
});
export const leaderboardPageArgs = v.object({
  eventId: v.id("events"),
  paginationOpts: paginationOptsValidator,
});
export const boothRequestsArgs = v.object({
  eventId: v.id("events"),
  archived: v.boolean(),
  paginationOpts: paginationOptsValidator,
});
export const requestOrVoteArgs = v.object({
  token: v.string(),
  eventId: v.id("events"),
  trackId: v.string(),
});
export const setArchivedArgs = v.object({
  eventId: v.id("events"),
  requestId: v.id("requests"),
  undo: v.boolean(),
});
