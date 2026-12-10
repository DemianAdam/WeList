import { ConvexHttpClient } from "convex/browser";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { api } from "../convex/_generated/api.js";
import { assertStaging, bounded, requireOk, sleep } from "./load-core.mjs";
import {
  matchMusicBrainzRecording,
  qualificationFixture,
} from "./catalog-matching.mjs";

const { values } = parseArgs({
  options: {
    file: { type: "string" },
    suite: { type: "string", default: "regression" },
    provider: { type: "string", default: "massivemusic" },
    "requests-per-minute": { type: "string", default: "10" },
  },
});
const url = process.env.WELIST_STAGING_URL;
const rpm = Number(values["requests-per-minute"]);
const { provider, suite } = values;
if (
  !["regression", "top200", "rehearsal"].includes(suite) ||
  (provider !== "musicbrainz" && suite !== "regression")
)
  throw Error(
    "Choose regression, top200, or rehearsal. The latter two require MusicBrainz.",
  );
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
    "Set the isolated staging URL and acknowledgment, and pass --file for the selected qualification suite.",
  );
  process.exit(1);
}
if (!Number.isSafeInteger(rpm) || rpm < 1 || rpm > 60)
  throw Error("Use a verified requests-per-minute value between 1 and 60.");

const { fixtures, count, required, chartDate, chartSource } =
  qualificationFixture(JSON.parse(await readFile(values.file, "utf8")), suite);
const output =
  suite === "regression"
    ? "test-results/catalog-qualification.json"
    : `test-results/catalog-qualification-${suite}.json`;
const client = new ConvexHttpClient(url);
const report = {
  provider,
  suite,
  chartDate,
  chartSource,
  required,
  results: [],
  passed: false,
};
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
        expectedTrackId: fixture.reviewedRecordingTrackId,
        evidence: fixture.evidence,
        reason: fixture.reason,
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
        query: fixture.query,
        expectedTrackId: fixture.reviewedRecordingTrackId,
        evidence: fixture.evidence,
        reason: fixture.reason,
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
    required === null
      ? report.results.every(({ warning }) => !warning)
      : (provider === "musicbrainz"
          ? report.recordingMatches
          : report.reviewedMatches) >= required;
} catch {
  report.error = "Blocked by isolated staging preflight or session issuance.";
} finally {
  await mkdir("test-results", { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(
    `${provider} qualification: ${report.recordingMatches ?? 0}/${count} recording matches, ${report.coverUrls ?? 0} cover URLs, ${report.reviewedMatches ?? 0} verified covers. See ${output}.`,
  );
  if (!report.passed) process.exitCode = 1;
}
