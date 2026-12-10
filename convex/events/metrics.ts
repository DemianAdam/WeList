import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { digest } from "../platform/hashing";

export const metricShards = 256;
export const emptyMetrics = () => ({
  participants: 0,
  profileClicks: [0, 0],
  unlocked: 0,
  exhausted: 0,
  votes: 0,
  requests: 0,
});

type Participation = Pick<Doc<"participation">, "clicks" | "unlocked" | "used">;

export async function addEventMetrics(
  ctx: MutationCtx,
  eventId: Id<"events">,
  guestId: Id<"sessions">,
  after: Participation | null,
  before: Participation | null,
  requests = 0,
) {
  // Readers sum all shards. Existing contributions can stay in their old
  // shards while new deltas use the expanded range.
  const shard = parseInt(digest(guestId).slice(0, 4), 16) % metricShards;
  const row = await ctx.db
    .query("eventMetrics")
    .withIndex("event_shard", (q) =>
      q.eq("eventId", eventId).eq("shard", shard),
    )
    .unique();
  const old = row ?? emptyMetrics();
  const next = {
    participants: old.participants + Number(!!after) - Number(!!before),
    profileClicks: old.profileClicks.map(
      (count, index) =>
        count +
        Number(after?.clicks.includes(index) ?? false) -
        Number(before?.clicks.includes(index) ?? false),
    ),
    unlocked:
      old.unlocked +
      Number(after?.unlocked ?? false) -
      Number(before?.unlocked ?? false),
    exhausted:
      old.exhausted + Number(after?.used === 3) - Number(before?.used === 3),
    votes: old.votes + (after?.used ?? 0) - (before?.used ?? 0),
    requests: old.requests + requests,
  };
  if (row) await ctx.db.patch(row._id, next);
  else await ctx.db.insert("eventMetrics", { eventId, shard, ...next });
}
