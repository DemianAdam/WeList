import { internalMutation, internalQuery, query } from "../_generated/server";
import { v } from "convex/values";
import * as operations from "./stagingFixtures";
import { catalogConfig } from "../music/catalog";
export const auditSessions = internalQuery({
  args: { hashes: v.array(v.string()) },
  handler: operations.auditSessions,
});
export const enabled = query({
  args: {},
  handler: () => process.env.WELIST_STAGING_LOAD_TEST === "true",
});
export const snapshotCatalogEnabled = query({
  args: {},
  handler: () => {
    if (process.env.WELIST_STAGING_LOAD_TEST !== "true") return false;
    const catalog = catalogConfig();
    return catalog?.provider === "musicbrainz" && catalog.source === "snapshot";
  },
});
export const seed = internalMutation({ args: {}, handler: operations.seed });
