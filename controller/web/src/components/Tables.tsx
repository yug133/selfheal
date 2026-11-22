// Dense reference tables: recovery jobs and the audit log.
import { useId, useMemo, useState } from "react";
import { between, clock, dur, parseJsonish, shortId } from "../lib/format";
import type { Kind } from "../lib/incident";
import { Link } from "../lib/router";
import type { AuditEntry, Job, JobStatus } from "../lib/types";
import { LogText } from "./LogText";
import { StatusMark } from "./StatusMark";
import "./Tables.css";

/**
 * Display names for stored actor values. Display only: the stored audit and job values stay as they are
 * (experiment scripts parse them).
 */
const ACTOR_NAMES: Record<string, string> = { admin: "administrator" };

export function actorName(actor: string | null | undefined): string {
  return actor ? (ACTOR_NAMES[actor] ?? actor) : "";
}

const JOB_STATE: Record<JobStatus, { kind: Kind; text: string }> = {
  PENDING: { kind: "progress", text: "waiting for the agent" },
  CLAIMED: { kind: "progress", text: "running" },
  SUCCEEDED: { kind: "ok", text: "succeeded" },
  FAILED: { kind: "fail", text: "failed" },
  REJECTED: { kind: "fail", text: "rejected by the agent" },
  EXPIRED: { kind: "fail", text: "expired" },
  LOST: { kind: "fail", text: "lost" },
};

