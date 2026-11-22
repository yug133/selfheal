import { useEffect, useRef, useState } from "react";
import { ApproveControl } from "../components/ApproveControl";
import { LogText } from "../components/LogText";
import { StatusMark } from "../components/StatusMark";
import { AuditTable, JobsTable } from "../components/Tables";
import { Track, TrackKey } from "../components/Track";
import { between, clock, dur, localZone } from "../lib/format";
import { canApprove, headline, nowSentence, statusKind, statusWords, typeWords } from "../lib/incident";
import { useIncidentDetail, useLive, useServerNow } from "../lib/live";
import { Link } from "../lib/router";
import { buildTimeline } from "../lib/timeline";
import type { IncidentDetail } from "../lib/types";
import { WaitingForData } from "./WaitingForData";
import "./pages.css";

export function IncidentPage({ id }: { id: number }) {
  const st = useIncidentDetail(id);
  const live = useLive();

  useEffect(() => {
    document.title = `Incident #${id}, Selfheal`;
    return () => {
      document.title = "Selfheal";
    };
  }, [id]);

  if (st.status === "loading") return <WaitingForData conn={live.conn === "unreachable" ? "unreachable" : "connecting"} what={`incident #${id}`} />;
  if (st.status === "notfound")
    return (
      <main id="main" className="page notfound" tabIndex={-1}>
        <p className="crumb">
          <Link href="/">Back to all incidents</Link>
        </p>
        <h1 className="notfound__title">No incident #{id}</h1>
        <p>The controller has no incident with that number. The link may be wrong, or the database was reset.</p>
      </main>
    );
  if (st.status === "error" && !st.data)
    return (
      <main id="main" className="page notfound" tabIndex={-1}>
        <p className="crumb">
          <Link href="/">Back to all incidents</Link>
        </p>
        <h1 className="notfound__title">Couldn't load incident #{id}</h1>
        <p>The controller answered: {st.message}. This page retries with every update from the controller.</p>
      </main>
    );
  const data = st.status === "ok" ? st.data : st.data!;
  return <IncidentView d={data} stale={st.status === "error" || live.conn === "unreachable"} />;
}

