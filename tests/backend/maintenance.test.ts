import { expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import { setup } from "../support/backend";
it("cleans up events only after thirty days", async () => {
  const { t, admin, eventId } = await setup();
  await admin.mutation(api.events.mutations.endEvent, { eventId });
  await t.mutation(internal.maintenance.mutations.run, {});
  expect(await t.run((ctx) => ctx.db.get(eventId))).not.toBeNull();
  await t.run((ctx) =>
    ctx.db.patch(eventId, { endedAt: Date.now() - 31 * 86400000 }),
  );
  await t.mutation(internal.maintenance.mutations.run, {});
  expect(await t.run((ctx) => ctx.db.get(eventId))).toBeNull();
});
it("backfills legacy ranking, search and metrics once", async () => {
  const { t, admin, eventId } = await setup();
  await t.run(async (ctx) => {
    const guest = await ctx.db.query("sessions").first();
    await ctx.db.insert("requests", {
      eventId,
      creator: guest!._id,
      trackId: "old",
      title: "Legacy Track",
      artist: "Band",
      archived: false,
      votes: 2,
    });
    await ctx.db.insert("participation", {
      eventId,
      guestId: guest!._id,
      clicks: [0, 1],
      unlocked: true,
      used: 2,
    });
  });
  expect(
    await t.mutation(internal.requests.mutations.backfillReadModels, {
      checkOnly: true,
    }),
  ).toEqual({ complete: false });
  await t.mutation(internal.requests.mutations.backfillReadModels, {});
  await t.mutation(internal.requests.mutations.backfillReadModels, {});
  expect(
    await t.mutation(internal.requests.mutations.backfillReadModels, {
      checkOnly: true,
    }),
  ).toEqual({ complete: true });
  expect(
    await t.query(internal.music.search.queries.localSearch, {
      eventId,
      term: "legacy",
    }),
  ).toMatchObject([{ trackId: "old" }]);
  expect(
    (await admin.query(api.events.queries.dashboard, {}))?.metrics,
  ).toEqual({
    participants: 1,
    profileClicks: [1, 1],
    unlocked: 1,
    exhausted: 0,
    votes: 2,
    requests: 1,
  });
});
