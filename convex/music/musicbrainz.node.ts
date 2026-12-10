"use node";

import type { ProviderSearch } from "../contracts/music";
import type { catalogConfig } from "./catalog";
import type { TrackMetadata } from "./validators";

type Config = Extract<
  ReturnType<typeof catalogConfig>,
  { provider: "musicbrainz" }
>;
type Release = {
  status?: string;
  "release-group"?: { id?: string; "primary-type"?: string };
};
type Recording = {
  id?: string;
  title?: string;
  "artist-credit"?: { name?: string; joinphrase?: string }[];
  releases?: Release[];
};
type SnapshotRecording = {
  recordingMbid?: string;
  supplementId?: string;
  title?: string;
  artist?: string;
  releaseMbid?: string | null;
};

const mbid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const resultLimit = 10;
export const musicBrainzTimeoutMs = 2000;

function comparable(value: string) {
  return (
    value
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ") ?? ""
  );
}

function artwork(releases: Release[] | undefined) {
  if (!Array.isArray(releases)) return undefined;
  const groups = releases.filter((release) =>
    mbid.test(release?.["release-group"]?.id ?? ""),
  );
  const preferred = ["Single", "Album"]
    .map((type) =>
      groups.find(
        (release) =>
          release.status === "Official" &&
          release["release-group"]?.["primary-type"] === type,
      ),
    )
    .find(Boolean);
  const group = (preferred ??
    groups.find((release) => release.status === "Official") ??
    groups[0])?.["release-group"]?.id;
  return group
    ? `https://coverartarchive.org/release-group/${group}/front-250`
    : undefined;
}

function mapRecording(recording: Recording | null): TrackMetadata | undefined {
  if (
    !recording ||
    typeof recording.id !== "string" ||
    !mbid.test(recording.id) ||
    typeof recording.title !== "string" ||
    !recording.title.trim() ||
    !Array.isArray(recording["artist-credit"])
  )
    return undefined;
  const artist = recording["artist-credit"]
    .map((credit) =>
      typeof credit?.name === "string"
        ? credit.name +
          (typeof credit.joinphrase === "string" ? credit.joinphrase : "")
        : "",
    )
    .join("")
    .trim();
  if (!artist) return undefined;
  const id = recording.id.toLowerCase();
  return {
    trackId: `musicbrainz:${id}`,
    provider: "musicbrainz",
    title: recording.title.trim(),
    artist,
    url: `https://musicbrainz.org/recording/${id}`,
    artwork: artwork(recording.releases),
  };
}

function titleRank(track: TrackMetadata, query: string) {
  const title = comparable(track.title);
  if (title === query) return 2;
  if (title && ` ${query} `.includes(` ${title} `)) {
    const artist = ` ${comparable(track.artist)} `;
    const remainder = ` ${query} `.replace(` ${title} `, " ").trim();
    if (remainder.split(" ").every((word) => artist.includes(` ${word} `)))
      return 2;
    return 1;
  }
  return 0;
}

function retryDelay(header: string | null) {
  if (header && /^\d+$/.test(header)) {
    const milliseconds = Number(header) * 1000;
    if (Number.isSafeInteger(milliseconds)) return Math.max(1000, milliseconds);
  }
  const date = Date.parse(header ?? "");
  return Number.isFinite(date) ? Math.max(1000, date - Date.now()) : 30000;
}

async function fetchSnapshot(
  term: string,
  config: Extract<Config, { source: "snapshot" }>,
) {
  return fetch(new URL("/v1/search", config.origin), {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.token}`,
    },
    body: JSON.stringify({ query: term }),
    redirect: "error",
    signal: AbortSignal.timeout(musicBrainzTimeoutMs),
  });
}

function mapSnapshotRecording(
  recording: SnapshotRecording | null,
): TrackMetadata | undefined {
  if (
    typeof recording?.title !== "string" ||
    !recording.title.trim() ||
    typeof recording.artist !== "string" ||
    !recording.artist.trim()
  )
    return undefined;
  if (
    typeof recording.supplementId === "string" &&
    mbid.test(recording.supplementId) &&
    recording.recordingMbid == null
  )
    return {
      trackId: `welist:${recording.supplementId.toLowerCase()}`,
      provider: "musicbrainz",
      title: recording.title,
      artist: recording.artist,
    };
  if (
    typeof recording.recordingMbid !== "string" ||
    !mbid.test(recording.recordingMbid)
  )
    return undefined;
  const id = recording.recordingMbid.toLowerCase();
  const release = recording.releaseMbid;
  return {
    trackId: `musicbrainz:${id}`,
    provider: "musicbrainz",
    title: recording.title,
    artist: recording.artist,
    url: `https://musicbrainz.org/recording/${id}`,
    artwork:
      typeof release === "string" && mbid.test(release)
        ? `https://coverartarchive.org/release/${release}/front-250`
        : undefined,
  };
}

export async function searchMusicBrainz(
  term: string,
  config: Config,
): Promise<ProviderSearch> {
  if (config.source === "snapshot") {
    const response = await fetchSnapshot(term, config);
    if (response.status === 429 || response.status === 503)
      return {
        kind: "cooldown",
        retryAfterMs: retryDelay(response.headers.get("Retry-After")),
      };
    if (!response.ok) throw Error("CATALOG_SEARCH_FAILED");
    const body = (await response.json()) as {
      recordings?: SnapshotRecording[];
    };
    if (!Array.isArray(body.recordings))
      throw Error("INVALID_CATALOG_RESPONSE");
    const tracks = body.recordings
      .slice(0, resultLimit)
      .flatMap((recording) => {
        const track = mapSnapshotRecording(recording);
        return track ? [track] : [];
      });
    return { kind: "success", tracks };
  }
  // Build Lucene clauses from text tokens only. Guest input cannot add syntax.
  const tokens = term
    .normalize("NFC")
    .match(/[\p{L}\p{M}\p{N}]+/gu)
    ?.slice(0, 20);
  const query = comparable(term);
  if (!tokens?.length || !query) return { kind: "success", tracks: [] };
  const url = new URL("/ws/2/recording", config.origin);
  url.search = new URLSearchParams({
    query: tokens
      .map((word) => `(recording:"${word}"^2 OR artist:"${word}")`)
      .join(" AND "),
    fmt: "json",
    limit: String(resultLimit * 2),
  }).toString();
  const headers = new Headers({
    Accept: "application/json",
    "User-Agent": `WeList/1.0 (${config.contact})`,
  });
  const token = process.env.MUSICBRAINZ_BEARER_TOKEN;
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(musicBrainzTimeoutMs),
  });
  if (response.status === 429 || response.status === 503)
    return {
      kind: "cooldown",
      retryAfterMs: retryDelay(response.headers.get("Retry-After")),
    };
  if (!response.ok) throw Error("CATALOG_SEARCH_FAILED");
  const { recordings } = (await response.json()) as {
    recordings?: Recording[];
  };
  if (!Array.isArray(recordings)) throw Error("INVALID_CATALOG_RESPONSE");
  const tracks = recordings.slice(0, resultLimit * 2).flatMap((recording) => {
    const track = mapRecording(recording);
    return track ? [track] : [];
  });
  tracks.sort((a, b) => titleRank(b, query) - titleRank(a, query));
  const distinct = new Map<string, TrackMetadata>();
  for (const track of tracks)
    if (!distinct.has(track.trackId)) distinct.set(track.trackId, track);
  return {
    kind: "success",
    tracks: Array.from(distinct.values()).slice(0, resultLimit),
  };
}
