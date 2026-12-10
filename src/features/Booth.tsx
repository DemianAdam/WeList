import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useData, isDemo } from "../data/context";
import type { Command, TrackPages } from "../data/types";
import { Modal } from "../components/Modal";
import { TrackCredit, TrackRow } from "../components/TrackRow";
import { EventSetup } from "./EventSetup";

export function Booth({
  activePage,
  archivedPage,
}: {
  activePage?: TrackPages;
  archivedPage?: TrackPages;
}) {
  const {
    event,
    admin,
    authLoading,
    authError,
    metrics,
    providerQuota,
    execute,
    connected,
  } = useData();
  const [password, setPassword] = useState("");
  const [ending, setEnding] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<{
    eventId: string;
    trackId: string;
    requestId?: string;
  } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 10000);
    return () => clearTimeout(timer);
  }, [undo]);
  async function run(command: Command) {
    setBusy(true);
    try {
      const result = await execute(command);
      setMessage(result);
      return true;
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "No se pudo completar la acción.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  const active =
    activePage?.tracks ??
    event?.tracks
      .filter((t) => !t.archived)
      .sort((a, b) => b.votes - a.votes) ??
    [];
  const removed =
    archivedPage?.tracks ?? event?.tracks.filter((t) => t.archived) ?? [];
  const loadMore = (page: TrackPages | undefined, label: string) =>
    page?.status === "CanLoadMore" ? (
      <button type="button" onClick={() => page.loadMore(50)}>
        {label}
      </button>
    ) : page?.status === "LoadingFirstPage" ||
      page?.status === "LoadingMore" ? (
      <p role="status">Cargando canciones…</p>
    ) : null;
  const removedPanel = (
    <details>
      <summary>Canciones retiradas</summary>
      {removed.map((t) => (
        <div key={t.id}>
          <p>
            {t.title} — {t.artist} · {t.votes} votos
          </p>
          <TrackCredit track={t} />
        </div>
      ))}
      {loadMore(archivedPage, "Cargar más canciones retiradas")}
    </details>
  );
  function download() {
    const svg = document.querySelector("#venue-qr");
    if (!svg) return;
    const url = URL.createObjectURL(
      new Blob([new XMLSerializer().serializeToString(svg)], {
        type: "image/svg+xml",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "welist-qr.svg";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const joinUrl = import.meta.env.VITE_PUBLIC_URL || location.origin;
  return (
    <>
      {authLoading ? (
        <div className="empty" role="status">
          Comprobando sesión…
        </div>
      ) : !admin ? (
        <section className="panel">
          <div className="eyebrow">SOLO PARA QUIEN LLEVA LA NOCHE</div>
          <h1>Cabina DJ</h1>
          {authError && <p role="alert">{authError}</p>}
          {isDemo && (
            <p>
              Demo local: contraseña <code>welist-demo</code>.
            </p>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (await run({ kind: "login", password })) setPassword("");
            }}
          >
            <label>
              Contraseña
              <input
                type="password"
                autoComplete="current-password"
                required
                maxLength={256}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button className="primary" disabled={busy}>
              Entrar a la cabina
            </button>
          </form>
        </section>
      ) : (
        <>
          <div className="section-title">
            <h1>Tu cabina.</h1>
            <button
              disabled={busy}
              onClick={() => void run({ kind: "logout" })}
            >
              Salir
            </button>
          </div>
          {providerQuota !== "ok" && (
            <div className="notice" role="status">
              {providerQuota === "paused"
                ? "El catálogo alcanzó su límite. Las canciones disponibles siguen funcionando."
                : providerQuota === "disabled"
                  ? "El catálogo de canciones está desactivado."
                  : providerQuota === "unavailable"
                    ? "La búsqueda en el catálogo no está disponible. Las canciones solicitadas siguen funcionando."
                    : "El catálogo se comprobará en la próxima búsqueda."}
              {providerQuota === "paused" && (
                <button
                  disabled={busy || !connected}
                  onClick={() => void run({ kind: "retryProvider" })}
                >
                  Reintentar catálogo
                </button>
              )}
            </div>
          )}
          {event?.live ? (
            <>
              <div className="budget">
                <strong>{event.name}</strong>
                <span>
                  {isDemo
                    ? event.tracks.reduce((n, t) => n + t.votes, 0)
                    : (metrics?.votes ?? 0)}{" "}
                  votos · {metrics?.requests ?? event.tracks.length} canciones
                </span>
              </div>
              {active.length === 0 &&
                activePage?.status !== "LoadingFirstPage" && (
                  <div className="empty">
                    Todo listo. Las canciones aparecerán aquí.
                  </div>
                )}
              {active.map((track, index) => (
                <TrackRow
                  key={track.id}
                  {...{ track, index }}
                  booth
                  disabled={busy || !connected}
                  onClick={async () => {
                    if (
                      await run({
                        kind: "archive",
                        eventId: event.id,
                        trackId: track.id,
                        requestId: track.requestId,
                        undo: false,
                      })
                    )
                      setUndo({
                        eventId: event.id,
                        trackId: track.id,
                        requestId: track.requestId,
                      });
                  }}
                />
              ))}
              {loadMore(activePage, "Cargar más canciones")}
              {removedPanel}
              {undo && undo.eventId === event.id && (
                <div className="notice">
                  Canción retirada
                  <button
                    disabled={busy}
                    onClick={async () => {
                      await run({ kind: "archive", ...undo, undo: true });
                      setUndo(null);
                    }}
                  >
                    Deshacer
                  </button>
                </div>
              )}
              <button
                className="danger"
                disabled={busy || !connected}
                onClick={() => setEnding(true)}
              >
                Terminar evento
              </button>
            </>
          ) : (
            <EventSetup
              disabled={busy || !connected}
              start={(draft) => run({ kind: "start", ...draft })}
            />
          )}
          {event && !event.live && (
            <details className="panel">
              <summary>Último evento · {event.name}</summary>
              {active.map((track) => (
                <div key={track.id}>
                  <p>
                    {track.title} — {track.artist} · {track.votes} votos
                  </p>
                  <TrackCredit track={track} />
                </div>
              ))}
              {loadMore(activePage, "Cargar más canciones")}
              {removedPanel}
            </details>
          )}
          {metrics && (
            <section className="panel">
              <h2>Así se mueve la noche</h2>
              <div className="metrics">
                <div>
                  <strong>{metrics.participants}</strong>
                  <span>Navegadores participantes</span>
                </div>
                <div>
                  <strong>
                    {metrics.profileClicks
                      .slice(0, event?.profiles.length ?? 0)
                      .join(" / ")}
                  </strong>
                  <span>
                    Visitas iniciadas · perfil 1
                    {event?.profiles.length === 2 ? " / 2" : ""}
                  </span>
                </div>
                <div>
                  <strong>{metrics.unlocked}</strong>
                  <span>Accesos completados</span>
                </div>
                <div>
                  <strong>{metrics.exhausted}</strong>
                  <span>Usaron los tres votos</span>
                </div>
                <div>
                  <strong>{metrics.votes}</strong>
                  <span>Votos de participantes</span>
                </div>
                <div>
                  <strong>{metrics.requests}</strong>
                  <span>Canciones solicitadas</span>
                </div>
              </div>
              <p className="hint">
                Las visitas no son seguidores verificados. Los navegadores no
                equivalen a personas únicas.
                {isDemo ? " Los votos iniciales son de ejemplo." : ""}
              </p>
            </section>
          )}
          <section className="panel qr">
            <div>
              <h2>Una puerta a cada noche.</h2>
              <p>El mismo QR, siempre el evento actual.</p>
              <a href={joinUrl}>{joinUrl}</a>
              <button onClick={download}>Descargar QR</button>
            </div>
            <QRCodeSVG
              id="venue-qr"
              value={joinUrl}
              size={150}
              marginSize={4}
            />
          </section>
        </>
      )}
      {ending && event && (
        <Modal title="Terminar evento" onClose={() => setEnding(false)}>
          <h2>¿Terminamos la noche?</h2>
          <p>
            Se cerrarán los pedidos y votos. El historial se conservará durante
            30 días.
          </p>
          <button
            className="danger"
            disabled={busy}
            onClick={async () => {
              if (await run({ kind: "end", eventId: event.id })) {
                setEnding(false);
                setUndo(null);
              }
            }}
          >
            Sí, terminar evento
          </button>
          <button onClick={() => setEnding(false)}>Seguir con la noche</button>
        </Modal>
      )}
      {message && (
        <div className="toast" role="status">
          {message}
          <button aria-label="Cerrar aviso" onClick={() => setMessage("")}>
            ×
          </button>
        </div>
      )}
    </>
  );
}
