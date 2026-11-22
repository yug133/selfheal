// Recent recoveries with their two durations, drawn on one shared scale so detection and recovery
// times are comparable across incidents. It is a real table: the numbers are the text alternative.
import { between, clock, dur, listJoin } from "../lib/format";
import { headline, typeWords } from "../lib/incident";
import { Link } from "../lib/router";
import { buildTimeline, tickLabel, tickStep } from "../lib/timeline";
import type { AuditEntry, Incident, Job } from "../lib/types";
import { useWidth } from "../lib/useWidth";
import { Track, TrackKey } from "./Track";
import "./RecoveryTimes.css";

function median(v: number[]): number | null {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function RecoveryTimes({ recent, jobs, audit }: { recent: Incident[]; jobs: Job[]; audit: AuditEntry[] }) {
  // Only incidents the system acted on; alert-only incidents (node not reporting, high CPU...) have no recovery.
  const acted = recent.filter((i) => !!i.action);
  const alerts = recent.length - acted.length;
  const rows = acted.map((i) => ({
    i,
    tl: buildTimeline(i, jobs, audit, Date.parse(i.resolved_at ?? i.updated_at ?? i.detected_at)),
    detect: between(i.first_bad_at, i.detected_at),
    verify: i.verified_at ? between(i.first_bad_at, i.verified_at) : null,
  }));
  // Medians describe the automatic path only. Recoveries that waited for a person (approval, or an
  // escalation someone dealt with) stay in the table but would skew the medians by minutes.
  const escalated = (i: Incident) =>
    /escalation/i.test(i.resolution ?? "") || audit.some((a) => a.incident_id === i.id && a.event === "incident_escalated");
  const approved = rows.filter((r) => !!r.i.approved_by);
  const escalatedOnly = rows.filter((r) => !r.i.approved_by && escalated(r.i));
  const auto = rows.filter((r) => !r.i.approved_by && !escalated(r.i));
  const autoVerified = auto.filter((r) => r.verify != null);
  const mDetect = median(auto.map((r) => r.detect).filter(Number.isFinite));
  const mVerify = median(autoVerified.map((r) => r.verify!));
  const excluded = [
    approved.length ? `${approved.length}\u00a0approved by a person` : "",
    escalatedOnly.length ? `${escalatedOnly.length}\u00a0escalated to a person` : "",
  ].filter(Boolean);
  const nExcluded = approved.length + escalatedOnly.length;

  // Shared scale. Recoveries that waited for a person can take minutes; cap the scale so the automatic
  // ones stay readable, and draw those as broken bars with their real value written out.
  const longest = Math.max(10, ...rows.map((r) => r.tl.end));
  const cap = mVerify != null && longest > Math.max(30, mVerify * 4) ? Math.max(30, Math.ceil((mVerify * 3) / 10) * 10) : longest;
  const step = tickStep(cap, 6);
  const scale = Math.ceil(cap / step) * step;

  return (
    <section className="recov" aria-labelledby="recov-title">
      <div className="block-head">
        <h2 id="recov-title" className="section-title">
          Time to detect and to verify
        </h2>
        <p className="section-sub">
          {rows.length ? `${rows.length} most recent recoveries, measured from the first bad observation.` : ""}
          {alerts ? ` ${alerts} resolved ${alerts === 1 ? "alert" : "alerts"} with no automatic action ${alerts === 1 ? "is" : "are"} not shown.` : ""}
        </p>
      </div>

      {rows.length === 0 ? (
        <p className="empty-note">
          No recoveries yet. They appear here once the system has acted on an incident and it is resolved. To see one,
          inject a fault from the laptop: <code>experiments/inject.sh crash-nginx node1</code>
        </p>
      ) : (
        <>
          <TrackKey compact waitTone={rows.some((r) => r.tl.segments.some((g) => g.kind === "wait") && r.i.resolution?.includes("escalation")) ? "both" : "attn"} cleared={rows.some((r) => r.verify == null)} />
          <div className="recov__axis-mobile">
            <Axis scale={scale} step={step} />
          </div>
          <table className="dense recov__table">
            <caption className="sr-only">
              Detection and recovery times of recent incidents, in seconds from the first bad observation
            </caption>
            <thead>
              <tr>
                <th scope="col">Incident</th>
                <th scope="col" className="recov__axis-h">
                  <span className="sr-only">Timeline</span>
                  <Axis scale={scale} step={step} />
                </th>
                <th scope="col" className="num">
                  Detected
                </th>
                <th scope="col" className="num">
                  Verified
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ i, tl, detect, verify }) => (
                <tr key={i.id} className="recov__row">
                  <th scope="row" className="recov__inc">
                    <Link href={`/incidents/${i.id}`} aria-label={`Incident ${i.id}: ${headline(i)}`}>
                      #{i.id}
                    </Link>{" "}
                    <span className="mono">{i.target}</span> <span className="recov__where">on {i.node}</span>
                    <span className="recov__type">
                      {typeWords(i.type)}
                      {i.approved_by ? ", approved by a person" : ""}
                    </span>
                    <span className="recov__tip" role="tooltip">
                      First bad {clock(i.first_bad_at)}, detected {clock(i.detected_at)}
                      {i.verified_at ? `, verified ${clock(i.verified_at)}` : `, cleared ${clock(i.resolved_at)}`}
                    </span>
                  </th>
                  <td className="recov__bar" aria-hidden="true">
                    <Track timeline={tl} max={scale} axis={false} interactive={false} label="" />
                  </td>
                  <td className="num recov__v">{Number.isFinite(detect) ? dur(detect) : ""}</td>
                  <td className="num recov__v recov__v--strong">
                    {verify != null ? dur(verify) : <span className="recov__unverified">not verified, cleared by itself</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="recov__summary">
            {auto.length ? (
              <>
                Median of {auto.length} automatic {auto.length === 1 ? "recovery" : "recoveries"}: detected after{" "}
                {mDetect != null ? <Num text={dur(mDetect)} /> : "n/a"}, verified healthy after {mVerify != null ? <Num text={dur(mVerify)} /> : "n/a"}
                {autoVerified.length < auto.length ? ` (${autoVerified.length} of ${auto.length} verified)` : ""}.
              </>
            ) : (
              "No automatic recoveries yet, so there is no median."
            )}
            {nExcluded ? ` ${listJoin(excluded)} ${nExcluded === 1 ? "is" : "are"} listed but not counted.` : ""}
            {scale < longest ? ` Bars longer than ${tickLabel(scale)} are cut; their full time is in the Verified column.` : ""}
          </p>
        </>
      )}
    </section>
  );
}

/** A duration with its numbers in mono and its units in the text face, so "1.9 s" has a normal space. */
function Num({ text }: { text: string }) {
  return (
    <strong className="recov__num">
      {text.split(/(\u00a0\S+)/).map((part, n) => (n % 2 ? <span key={n} className="recov__unit">{part}</span> : part))}
    </strong>
  );
}

function Axis({ scale, step }: { scale: number; step: number }) {
  const [ref, w] = useWidth<HTMLDivElement>(240);
  const inner = Math.max(40, w - 16);
  const ticks: number[] = [];
  for (let t = 0; t <= scale + 1e-6; t += step) ticks.push(t);
  return (
    <div ref={ref} className="recov__axis" aria-hidden="true">
      <svg width={w} height={18}>
        {ticks.map((t) => {
          const x = 6 + (t / scale) * inner;
          return (
            <g key={t} transform={`translate(${x},0)`}>
              <text y={10} textAnchor={t === 0 ? "start" : "middle"} dx={t === 0 ? -2 : 0}>
                {tickLabel(t)}
              </text>
              <line y1={13} y2={18} />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
