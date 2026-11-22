// Everything the UI says about an incident is derived here from the incident's own data, so the
// overview and the incident page always use the same words.
import type { Incident, IncidentStatus, Job } from "./types";
import { dur, lastLine, ms } from "./format";

export type Kind = "ok" | "nodata" | "offline" | "progress" | "attn" | "fail";

const TYPE_WORDS: Record<string, string> = {
  SERVICE_FAILED: "Service failed",
  SERVICE_STOPPED: "Service stopped",
  APP_UNHEALTHY: "App not answering",
  SSH_BRUTEFORCE: "SSH brute force",
  NODE_UNREACHABLE: "Node not reporting",
  CPU_HIGH: "High CPU",
  MEM_HIGH: "High memory use",
  DISK_HIGH: "Disk nearly full",
};

export function typeWords(type: string): string {
  return TYPE_WORDS[type] ?? type;
}

/** One-line description of what broke, in plain words. */
export function headline(i: Incident): string {
  switch (i.type) {
    case "SERVICE_FAILED":
      return `${i.target} on ${i.node} failed`;
    case "SERVICE_STOPPED":
      return `${i.target} on ${i.node} was stopped`;
    case "APP_UNHEALTHY":
      return `${i.target} on ${i.node} is running but not answering`;
    case "SSH_BRUTEFORCE":
      return `SSH brute force against ${i.node} from ${i.target}`;
    case "NODE_UNREACHABLE":
      return `${i.node} stopped reporting`;
    case "CPU_HIGH":
      return `CPU on ${i.node} has stayed high`;
    case "MEM_HIGH":
      return `Memory on ${i.node} has stayed high`;
    case "DISK_HIGH":
      return `Disk on ${i.node} is nearly full`;
    default:
      return `${typeWords(i.type)}: ${i.target} on ${i.node}`;
  }
}

export function isAlertOnly(i: Incident): boolean {
  return !i.action;
}

/** True when the incident is waiting for a person (as opposed to being handled by the system). */
export function needsPerson(i: Incident): boolean {
  return i.status === "AWAITING_APPROVAL" || i.status === "ESCALATED" || (i.status === "OPEN" && isAlertOnly(i));
}

/** Mirrors the controller's can_approve rule (app.py incident_detail). */
export function canApprove(i: Incident): boolean {
  return (i.status === "AWAITING_APPROVAL" || i.status === "ESCALATED") && !!i.action;
}

export function statusKind(i: Incident): Kind {
  switch (i.status) {
    case "RESOLVED":
      return "ok";
    case "ESCALATED":
      return "fail";
    case "AWAITING_APPROVAL":
      return "attn";
    case "OPEN":
      if (isAlertOnly(i)) return i.severity === "high" ? "fail" : "attn";
      return "progress";
    default:
      return "progress";
  }
}

const STATUS_WORDS: Record<IncidentStatus, string> = {
  OPEN: "Open",
  AWAITING_APPROVAL: "Waiting for approval",
  RECOVERING: "Recovering",
  VERIFYING: "Verifying",
  ESCALATED: "Escalated",
  RESOLVED: "Resolved",
};

export function statusWords(i: Incident): string {
  // The mark for an alert comes from its severity (statusKind: high = fail triangle, else attn diamond),
  // so the words name the severity too.
  if (i.status === "OPEN" && isAlertOnly(i)) return i.severity ? `${capital(i.severity)}-severity alert, no automatic action` : "Alert, no automatic action";
  if (i.status === "OPEN" && i.note?.startsWith("Waiting: node is not reporting")) return "Open, waiting for the node";
  if (i.status === "OPEN" && i.note?.startsWith("Cooldown")) return "Open, in cooldown";
  if (i.status === "OPEN" && /^Attempt \d+ failed/.test(i.note ?? "")) return "Open, retrying";
  return STATUS_WORDS[i.status] ?? i.status;
}

/** Strips the engine's "Escalated to administrator." prefix. */
export function escalationReason(i: Incident): string {
  return (i.note ?? "").replace(/^Escalated to administrator\.\s*/, "").trim();
}

export function isBreakerEscalation(i: Incident): boolean {
  return i.status === "ESCALATED" && /^Circuit breaker open/.test(escalationReason(i));
}

/** Parses "Attempt 2 failed: <reason>. All 2 attempts used." */
export function exhaustedAttempts(i: Incident): { attempt: number; max: number; reason: string } | null {
  const m = /^Attempt (\d+) failed: ([\s\S]*)\. All (\d+) attempts used\.$/.exec(escalationReason(i));
  if (!m) return null;
  return { attempt: Number(m[1]), reason: m[2], max: Number(m[3]) };
}

const FAILED_JOB = new Set(["FAILED", "REJECTED", "EXPIRED", "LOST"]);

export function jobsFor(i: Incident, jobs: Job[]): Job[] {
  return jobs.filter((j) => j.incident_id === i.id).sort((a, b) => ms(a.created_at) - ms(b.created_at));
}

export function lastFailedJob(i: Incident, jobs: Job[]): Job | undefined {
  return jobsFor(i, jobs).filter((j) => FAILED_JOB.has(j.status)).pop();
}