function IncidentView({ d, stale }: { d: IncidentDetail; stale: boolean }) {
  const i = d.incident;
  const now = useServerNow();
  const { overview } = useLive();
  const kind = statusKind(i);
  const tl = buildTimeline(i, d.jobs, d.audit, now);
  const resolved = i.status === "RESOLVED";
  const node = overview?.nodes.find((n) => n.name === i.node);
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => h1.current?.focus(), [i.id]);

  const openFor = between(i.first_bad_at ?? i.detected_at, resolved ? i.resolved_at : now);
  const five = tl.five;

  return (
    <main id="main" className={`page incident ${stale ? "is-stale" : ""}`}>
      <p className="crumb">
        <Link href="/">Back to all incidents</Link>
      </p>

      <header className={`ihead ihead--${kind}`}>
        <div className="ihead__state">
          <StatusMark kind={kind} size="lg">
            {statusWords(i)}
            {i.status === "ESCALATED" ? ": a person must act" : ""}
          </StatusMark>
        </div>
        <h1 ref={h1} tabIndex={-1} className="ihead__title">
          {headline(i)}
        </h1>
        <div className="ihead__action">
          {(canApprove(i) || d.can_approve) && <ApproveControl incident={i} jobs={d.jobs} />}
        </div>
        <p className="ihead__meta">
          Incident #{i.id}. {typeWords(i.type)} (<span className="mono">{i.type}</span>), severity {i.severity ?? "not set"}, on{" "}
          <span className="mono">{i.node}</span>
          {node?.ip ? ` (${node.ip})` : ""}.
        </p>
      </header>

      <section className="durations" aria-label="Key durations">
        <p>
          <span className="durations__num">{dur(between(i.first_bad_at, i.detected_at))}</span>
          <span className="durations__label">from first bad observation to detection</span>
        </p>
        <p>
          <span className="durations__num">{i.verified_at ? dur(between(i.first_bad_at, i.verified_at)) : "not yet"}</span>
          <span className="durations__label">from first bad observation to verified healthy</span>
        </p>
        <p>
          <span className="durations__num live-value">{dur(openFor, { precise: resolved })}</span>
          <span className="durations__label">{resolved ? "from first bad observation to resolved" : "open so far"}</span>
        </p>
      </section>

      <section className="itrack" aria-labelledby="tl-title">
        <h2 id="tl-title" className="section-title">
          Timeline
        </h2>
        <TrackKey
          waitTone={i.status === "ESCALATED" || d.audit.some((a) => a.event === "incident_escalated") ? "fail" : "attn"}
          cleared={tl.moments.some((m) => m.shape === "cleared")}
          now={!resolved}
        />
        <Track
          timeline={tl}
          label={`Timeline of incident ${i.id}`}
          waitTone={i.status === "ESCALATED" || d.audit.some((a) => a.event === "incident_escalated") ? "fail" : "attn"}
        />
        <table className="dense moments">
          <caption className="sr-only">The five moments of incident {i.id}</caption>
          <thead>
            <tr>
              <th scope="col">Moment</th>
              <th scope="col">Local time</th>
              <th scope="col" className="num">
                Since previous
              </th>
              <th scope="col" className="num">
                Since first bad
              </th>
            </tr>
          </thead>
          <tbody>
            {five.map((m, n) => {
              const prev = five
                .slice(0, n)
                .reverse()
                .find((p) => p.at != null);
              return (
                <tr key={m.label} className={m.at == null ? "is-pending" : ""}>
                  <th scope="row">{m.label}</th>
                  <td className="mono">{m.at != null ? clock(tl.t0 + m.at * 1000) : resolved ? "did not happen" : "not yet"}</td>
                  <td className="num mono">{m.at != null && prev?.at != null && n > 0 ? `+${dur(m.at - prev.at)}` : ""}</td>
                  <td className="num mono">{m.at != null && n > 0 ? dur(m.at) : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="what" aria-labelledby="what-title">
        <h2 id="what-title" className="section-title">
          What happened
        </h2>
        <dl className="what__list">
          <dt>Observation</dt>
          <dd className="mono">{i.observation ?? "none recorded"}</dd>
          <dt>Diagnosis</dt>
          <dd>{i.diagnosis ?? "none recorded"}</dd>
          <dt>Policy action</dt>
          <dd>
            {i.action ? (
              <>
                <span className="mono">
                  {i.action} {i.target}
                </span>
                {i.attempts ? `, ${i.attempts} ${i.attempts === 1 ? "attempt" : "attempts"} made` : ", not attempted"}
                {i.approved_by ? `, approved by ${i.approved_by === "admin" ? "the administrator" : i.approved_by}` : ""}
              </>
            ) : (
              "None. This condition raises an alert only."
            )}
          </dd>
          <dt>Current state</dt>
          <dd>
            <StatusMark kind={kind}>{statusWords(i)}</StatusMark>
            {!resolved && <span className="what__now"> {nowSentence(i, d.jobs)}</span>}
            {i.note && !resolved && nowSentence(i, d.jobs) !== i.note && <span className="what__note mono">{i.note}</span>}
          </dd>
          <dt>Resolution</dt>
          <dd>{i.resolution ?? (resolved ? "Resolved without a note." : "Not resolved yet.")}</dd>
        </dl>
      </section>

      <section className="ijobs" aria-labelledby="jobs-title">
        <h2 id="jobs-title" className="section-title">
          Recovery jobs
        </h2>
        <JobsTable
          jobs={d.jobs}
          titleId="jobs-title"
          showIncident={false}
          emptyText={
            i.action
              ? i.status === "AWAITING_APPROVAL"
                ? "No job has been sent. The action is waiting for your approval."
                : "No job was sent for this incident."
              : "No jobs: there is no automatic action for this kind of incident."
          }
        />
      </section>

      <Evidence evidence={d.evidence} />

      <section className="iaudit" aria-labelledby="iaudit-title">
        <h2 id="iaudit-title" className="section-title">
          Audit trail
        </h2>
        {d.audit.length ? (
          <AuditTable entries={d.audit} showIncident={false} titleId="iaudit-title" />
        ) : (
          <p className="empty-note">No audit entries for this incident.</p>
        )}
      </section>
    </main>
  );
}

function Evidence({ evidence }: { evidence: unknown }) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState<"" | "ok" | "manual">("");
  const ev = (evidence && typeof evidence === "object" ? evidence : { value: evidence }) as Record<string, unknown>;
  const journal = Array.isArray(ev.journal_tail) ? (ev.journal_tail as string[]) : null;
  const rest = Object.fromEntries(Object.entries(ev).filter(([k]) => k !== "journal_tail"));
  const json = JSON.stringify(evidence, null, 2);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json);
      setCopied("ok");
    } catch {
      // The dashboard is plain http on the lab network, where the async clipboard API is unavailable.
      const sel = window.getSelection();
      const range = document.createRange();
      const el = document.createElement("textarea");
      el.value = json;
      el.setAttribute("readonly", "");
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand("copy");
      el.remove();
      if (!ok && pre.current && sel) {
        range.selectNodeContents(pre.current);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      setCopied(ok ? "ok" : "manual");
    }
    window.setTimeout(() => setCopied(""), 4000);
  };

  return (
    <section className="evidence" aria-labelledby="ev-title">
      <div className="block-head">
        <h2 id="ev-title" className="section-title">
          Evidence
        </h2>
        <p className="section-sub">Collected by the controller when the incident opened. Bounded in size.</p>
        <button type="button" className="btn btn--small evidence__copy" onClick={copy}>
          Copy evidence as JSON
        </button>
        <span role="status" className="evidence__copied">
          {copied === "ok" ? "Copied." : copied === "manual" ? "Selected. Press Ctrl+C to copy." : ""}
        </span>
      </div>
      {journal && (
        <figure className="evidence__journal">
          <figcaption>Journal lines ({journal.length})</figcaption>
          {journal.length > 0 && <p className="evidence__note">{journalZoneNote()}</p>}
          {journal.length ? <LogText text={journal.join("\n")} maxLines={20} /> : <p className="none">The journal had no lines for this unit.</p>}
        </figure>
      )}
      <figure className="evidence__json">
        <figcaption>{journal ? "Everything else" : "Evidence"}</figcaption>
        <pre ref={pre} className="mono evidence__pre">
          {JSON.stringify(journal ? rest : evidence, null, 2)}
        </pre>
      </figure>
    </section>
  );
}

/** The journal is raw evidence and stays in UTC as logged; say so, since every other time here is local. */
function journalZoneNote(): string {
  const z = localZone();
  return z.isUtc
    ? "Journal times are UTC as logged on the node; times elsewhere on this page are local, which is also UTC here."
    : `Journal times are UTC as logged on the node; times elsewhere on this page are local (${z.label}).`;
}
