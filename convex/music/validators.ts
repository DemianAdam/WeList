import { v, type Infer } from "convex/values";
export const catalogProvider = v.union(
  v.literal("spotify"),
  v.literal("massivemusic"),
  v.literal("musicbrainz"),
);
export const trackFields = {
  trackId: v.string(),
  title: v.string(),
  artist: v.string(),
  artwork: v.optional(v.string()),
  provider: v.optional(catalogProvider),
  url: v.optional(v.string()),
};

export const trackValidator = v.object(trackFields);
export type TrackMetadata = Infer<typeof trackValidator>;
