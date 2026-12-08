"use node";
import type { ProviderSearch } from "../contracts/music";
import type { TrackMetadata } from "./validators";

function artworkUrl(id: number) {
  const padded = String(id).padStart(10, "0");
  const path = [
    padded.slice(0, 2),
    padded.slice(2, 5),
    padded.slice(5, 8),
  ].join("/");
  return `https://artwork-cdn.7static.com/static/img/sleeveart/${path}/${padded}_180.jpg`;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("INVALID_CATALOG_RESPONSE");
  return value as Record<string, unknown>;
}

export async function searchMassiveMusic(
  term: string,
  market: string,
  usageTypes: string,
  key: string,
): Promise<ProviderSearch> {
  const url = new URL("https://api.7digital.com/track/search");
  url.search = new URLSearchParams({
    q: term,
    country: market,
    usageTypes,
    pageSize: "10",
    oauth_consumer_key: key,
  }).toString();
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 429) {
    const seconds = Number(response.headers.get("Retry-After")) || 60;
    return { kind: "cooldown", retryAfterMs: Math.max(1, seconds) * 1000 };
  }
  if (!response.ok) throw Error("CATALOG_SEARCH_FAILED");
  const { results } = object(await response.json());
  if (!Array.isArray(results)) throw Error("INVALID_CATALOG_RESPONSE");
  const tracks = results.slice(0, 10).map((value): TrackMetadata => {
    const track = object(value);
    const releaseId = object(track.release).id;
    const artist = object(track.artist).name;
    if (
      typeof track.id !== "number" ||
      !Number.isSafeInteger(track.id) ||
      track.id <= 0 ||
      typeof releaseId !== "number" ||
      !Number.isSafeInteger(releaseId) ||
      releaseId <= 0 ||
      typeof track.title !== "string" ||
      !track.title ||
      typeof artist !== "string" ||
      !artist
    )
      throw Error("INVALID_CATALOG_RESPONSE");
    return {
      trackId: `massivemusic:${track.id}`,
      provider: "massivemusic",
      title: track.title,
      artist,
      artwork: artworkUrl(releaseId),
    };
  });
  return { kind: "success", tracks };
}
