import { createBackend } from "../support/backend";
import { api, internal } from "../../convex/_generated/api";
import { expect, it, vi } from "vitest";
it("staging fixtures refuse disabled staging and refuse to replace real events", async () => {
  const t = createBackend();
  vi.stubEnv("WELIST_STAGING_LOAD_TEST", "false");
  try {
    expect(await t.query(api.operations.staging.enabled, {})).toBe(false);
    await expect(
      t.mutation(internal.operations.staging.seed, {}),
    ).rejects.toThrow("disabled");
    vi.stubEnv("WELIST_STAGING_LOAD_TEST", "true");
    const { eventId } = await t.mutation(internal.operations.staging.seed, {});
    expect(await t.query(api.events.queries.currentEvent, {})).toMatchObject({
      _id: eventId,
      name: "Synthetic staging load test",
    });
    await t.run((ctx) => ctx.db.patch(eventId, { name: "Real event" }));
    await expect(
      t.mutation(internal.operations.staging.seed, {}),
    ).rejects.toThrow("non-test");
    expect((await t.query(api.events.queries.currentEvent, {}))!._id).toBe(
      eventId,
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

it("permits the expanded catalog workload only for an enabled snapshot deployment", async () => {
  const t = createBackend();
  for (const [key, value] of Object.entries({
    CATALOG_PROVIDER: "musicbrainz",
    CATALOG_LICENSE_CONFIRMED: "true",
    CATALOG_MARKET: "AR",
    CATALOG_REQUESTS_PER_MINUTE: "3000",
    MUSICBRAINZ_API_ORIGIN: "https://catalog.welist.com.ar",
    MUSICBRAINZ_BURST_CAPACITY: "100",
    MUSICBRAINZ_CONTACT: "catalog@example.com",
    MUSICBRAINZ_SNAPSHOT_TOKEN: "a".repeat(64),
    MUSICBRAINZ_SOURCE: "snapshot",
    WELIST_STAGING_LOAD_TEST: "false",
  }))
    vi.stubEnv(key, value);
  try {
    expect(
      await t.query(api.operations.staging.snapshotCatalogEnabled, {}),
    ).toBe(false);
    vi.stubEnv("WELIST_STAGING_LOAD_TEST", "true");
    expect(
      await t.query(api.operations.staging.snapshotCatalogEnabled, {}),
    ).toBe(true);
    vi.stubEnv("MUSICBRAINZ_SOURCE", "hosted");
    expect(
      await t.query(api.operations.staging.snapshotCatalogEnabled, {}),
    ).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});
