import { internalMutation, mutation } from "../../_generated/server";
import type { SearchResult } from "../../contracts/music";
import { failure, success } from "../../contracts/results";
import { localResults } from "./lookup";
import { normalizeTerm } from "./normalization";
import {
  searchPermitArgs,
  localSearchPermitArgs,
  searchLeaseArgs,
  releaseSearchLeaseArgs,
  cacheSearchArgs,
  localActionArgs,
} from "./validators";
import {
  searchPermit as searchPermitHandler,
  localSearchPermit as localSearchPermitHandler,
} from "./admission";
import {
  searchLease as searchLeaseHandler,
  releaseSearchLease as releaseSearchLeaseHandler,
} from "./leases";
import { cacheSearch as cacheSearchHandler } from "./cache";
export const searchPermit = internalMutation({
  args: searchPermitArgs,
  handler: searchPermitHandler,
});

export const localSearchPermit = internalMutation({
  args: localSearchPermitArgs,
  handler: localSearchPermitHandler,
});

export const localSearch = mutation({
  args: localActionArgs,
  handler: async (ctx, { token, eventId, term }): Promise<SearchResult> => {
    const key = normalizeTerm(term);
    if (key.length < 2 || key.length > 100)
      return success({ tracks: [], source: "local" });
    const permit = await localSearchPermitHandler(ctx, { token, eventId });
    if (permit.error) return failure(permit.error);
    return success({
      tracks: await localResults(ctx, { eventId, term: key }),
      source: "local",
    });
  },
});

export const searchLease = internalMutation({
  args: searchLeaseArgs,
  handler: searchLeaseHandler,
});

export const releaseSearchLease = internalMutation({
  args: releaseSearchLeaseArgs,
  handler: releaseSearchLeaseHandler,
});

export const cacheSearch = internalMutation({
  args: cacheSearchArgs,
  handler: cacheSearchHandler,
});
