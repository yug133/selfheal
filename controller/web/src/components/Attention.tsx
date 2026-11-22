// The open-incident area: quiet with an explicit all-clear when nothing is open; impossible to miss when
// something is. Answers "Is anything broken right now, and what is the system doing about it?"
import { useEffect, useRef } from "react";
import { between, clock, dur, listJoin, plural } from "../lib/format";
import {
  canApprove,
  headline,
  jobsFor,
  lastError,
  needsPerson,
  nowSentence,
  statusKind,
  statusWords,
  typeWords,
} from "../lib/incident";
import { useServerNow } from "../lib/live";
import { Link } from "../lib/router";
import { buildTimeline } from "../lib/timeline";
import type { AuditEntry, Incident, Job, NodeView, Overview } from "../lib/types";
import { ApproveControl } from "./ApproveControl";
import { LogText } from "./LogText";
import { Shape, StatusMark } from "./StatusMark";
import { Track, TrackKey } from "./Track";
import "./Attention.css";

const ORDER: Record<string, number> = { fail: 0, attn: 1, offline: 1, progress: 2, ok: 3, nodata: 3 };

export function Attention({ ov }: { ov: Overview }) {
  const seen = useRef<Set<number> | null>(null);
  if (seen.current === null) seen.current = new Set(ov.active.map((i) => i.id));
  const fresh = ov.active.filter((i) => !seen.current!.has(i.id)).map((i) => i.id);
  // Mark new ones as seen after this render so they animate once.
  useEffect(() => {
    fresh.forEach((id) => seen.current!.add(id));
  });

  if (ov.active.length === 0) return <AllClear ov={ov} />;

  const sorted = [...ov.active].sort((a, b) => ORDER[statusKind(a)] - ORDER[statusKind(b)] || b.id - a.id);
  const mine = sorted.filter(needsPerson).length;
  const handling = sorted.length - mine;
  const title =
    mine && !handling
      ? `${plural(mine, "incident needs", "incidents need")} you`
      : !mine
        ? `${plural(handling, "incident", "incidents")} open, recovery in progress`
        : `${mine} ${mine === 1 ? "needs" : "need"} you, ${handling} recovering`;
  const tones = new Set(sorted.filter(needsPerson).map((i) => (statusKind(i) === "fail" ? "fail" : "attn")));

  return (
    <section className="attention attention--open" aria-labelledby="attention-title">
      <div className="attention__head">
        <h2 id="attention-title" className="attention__title">
          {title}
        </h2>
        <TrackKey compact now waitTone={tones.size > 1 ? "both" : tones.has("fail") ? "fail" : "attn"} />
      </div>
      <ol className="attention__list">
        {sorted.map((i) => (
          <li key={i.id}>
            <IncidentBlock incident={i} jobs={ov.jobs} audit={ov.audit} nodes={ov.nodes} isNew={fresh.includes(i.id)} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function IncidentBlock({
  incident: i,
  jobs,
  audit,
  nodes,
  isNew,
}: {
  incident: Incident;
  jobs: Job[];
  audit: AuditEntry[];
  nodes: NodeView[];
  isNew: boolean;
}) {
  const now = useServerNow();
  const kind = statusKind(i);
  const tl = buildTimeline(i, jobs, audit, now);
  // never shorter than what the timeline already knows (the clock tick can lag a just-opened incident)
  const openFor = Math.max(between(i.first_bad_at ?? i.detected_at, now), tl.end);
  const node = nodes.find((n) => n.name === i.node);
  const err = i.status === "ESCALATED" ? lastError(i, jobsFor(i, jobs)) : null;
  const headingId = `inc-${i.id}-title`;

  return (
    <article className={`iblock iblock--${kind} ${isNew ? "is-new" : ""}`} aria-labelledby={headingId}>
      <div className="iblock__top">
        <div className="iblock__state">
          <StatusMark kind={kind} size="lg">
            {statusWords(i)}
            {i.status === "ESCALATED" ? ": a person must act" : ""}
          </StatusMark>
        </div>
        <p className="iblock__open live-value">
          open for <span className="iblock__open-num">{dur(openFor, { precise: false })}</span>
        </p>
      </div>
      <h3 id={headingId} className={`iblock__headline ${needsPerson(i) ? "" : "iblock__headline--quiet"}`}>
        {headline(i)}
      </h3>
      <div className="iblock__action">
        {canApprove(i) || i.approved_by ? <ApproveControl incident={i} jobs={jobsFor(i, jobs)} /> : null}
      </div>
      <p className="iblock__meta">
        {typeWords(i.type)} on {i.node}
        {node?.ip ? ` (${node.ip})` : ""}, detected at {clock(i.detected_at)}.{" "}
        <Link href={`/incidents/${i.id}`}>Incident #{i.id}</Link>
      </p>
      <div className="iblock__body">
        <p className="iblock__now">{nowSentence(i, jobsFor(i, jobs))}</p>
        {i.observation && <p className="iblock__obs mono">{i.observation}</p>}
        {err && (
          <figure className="iblock__err">
            <figcaption>Last error ({err.source})</figcaption>
            <LogText text={err.text} maxLines={6} />
          </figure>
        )}
      </div>
      <div className="iblock__track">
        <Track
          timeline={tl}
          label={`Timeline of incident ${i.id}, ${dur(openFor, { precise: false })} since the first bad observation`}
          waitTone={kind === "fail" ? "fail" : "attn"}
        />
      </div>
    </article>
  );
}

function AllClear({ ov }: { ov: Overview }) {
  const { nodes, recent } = ov;
  const never = nodes.filter((n) => n.age == null);
  const offline = nodes.filter((n) => !n.online && n.age != null);
  const failingSvc = nodes.flatMap((n) =>
    Object.entries(n.services)
      .filter(([, s]) => n.online && s.active && s.active !== "active")
      .map(([name]) => `${name} on ${n.name}`),
  );
  const failingChecks = nodes.flatMap((n) => n.probes.filter((p) => p.ok === false).map((p) => `${p.name} check on ${n.name}`));
  const last = recent[0];

  let kind: "ok" | "attn" | "nodata" = "ok";
  let title = "All clear.";
  let detail: string;
  if (nodes.length && never.length === nodes.length) {
    kind = "nodata";
    title = "No incidents.";
    detail = `Waiting for the first report from ${listJoin(never.map((n) => n.name))}. Install and start the agent on each node.`;
  } else if (offline.length || failingSvc.length || failingChecks.length || never.length) {
    kind = "attn";
    title = "No open incidents yet.";
    const issues = [
      ...offline.map((n) => `${n.name} has not reported for ${dur(n.age ?? 0, { precise: false })}`),
      ...never.map((n) => `${n.name} has never reported`),
      ...failingSvc.map((s) => `${s} is not active`),
      ...failingChecks.map((c) => `the ${c} is failing`),
    ];
    detail = `But ${listJoin(issues)}. The controller opens an incident once the condition persists.`;
  } else {
    detail = `No open incidents. ${nodes.length} of ${nodes.length} nodes reporting, every monitored service active and every HTTP check passing.`;
  }

  return (
    <section className={`attention attention--clear attention--${kind}`} aria-labelledby="attention-title">
      <h2 id="attention-title" className="allclear__title">
        <Shape kind={kind} size={14} />
        {title}
      </h2>
      <p className="allclear__detail">{detail}</p>
      <p className="allclear__last">
        {last ? (
          <>
            Last incident: <Link href={`/incidents/${last.id}`}>#{last.id}</Link> {headline(last)}, resolved at{" "}
            {clock(last.resolved_at)}
            {last.verified_at ? `, verified healthy ${dur(between(last.first_bad_at, last.verified_at))} after it was first seen failing` : ""}.
          </>
        ) : (
          "No incidents recorded yet."
        )}
      </p>
    </section>
  );
}
