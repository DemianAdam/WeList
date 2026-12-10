import { mutation } from "../_generated/server";
import { requestOrVoteArgs, setArchivedArgs } from "./validators";
import {
  requestOrVote as requestOrVoteHandler,
  setArchived as setArchivedHandler,
} from "./model";
export const requestOrVote = mutation({
  args: requestOrVoteArgs,
  handler: requestOrVoteHandler,
});

export const setArchived = mutation({
  args: setArchivedArgs,
  handler: setArchivedHandler,
});
import { v } from "convex/values";
import { internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import { addEventMetrics } from "../events/metrics";
import { normalizeTerm } from "../music/search/normalization";
export const backfillReadModels = internalMutation({
  args: { checkOnly: v.optional(v.boolean()) },
  handler: async (ctx, { checkOnly }) => {
    const limit = checkOnly ? 1 : 32;
    const requests = await ctx.db
      .query("requests")
      .withIndex("read_model", (q) => q.eq("rankScore", undefined))
      .take(limit);
    const people = await ctx.db
      .query("participation")
      .withIndex("read_model", (q) => q.eq("metricsCounted", undefined))
      .take(limit);
    if (checkOnly) return { complete: !requests.length && !people.length };

    for (const r of requests) {
      await ctx.db.patch(r._id, {
        rankScore: -r.votes,
        searchText: normalizeTerm(r.title + " " + r.artist),
      });
      await addEventMetrics(ctx, r.eventId, r.creator, null, null, 1);
    }
    for (const p of people) {
      await ctx.db.patch(p._id, { metricsCounted: true });
      await addEventMetrics(ctx, p.eventId, p.guestId, p, null);
    }
    const complete = requests.length < limit && people.length < limit;
    if (!complete)
      await ctx.scheduler.runAfter(
        0,
        internal.requests.mutations.backfillReadModels,
        {},
      );
    return { complete };
  },
});
