// Mock data for `npm run dev:mock`. Every scenario starts from the real responses captured in
// controller/web-fixtures; anything added on top is marked synthetic and follows engine.py's wording.
// Dev server only: never imported by the app, never in `npm run build`.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AuditEntry, Incident, IncidentDetail, Job, MetricPoint, NodeView, Overview } from "../src/lib/types";

const FIX = resolve(process.cwd(), "../web-fixtures");
const OWN = resolve(process.cwd(), "mock/fixtures");
const read = <T>(dir: string, f: string): T => JSON.parse(lab(readFileSync(resolve(dir, f), "utf8"))) as T;

// The fixtures were captured from a controller probing port-forwarded test nodes (127.0.0.1:1808x).
// Show the lab's real node addresses instead, as every synthetic scenario does. The files stay as captured.
const LAB_URLS: [string, string][] = [
  ["http://127.0.0.1:18081/", "http://192.168.122.11/"],
  ["http://127.0.0.1:18082/", "http://192.168.122.11/"],
  ["http://127.0.0.1:18083/", "http://192.168.122.12/"],
];
function lab(json: string): string {
  return LAB_URLS.reduce((t, [from, to]) => t.split(from).join(to), json);
}

/** Agents report every 3 s; an open incident's observation counts the bad reports since its first one. */
const REPORT_S = 3;
function withReportCount(i: Incident, nowFixture: number): Incident {
  if (i.status === "RESOLVED" || !i.observation || !i.first_bad_at) return i;
  const openS = Math.max(0, (nowFixture - Date.parse(i.first_bad_at)) / 1000);
  const n = Math.max(2, Math.floor(openS / REPORT_S) + 1);
  return { ...i, observation: i.observation.replace(/\(\d+ consecutive reports\)/, `(${n} consecutive reports)`) };
}
const clone = <T>(v: T): T => structuredClone(v);

export interface World {
  /** Fixture-time "now" (ms) at the moment the scenario was loaded. */
  now: number;
  nodes: NodeView[];
  incidents: Incident[];
  jobs: Job[];
  audit: AuditEntry[];
  metrics: Record<string, MetricPoint[]>;
  /** Extra evidence for incidents whose diagnostics column is not enough. */
  evidence: Record<number, unknown>;
  flags: { stream: "ok" | "down"; api: "ok" | "down"; approve: "ok" | "fail409" };
  /** Seconds since the last report, for offline nodes, at load time. */
  offlineAge: Record<string, number>;
}

export const iso = (t: number) => new Date(t).toISOString().replace("Z", "+00:00");
const T = (hms: string) => Date.parse(`2026-11-20T${hms}+00:00`);

// ------------------------------------------------------------------------------- captured fixtures
const overview = read<Overview>(FIX, "overview.json");
const details = [1, 2, 3, 4].map((n) => read<IncidentDetail>(FIX, `incident-${n}.json`));
const breaker = read<IncidentDetail>(OWN, "incident-8-circuit-breaker.json");
const metrics1 = read<{ points: MetricPoint[] }>(FIX, "metrics-node1.json").points;
const metrics2 = read<{ points: MetricPoint[] }>(FIX, "metrics-node2.json").points;

function uniqBy<T>(xs: T[], key: (x: T) => string | number): T[] {
  const m = new Map<string | number, T>();
  xs.forEach((x) => m.set(key(x), x));
  return [...m.values()];
}

function base(): World {
  return {
    now: Date.parse(overview.now),
    nodes: clone(overview.nodes),
    incidents: clone([...overview.active, ...overview.recent]),
    jobs: uniqBy(clone([...overview.jobs, ...details.flatMap((d) => d.jobs)]), (j) => j.id),
    audit: uniqBy(clone([...overview.audit, ...details.flatMap((d) => d.audit)]), (a) => a.id),
    metrics: { node1: clone(metrics1), node2: clone(metrics2) },
    evidence: {},
    flags: { stream: "ok", api: "ok", approve: "ok" },
    offlineAge: {},
  };
}

// ------------------------------------------------------------------------------------ helpers
const healthySvc = { active: "active", sub: "running", result: "success", exec_main_status: "0", main_pid: 812, n_restarts: "0", diagnostics: [] };

