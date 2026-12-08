export const comparable = (value) =>
  value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .match(/[\p{L}\p{N}]+/gu)
    ?.join(" ") ?? "";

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
