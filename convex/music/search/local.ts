import type { Infer } from "convex/values";
import { internal } from "../../_generated/api";
import { action, type ActionCtx } from "../../_generated/server";
import type { SearchResult } from "../../contracts/music";
import { failure, success } from "../../contracts/results";
import { normalizeTerm } from "./normalization";
import { localActionArgs } from "./validators";

export async function localSearchHandler(
  ctx: ActionCtx,
  { token, eventId, term }: Infer<typeof localActionArgs>,
): Promise<SearchResult> {
  const key = normalizeTerm(term);
  if (key.length < 2 || key.length > 100)
    return success({ tracks: [], source: "local" });
  const permit = await ctx.runMutation(
    internal.music.search.mutations.localSearchPermit,
    { token, eventId },
  );
  if (permit.error) return failure(permit.error);
  const tracks = await ctx.runQuery(
    internal.music.search.queries.localResults,
    {
      eventId,
      term: key,
    },
  );
  return success({ tracks, source: "local" });
}

export const search = action({
  args: localActionArgs,
  handler: localSearchHandler,
});