/** The error line to quote for an escalated incident: last failed job's output, else the engine's reason. */
export function lastError(i: Incident, jobs: Job[]): { text: string; source: string } | null {
  const job = lastFailedJob(i, jobs);
  const ex = exhaustedAttempts(i);
  if (job && (job.output || job.exit_code != null)) {
    const parts = [`attempt ${job.attempt ?? "?"}`];
    if (job.exit_code != null) parts.push(`exit ${job.exit_code}`);
    else parts.push(job.status.toLowerCase());
    return { text: (job.output ?? "").trim() || `job ${job.status.toLowerCase()}`, source: parts.join(", ") };
  }
  if (ex) {
    // "job failed (exit 1): nginx: [emerg] ..." -> keep the part after the job summary
    const m = /^job (\w+) \(exit ([^)]*)\): ([\s\S]*)$/.exec(ex.reason);
    if (m) return { text: m[3], source: `attempt ${ex.attempt}, exit ${m[2]}` };
    return { text: ex.reason, source: `attempt ${ex.attempt}` };
  }
  return null;
}

function actionVerb(action: string | null): { noun: string; verb: string } {
  switch (action) {
    case "restart_service":
      return { noun: "restart", verb: "restart" };
    case "block_ip":
      return { noun: "block", verb: "block" };
    default:
      return { noun: "action", verb: "run" };
  }
}

export interface ApprovalCopy {
  /** Label of the button that opens the confirmation, and of the confirming button. */
  label: string;
  /** Message shown after the controller accepts. */
  done: string;
  /** Paragraphs of the confirmation; `quote` is shown as monospace output. */
  lead: string;
  quote?: { text: string; source: string };
  after: string;
  kind: "deliberate-stop" | "breaker" | "exhausted" | "approval" | "escalated";
}

/** Confirmation copy, built from the incident's own data. See FRONTEND_BRIEF.md review notes. */
export function approvalCopy(i: Incident, jobs: Job[]): ApprovalCopy {
  const { noun } = actionVerb(i.action);
  const command = `${i.action} ${i.target}`;
  if (i.status === "AWAITING_APPROVAL") {
    const label = `Approve ${noun}`;
    const done = `${capital(noun)} approved.`;
    if (i.type === "SERVICE_STOPPED") {
      return {
        kind: "deliberate-stop",
        label,
        done,
        lead:
          `${i.target} on ${i.node} was stopped cleanly (Result=success). That usually means someone stopped it ` +
          `on purpose, so the system did not restart it on its own.`,
        after: `Restart ${i.target} on ${i.node} now? The system runs ${command}, then checks from outside the node that it answers.`,
      };
    }
    return {
      kind: "approval",
      label,
      done,
      lead: `Policy needs your approval before the system runs ${command} on ${i.node}.`,
      after: `Run it now? The system then verifies the result from outside the node.`,
    };
  }

  const label = "Retry once";
  const done = "Retry approved.";
  if (isBreakerEscalation(i)) {
    const m = /^Circuit breaker open: (\d+) automatic recoveries of (.+?) on (.+?) in the last (\d+)s/.exec(
      escalationReason(i),
    );
    const why = m
      ? `there were already ${m[1]} automatic recoveries of ${m[2]} on ${m[3]} in the last ${dur(Number(m[4]), { precise: false })}`
      : escalationReason(i);
    return {
      kind: "breaker",
      label,
      done,
      lead:
        `No ${noun} was attempted for this incident. The circuit breaker is open because ${why}, ` +
        `so the system stopped and handed this to a person to find the root cause.`,
      after: `Retry once runs ${command} on ${i.node} one time. An approved retry is not blocked by the circuit breaker.`,
    };
  }

  const ex = exhaustedAttempts(i);
  const err = lastError(i, jobs);
  if (ex || err) {
    const n = ex?.max ?? i.attempts;
    const opening =
      n <= 1 ? `The ${noun} attempt failed.` : n === 2 ? `Both ${noun} attempts failed.` : `All ${n} ${noun} attempts failed.`;
    const quote = err ? { text: lastLine(err.text) || err.text, source: err.source } : undefined;
    return {
      kind: "exhausted",
      label,
      done,
      lead: quote ? `${opening} The last one ended with:` : opening,
      quote,
      after:
        `A retry will likely fail the same way unless the cause has been fixed on ${i.node}. ` +
        `Retry once runs ${command} one more time.`,
    };
  }

  return {
    kind: "escalated",
    label,
    done,
    lead: `Escalated: ${escalationReason(i) || "the system stopped and asked for a person."}`,
    after: `Retry once runs ${command} on ${i.node} one more time.`,
  };
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Short sentence for what the system is doing right now. */
export function nowSentence(i: Incident, jobs: Job[]): string {
  if (i.status === "ESCALATED") {
    if (isBreakerEscalation(i)) return "The circuit breaker stopped automatic recovery. No attempt was made.";
    const ex = exhaustedAttempts(i);
    if (ex) {
      const n = ex.max;
      return n === 2
        ? "Both attempts failed, so the system stopped trying."
        : `All ${n} attempts failed, so the system stopped trying.`;
    }
    return escalationReason(i);
  }
  if (i.status === "AWAITING_APPROVAL" && i.type === "SERVICE_STOPPED") {
    return "Stopped cleanly, so it may have been on purpose. The system will not restart it without your approval.";
  }
  if (i.status === "RECOVERING") {
    const j = jobsFor(i, jobs).pop();
    return j ? `Attempt ${j.attempt ?? i.attempts}: ${j.action} ${j.target} sent to ${j.node}, ${j.status.toLowerCase()}.` : i.note ?? "";
  }
  return i.note ?? "";
}
