#!/usr/bin/env python3
"""Self-Healing Linux Infrastructure Manager - node agent.

Runs as the unprivileged 'selfheal' user under systemd. Every few seconds it
reports metrics, systemd service state and SSH login failures to the
controller, then asks the controller for recovery jobs.

Safety rules enforced here, independently of the controller:
  * only actions in a fixed list (restart_service, block_ip) are understood
  * restart targets must be in this node's local allowlist
  * block_ip targets must be valid IPv4 addresses not on the never-block list
  * expired jobs are refused
  * commands run as an argument list (never through a shell), with a timeout,
    via sudo rules that permit exactly these commands and nothing else
  * if the controller is unreachable the agent only retries with backoff;
    it never touches services on its own
"""
import ipaddress
import json
import logging
import os
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from collections import deque
from datetime import datetime, timedelta, timezone

import psutil

VERSION = "1.0.0"
CONFIG_PATH = os.environ.get("SELFHEAL_AGENT_CONFIG", "/etc/selfheal/agent.json")

SUDO = "/usr/bin/sudo"
SYSTEMCTL = "/usr/bin/systemctl"
JOURNALCTL = "/usr/bin/journalctl"
BLOCK_IP = "/usr/local/sbin/selfheal-block-ip"

FAILED_PW = re.compile(r"Failed password for (?:invalid user )?\S+ from (\d{1,3}(?:\.\d{1,3}){3}) port")

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s", stream=sys.stdout)
log = logging.getLogger("agent")


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.isoformat(timespec="milliseconds")


def run(cmd: list[str], timeout: float) -> tuple[int, str]:
    """Run a command without a shell. Returns (exit code, combined output). -1 = timeout."""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p.returncode, (p.stdout + p.stderr).strip()
    except subprocess.TimeoutExpired:
        return -1, f"timed out after {timeout}s"
    except OSError as e:
        return -2, str(e)


