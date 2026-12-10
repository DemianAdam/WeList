import type { SearchTrack } from "../../contracts/music";
import { catalogOfTrack } from "../catalog";
export const normalizeTerm = (term: string) =>
  term.trim().replace(/\s+/g, " ").toLowerCase();

/** Earlier results retain precedence and ordering. */
export const uniqueTracks = (tracks: SearchTrack[]): SearchTrack[] => {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    const id =
      catalogOfTrack(track) === "spotify" &&
      !track.trackId.startsWith("spotify:")
        ? `spotify:${track.trackId}`
        : track.trackId;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};
