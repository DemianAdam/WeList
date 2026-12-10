import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import { DataProvider } from "./data/provider";
import { isDemo, useData } from "./data/context";
import { Guest } from "./features/Guest";
import { Booth } from "./features/Booth";
import { CloudBooth, CloudGuest } from "./data/rankings";
import { Privacy } from "./features/Privacy";
function Layout() {
  const { connected, eventUnavailable } = useData();
  const live = connected && !eventUnavailable;
  return (
    <>
      {isDemo && (
        <div className="demo">
          MODO DEMO · Datos locales de ejemplo · Sin conexión a Spotify ni
          Convex
        </div>
      )}
      <header>
        <Link className="logo" to="/">
          we<span>list</span>
          <i>↗</i>
        </Link>
        <nav>
          <span className={"live " + (!live ? "offline" : "")}>
            {live ? "● En vivo" : "● Reconectando"}
          </span>
        </nav>
      </header>
      <main>
        <Routes>
          <Route path="/" element={isDemo ? <Guest /> : <CloudGuest />} />
          <Route
            path="/dj-booth"
            element={isDemo ? <Booth /> : <CloudBooth />}
          />
          <Route path="/privacidad" element={<Privacy />} />
          <Route
            path="*"
            element={
              <div className="empty">
                Esta página no existe. <Link to="/">Volver a la pista</Link>
              </div>
            }
          />
        </Routes>
      </main>
      <footer>
        <span className="logo">welist</span>
        <Link to="/privacidad">Privacidad</Link>
      </footer>
    </>
  );
}
export default function App() {
  return (
    <DataProvider>
      <BrowserRouter>
        <Layout />
      </BrowserRouter>
    </DataProvider>
  );
}
