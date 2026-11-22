// Turns an incident (plus its jobs and audit entries, when known) into the moments and segments
// drawn on the recovery track. All positions are seconds since the first bad observation.
import type { AuditEntry, Incident, Job } from "./types";
import { ms } from "./format";

export type MomentShape = "tick" | "diamond" | "cross" | "ring" | "dot" | "triangle" | "square" | "now" | "cleared";

export interface Moment {
  key: string;
  label: string;
  at: number; // seconds since t0
  shape: MomentShape;
}

export type SegmentKind = "detect" | "recover" | "wait" | "cleared";

export interface Segment {
  from: number;
  to: number;
  kind: SegmentKind;
  open?: boolean; // still running (extends to now)
}

export interface Timeline {
  t0: number; // epoch ms of first bad observation
  end: number; // seconds: right edge of the data
  moments: Moment[];
  segments: Segment[];
  resolved: boolean;
  /** The five moments the brief asks for, for tables and text alternatives (null = did not happen yet). */
  five: { label: string; at: number | null }[];
  detectAfter: number | null;
  verifiedAfter: number | null;
}

export function buildTimeline(i: Incident, jobs: Job[], audit: AuditEntry[], nowMs: number): Timeline {
  const t0 = Number.isFinite(ms(i.first_bad_at)) ? ms(i.first_bad_at) : ms(i.detected_at);
  const s = (iso: string | null | undefined) => {
    const t = ms(iso);
    return Number.isFinite(t) ? Math.max(0, (t - t0) / 1000) : null;
  };
  const resolved = i.status === "RESOLVED";

  const detected = s(i.detected_at) ?? 0;
  const firstAction = s(i.action_started_at);
  const verified = s(i.verified_at);
  const resolvedAt = s(i.resolved_at);

  const mine = audit.filter((a) => a.incident_id === i.id);
  const firstEvent = (ev: string) => mine.filter((a) => a.event === ev).sort((a, b) => ms(a.ts) - ms(b.ts));
  const escalations = firstEvent("incident_escalated").map((a) => s(a.ts)!);
  const approvals = firstEvent("action_approved").map((a) => s(a.ts)!);
  const myJobs = jobs.filter((j) => j.incident_id === i.id).sort((a, b) => ms(a.created_at) - ms(b.created_at));

  const moments: Moment[] = [{ key: "first", label: "First bad observation", at: 0, shape: "tick" }];
  moments.push({ key: "detected", label: "Detected", at: detected, shape: "diamond" });
  if (firstAction != null) moments.push({ key: "action", label: "First action sent", at: firstAction, shape: "square" });
  for (const j of myJobs) {
    const done = s(j.completed_at);
    if (done == null) continue;
    const failed = j.status !== "SUCCEEDED";
    moments.push({
      key: `job-${j.id}`,
      label: failed
        ? `Attempt ${j.attempt ?? "?"} ${j.status.toLowerCase()}${j.exit_code != null ? ` (exit ${j.exit_code})` : ""}`
        : `Attempt ${j.attempt ?? "?"} done on the node`,
      at: done,
      shape: failed ? "cross" : "ring",
    });
  }
  escalations.forEach((at, n) => moments.push({ key: `esc-${n}`, label: "Escalated to a person", at, shape: "triangle" }));
  approvals.forEach((at, n) => moments.push({ key: `appr-${n}`, label: "Approved by administrator", at, shape: "square" }));
  if (verified != null) moments.push({ key: "verified", label: "Verified healthy", at: verified, shape: "dot" });
  if (resolvedAt != null && (verified == null || Math.abs(resolvedAt - verified) > 0.5)) {
    moments.push(
      verified == null
        ? { key: "resolved", label: "Condition cleared (not verified by the system)", at: resolvedAt, shape: "cleared" }
        : { key: "resolved", label: "Resolved", at: resolvedAt, shape: "dot" },
    );
  }
  // "Now" is never before something we already know happened: the client tick lags up to 1 s and the
  // first overview of a new incident can arrive with detected_at a moment ahead of our idea of now.
  const now = Math.max(0, (nowMs - t0) / 1000, ...moments.map((m) => m.at));
  if (!resolved) moments.push({ key: "now", label: "Now", at: now, shape: "now" });
  moments.sort((a, b) => a.at - b.at);

  const end = resolved ? (resolvedAt ?? verified ?? detected) : now;
  const segments: Segment[] = [{ from: 0, to: detected, kind: "detect" }];

  // Periods where the system was waiting for a person: approval holds, and escalations until approved/now.
  const waits: [number, number, boolean][] = [];
  if (i.status === "AWAITING_APPROVAL") waits.push([detected, now, true]);
  // alert-only incidents: nothing automatic happens, a person has to look
  if (!i.action) waits.push([detected, resolved ? (resolvedAt ?? detected) : now, !resolved]);
  if (i.type === "SERVICE_STOPPED" || i.approved_by) {
    // approval-held incidents: wait from detection until the approval (or the first action)
    const until = approvals[0] ?? firstAction;
    if (until != null && i.status !== "AWAITING_APPROVAL" && escalations.length === 0) waits.push([detected, until, false]);
  }
  escalations.forEach((e, n) => {
    const until = approvals.find((a) => a >= e);
    if (until != null) waits.push([e, until, false]);
    else if (i.status === "ESCALATED" && n === escalations.length - 1) waits.push([e, now, true]);
    else if (resolved && n === escalations.length - 1 && resolvedAt != null) waits.push([e, resolvedAt, false]);
  });
  if (i.status === "ESCALATED" && escalations.length === 0) {
    // escalation time unknown (audit not loaded): wait from the last thing we know about
    const lastKnown = Math.max(detected, ...moments.filter((m) => m.key.startsWith("job-")).map((m) => m.at));
    waits.push([lastKnown, now, true]);
  }
  waits.sort((a, b) => a[0] - b[0]);

  // Fill [detected, end] with recover segments, cut out by the waits.
  const recoverEnd = resolved ? (verified ?? resolvedAt ?? detected) : now;
  let cursor = detected;
  for (const [a, b, open] of waits) {
    if (a > cursor) segments.push({ from: cursor, to: a, kind: "recover" });
    segments.push({ from: a, to: b, kind: "wait", open });
    cursor = Math.max(cursor, b);
  }
  if (recoverEnd > cursor) {
    segments.push({
      from: cursor,
      to: recoverEnd,
      kind: resolved && verified == null ? "cleared" : "recover",
      open: !resolved,
    });
  }

  const five = [
    { label: "First bad observation", at: 0 },
    { label: "Detected", at: detected },
    { label: "First action", at: firstAction },
    { label: "Verified healthy", at: verified },
    { label: "Resolved", at: resolvedAt },
  ];

  return {
    t0,
    end,
    moments,
    segments: segments.filter((g) => g.to - g.from > 0 || g.kind === "detect"),
    resolved,
    five,
    detectAfter: detected,
    verifiedAfter: verified,
  };
}

/** Shortest axis a track draws, in seconds. */
export const MIN_AXIS_S = 5;

/**
 * Seconds at the right edge of a track drawn on its own scale: the elapsed time, the last moment, or 5 s,
 * whichever is longest. A just-opened incident (elapsed ~0) still gets ticks and every shape on screen.
 */
export function axisSpan(tl: Timeline): number {
  return Math.max(tl.end, ...tl.moments.map((m) => m.at), MIN_AXIS_S);
}

/** Pleasant tick step for an axis spanning `max` seconds. */
export function tickStep(max: number, maxTicks = 7): number {
  // Past a minute, step in 30 s multiples so labels read "1 min", "1.5 min", "2 min".
  const steps = max > 60 ? [30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400] : [1, 2, 5, 10, 15, 30, 60];
  for (const st of steps) if (max / st <= maxTicks) return st;
  return 86400;
}

export function tickLabel(sec: number): string {
  if (sec === 0) return "0 s";
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return sec % 60 === 0 ? `${sec / 60} min` : `${(sec / 60).toFixed(1)} min`;
  return `${(sec / 3600).toFixed(sec % 3600 === 0 ? 0 : 1)} h`;
}