function heal(w: World, node: string) {
  const n = w.nodes.find((x) => x.name === node)!;
  for (const k of Object.keys(n.services)) n.services[k] = { ...healthySvc };
  n.probes = n.probes.map((p) => ({ ...p, ok: true, text: "HTTP 200", latency: p.name === "app" ? 9 : 4 }));
}

let auditId = 100;
function audit(w: World, ts: number, actor: string, event: string, node: string, incident: number | null, details: object) {
  w.audit.push({ id: ++auditId, ts: iso(ts), actor, event, node, incident_id: incident, details: JSON.stringify(details) });
}

let jobN = 0;
function jobId() {
  jobN += 1;
  return `${(0x5a1f0000 + jobN * 7919).toString(16)}e4b1c0d94a2f8e7c6b5a49382716`.slice(0, 32);
}

/** A resolved, automatically recovered incident with its job and audit trail (synthetic). */
function autoRecovery(
  w: World,
  o: { id: number; node: string; type: string; target: string; firstBad: number; detectAfter: number; verifyAfter: number; obs: string; diag: string; action?: string; resolution: string; diagnostics?: object },
) {
  const fb = o.firstBad;
  const det = fb + o.detectAfter * 1000;
  const ver = fb + o.verifyAfter * 1000;
  const action = o.action ?? "restart_service";
  const id = jobId();
  w.incidents.push({
    id: o.id, node: o.node, type: o.type, target: o.target, severity: "high", status: "RESOLVED",
    first_bad_at: iso(fb), detected_at: iso(det), updated_at: iso(ver), action_started_at: iso(det),
    verified_at: iso(ver), resolved_at: iso(ver), observation: o.obs, diagnosis: o.diag, action, attempts: 1,
    approved_by: null, note: "The node reports the action succeeded. The controller is now verifying independently.",
    resolution: o.resolution, next_action_at: null, verify_deadline: null,
    ...(o.diagnostics ? { diagnostics: JSON.stringify(o.diagnostics) } : {}),
  } as Incident);
  const claimed = det + 900;
  const done = claimed + 40;
  w.jobs.push({
    id, incident_id: o.id, node: o.node, action, target: o.target, attempt: 1, initiated_by: "engine", status: "SUCCEEDED",
    created_at: iso(det), claimed_at: iso(claimed), completed_at: iso(done), exit_code: 0,
    output: action === "block_ip" ? `blocked ${o.target} on 22/tcp` : "post-action state: active/running",
  });
  audit(w, det + 3, "engine", "incident_opened", o.node, o.id, { type: o.type, target: o.target, observation: o.obs });
  audit(w, det + 8, "engine", "job_dispatched", o.node, o.id, { job: id, action, target: o.target, attempt: 1 });
  audit(w, claimed, "agent", "job_claimed", o.node, o.id, { job: id, action, target: o.target });
  audit(w, done, "agent", "job_succeeded", o.node, o.id, { job: id, action, target: o.target, exit_code: 0 });
  audit(w, ver + 3, "engine", "incident_resolved", o.node, o.id, { resolution: o.resolution, verified: true });
}

const NGINX_KILLED_OBS = "nginx: ActiveState=failed, SubState=failed, Result=signal, exit status=9 (2 consecutive reports).";
const NGINX_KILLED_DIAG = "Likely cause: the main process was killed by a signal (a crash or kill -9).";

/** The four fixture incidents, all finished: #3 approved and restarted, #4 fixed by hand (reset.sh). */
function settled(w: World) {
  const i3 = w.incidents.find((i) => i.id === 3)!;
  const i4 = w.incidents.find((i) => i.id === 4)!;
  const appr = T("07:02:58.410");
  const id = jobId();
  Object.assign(i3, {
    status: "RESOLVED", approved_by: "admin", action_started_at: iso(appr + 600), attempts: 1,
    verified_at: iso(T("07:03:01.630")), resolved_at: iso(T("07:03:01.630")), updated_at: iso(T("07:03:01.630")),
    note: "The node reports the action succeeded. The controller is now verifying independently.",
    resolution: "Recovered after administrator approval. Verified: systemd reports nginx active and HTTP checks ['web', 'app'] pass from the controller.",
  });
  audit(w, appr, "admin", "action_approved", "node1", 3, { action: "restart_service", target: "nginx", previous_status: "AWAITING_APPROVAL" });
  w.jobs.push({
    id, incident_id: 3, node: "node1", action: "restart_service", target: "nginx", attempt: 1, initiated_by: "admin",
    status: "SUCCEEDED", created_at: iso(appr + 600), claimed_at: iso(appr + 1500), completed_at: iso(appr + 1560), exit_code: 0,
    output: "post-action state: active/running",
  });
  audit(w, T("07:03:01.633"), "engine", "incident_resolved", "node1", 3, { resolution: i3.resolution, verified: true });
  Object.assign(i4, {
    status: "RESOLVED", resolved_at: iso(T("07:03:05.700")), updated_at: iso(T("07:03:05.700")),
    resolution: "Condition cleared after escalation (fixed manually or transient).",
  });
  audit(w, T("07:03:05.703"), "engine", "incident_resolved", "node2", 4, { resolution: i4.resolution, verified: false });
  heal(w, "node1");
  heal(w, "node2");
}

