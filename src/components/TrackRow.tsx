import type { Track } from "../data/types";

export function TrackCredit({
  track,
}: {
  track: Pick<Track, "provider" | "title" | "url">;
}) {
  const spotify =
    track.provider === "spotify" ||
    track.url?.startsWith("https://open.spotify.com/track/");
  if (spotify && track.url)
    return (
      <a
        className="catalog-credit"
        href={track.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Escuchar ${track.title} en Spotify`}
      >
        <img src="/spotify-logo-white.svg" width="70" alt="Spotify" />
      </a>
    );
  if (track.provider === "massivemusic")
    return <small className="catalog-credit">MassiveMusic</small>;
  return track.url ? (
    <a
      className="catalog-credit"
      href={track.url}
      target="_blank"
      rel="noopener noreferrer"
    >
      {track.provider === "musicbrainz" ? "MusicBrainz" : "Abrir canción ↗"}
    </a>
  ) : null;
}
export function TrackRow({
  track,
  index,
  voted,
  disabled,
  pending,
  onClick,
  booth = false,
  ranked = false,
}: {
  track: Track;
  index: number;
  voted?: boolean;
  disabled?: boolean;
  pending?: boolean;
  onClick: () => void;
  booth?: boolean;
  ranked?: boolean;
}) {
  return (
    <article className="track">
      {(booth || ranked) && (
        <span className="rank">{String(index + 1).padStart(2, "0")}</span>
      )}
      {!booth && (
        <div className={"cover c" + (index % 4)} aria-hidden="true">
          ♫
          {track.artwork && (
            <img
              key={track.artwork}
              className="cover-image"
              src={track.artwork}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.hidden = true;
              }}
            />
          )}
        </div>
      )}
      <div className="track-info">
        <strong>{track.title}</strong>
        <span>{track.artist}</span>
        <TrackCredit track={track} />
      </div>
      <button
        className={
          !booth && voted
            ? "vote-button voted"
            : !booth
              ? "vote-button"
              : undefined
        }
        aria-label={booth ? "Quitar " + track.title : "Votar " + track.title}
        disabled={disabled || pending}
        onClick={onClick}
      >
        {pending ? (
          "…"
        ) : booth ? (
          "Quitar"
        ) : (
          <>
            <span>{voted ? "✓ Votada" : "Votar"}</span>
            <small>
              {track.votes} {track.votes === 1 ? "voto" : "votos"}
            </small>
          </>
        )}
      </button>
    </article>
  );
}
