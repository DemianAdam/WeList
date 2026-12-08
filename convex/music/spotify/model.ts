import type { EmptyCommandResult } from "../../contracts/commands";
import type { Infer } from "convex/values";
import type { QueryCtx, MutationCtx } from "../../_generated/server";
import { requireAdmin } from "../../platform/authorization";
import { success } from "../../contracts/results";
import { catalogConfig, type Catalog } from "../catalog";
import type {
  providerStatusArgs,
  retryProviderArgs,
  expireQuotaProbeArgs,
  setQuotaArgs,
  saveProviderArgs,
} from "./validators";

export function providerRow(ctx: QueryCtx, catalog: Catalog) {
  return ctx.db
    .query("provider")
    .withIndex("key", (q) => q.eq("key", catalog))
    .unique();
}
export async function providerStatus(
  ctx: QueryCtx,
  _args: Infer<typeof providerStatusArgs>,
) {
  await requireAdmin(ctx);
  const config = catalogConfig();
  if (!config)
    return process.env.CATALOG_PROVIDER &&
      process.env.CATALOG_PROVIDER !== "disabled"
      ? "unavailable"
      : "disabled";
  const provider = await providerRow(ctx, config.provider);
  return (
    provider?.quotaStatus ??
    (provider?.unavailable || (provider?.blockedUntil ?? 0) > Date.now()
      ? "unavailable"
      : "ok")
  );
}

export async function retryProvider(
  ctx: MutationCtx,
  _args: Infer<typeof retryProviderArgs>,
): Promise<EmptyCommandResult> {
  await requireAdmin(ctx);
  const config = catalogConfig();
  const provider = config ? await providerRow(ctx, config.provider) : null;
  if (provider?.quotaStatus === "paused")
    await ctx.db.patch(provider._id, { quotaStatus: "armed" });

  return success(null);
}

export async function expireQuotaProbe(
  ctx: MutationCtx,
  { owner, catalog = "spotify" }: Infer<typeof expireQuotaProbeArgs>,
) {
  const provider = await providerRow(ctx, catalog);
  if (
    provider?.quotaStatus === "probing" &&
    provider.probeOwner === owner &&
    (provider.probeExpiresAt ?? 0) <= Date.now()
  )
    await ctx.db.patch(provider._id, {
      quotaStatus: "paused",
      probeOwner: undefined,
      probeExpiresAt: undefined,
    });
}

export async function setQuota(
  ctx: MutationCtx,
  {
    owner,
    exhausted,
    catalog = "spotify",
    unavailable,
  }: Infer<typeof setQuotaArgs>,
) {
  const provider = await providerRow(ctx, catalog);
  if (unavailable !== undefined && provider?.unavailable !== unavailable) {
    if (provider) await ctx.db.patch(provider._id, { unavailable });
    else if (unavailable && !exhausted)
      await ctx.db.insert("provider", {
        key: catalog,
        blockedUntil: 0,
        expiresAt: 0,
        unavailable,
      });
  }
  if (exhausted) {
    if (provider)
      await ctx.db.patch(provider._id, {
        quotaStatus: "paused",
        probeOwner: undefined,
        probeExpiresAt: undefined,
      });
    else
      await ctx.db.insert("provider", {
        key: catalog,
        blockedUntil: 0,
        expiresAt: 0,
        quotaStatus: "paused",
      });
  } else if (
    unavailable !== true &&
    provider?.quotaStatus === "probing" &&
    provider.probeOwner === owner
  ) {
    await ctx.db.patch(provider._id, {
      quotaStatus: undefined,
      probeOwner: undefined,
      probeExpiresAt: undefined,
    });
  }
}

export async function saveProvider(
  ctx: MutationCtx,
  { catalog = "spotify", ...args }: Infer<typeof saveProviderArgs>,
) {
  const old = await providerRow(ctx, catalog);
  if (old)
    await ctx.db.patch(old._id, {
      ...(args.expiresAt >= old.expiresAt
        ? { token: args.token, expiresAt: args.expiresAt }
        : {}),
      blockedUntil: Math.max(old.blockedUntil, args.blockedUntil),
    });
  else await ctx.db.insert("provider", { key: catalog, ...args });
}