// ------------------------------------------------------------------------------------ scenarios
export const SCENARIOS = {
  incidents: "Open incidents (captured: one escalated, one waiting for approval)",
  breaker: "Escalated by the circuit breaker",
  "in-progress": "Recovery in progress, SSH brute force, CPU alert",
  healthy: "All healthy",
  "crash-demo": "Live: nginx crashes on node1 after 4 s and recovers",
  offline: "A node offline",
  empty: "Empty database, first start",
  "stream-down": "Stream disconnected (polling)",
  unreachable: "Controller unreachable (after data loaded)",
  "approve-fails": "Approve request refused by the server",
  "long-error": "Very long error text",
  "ten-nodes": "10 nodes",
} as const;
export type Scenario = keyof typeof SCENARIOS;

export function build(s: Scenario): World {
  auditId = 34; // continue after the captured audit ids so ids stay chronological
  jobN = 0;
  const w = base();
  switch (s) {
    case "incidents":
    case "approve-fails":
    case "stream-down":
    case "unreachable":
      if (s === "approve-fails") w.flags.approve = "fail409";
      if (s === "stream-down") w.flags.stream = "down";
      return w;

    case "healthy":
    case "crash-demo": {
      settled(w);
      autoRecovery(w, {
        id: 5, node: "node1", type: "SSH_BRUTEFORCE", target: "192.168.122.12", firstBad: T("07:03:24.300"),
        detectAfter: 2.4, verifyAfter: 25.1, action: "block_ip",
        obs: "6 failed SSH logins from 192.168.122.12 in 60 s (threshold 5).",
        diag: "Likely cause: a password-guessing attack from 192.168.122.12.",
        resolution: "Recovered automatically. Verified: no new failed logins from 192.168.122.12 in the 20s after the block (last at 07:03:28).",
      });
      w.now = T("07:05:00.000");
      return w;
    }

    case "breaker": {
      settled(w);
      [T("07:03:20.400"), T("07:04:10.250"), T("07:05:00.900")].forEach((fb, n) =>
        autoRecovery(w, {
          id: 5 + n, node: "node2", type: "SERVICE_FAILED", target: "nginx", firstBad: fb,
          detectAfter: [1.9, 2.3, 1.7][n], verifyAfter: [6.1, 5.4, 6.8][n], obs: NGINX_KILLED_OBS, diag: NGINX_KILLED_DIAG,
          resolution: "Recovered automatically. Verified: systemd reports nginx active and HTTP checks ['web'] pass from the controller.",
        }),
      );
      w.incidents.push(clone(breaker.incident));
      w.audit.push(...clone(breaker.audit).map((a) => ({ ...a, id: ++auditId })));
      const n2 = w.nodes.find((n) => n.name === "node2")!;
      n2.services.nginx = { active: "failed", sub: "failed", result: "signal", exec_main_status: "9", main_pid: 0, n_restarts: "0", diagnostics: [] };
      n2.probes = n2.probes.map((p) => ({ ...p, ok: false, text: "HTTP 502", latency: 22 }));
      w.now = T("07:06:20.000");
      return w;
    }

    case "in-progress": {
      settled(w);
      w.now = T("07:05:00.000");
      const now = w.now;
      // APP_UNHEALTHY, attempt 1 running on the node
      const j1 = jobId();
      w.incidents.push({
        id: 5, node: "node1", type: "APP_UNHEALTHY", target: "demo-backend", severity: "high", status: "RECOVERING",
        first_bad_at: iso(now - 4100), detected_at: iso(now - 2050), updated_at: iso(now - 2000), action_started_at: iso(now - 2050),
        verified_at: null, resolved_at: null,
        observation: "HTTP check 'app' (http://192.168.122.11/app/) failed 2 times in a row (last: HTTP 504) while systemd reports nginx, demo-backend as active.",
        diagnosis: "Likely cause: the services are running but the application is not answering correctly (a hung or overloaded upstream). systemd cannot see this state. Recovery target: demo-backend.",
        action: "restart_service", attempts: 1, approved_by: null,
        note: `Attempt 1/2: restart_service demo-backend dispatched as job ${j1.slice(0, 8)}.`, resolution: null,
      });
      w.jobs.push({ id: j1, incident_id: 5, node: "node1", action: "restart_service", target: "demo-backend", attempt: 1, initiated_by: "engine", status: "CLAIMED", created_at: iso(now - 2050), claimed_at: iso(now - 1200), completed_at: null, exit_code: null, output: null });
      audit(w, now - 2047, "engine", "incident_opened", "node1", 5, { type: "APP_UNHEALTHY", target: "demo-backend" });
      audit(w, now - 2045, "engine", "job_dispatched", "node1", 5, { job: j1, action: "restart_service", target: "demo-backend", attempt: 1 });
      audit(w, now - 1200, "agent", "job_claimed", "node1", 5, { job: j1, action: "restart_service", target: "demo-backend" });
      // SSH brute force: blocked, inside the 20 s verification window
      const j2 = jobId();
      w.incidents.push({
        id: 6, node: "node1", type: "SSH_BRUTEFORCE", target: "192.168.122.12", severity: "high", status: "VERIFYING",
        first_bad_at: iso(now - 14800), detected_at: iso(now - 12500), updated_at: iso(now - 11300), action_started_at: iso(now - 12500),
        verified_at: null, resolved_at: null,
        observation: "7 failed SSH logins from 192.168.122.12 in 60 s (threshold 5).",
        diagnosis: "Likely cause: a password-guessing attack from 192.168.122.12.",
        action: "block_ip", attempts: 1, approved_by: null,
        note: "The node reports the action succeeded. The controller is now verifying independently.", resolution: null,
      });
      w.jobs.push({ id: j2, incident_id: 6, node: "node1", action: "block_ip", target: "192.168.122.12", attempt: 1, initiated_by: "engine", status: "SUCCEEDED", created_at: iso(now - 12500), claimed_at: iso(now - 11400), completed_at: iso(now - 11330), exit_code: 0, output: "blocked 192.168.122.12 on 22/tcp" });
      audit(w, now - 12497, "engine", "incident_opened", "node1", 6, { type: "SSH_BRUTEFORCE", target: "192.168.122.12" });
      audit(w, now - 12495, "engine", "job_dispatched", "node1", 6, { job: j2, action: "block_ip", target: "192.168.122.12", attempt: 1 });
      audit(w, now - 11330, "agent", "job_succeeded", "node1", 6, { job: j2, action: "block_ip", target: "192.168.122.12", exit_code: 0 });
      // CPU alert, no automatic action
      w.incidents.push({
        id: 7, node: "node2", type: "CPU_HIGH", target: "cpu", severity: "medium", status: "OPEN",
        first_bad_at: iso(now - 47000), detected_at: iso(now - 32000), updated_at: iso(now - 32000), action_started_at: null,
        verified_at: null, resolved_at: null,
        observation: "CPU at 97 % for 10 consecutive reports (threshold 90 %).",
        diagnosis: "Sustained high CPU. The system raises an alert only; it never kills processes.",
        action: null, attempts: 0, approved_by: null, note: "Alert only: no automated action is configured for this condition.", resolution: null,
      });
      audit(w, now - 31997, "engine", "incident_opened", "node2", 7, { type: "CPU_HIGH", target: "cpu" });
      w.nodes.find((n) => n.name === "node2")!.metrics.cpu = 97.2;
      const n1 = w.nodes.find((n) => n.name === "node1")!;
      n1.probes = n1.probes.map((p) => (p.name === "app" ? { ...p, ok: false, text: "HTTP 504", latency: 4002 } : p));
      return w;
    }

    case "offline": {
      settled(w);
      w.now = T("07:05:00.000");
      const n2 = w.nodes.find((n) => n.name === "node2")!;
      n2.online = false;
      w.offlineAge.node2 = 47;
      n2.probes = n2.probes.map((p) => ({ ...p, ok: true, text: "HTTP 200", latency: 5 }));
      const now = w.now;
      w.incidents.push({
        id: 5, node: "node2", type: "NODE_UNREACHABLE", target: "agent", severity: "high", status: "OPEN",
        first_bad_at: iso(now - 47000), detected_at: iso(now - 35000), updated_at: iso(now - 35000), action_started_at: null,
        verified_at: null, resolved_at: null,
        observation: "No report from node2 for 12 s. The node still answers HTTP, so the agent has failed.",
        diagnosis: "The agent process is down or cannot reach the controller; the node itself is up.",
        action: null, attempts: 0, approved_by: null, note: "Alert only: no automated action is configured for this condition.", resolution: null,
      });
      audit(w, now - 34997, "engine", "incident_opened", "node2", 5, { type: "NODE_UNREACHABLE", target: "agent" });
      // a 25 s gap earlier (agent restarted) plus no data for the last 47 s
      w.metrics.node2 = w.metrics.node2.filter((p) => {
        const t = Date.parse(p.ts);
        return !(t > T("07:01:40") && t < T("07:02:05"));
      });
      return w;
    }

    case "empty": {
      w.incidents = [];
      w.jobs = [];
      w.audit = [];
      w.metrics = { node1: [], node2: [] };
      w.nodes = w.nodes.map((n) => ({
        ...n, online: false, age: null, hostname: null, skew: null, version: null, metrics: {},
        services: Object.fromEntries(Object.keys(n.services).map((k) => [k, {}])),
        probes: n.probes.map((p) => ({ ...p, ok: null, text: "pending", latency: null })),
      }));
      return w;
    }

    case "long-error": {
      const i4 = w.incidents.find((i) => i.id === 4)!;
      const lines = [
        "Job for nginx.service failed because the control process exited with error code.",
        'See "systemctl status nginx.service" and "journalctl -xeu nginx.service" for details.',
        "nginx: [emerg] unknown directive \"listn\" in /etc/nginx/sites-enabled/default:3",
        ...Array.from({ length: 18 }, (_, n) =>
          `2026-11-20T07:02:${String(28 + (n % 30)).padStart(2, "0")}.${String(100 + n * 7)}+00:00 node2 nginx[${1400 + n}]: 2026/11/20 07:02:28 [warn] ${1400 + n}#${1400 + n}: conflicting server name "_" on 0.0.0.0:80, ignored`,
        ),
        "/etc/nginx/sites-enabled/selfheal-demo-upstream-with-a-deliberately-long-file-name-for-testing-wrapping.conf:12:/var/lib/selfheal/really/deep/path/that/never/breaks/naturally/because/it/has/no/spaces/at/all/upstream.sock",
        "nginx: configuration file /etc/nginx/nginx.conf test failed",
      ];
      const out = lines.join("\n");
      w.jobs.filter((j) => j.incident_id === 4).forEach((j) => (j.output = out));
      i4.note = `Escalated to administrator. Attempt 2 failed: job failed (exit 1): nginx: configuration file /etc/nginx/nginx.conf test failed. All 2 attempts used.`;
      i4.observation = `${i4.observation} ${"Unit nginx.service entered failed state; ".repeat(4)}`;
      return w;
    }

    case "ten-nodes": {
      settled(w);
      w.now = T("07:05:00.000");
      const tmpl = w.nodes;
      for (let n = 3; n <= 10; n++) {
        const src = clone(tmpl[n % 2]);
        src.name = `node${n}`;
        src.hostname = src.name;
        src.ip = `192.168.122.${10 + n}`;
        src.metrics = { ...src.metrics, cpu: 4 + ((n * 17) % 40), mem: 30 + ((n * 13) % 45), disk: 20 + ((n * 23) % 60) };
        w.nodes.push(src);
        w.metrics[src.name] = (n % 2 ? metrics1 : metrics2).map((p) => ({ ...p, cpu: (p.cpu ?? 0) * (0.4 + n / 10), mem: Math.min(99, (p.mem ?? 0) + n * 3) }));
      }
      const n4 = w.nodes.find((n) => n.name === "node4")!;
      n4.metrics.disk = 93;
      const n7 = w.nodes.find((n) => n.name === "node7")!;
      n7.online = false;
      w.offlineAge.node7 = 95;
      const now = w.now;
      w.incidents.push({
        id: 5, node: "node4", type: "DISK_HIGH", target: "disk", severity: "high", status: "OPEN",
        first_bad_at: iso(now - 64000), detected_at: iso(now - 61000), updated_at: iso(now - 61000), action_started_at: null,
        verified_at: null, resolved_at: null, observation: "Disk at 93 % for 2 consecutive reports (threshold 90 %).",
        diagnosis: "The root file system is nearly full. Data is never deleted automatically.",
        action: null, attempts: 0, approved_by: null, note: "Alert only: no automated action is configured for this condition.", resolution: null,
      });
      w.incidents.push({
        id: 6, node: "node7", type: "NODE_UNREACHABLE", target: "agent", severity: "high", status: "OPEN",
        first_bad_at: iso(now - 95000), detected_at: iso(now - 83000), updated_at: iso(now - 83000), action_started_at: null,
        verified_at: null, resolved_at: null, observation: "No report from node7 for 12 s, and its HTTP checks fail too: the node itself may be down.",
        diagnosis: "The node is not answering. Check the VM.", action: null, attempts: 0, approved_by: null,
        note: "Alert only: no automated action is configured for this condition.", resolution: null,
      });
      return w;
    }
  }
}