export function JobsTable({
  jobs,
  titleId,
  showIncident = true,
  emptyText,
}: {
  jobs: Job[];
  titleId: string;
  showIncident?: boolean;
  emptyText: string;
}) {
  if (!jobs.length) return <p className="empty-note">{emptyText}</p>;
  return (
    <table className="dense stack-sm jobs" aria-labelledby={titleId}>
      <thead>
        <tr>
          <th scope="col">Sent</th>
          <th scope="col">Action</th>
          {showIncident && <th scope="col">Incident</th>}
          <th scope="col" className="num">
            Attempt
          </th>
          <th scope="col">By</th>
          <th scope="col">Result</th>
          <th scope="col" className="num">
            Exit
          </th>
          <th scope="col" className="num">
            Took
          </th>
          <th scope="col" className="jobs__out-h">
            Output
          </th>
        </tr>
      </thead>
      <tbody>
        {jobs.map((j) => {
          const st = JOB_STATE[j.status] ?? { kind: "attn" as Kind, text: j.status.toLowerCase() };
          const took = j.completed_at ? between(j.created_at, j.completed_at) : NaN;
          return (
            <tr key={j.id}>
              <td className="time" data-label="Sent">
                {clock(j.created_at)}
              </td>
              <td data-label="Action">
                {/* one value: on narrow screens the cell is a label/value grid with one item per column */}
                <span className="jobs__action">
                  <span className="mono">
                    {j.action} {j.target}
                  </span>{" "}
                  <span className="jobs__node">on {j.node}</span>
                </span>
                <span className="jobs__id mono" data-label="Job" title={j.id}>
                  <span className="jobs__id-word">job </span>
                  {shortId(j.id)}
                </span>
              </td>
              {showIncident && (
                <td data-label="Incident">
                  {j.incident_id != null ? <Link href={`/incidents/${j.incident_id}`}>#{j.incident_id}</Link> : "none"}
                </td>
              )}
              <td className="num" data-label="Attempt">
                {j.attempt ?? ""}
              </td>
              <td data-label="By">{actorName(j.initiated_by)}</td>
              <td data-label="Result">
                <StatusMark kind={st.kind}>{st.text}</StatusMark>
              </td>
              <td className="num mono" data-label="Exit">
                {j.exit_code ?? ""}
              </td>
              <td className="num mono" data-label="Took">
                {Number.isFinite(took) ? dur(took) : ""}
              </td>
              <td className="jobs__out" data-label="Output">
                {j.output ? <LogText text={j.output} maxLines={3} /> : <span className="none">no output</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Audit details are JSON objects; shown inline as key value pairs, with multi-line output folded below. */
export function Details({ text }: { text: string | null }) {
  const v = parseJsonish(text);
  if (v == null || v === "") return null;
  if (typeof v !== "object" || Array.isArray(v)) return <span className="mono details__raw">{String(text)}</span>;
  const entries = Object.entries(v as Record<string, unknown>).filter(([, val]) => val !== null && val !== "");
  const long = entries.filter(([, val]) => typeof val === "string" && (val.includes("\n") || val.length > 140));
  const short = entries.filter((e) => !long.includes(e));
  return (
    <div className="details">
      {short.length > 0 && (
        <p className="details__inline">
          {short.map(([k, val]) => {
            const s = typeof val === "string" ? val : JSON.stringify(val);
            const shown = k === "job" && /^[0-9a-f]{32}$/.test(s) ? shortId(s) : s;
            return (
              <span key={k} className="details__pair">
                <span className="details__k">{k}</span> <span className="mono details__v" title={shown !== s ? s : undefined}>{shown}</span>
              </span>
            );
          })}
        </p>
      )}
      {long.map(([k, val]) => (
        <div key={k} className="details__long">
          <span className="details__k">{k}</span>
          <LogText text={String(val)} maxLines={2} />
        </div>
      ))}
    </div>
  );
}

export function AuditTable({ entries, showIncident = true, titleId }: { entries: AuditEntry[]; showIncident?: boolean; titleId: string }) {
  return (
    <table className="dense stack-sm audit" aria-labelledby={titleId}>
      <thead>
        <tr>
          <th scope="col">Time</th>
          <th scope="col">Actor</th>
          <th scope="col">Event</th>
          <th scope="col">Node</th>
          {showIncident && <th scope="col">Incident</th>}
          <th scope="col" className="audit__details-h">
            Details
          </th>
        </tr>
      </thead>
      <tbody>
        {entries.map((a) => (
          <tr key={a.id}>
            <td className="time" data-label="Time">
              {clock(a.ts)}
            </td>
            <td data-label="Actor">{actorName(a.actor)}</td>
            <td className="mono audit__event" data-label="Event">
              {a.event}
            </td>
            <td className="mono" data-label="Node">
              {a.node ?? ""}
            </td>
            {showIncident && (
              <td data-label="Incident">{a.incident_id != null ? <Link href={`/incidents/${a.incident_id}`}>#{a.incident_id}</Link> : ""}</td>
            )}
            <td data-label="Details" className="audit__details">
              <Details text={a.details} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AuditLog({ entries }: { entries: AuditEntry[] }) {
  const id = useId();
  const [actor, setActor] = useState("");
  const [node, setNode] = useState("");
  const [event, setEvent] = useState("");
  const [q, setQ] = useState("");

  const opts = useMemo(() => {
    const uniq = (f: (a: AuditEntry) => string | null) => [...new Set(entries.map(f).filter((x): x is string => !!x))].sort();
    return { actors: uniq((a) => a.actor), nodes: uniq((a) => a.node), events: uniq((a) => a.event) };
  }, [entries]);

  const needle = q.trim().toLowerCase();
  const shown = entries.filter(
    (a) =>
      (!actor || a.actor === actor) &&
      (!node || a.node === node) &&
      (!event || a.event === event) &&
      (!needle ||
        `${a.event} ${a.details ?? ""} ${a.actor} ${actorName(a.actor)} ${a.node ?? ""} #${a.incident_id ?? ""}`.toLowerCase().includes(needle)),
  );
  const filtered = actor || node || event || needle;
  const clear = () => {
    setActor("");
    setNode("");
    setEvent("");
    setQ("");
  };

  return (
    <section className="audit-log" aria-labelledby={`${id}-t`}>
      <div className="block-head">
        <h2 id={`${id}-t`} className="section-title">
          Audit log
        </h2>
        <p className="section-sub" aria-live="polite">
          {!entries.length ? "" : filtered ? `Showing ${shown.length} of ${entries.length} most recent entries` : `${entries.length} most recent entries`}
        </p>
      </div>
      {entries.length === 0 ? (
        <p className="empty-note">The audit log is empty. Every incident, action and approval will be recorded here.</p>
      ) : (
        <>
          <form className="filters" role="search" aria-label="Filter the audit log" onSubmit={(e) => e.preventDefault()}>
            <Select label="Actor" value={actor} set={setActor} options={opts.actors} all="All actors" name={actorName} />
            <Select label="Node" value={node} set={setNode} options={opts.nodes} all="All nodes" />
            <Select label="Event" value={event} set={setEvent} options={opts.events} all="All events" />
            <label className="filters__field filters__search">
              <span>Search</span>
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="IP, service, incident #" />
            </label>
            {filtered && (
              <button type="button" className="btn btn--small" onClick={clear}>
                Clear filters
              </button>
            )}
          </form>
          {shown.length ? (
            <AuditTable entries={shown} titleId={`${id}-t`} />
          ) : (
            <p className="empty-note">
              No entries match these filters.{" "}
              <button type="button" className="linklike" onClick={clear}>
                Clear filters
              </button>
            </p>
          )}
        </>
      )}
    </section>
  );
}

function Select({
  label,
  value,
  set,
  options,
  all,
  name = (o) => o,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  options: string[];
  all: string;
  /** Display text for an option; the value stays the stored one. */
  name?: (o: string) => string;
}) {
  return (
    <label className="filters__field">
      <span>{label}</span>
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {name(o)}
          </option>
        ))}
      </select>
    </label>
  );
}

export function RecentJobs({ jobs }: { jobs: Job[] }) {
  const id = useId();
  const running = jobs.filter((j) => j.status === "PENDING" || j.status === "CLAIMED").length;
  return (
    <section className="jobs-sec" aria-labelledby={`${id}-t`}>
      <div className="block-head">
        <h2 id={`${id}-t`} className="section-title">
          Recovery jobs
        </h2>
        <p className="section-sub">
          {jobs.length ? `${jobs.length} most recent${running ? `, ${running} in flight` : ""}. ` : ""}Jobs are actions the controller asked an agent to run.
        </p>
      </div>
      <JobsTable jobs={jobs} titleId={`${id}-t`} emptyText="No recovery jobs yet. The controller has not had to act." />
    </section>
  );
}

