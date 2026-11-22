import type { Conn } from "../lib/live";
import "./pages.css";

export function WaitingForData({ conn, what }: { conn: Conn; what?: string }) {
  return (
    <main id="main" className="page waiting" tabIndex={-1}>
      <h1 className="waiting__title">{conn === "unreachable" ? "Can't reach the controller" : what ? `Loading ${what}…` : "Connecting to the controller…"}</h1>
      <p>
        {conn === "unreachable"
          ? `Nothing answered at ${window.location.host}. Start it with ./run.sh in controller/; this page retries every 3 s.`
          : "Waiting for the first update."}
      </p>
    </main>
  );
}