class Agent:
    def __init__(self, cfg: dict):
        self.node = cfg["node"]
        self.base = cfg["controller"].rstrip("/")
        self.token = cfg["token"]
        self.services = cfg.get("services", [])
        self.allowed_restart = set(cfg.get("allowed_restart", self.services))
        self.never_block = set(cfg.get("never_block", []))
        self.report_interval = cfg.get("report_interval_s", 3)
        self.poll_interval = cfg.get("poll_interval_s", 2)
        self.ssh_window = cfg.get("ssh_window_s", 60)
        self.seq = 0
        self.done_jobs: deque[str] = deque(maxlen=500)

    # ------------------------------------------------------------ transport
    def call(self, method: str, path: str, body: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            self.base + path, data=data, method=method,
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json",
                     "User-Agent": f"selfheal-agent/{VERSION}"})
        with urllib.request.urlopen(req, timeout=5) as r:
            raw = r.read()
        return json.loads(raw) if raw else None

    # ------------------------------------------------------------ collection
    def metrics(self) -> dict:
        vm = psutil.virtual_memory()
        net = psutil.net_io_counters()
        return {
            "cpu": round(psutil.cpu_percent(interval=None), 1),
            "mem": round(vm.percent, 1),
            "swap": round(psutil.swap_memory().percent, 1),
            "disk": round(psutil.disk_usage("/").percent, 1),
            "load1": round(os.getloadavg()[0], 2),
            "uptime_s": int(time.time() - psutil.boot_time()),
            "procs": len(psutil.pids()),
            "net_rx": net.bytes_recv,
            "net_tx": net.bytes_sent,
        }

    def service_state(self, name: str, with_diagnostics: bool = True) -> dict:
        code, out = run([SYSTEMCTL, "show", name, "--property=ActiveState,SubState,Result,MainPID,"
                         "ExecMainStatus,NRestarts"], timeout=5)
        props = dict(line.split("=", 1) for line in out.splitlines() if "=" in line)
        st = {
            "active": props.get("ActiveState", "unknown"),
            "sub": props.get("SubState"),
            "result": props.get("Result"),
            "exec_main_status": props.get("ExecMainStatus"),
            "main_pid": int(props.get("MainPID") or 0),
            "n_restarts": props.get("NRestarts"),
            "diagnostics": [],
        }
        # Bounded diagnostics: only for unhealthy units, only the last 15 journal lines.
        if with_diagnostics and st["active"] not in ("active", "reloading", "activating"):
            _, jout = run([JOURNALCTL, "-u", name, "-n", "15", "--no-pager", "-o", "short-iso"], timeout=5)
            st["diagnostics"] = [line[:300] for line in jout.splitlines()[-15:]]
        return st

    def ssh_failures(self) -> dict:
        """Failed SSH password attempts per source IP within the window."""
        since = (datetime.now() - timedelta(seconds=self.ssh_window)).strftime("%Y-%m-%d %H:%M:%S")
        code, out = run([JOURNALCTL, "-t", "sshd", "-t", "sshd-session", "--since", since,
                         "--no-pager", "-o", "short-unix"], timeout=5)
        result: dict[str, dict] = {}
        if code != 0:
            return result
        for line in out.splitlines():
            m = FAILED_PW.search(line)
            if not m:
                continue
            try:
                ts = datetime.fromtimestamp(float(line.split(" ", 1)[0]), timezone.utc)
            except ValueError:
                continue
            ip = m.group(1)
            r = result.setdefault(ip, {"count": 0, "first": iso(ts), "last": iso(ts)})
            r["count"] += 1
            r["last"] = iso(ts)
        return result

    def report(self) -> dict:
        self.seq += 1
        body = {
            "node": self.node,
            "hostname": socket.gethostname(),
            "agent_version": VERSION,
            "sent_at": iso(utcnow()),
            "seq": self.seq,
            "metrics": self.metrics(),
            "services": {s: self.service_state(s) for s in self.services},
            "ssh_failures": self.ssh_failures(),
            "ssh_window_s": self.ssh_window,
        }
        return self.call("POST", "/api/v1/agents/report", body)

    # ------------------------------------------------------------ jobs
    def validate(self, job: dict) -> str | None:
        """Return a rejection reason, or None if this node is willing to run the job."""
        try:
            if datetime.fromisoformat(job["expires_at"]) < utcnow():
                return "job has expired"
        except (KeyError, ValueError):
            return "job has no valid expiry"
        action, target = job.get("action"), str(job.get("target", ""))
        if action == "restart_service":
            if target not in self.allowed_restart:
                return f"'{target}' is not in this node's restart allowlist"
        elif action == "block_ip":
            try:
                ip = ipaddress.IPv4Address(target)
            except ValueError:
                return f"'{target}' is not a valid IPv4 address"
            if str(ip) in self.never_block or ip.is_loopback or ip.is_unspecified:
                return f"{ip} is protected and will not be blocked"
        else:
            return f"unknown action '{action}'"
        return None

    def execute(self, job: dict) -> dict:
        started = utcnow()
        reason = self.validate(job)
        if reason:
            log.warning("rejected job %s: %s", job.get("id"), reason)
            return {"status": "rejected", "exit_code": None, "output": reason,
                    "started_at": iso(started), "finished_at": iso(utcnow())}
        timeout = min(int(job.get("timeout_s", 30)), 120)
        action, target = job["action"], job["target"]
        if action == "restart_service":
            code, out = run([SUDO, "-n", SYSTEMCTL, "restart", target], timeout=timeout)
            st = self.service_state(target, with_diagnostics=False)
            out = (out + f"\npost-action state: {st['active']}/{st['sub']}").strip()
            ok = code == 0 and st["active"] == "active"
            if not ok:
                cause = self.start_error(target, started)
                if cause:  # last line: the controller quotes it in the incident note
                    out += f"\n{cause}"
        else:  # block_ip
            code, out = run([SUDO, "-n", BLOCK_IP, target], timeout=timeout)
            ok = code == 0
        log.info("job %s %s %s -> exit %s", job["id"][:8], action, target, code)
        return {"status": "succeeded" if ok else "failed", "exit_code": code, "output": out[-4000:],
                "started_at": iso(started), "finished_at": iso(utcnow())}

    def start_error(self, name: str, since: datetime) -> str | None:
        """First error line the unit's own processes logged since `since`. systemctl only says
        "see journalctl", so without this the real cause (e.g. nginx's [emerg] config error) never
        reaches the controller. The first error is the cause; later lines are consequences."""
        unit = name if "." in name else f"{name}.service"
        since_s = since.astimezone().strftime("%Y-%m-%d %H:%M:%S")
        for _ in range(3):  # journald may not have written the lines yet
            _, jout = run([JOURNALCTL, f"_SYSTEMD_UNIT={unit}", "--since", since_s, "--no-pager", "-o", "cat"],
                          timeout=5)
            errs = [line for line in jout.splitlines()
                    if any(w in line.lower() for w in ("emerg", "alert", "crit", "error", "fatal", "fail"))]
            if errs:
                return errs[0][:300]
            time.sleep(0.3)
        return None

    def poll_jobs(self):
        resp = self.call("GET", "/api/v1/agents/jobs") or {}
        for job in resp.get("jobs", []):
            if job["id"] in self.done_jobs:
                continue  # never run the same job twice
            self.done_jobs.append(job["id"])
            result = self.execute(job)
            try:
                self.call("POST", f"/api/v1/agents/jobs/{job['id']}/result", result)
            except urllib.error.HTTPError as e:
                log.warning("controller refused result for %s: %s", job["id"][:8], e.code)

    # ------------------------------------------------------------ main loop
    def run_forever(self):
        log.info("agent %s starting for node %s -> %s", VERSION, self.node, self.base)
        psutil.cpu_percent(interval=None)  # prime the CPU counter
        next_report = next_poll = 0.0
        backoff = 0.0
        while True:
            t = time.monotonic()
            try:
                if t >= next_report:
                    resp = self.report() or {}
                    next_report = t + self.report_interval
                    if resp.get("pending_jobs"):
                        next_poll = 0.0  # a job is waiting: fetch it now
                    if backoff:
                        log.info("controller reachable again")
                    backoff = 0.0
                if time.monotonic() >= next_poll:
                    self.poll_jobs()
                    next_poll = time.monotonic() + self.poll_interval
            except urllib.error.HTTPError as e:
                log.error("controller rejected request: HTTP %s (check token / node name)", e.code)
                time.sleep(10)
                continue
            except (urllib.error.URLError, OSError, TimeoutError) as e:
                # Cap below the controller's heartbeat timeout (12 s): after a controller restart every
                # agent must report within that grace, or healthy nodes are flagged NODE_UNREACHABLE.
                backoff = min(8.0, max(2.0, backoff * 2))
                log.warning("controller unreachable (%s); retrying in %.0fs. Services are left untouched.",
                            e, backoff)
                time.sleep(backoff)
                next_report = 0.0
                continue
            time.sleep(0.25)


def main():
    with open(CONFIG_PATH) as f:
        cfg = json.load(f)
    Agent(cfg).run_forever()


if __name__ == "__main__":
    main()
