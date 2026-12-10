export const comparable = (value) =>
  value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .match(/[\p{L}\p{N}]+/gu)
    ?.join(" ") ?? "";

const recordingId =
  /^(?:musicbrainz|welist):[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function qualificationFixture(input, suite) {
  const chart = suite === "top200";
  const fixtures = chart ? input?.tracks : input;
  const count = chart ? 200 : suite === "rehearsal" ? 20 : 30;
  const required = chart ? 180 : suite === "rehearsal" ? null : 27;
  const https = (value) =>
    typeof value === "string" &&
    URL.canParse(value) &&
    new URL(value).protocol === "https:";
  const text = (value) => typeof value === "string" && value.trim().length > 0;
  if (
    (chart &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(input?.chartDate) ||
        !https(input?.source))) ||
    !Array.isArray(fixtures) ||
    fixtures.length !== count ||
    !fixtures.every(
      (item, index) =>
        text(item?.query) &&
        item.query.trim().length >= 2 &&
        item.query.length <= 100 &&
        text(item.title) &&
        text(item.artist) &&
        (item.leadArtist === undefined || text(item.leadArtist)) &&
        (item.reviewedArtworkTrackId === undefined ||
          text(item.reviewedArtworkTrackId)) &&
        (item.reviewedRecordingTrackId === null ||
          (typeof item.reviewedRecordingTrackId === "string" &&
            recordingId.test(item.reviewedRecordingTrackId)) ||
          (!chart && item.reviewedRecordingTrackId === undefined)) &&
        (!chart ||
          (item.rank === index + 1 &&
            (item.reviewedRecordingTrackId === null
              ? text(item.reason)
              : https(item.evidence)))),
    ) ||
    (!chart &&
      new Set(
        fixtures.map(({ query }) =>
          query.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " "),
        ),
      ).size !== count) ||
    (chart &&
      new Set(
        fixtures.map((item) => item.reviewedRecordingTrackId ?? item.rank),
      ).size !== count)
  )
    throw Error(
      `Expected ${count} valid ${suite} fixture entries with reviewed IDs and evidence or a reason for unresolved chart entries.`,
    );
  return {
    fixtures,
    count,
    required,
    chartDate: chart ? input.chartDate : undefined,
    chartSource: chart ? input.source : undefined,
  };
}

export function matchMusicBrainzRecording(candidates, fixture) {
  if (fixture.reviewedRecordingTrackId !== undefined)
    return candidates.find(
      (track) => track.trackId === fixture.reviewedRecordingTrackId,
    );

  const title = comparable(fixture.title);
  const exactArtist = comparable(fixture.artist);
  const titled = candidates.filter(
    (track) => comparable(track.title) === title,
  );
  const exact = titled.filter(
    (track) => comparable(track.artist) === exactArtist,
  );
  if (exact.length || !fixture.leadArtist)
    return exact.length === 1 ? exact[0] : undefined;

  const lead = comparable(fixture.leadArtist);
  const alternatives = titled.filter((track) => {
    const artist = comparable(track.artist);
    return artist === lead || artist.startsWith(`${lead} `);
  });
  return alternatives.length === 1 ? alternatives[0] : undefined;
}
