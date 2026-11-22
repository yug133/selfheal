import { Attention } from "../components/Attention";
import { NodesTable } from "../components/NodesTable";
import { RecoveryTimes } from "../components/RecoveryTimes";
import { AuditLog, RecentJobs } from "../components/Tables";
import { useLive } from "../lib/live";
import { WaitingForData } from "./WaitingForData";
import "./pages.css";

export function OverviewPage() {
  const live = useLive();
  const ov = live.overview;
  if (!ov) return <WaitingForData conn={live.conn} />;
  return (
    <main id="main" className={`page overview ${live.conn === "unreachable" ? "is-stale" : ""}`} tabIndex={-1}>
      <h1 className="sr-only">Selfheal: incidents, nodes and recoveries</h1>
      <Attention ov={ov} />
      <div className="overview__grid">
        <NodesTable nodes={ov.nodes} receivedAt={live.receivedAt} />
        <RecoveryTimes recent={ov.recent} jobs={ov.jobs} audit={ov.audit} />
      </div>
      <RecentJobs jobs={ov.jobs} />
      <AuditLog entries={ov.audit} />
    </main>
  );
}