// --------------------------------------------------------------------------------- read models
export function overviewOf(w: World, nowFixture: number, sinceLoadS: number): Overview {
  const nodes = w.nodes.map((n) => {
    if (n.age == null) return n;
    if (!n.online) return { ...n, age: (w.offlineAge[n.name] ?? 20) + sinceLoadS };
    return { ...n, age: 0.4 + ((nowFixture / 1000) % 2.6) };
  });
  const byId = (a: Incident, b: Incident) => b.id - a.id;
  return {
    now: iso(nowFixture),
    online: nodes.filter((n) => n.online).length,
    nodes,
    active: w.incidents.filter((i) => i.status !== "RESOLVED").sort(byId).map((i) => withReportCount(i, nowFixture)),
    recent: w.incidents.filter((i) => i.status === "RESOLVED").sort(byId).slice(0, 15),
    jobs: [...w.jobs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 12),
    audit: [...w.audit].sort((a, b) => b.id - a.id).slice(0, 25),
  };
}

export function detailOf(w: World, id: number, nowFixture: number): IncidentDetail | null {
  const found = w.incidents.find((i) => i.id === id);
  if (!found) return null;
  const inc = withReportCount(found, nowFixture);
  let evidence: unknown = w.evidence[id];
  if (evidence === undefined) {
    const raw = (inc as Incident & { diagnostics?: string }).diagnostics;
    try {
      evidence = JSON.parse(raw ?? "{}");
    } catch {
      evidence = { raw };
    }
  }
  return {
    incident: inc,
    evidence,
    jobs: w.jobs.filter((j) => j.incident_id === id).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)),
    audit: w.audit.filter((a) => a.incident_id === id).sort((a, b) => a.id - b.id),
    can_approve: (inc.status === "AWAITING_APPROVAL" || inc.status === "ESCALATED") && !!inc.action,
  };
}

/** Metrics re-anchored so an online node's last sample is "just now" and an offline node's stops when it went quiet. */
export function metricsOf(w: World, node: string, nowFixture: number, sinceLoadS: number): MetricPoint[] {
  const pts = w.metrics[node] ?? [];
  if (!pts.length) return [];
  const n = w.nodes.find((x) => x.name === node);
  const lastT = Date.parse(pts[pts.length - 1].ts);
  const quiet = n && !n.online ? ((w.offlineAge[node] ?? 20) + sinceLoadS) * 1000 : 1500;
  const shift = nowFixture - quiet - lastT;
  return pts.map((p) => ({ ...p, ts: iso(Date.parse(p.ts) + shift) }));
}

// ------------------------------------------------------------------------------------- mutation
export function nextAuditId() {
  return ++auditId;
}
export { audit as addAudit, jobId as newJobId, heal, NGINX_KILLED_OBS, NGINX_KILLED_DIAG };
