import { ConvexHttpClient } from "convex/browser";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { api } from "../convex/_generated/api.js";
import { assertStaging, bounded, requireOk, sleep } from "./load-core.mjs";
import { matchMusicBrainzRecording } from "./catalog-matching.mjs";

const { values } = parseArgs({
  options: {
    file: { type: "string" },
    provider: { type: "string", default: "massivemusic" },
    "requests-per-minute": { type: "string", default: "10" },
  },
});
const url = process.env.WELIST_STAGING_URL;
const rpm = Number(values["requests-per-minute"]);
const provider = values.provider;
if (!["massivemusic", "musicbrainz"].includes(provider))
  throw Error("Expected --provider massivemusic or musicbrainz.");
const normalize = (value) =>
  value.normalize("NFC").trim().toLocaleLowerCase().replace(/\s+/g, " ");
if (
  !values.file ||
  !/^https:\/\/[a-z0-9-]+\.convex\.cloud$/.test(url ?? "") ||
  process.env.WELIST_STAGING_ACK !== "true"
) {
  console.error(
    "Set the isolated staging URL and acknowledgment, and pass --file with 30 client-selected searches.",
  );
  process.exit(1);
}
if (!Number.isSafeInteger(rpm) || rpm < 1 || rpm > 60)
  throw Error("Use a verified requests-per-minute value between 1 and 60.");

const fixtures = JSON.parse(await readFile(values.file, "utf8"));
if (
  !Array.isArray(fixtures) ||
  fixtures.length !== 30 ||
  !fixtures.every(
    (item) =>
      typeof item?.query === "string" &&
      normalize(item.query).length >= 2 &&
      item.query.length <= 100 &&
      typeof item.title === "string" &&
      item.title.trim() &&
      typeof item.artist === "string" &&
      item.artist.trim() &&
      (item.leadArtist === undefined ||
        (typeof item.leadArtist === "string" && item.leadArtist.trim())) &&
      (item.reviewedArtworkTrackId === undefined ||
        typeof item.reviewedArtworkTrackId === "string") &&
      (item.reviewedRecordingTrackId === undefined ||
        item.reviewedRecordingTrackId === null ||
        /^musicbrainz:[0-9a-f-]{36}$/.test(item.reviewedRecordingTrackId)),
  ) ||
  new Set(fixtures.map((item) => normalize(item.query))).size !== 30
)
  throw Error(
    "Expected 30 distinct searches with query, title and artist, and valid optional review fields.",
  );

const client = new ConvexHttpClient(url);
const report = { provider, results: [], passed: false };
try {
  const event = await bounded(() =>
    client.query(api.events.queries.currentEvent, {}),
  );
  assertStaging(
    await bounded(() => client.query(api.operations.staging.enabled, {})),
    event,
  );
  const sessions = await Promise.all(
    Array.from(
      { length: 3 },
      async () =>
        requireOk(
          await bounded(() =>
            client.mutation(api.sessions.mutations.issueSession, {}),
          ),
        ).data.token,
    ),
  );
  for (const [index, fixture] of fixtures.entries()) {
    if (index > 0) await sleep(60000 / rpm);
    try {
      const result = requireOk(
        await bounded(() =>
          client.action(api.music.search.actions.search, {
            eventId: event._id,
            token: sessions[index % sessions.length],
            term: fixture.query,
            force: true,
          }),
        ),
      ).data;
      const musicbrainz = provider === "musicbrainz";
      const candidates = musicbrainz
        ? result.tracks.slice(0, 5)
        : result.tracks
            .filter((track) => track.provider === provider)
            .slice(0, 5);
      const match = musicbrainz
        ? matchMusicBrainzRecording(
            candidates.filter((track) => track.provider === provider),
            fixture,
          )
        : candidates.find(
            (track) =>
              normalize(track.title) === normalize(fixture.title) &&
              [fixture.artist, fixture.leadArtist]
                .filter(Boolean)
                .some(
                  (artist) => normalize(track.artist) === normalize(artist),
                ),
          );
      const artwork = match?.artwork?.startsWith(
        musicbrainz
          ? "https://coverartarchive.org/"
          : "https://artwork-cdn.7static.com/",
      )
        ? match.artwork
        : null;
      report.results.push({
        index: index + 1,
        query: fixture.query,
        match: match?.trackId ?? null,
        candidates: musicbrainz
          ? candidates.map(({ trackId, title, artist, artwork, url }) => ({
              trackId,
              title,
              artist,
              artwork,
              url,
            }))
          : undefined,
        artwork,
        artworkReviewed: Boolean(
          artwork && match.trackId === fixture.reviewedArtworkTrackId,
        ),
        warning: result.warning?.code ?? null,
      });
    } catch {
      report.results.push({
        index: index + 1,
        match: null,
        artwork: null,
        artworkReviewed: false,
        warning: "OPERATION_FAILED",
      });
    }
  }
  report.reviewedMatches = report.results.filter(
    (result) => result.artworkReviewed && !result.warning,
  ).length;
  report.recordingMatches = report.results.filter(
    (result) => result.match && !result.warning,
  ).length;
  report.coverUrls = report.results.filter(
    (result) => result.artwork && !result.warning,
  ).length;
  report.passed =
    (provider === "musicbrainz"
      ? report.recordingMatches
      : report.reviewedMatches) >= 27;
} catch {
  report.error = "Blocked by isolated staging preflight or session issuance.";
} finally {
  await mkdir("test-results", { recursive: true });
  await writeFile(
    "test-results/catalog-qualification.json",
    JSON.stringify(report, null, 2),
  );
  console.log(
    `${provider} qualification: ${report.recordingMatches ?? 0}/30 recording matches, ${report.coverUrls ?? 0} cover URLs, ${report.reviewedMatches ?? 0} verified covers. See test-results/catalog-qualification.json.`,
  );
  if (!report.passed) process.exitCode = 1;
}
