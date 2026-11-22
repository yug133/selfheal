// Vite dev-server plugin for `npm run dev:mock`: serves the admin API from mock/world.ts and injects a
// small scenario switcher. Loaded only by vite.config.ts in serve + mock mode; not part of the build.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import type { Incident } from "../src/lib/types";
import { addAudit, build, detailOf, heal, iso, metricsOf, newJobId, NGINX_KILLED_DIAG, NGINX_KILLED_OBS, overviewOf, SCENARIOS, type Scenario, type World } from "./world.ts";

const ISO_RE = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?\+00:00/g;

export function mockApi(): Plugin {
  let scenario: Scenario = "incidents";
  let world: World = build(scenario);
  let loadedAt = Date.now();
  let shift = loadedAt - world.now; // real ms - fixture ms
  const streams = new Set<ServerResponse>();
  const timers: NodeJS.Timeout[] = [];

  const fixtureNow = () => Date.now() - shift;
  const sinceLoad = () => (Date.now() - loadedAt) / 1000;
  /** Serialise with every fixture timestamp moved to the present, so ages and durations are live. */
  const shifted = (v: unknown) =>
    JSON.stringify(v).replace(ISO_RE, (m) => iso(Date.parse(m) + shift));
  const overview = () => shifted(overviewOf(world, fixtureNow(), sinceLoad()));

  function load(s: Scenario, keepWorld = false) {
    timers.splice(0).forEach(clearTimeout);
    if (s === "unreachable" && keepWorld) {
      world.flags.api = "down";
    } else {
      world = build(s);
      loadedAt = Date.now();
      shift = loadedAt - world.now;
      if (s === "unreachable") world.flags.api = "down";
    }
    scenario = s;
    // drop open streams; the page reconnects and sees the new scenario (or fails to, if it's down)
    for (const r of streams) r.end();
    streams.clear();
    if (s === "crash-demo") scheduleCrash();
  }

  function push() {
    if (world.flags.stream === "down" || world.flags.api === "down") return;
    const data = overview();
    for (const r of streams) r.write(`event: overview\ndata: ${data}\n\n`);
  }

  function later(ms: number, f: () => void) {
    timers.push(
      setTimeout(() => {
        f();
        push();
      }, ms),
    );
  }

  function setInc(id: number, patch: Partial<Incident>) {
    const i = world.incidents.find((x) => x.id === id);
    if (i) Object.assign(i, patch, { updated_at: iso(fixtureNow()) });
  }

  /** Approve: OPEN -> RECOVERING -> VERIFYING -> RESOLVED over a few seconds, like the real engine. */
  function approveFlow(inc: Incident) {
    const prev = inc.status;
    const now = fixtureNow();
    setInc(inc.id, {
      status: "OPEN", approved_by: "admin", note: "Approved by administrator.",
      attempts: prev === "AWAITING_APPROVAL" ? inc.attempts : 1,
    });
    addAudit(world, now, "admin", "action_approved", inc.node, inc.id, { action: inc.action, target: inc.target, previous_status: prev });
    const jid = newJobId();
    later(1000, () => {
      const t = fixtureNow();
      const attempt = (world.incidents.find((x) => x.id === inc.id)!.attempts ?? 0) + 1;
      world.jobs.push({ id: jid, incident_id: inc.id, node: inc.node, action: inc.action!, target: inc.target, attempt, initiated_by: "admin", status: "PENDING", created_at: iso(t), claimed_at: null, completed_at: null, exit_code: null, output: null });
      setInc(inc.id, { status: "RECOVERING", attempts: attempt, action_started_at: inc.action_started_at ?? iso(t), note: `Attempt ${attempt}/2: ${inc.action} ${inc.target} dispatched as job ${jid.slice(0, 8)}.` });
      addAudit(world, t, "admin", "job_dispatched", inc.node, inc.id, { job: jid, action: inc.action, target: inc.target, attempt });
    });
    later(2200, () => {
      const t = fixtureNow();
      const j = world.jobs.find((x) => x.id === jid)!;
      Object.assign(j, { status: "SUCCEEDED", claimed_at: iso(t - 900), completed_at: iso(t), exit_code: 0, output: "post-action state: active/running" });
      setInc(inc.id, { status: "VERIFYING", note: "The node reports the action succeeded. The controller is now verifying independently." });
      addAudit(world, t, "agent", "job_succeeded", inc.node, inc.id, { job: jid, action: inc.action, target: inc.target, exit_code: 0 });
      heal(world, inc.node);
    });
    later(4500, () => {
      const t = fixtureNow();
      const resolution = "Recovered after administrator approval. Verified: systemd reports nginx active and HTTP checks pass from the controller.";
      setInc(inc.id, { status: "RESOLVED", verified_at: iso(t), resolved_at: iso(t), resolution });
      addAudit(world, t, "engine", "incident_resolved", inc.node, inc.id, { resolution, verified: true });
    });
  }

  /** crash-demo: nginx on node1 is killed 4 s after load and recovers automatically. */
  function scheduleCrash() {
    const id = Math.max(...world.incidents.map((i) => i.id)) + 1;
    const jid = newJobId();
    later(4000, () => {
      const t = fixtureNow();
      const n1 = world.nodes.find((n) => n.name === "node1")!;
      n1.services.nginx = { active: "failed", sub: "failed", result: "signal", exec_main_status: "9", main_pid: 0, n_restarts: "0", diagnostics: [] };
      n1.probes = n1.probes.map((p) => ({ ...p, ok: false, text: "HTTP 502", latency: 18 }));
      world.incidents.push({
        id, node: "node1", type: "SERVICE_FAILED", target: "nginx", severity: "high", status: "RECOVERING",
        first_bad_at: iso(t - 1900), detected_at: iso(t), updated_at: iso(t), action_started_at: iso(t),
        verified_at: null, resolved_at: null, observation: NGINX_KILLED_OBS, diagnosis: NGINX_KILLED_DIAG,
        action: "restart_service", attempts: 1, approved_by: null, note: `Attempt 1/2: restart_service nginx dispatched as job ${jid.slice(0, 8)}.`, resolution: null,
      });
      world.jobs.push({ id: jid, incident_id: id, node: "node1", action: "restart_service", target: "nginx", attempt: 1, initiated_by: "engine", status: "PENDING", created_at: iso(t), claimed_at: null, completed_at: null, exit_code: null, output: null });
      addAudit(world, t, "engine", "incident_opened", "node1", id, { type: "SERVICE_FAILED", target: "nginx", observation: NGINX_KILLED_OBS });
    });
    later(5300, () => {
      const t = fixtureNow();
      Object.assign(world.jobs.find((j) => j.id === jid)!, { status: "SUCCEEDED", claimed_at: iso(t - 60), completed_at: iso(t), exit_code: 0, output: "post-action state: active/running" });
      setInc(id, { status: "VERIFYING", note: "The node reports the action succeeded. The controller is now verifying independently." });
      heal(world, "node1");
    });
    later(8100, () => {
      const t = fixtureNow();
      const resolution = "Recovered automatically. Verified: systemd reports nginx active and HTTP checks ['web', 'app'] pass from the controller.";
      setInc(id, { status: "RESOLVED", verified_at: iso(t), resolved_at: iso(t), resolution });
      addAudit(world, t, "engine", "incident_resolved", "node1", id, { resolution, verified: true });
    });
  }

  const send = (res: ServerResponse, code: number, body: string) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.end(body);
  };

  return {
    name: "selfheal-mock-api",
    apply: "serve",
    transformIndexHtml() {
      return [{ tag: "script", attrs: { type: "module", src: "/mock/switcher.ts" }, injectTo: "body" }];
    },
    configureServer(server) {
      setInterval(push, 3000).unref();

      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        const url = new URL(req.url ?? "/", "http://mock");
        const p = url.pathname;

        if (p === "/__mock/scenarios") return send(res, 200, JSON.stringify({ current: scenario, all: SCENARIOS }));
        if (p === "/__mock/scenario" && req.method === "POST") {
          const s = url.searchParams.get("s") as Scenario;
          if (!(s in SCENARIOS)) return send(res, 400, JSON.stringify({ detail: "unknown scenario" }));
          load(s, url.searchParams.get("keep") === "1");
          return send(res, 200, JSON.stringify({ ok: true, current: scenario }));
        }
        if (!p.startsWith("/api/")) return next();

        if (world.flags.api === "down") return send(res, 502, JSON.stringify({ detail: "controller unreachable (mock)" }));

        if (p === "/api/v1/stream") {
          if (world.flags.stream === "down") return send(res, 503, JSON.stringify({ detail: "stream disabled (mock)" }));
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
          res.write("retry: 3000\n\n");
          res.write(`event: overview\ndata: ${overview()}\n\n`);
          streams.add(res);
          req.on("close", () => streams.delete(res));
          return;
        }
        if (p === "/api/v1/overview") return send(res, 200, overview());
        if (p === "/api/v1/metrics") {
          const node = url.searchParams.get("node") ?? "";
          if (!world.nodes.some((n) => n.name === node)) return send(res, 404, JSON.stringify({ detail: "unknown node" }));
          const pts = metricsOf(world, node, fixtureNow(), sinceLoad());
          return send(res, 200, shifted({ node, minutes: 15, points: pts }));
        }
        let m = /^\/api\/v1\/incidents\/(\d+)$/.exec(p);
        if (m && req.method === "GET") {
          const d = detailOf(world, Number(m[1]), fixtureNow());
          return d ? send(res, 200, shifted(d)) : send(res, 404, JSON.stringify({ detail: "no such incident" }));
        }
        m = /^\/api\/v1\/incidents\/(\d+)\/approve$/.exec(p);
        if (m && req.method === "POST") {
          if (req.headers["x-selfheal-ui"] !== "1") return send(res, 403, JSON.stringify({ detail: "missing X-Selfheal-UI header" }));
          const inc = world.incidents.find((i) => i.id === Number(m![1]));
          if (world.flags.approve === "fail409" || !inc || (inc.status !== "AWAITING_APPROVAL" && inc.status !== "ESCALATED"))
            return send(res, 409, JSON.stringify({ detail: "incident is not waiting for approval" }));
          approveFlow(inc);
          push();
          return send(res, 200, JSON.stringify({ ok: true, incident: inc.id, previous_status: "AWAITING_APPROVAL" }));
        }
        return send(res, 404, JSON.stringify({ detail: "Not Found" }));
      });
    },
  };
}
