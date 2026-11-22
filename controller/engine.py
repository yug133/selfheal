"""Detection, diagnosis, recovery decisions and verification.

Two background threads:
  * probe thread  - the controller itself checks each node's HTTP endpoints
                    (independent of what the agent says about itself)
  * engine thread - once per tick: evaluate rules -> open/close incidents ->
                    drive each incident through its state machine

Incident state machine:
  OPEN -> (approval needed) AWAITING_APPROVAL -> OPEN
  OPEN -> RECOVERING (job dispatched) -> VERIFYING -> RESOLVED
                         |                  |
                         +-- failed --------+--> OPEN (retry after delay) or ESCALATED
  OPEN / AWAITING_APPROVAL / ESCALATED -> RESOLVED when the condition clears by itself
"""
import json
import logging
import threading
import time
import uuid
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

import httpx

from db import Database, iso, now, parse

log = logging.getLogger("selfheal.engine")

HEALTHY_STATES = ("active", "reloading", "activating")

RESULT_EXPLANATIONS = {
    "signal": "the main process was killed by a signal (a crash or kill -9)",
    "exit-code": "the main process exited with a non-zero status",
    "core-dump": "the main process crashed and dumped core",
    "timeout": "a start or stop operation timed out",
    "watchdog": "the service stopped answering its systemd watchdog",
    "start-limit-hit": "systemd's start rate limit was hit (it kept failing on start)",
    "oom-kill": "the kernel OOM killer terminated it",
}


def hhmmss(dt: datetime | None) -> str:
    return dt.astimezone().strftime("%H:%M:%S") if dt else "-"


