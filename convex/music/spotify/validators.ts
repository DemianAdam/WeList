import { v } from "convex/values";
import { catalogProvider } from "../validators";
export const providerStatusArgs = v.object({});
export const retryProviderArgs = v.object({});
export const expireQuotaProbeArgs = v.object({
  owner: v.string(),
  catalog: v.optional(catalogProvider),
});
export const setQuotaArgs = v.object({
  owner: v.string(),
  exhausted: v.boolean(),
  catalog: v.optional(catalogProvider),
  unavailable: v.optional(v.boolean()),
});
export const saveProviderArgs = v.object({
  token: v.optional(v.string()),
  expiresAt: v.number(),
  blockedUntil: v.number(),
  catalog: v.optional(catalogProvider),
});
