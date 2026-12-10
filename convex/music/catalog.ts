import type { TrackMetadata } from "./validators";

export type Catalog = NonNullable<TrackMetadata["provider"]>;

export function catalogOfTrack(track: { provider?: Catalog; url?: string }) {
  return (
    track.provider ??
    (/^https:\/\/open\.spotify\.com\/track\/[a-zA-Z0-9]{22}(?:[/?#]|$)/.test(
      track.url ?? "",
    )
      ? "spotify"
      : undefined)
  );
}

export function catalogConfig() {
  const provider = process.env.CATALOG_PROVIDER;
  const market = process.env.CATALOG_MARKET?.trim().toUpperCase();
  if (
    process.env.CATALOG_LICENSE_CONFIRMED !== "true" ||
    !market ||
    !/^[A-Z]{2}$/.test(market)
  )
    return null;
  if (
    provider === "spotify" &&
    process.env.SPOTIFY_CLIENT_ID &&
    process.env.SPOTIFY_CLIENT_SECRET
  )
    return { provider, market } as const;
  const usageTypes = process.env.MASSIVEMUSIC_USAGE_TYPES?.trim();
  const rpm = Number(process.env.CATALOG_REQUESTS_PER_MINUTE);
  if (
    provider === "massivemusic" &&
    process.env.MASSIVEMUSIC_API_KEY &&
    usageTypes &&
    Number.isSafeInteger(rpm) &&
    rpm > 0
  )
    return { provider, market, usageTypes } as const;
  if (provider === "musicbrainz") {
    const origin = process.env.MUSICBRAINZ_API_ORIGIN?.trim();
    const contact = process.env.MUSICBRAINZ_CONTACT?.trim();
    const burst = Number(process.env.MUSICBRAINZ_BURST_CAPACITY);
    const source = process.env.MUSICBRAINZ_SOURCE ?? "hosted";
    if (
      !origin ||
      !/^https:\/\/[a-z0-9][a-z0-9.-]*(?::\d+)?$/i.test(origin) ||
      !Number.isSafeInteger(rpm) ||
      rpm <= 0 ||
      !Number.isSafeInteger(burst) ||
      burst <= 0
    )
      return null;
    if (source === "snapshot") {
      const token = process.env.MUSICBRAINZ_SNAPSHOT_TOKEN;
      if (token && /^[a-f0-9]{64}$/i.test(token))
        return { provider, source, market, origin, token, rpm, burst } as const;
    }
    if (
      source === "hosted" &&
      contact &&
      /^[\x21-\x7e]+$/.test(contact) &&
      /^(?:https:\/\/[^\s]+|[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(contact)
    )
      return { provider, source, market, origin, contact, rpm, burst } as const;
  }
  return null;
}

export function visibleArtwork(
  track: Pick<TrackMetadata, "provider" | "artwork">,
) {
  return track.provider === "musicbrainz" &&
    process.env.MUSICBRAINZ_COVERS_ENABLED !== "true"
    ? undefined
    : track.artwork;
}