class Engine:
    def __init__(self, cfg: dict, db: Database):
        self.cfg = cfg
        self.db = db
        self.pol = cfg["policies"]
        self.iv = cfg["intervals"]
        self.lock = threading.RLock()
        self.stop_event = threading.Event()
        self.started_at = now()

        self.reports: dict[str, dict] = {}            # node -> {"report", "received_at"}
        self.svc_streak: dict[tuple, int] = {}        # (node, svc) -> consecutive unhealthy reports
        self.svc_first_bad: dict[tuple, datetime] = {}
        self.svc_last_bad: dict[tuple, datetime] = {}  # last report in which the service was unhealthy
        self.metric_streak: dict[tuple, int] = {}     # (node, metric) -> consecutive reports over threshold
        self.metric_first_bad: dict[tuple, datetime] = {}
        self.probes: dict[tuple, dict] = {}           # (node, check) -> probe state
        self.clear_ticks: dict[int, int] = {}         # incident id -> ticks with condition absent
        self.blocked: dict[tuple, datetime] = {}      # (node, ip) -> when the block took effect

        for j in db.query("SELECT node, target, completed_at FROM jobs "
                          "WHERE action='block_ip' AND status='SUCCEEDED'"):
            self.blocked[(j["node"], j["target"])] = parse(j["completed_at"])

    # ------------------------------------------------------------------ threads
    def start(self):
        threading.Thread(target=self._loop, args=(self.tick, self.iv["engine_tick_s"]),
                         name="engine", daemon=True).start()
        threading.Thread(target=self._probe_loop, name="probes", daemon=True).start()

    def stop(self):
        self.stop_event.set()

    def _loop(self, fn, interval):
        n = 0
        while not self.stop_event.is_set():
            t0 = time.monotonic()
            try:
                fn()
                n += 1
                if n % 600 == 0:
                    self._retention()
            except Exception:
                log.exception("engine tick failed")
            self.stop_event.wait(max(0.0, interval - (time.monotonic() - t0)))

    def _retention(self):
        cutoff = iso(now() - timedelta(hours=self.iv["sample_retention_h"]))
        self.db.execute("DELETE FROM samples WHERE ts < ?", (cutoff,))

    # ------------------------------------------------------------------ inputs
    def ingest_report(self, node: str, report: dict, received_at: datetime):
        """Called by the API for every authenticated agent report."""
        with self.lock:
            self.reports[node] = {"report": report, "received_at": received_at}
            for svc in self.cfg["nodes"][node]["services"]:
                st = report.get("services", {}).get(svc)
                key = (node, svc)
                bad = st is not None and st.get("active") not in HEALTHY_STATES
                if bad:
                    if self.svc_streak.get(key, 0) == 0:
                        self.svc_first_bad[key] = received_at
                    self.svc_streak[key] = self.svc_streak.get(key, 0) + 1
                    self.svc_last_bad[key] = received_at
                else:
                    self.svc_streak[key] = 0
            m = report.get("metrics", {})
            for typ, metric in (("CPU_HIGH", "cpu"), ("MEM_HIGH", "mem"), ("DISK_HIGH", "disk")):
                key = (node, metric)
                value = m.get(metric)
                if value is not None and value >= self.pol[typ]["threshold"]:
                    if self.metric_streak.get(key, 0) == 0:
                        self.metric_first_bad[key] = received_at
                    self.metric_streak[key] = self.metric_streak.get(key, 0) + 1
                else:
                    self.metric_streak[key] = 0

    def _probe_loop(self):
        pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="probe")
        interval = self.iv["probe_interval_s"]
        while not self.stop_event.is_set():
            t0 = time.monotonic()
            futures = [pool.submit(self._probe_one, name, chk)
                       for name, ncfg in self.cfg["nodes"].items() for chk in ncfg["checks"]]
            for f in futures:
                try:
                    f.result()
                except Exception:
                    log.exception("probe failed")
            self.stop_event.wait(max(0.0, interval - (time.monotonic() - t0)))

    def _probe_one(self, node: str, chk: dict):
        started = now()
        code = err = None
        try:
            r = httpx.get(chk["url"], timeout=chk.get("timeout_s", 4), follow_redirects=False)
            code = r.status_code
            ok = code == chk.get("expect", 200)
        except httpx.HTTPError as e:
            ok, err = False, type(e).__name__
        finished = now()
        key = (node, chk["name"])
        with self.lock:
            ps = self.probes.setdefault(key, {"consecutive_ok": 0, "consecutive_fail": 0,
                                              "history": deque(maxlen=30)})
            was_ok = ps.get("ok")
            ps["history"].append((started, ok))
            ps.update(ok=ok, code=code, error=err, started=started, at=finished,
                      latency_ms=round((finished - started).total_seconds() * 1000))
            if ok:
                ps["consecutive_ok"] += 1
                ps["consecutive_fail"] = 0
                ps["last_ok"] = finished
            else:
                if ps["consecutive_fail"] == 0:
                    ps["first_fail"] = started
                ps["consecutive_fail"] += 1
                ps["consecutive_ok"] = 0
        if was_ok is not None and was_ok != ok:
            self.db.audit("probe", "probe_recovered" if ok else "probe_failed", node,
                          details={"check": chk["name"], "url": chk["url"], "code": code, "error": err})

    # ------------------------------------------------------------------ helpers
    def node_reachable(self, node: str, t: datetime) -> bool:
        rep = self.reports.get(node)
        return bool(rep) and (t - rep["received_at"]).total_seconds() <= self.iv["heartbeat_timeout_s"]

    def probe_ok_after(self, node: str, check: str, ts: datetime) -> bool:
        ps = self.probes.get((node, check))
        return bool(ps) and ps.get("ok") and ps["started"] > ts

    def probe_text(self, ps: dict) -> str:
        return f"HTTP {ps['code']}" if ps.get("code") else (ps.get("error") or "no response")

    def last_verified_recovery(self, node: str, target: str) -> datetime | None:
        row = self.db.one("SELECT MAX(verified_at) AS v FROM incidents WHERE node=? AND target=? "
                          "AND verified_at IS NOT NULL", (node, target))
        return parse(row["v"]) if row and row["v"] else None

    # ------------------------------------------------------------------ detection
    def conditions(self, t: datetime, busy: frozenset = frozenset()) -> dict:
        """Evaluate every rule. Returns {(node, type, target): condition-details}.

        busy = keys of incidents that are currently unresolved.
        """
        conds = {}
        hb = self.iv["heartbeat_timeout_s"]
        for name, ncfg in self.cfg["nodes"].items():
            rep = self.reports.get(name)
            if not self.node_reachable(name, t):
                if rep is None and (t - self.started_at).total_seconds() <= hb:
                    continue  # controller just started; give agents a chance to report
                last = rep["received_at"] if rep else None
                age = f"{(t - last).total_seconds():.0f}s" if last else "ever (since controller start)"
                serving = [c["name"] for c in ncfg["checks"]
                           if self.probes.get((name, c["name"]), {}).get("ok")]
                if serving:
                    diag = (f"The node still answers HTTP ({', '.join(serving)}), so the machine is up: "
                            "the agent process or its path to the controller has failed.")
                else:
                    diag = ("The node does not answer HTTP either, so the node itself or the network "
                            "is likely down.")
                conds[(name, "NODE_UNREACHABLE", "agent")] = {
                    "first_bad": (last + timedelta(seconds=hb)) if last else self.started_at,
                    "observation": f"No report from the agent for {age} (timeout {hb}s).",
                    "diagnosis": diag + " No automated action: the controller cannot act on a node it cannot reach.",
                }
                continue  # everything else about this node is stale

            report = rep["report"]
            services = report.get("services", {})

            for svc in ncfg["services"]:
                st = services.get(svc)
                streak = self.svc_streak.get((name, svc), 0)
                if not st or streak == 0:
                    continue
                crashed = st.get("active") == "failed" or st.get("result") not in ("success", "", None)
                typ = "SERVICE_FAILED" if crashed else "SERVICE_STOPPED"
                if streak < self.pol[typ]["persistence"]:
                    continue
                obs = (f"{svc}: ActiveState={st.get('active')}, SubState={st.get('sub')}, "
                       f"Result={st.get('result')}, exit status={st.get('exec_main_status')} "
                       f"({streak} consecutive reports).")
                if crashed:
                    why = RESULT_EXPLANATIONS.get(st.get("result"), f"systemd reports Result={st.get('result')}")
                    diag = f"Likely cause: {why}."
                    errs = [l for l in st.get("diagnostics", []) if any(w in l.lower() for w in ("emerg", "error", "fail"))]
                    if errs:
                        diag += f" Most recent error in the journal: {errs[-1][-220:]}"
                else:
                    diag = ("The unit is inactive with Result=success: it was stopped cleanly, which usually means "
                            "an administrator or another unit stopped it on purpose. Restarting it automatically "
                            "could undo a deliberate action, so policy requires approval.")
                conds[(name, typ, svc)] = {
                    "first_bad": self.svc_first_bad.get((name, svc), t),
                    "observation": obs, "diagnosis": diag,
                    "diagnostics": {"unit": {k: v for k, v in st.items() if k != "diagnostics"},
                                    "journal_tail": st.get("diagnostics", [])},
                }

            ap = self.pol["APP_UNHEALTHY"]
            failing = []
            for chk in ncfg["checks"]:
                ps = self.probes.get((name, chk["name"]))
                if not ps or ps["consecutive_fail"] < ap["persistence"]:
                    continue
                if not all(services.get(s, {}).get("active") == "active" for s in chk["services"]):
                    continue  # a stopped service explains it; SERVICE_* covers that case
                if any((name, typ, s) in busy for s in chk["services"]
                       for typ in ("SERVICE_FAILED", "SERVICE_STOPPED")):
                    continue  # a service incident for this check is already being handled
                # Count only failures from probes that started after every service in the check was
                # last seen unhealthy. Failures left over from a service outage that has just been
                # fixed must not open a second incident.
                last_bad = max((self.svc_last_bad.get((name, s)) for s in chk["services"]
                                if (name, s) in self.svc_last_bad), default=None)
                fails, first_fail = 0, None
                for started, ok in reversed(ps["history"]):
                    if ok or (last_bad and started <= last_bad):
                        break
                    fails, first_fail = fails + 1, started
                if fails < ap["persistence"]:
                    continue
                # Race guard: HTTP probes run every 2 s, agent reports every 3 s. If the failure started
                # after the latest report, "systemd says active" is stale - a crash may simply not have
                # been reported yet. Wait for a report newer than the first failure.
                if rep["received_at"] <= first_fail:
                    continue
                failing.append((chk, ps, fails, first_fail))

            # Layered diagnosis: if a check that depends on fewer services is also failing, the failure
            # is explained at that lower layer (e.g. nginx itself), so don't blame the upper one
            # (e.g. restart the backend when nginx is the problem).
            # A lower check that has failed only once so far still counts: the two checks are probed one
            # after the other, so the upper one can reach its persistence a moment before the lower one.
            # Wait for the lower check to either confirm (and take the blame) or recover.
            for chk, ps, fails, first_fail in failing:
                lower = [c2 for c2 in ncfg["checks"] if set(c2["services"]) < set(chk["services"])
                         and (self.probes.get((name, c2["name"])) or {}).get("consecutive_fail", 0) > 0]
                if lower:
                    continue
                key = (name, "APP_UNHEALTHY", chk["recover"])
                if key in conds:
                    continue
                conds[key] = {
                    "first_bad": first_fail or t,
                    "observation": (f"HTTP check '{chk['name']}' ({chk['url']}) failed {fails} "
                                    f"times in a row (last: {self.probe_text(ps)}) while systemd reports "
                                    f"{', '.join(chk['services'])} as active."),
                    "diagnosis": ("Likely cause: the services are running but the application is not answering "
                                  "correctly (a hung or overloaded upstream). systemd cannot see this state. "
                                  f"Recovery target: {chk['recover']}."),
                    "diagnostics": {"probe": {k: (iso(v) if isinstance(v, datetime) else v)
                                              for k, v in ps.items() if k != "history"},
                                    "services": {s: services.get(s) for s in chk["services"]}},
                }

            m = report.get("metrics", {})
            for typ, metric, label in (("CPU_HIGH", "cpu", "CPU"), ("MEM_HIGH", "mem", "Memory"),
                                       ("DISK_HIGH", "disk", "Disk (/)")):
                p = self.pol[typ]
                streak = self.metric_streak.get((name, metric), 0)
                if streak < p["persistence"]:
                    continue
                conds[(name, typ, metric)] = {
                    "first_bad": self.metric_first_bad.get((name, metric), t),
                    "observation": (f"{label} at {m.get(metric)}% for {streak} consecutive reports "
                                    f"(threshold {p['threshold']}%)."),
                    "diagnosis": ("Sustained resource pressure. Alert only: the system cannot tell which workload "
                                  "is legitimate, and it never deletes data as a generic recovery step."),
                    "diagnostics": {"metrics": m},
                }

            sp = self.pol["SSH_BRUTEFORCE"]
            for ip, info in report.get("ssh_failures", {}).items():
                if info.get("count", 0) < sp["threshold"]:
                    continue
                last = parse(info.get("last"))
                blocked_at = self.blocked.get((name, ip))
                if blocked_at and last and last <= blocked_at + timedelta(seconds=sp["grace_s"]):
                    continue  # failures predate the block; nothing new
                conds[(name, "SSH_BRUTEFORCE", ip)] = {
                    "first_bad": parse(info.get("first")) or t,
                    "observation": (f"{info['count']} failed SSH password attempts from {ip} in the last "
                                    f"{report.get('ssh_window_s', '?')}s (threshold {sp['threshold']}); "
                                    f"most recent at {hhmmss(last)}."),
                    "diagnosis": "Likely cause: password guessing (brute force) from a single source address.",
                    "diagnostics": {"ssh": info},
                }
        return conds

    # ------------------------------------------------------------------ incident lifecycle
    def tick(self):
        t = now()
        with self.lock:
            active = {(i["node"], i["type"], i["target"]): i
                      for i in self.db.query("SELECT * FROM incidents WHERE status != 'RESOLVED'")}
            conds = self.conditions(t, frozenset(active))
            for key, cond in conds.items():
                if key not in active:
                    self.open_incident(key, cond, t)
            for i in self.db.query("SELECT * FROM incidents WHERE status != 'RESOLVED'"):
                self.step(i, conds.get((i["node"], i["type"], i["target"])), t)

    def open_incident(self, key, cond, t):
        node, typ, target = key
        p = self.pol[typ]
        try:
            iid = self.db.execute(
                "INSERT INTO incidents(node, type, target, severity, status, first_bad_at, detected_at, "
                "updated_at, observation, diagnosis, diagnostics, action, attempts) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0)",
                (node, typ, target, p.get("severity", "medium"), "OPEN", iso(cond["first_bad"]), iso(t), iso(t),
                 cond["observation"], cond["diagnosis"], json.dumps(cond.get("diagnostics", {}), default=str),
                 p.get("action")))
        except Exception as e:  # unique index: already open
            log.debug("incident not opened: %s", e)
            return
        self.db.audit("engine", "incident_opened", node, iid,
                      {"type": typ, "target": target, "observation": cond["observation"]})
        log.info("incident %s opened: %s %s on %s", iid, typ, target, node)

    def update(self, inc, **fields):
        fields["updated_at"] = iso()
        cols = ", ".join(f"{k}=?" for k in fields)
        self.db.execute(f"UPDATE incidents SET {cols} WHERE id=?", (*fields.values(), inc["id"]))
        inc.update(fields)

    def step(self, inc, cond, t):
        p = self.pol[inc["type"]]
        status = inc["status"]
        if status in ("OPEN", "AWAITING_APPROVAL", "ESCALATED"):
            if cond is None:
                n = self.clear_ticks[inc["id"]] = self.clear_ticks.get(inc["id"], 0) + 1
                if n >= 2:
                    why = ("Condition cleared after escalation (fixed manually or transient)."
                           if status == "ESCALATED" else "Condition cleared without automated action.")
                    self.resolve(inc, t, why, verified=False)
                return
            self.clear_ticks.pop(inc["id"], None)
            if cond["observation"] != inc["observation"]:
                self.update(inc, observation=cond["observation"])

        if status == "OPEN":
            self.plan(inc, p, t)
        elif status == "RECOVERING":
            self.check_job(inc, p, t)
        elif status == "VERIFYING":
            self.verify(inc, p, t)

    def plan(self, inc, p, t):
        node, target, action = inc["node"], inc["target"], p.get("action")
        approved = bool(inc["approved_by"])
        if not action:
            if inc["note"] is None:
                self.update(inc, note="Alert only: no automated action is configured for this condition.")
            return
        if not self.node_reachable(node, t):
            if inc["note"] != "Waiting: node is not reporting.":
                self.update(inc, note="Waiting: node is not reporting.")
            return
        if p.get("requires_approval") and not approved:
            self.update(inc, status="AWAITING_APPROVAL",
                        note=f"Policy requires administrator approval before '{action} {target}'.")
            self.db.audit("engine", "approval_required", node, inc["id"], {"action": action, "target": target})
            return
        if action == "block_ip" and target in self.cfg["never_block"]:
            self.escalate(inc, t, f"{target} is on the never-block list; refusing to block it.")
            return
        if inc["attempts"] >= p["max_attempts"]:
            self.escalate(inc, t, f"All {p['max_attempts']} attempts used.")
            return
        if not approved:
            window = p.get("breaker_window_s", 600)
            n = self.db.one("SELECT COUNT(*) AS n FROM jobs WHERE node=? AND target=? AND initiated_by='engine' "
                            "AND created_at >= ?", (node, target, iso(t - timedelta(seconds=window))))["n"]
            if n >= p.get("breaker_threshold", 3):
                self.escalate(inc, t, f"Circuit breaker open: {n} automatic recoveries of {target} on {node} "
                                      f"in the last {window}s. A human should find the root cause.")
                return
            last_ok = self.last_verified_recovery(node, target)
            cooldown = p.get("cooldown_s", 0)
            if last_ok and t < last_ok + timedelta(seconds=cooldown):
                until = last_ok + timedelta(seconds=cooldown)
                note = f"Cooldown: {target} was recovered at {hhmmss(last_ok)}; next action allowed at {hhmmss(until)}."
                if inc["note"] != note:
                    self.update(inc, note=note, next_action_at=iso(until))
                return
        nxt = parse(inc["next_action_at"])
        if nxt and t < nxt:
            return
        self.dispatch(inc, p, t, "admin" if approved else "engine")

    def dispatch(self, inc, p, t, initiated_by):
        job_id = uuid.uuid4().hex
        attempt = inc["attempts"] + 1
        self.db.execute(
            "INSERT INTO jobs(id, incident_id, node, action, target, attempt, initiated_by, status, timeout_s, "
            "created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (job_id, inc["id"], inc["node"], p["action"], inc["target"], attempt, initiated_by, "PENDING",
             self.iv["job_timeout_s"], iso(t), iso(t + timedelta(seconds=self.iv["job_ttl_s"]))))
        self.update(inc, status="RECOVERING", attempts=attempt,
                    action_started_at=inc["action_started_at"] or iso(t),
                    note=f"Attempt {attempt}/{p['max_attempts']}: {p['action']} {inc['target']} "
                         f"dispatched as job {job_id[:8]}.")
        self.db.audit(initiated_by, "job_dispatched", inc["node"], inc["id"],
                      {"job": job_id, "action": p["action"], "target": inc["target"], "attempt": attempt})

    def latest_job(self, inc):
        return self.db.one("SELECT * FROM jobs WHERE incident_id=? ORDER BY created_at DESC LIMIT 1", (inc["id"],))

    def check_job(self, inc, p, t):
        job = self.latest_job(inc)
        if not job:
            self.update(inc, status="OPEN")
            return
        st = job["status"]
        if st == "PENDING" and t > parse(job["expires_at"]):
            self.db.execute("UPDATE jobs SET status='EXPIRED' WHERE id=?", (job["id"],))
            self.attempt_failed(inc, p, t, "the agent did not collect the job before it expired")
        elif st == "CLAIMED" and job["lease_until"] and t > parse(job["lease_until"]):
            self.db.execute("UPDATE jobs SET status='LOST' WHERE id=?", (job["id"],))
            self.attempt_failed(inc, p, t, "the agent claimed the job but never reported a result")
        elif st == "SUCCEEDED":
            done = parse(job["completed_at"])
            if job["action"] == "block_ip":
                self.blocked[(inc["node"], inc["target"])] = done
            wait = p.get("verify_window_s", 0) + p.get("verify_timeout_s", 20)
            self.update(inc, status="VERIFYING", verify_deadline=iso(done + timedelta(seconds=wait)),
                        note="The node reports the action succeeded. The controller is now verifying independently.")
        elif st in ("FAILED", "REJECTED", "EXPIRED", "LOST"):
            tail = (job["output"] or "").strip().splitlines()[-1:] or [""]
            self.attempt_failed(inc, p, t, f"job {st.lower()} (exit {job['exit_code']}): {tail[0][:200]}")

    def verify(self, inc, p, t):
        job = self.latest_job(inc)
        done = parse(job["completed_at"])
        node, target, typ = inc["node"], inc["target"], inc["type"]
        ncfg = self.cfg["nodes"][node]
        ok, why = False, ""
        if typ in ("SERVICE_FAILED", "SERVICE_STOPPED"):
            rep = self.reports.get(node)
            st = rep["report"].get("services", {}).get(target) if rep else None
            fresh = bool(rep) and rep["received_at"] > done
            svc_ok = fresh and st is not None and st.get("active") == "active"
            checks = [c["name"] for c in ncfg["checks"] if target in c["services"]]
            probes_ok = all(self.probe_ok_after(node, c, done) for c in checks)
            ok = svc_ok and probes_ok
            why = (f"systemd active={st.get('active') if st else '?'} (fresh report: {fresh}); "
                   f"HTTP checks {checks or 'none'} passing: {probes_ok}")
            evidence = f"systemd reports {target} active and HTTP checks {checks or '[]'} pass from the controller"
        elif typ == "APP_UNHEALTHY":
            checks = [c["name"] for c in ncfg["checks"] if c["recover"] == target]
            ok = all(self.probe_ok_after(node, c, done) for c in checks)
            why = f"HTTP checks {checks} not yet passing"
            evidence = f"HTTP checks {checks} pass again from the controller"
        elif typ == "SSH_BRUTEFORCE":
            if t < done + timedelta(seconds=p["verify_window_s"]):
                return  # keep observing
            info = self.reports.get(node, {}).get("report", {}).get("ssh_failures", {}).get(target)
            last = parse(info.get("last")) if info else None
            ok = last is None or last <= done + timedelta(seconds=p["grace_s"])
            why = f"new failed logins from {target} after the block (last at {hhmmss(last)})"
            evidence = (f"no new failed logins from {target} in the {p['verify_window_s']}s after the block "
                        f"(last at {hhmmss(last)})")
        else:
            ok, why, evidence = True, "", "no verification defined"
        if ok:
            how = "Recovered after administrator approval" if inc["approved_by"] else "Recovered automatically"
            self.resolve(inc, t, f"{how}. Verified: {evidence}.", verified=True)
        elif t > parse(inc["verify_deadline"]):
            self.attempt_failed(inc, p, t, f"verification failed: {why}")

    def attempt_failed(self, inc, p, t, reason):
        self.db.audit("engine", "attempt_failed", inc["node"], inc["id"], {"attempt": inc["attempts"], "reason": reason})
        if inc["attempts"] >= p["max_attempts"]:
            self.escalate(inc, t, f"Attempt {inc['attempts']} failed: {reason}. All {p['max_attempts']} attempts used.")
        else:
            nxt = t + timedelta(seconds=p.get("retry_delay_s", 10))
            self.update(inc, status="OPEN", next_action_at=iso(nxt),
                        note=f"Attempt {inc['attempts']} failed: {reason}. Retrying at {hhmmss(nxt)}.")

    def escalate(self, inc, t, reason):
        self.update(inc, status="ESCALATED", approved_by=None, note=f"Escalated to administrator. {reason}")
        self.db.audit("engine", "incident_escalated", inc["node"], inc["id"], {"reason": reason})
        log.warning("incident %s escalated: %s", inc["id"], reason)

    def resolve(self, inc, t, resolution, verified):
        fields = {"status": "RESOLVED", "resolved_at": iso(t), "resolution": resolution}
        if verified:
            fields["verified_at"] = iso(t)
        self.update(inc, **fields)
        self.clear_ticks.pop(inc["id"], None)
        self.db.audit("engine", "incident_resolved", inc["node"], inc["id"],
                      {"resolution": resolution, "verified": verified})
        log.info("incident %s resolved: %s", inc["id"], resolution)
