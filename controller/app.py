"""Self-Healing Linux Infrastructure Manager - central controller.

Run:  ./run.sh   (uvicorn on 192.168.122.1:8001)

The dashboard is a React single-page app (web/, built into web/dist) that talks only to the
admin JSON API below. FastAPI serves the built files; no Node.js is needed at run time.
"""
import asyncio
import json
import logging
import signal
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.encoders import jsonable_encoder
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator

from config import BASE_DIR, load_config, node_for_token
from db import Database, iso, now, parse
from engine import Engine

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)  # probes run every 2 s; don't log each one
log = logging.getLogger("selfheal.api")

CFG = load_config()
DB = Database(CFG["database"])
ENGINE = Engine(CFG, DB)


STOPPING = threading.Event()  # set on Ctrl-C / SIGTERM so open event streams end before uvicorn waits on them


def _watch_shutdown_signals():
    for sig in (signal.SIGINT, signal.SIGTERM):
        prev = signal.getsignal(sig)
        if callable(prev):
            def handler(signum, frame, prev=prev):
                STOPPING.set()
                prev(signum, frame)
            signal.signal(sig, handler)


@asynccontextmanager
async def lifespan(app):
    _watch_shutdown_signals()
    DB.audit("controller", "controller_started", details={"nodes": list(CFG["nodes"])})
    ENGINE.start()
    yield
    ENGINE.stop()


app = FastAPI(title="Self-Healing Linux Infrastructure Manager", lifespan=lifespan)
WEB_DIST = BASE_DIR / "web" / "dist"


# ---------------------------------------------------------------- request models
class ServiceState(BaseModel):
    active: str = Field(max_length=32)
    sub: str | None = Field(default=None, max_length=32)
    result: str | None = Field(default=None, max_length=32)
    exec_main_status: str | None = Field(default=None, max_length=16)
    main_pid: int | None = None
    n_restarts: str | None = Field(default=None, max_length=16)
    diagnostics: list[str] = Field(default_factory=list, max_length=40)


class SshInfo(BaseModel):
    count: int = Field(ge=0)
    first: str | None = None
    last: str | None = None


class Report(BaseModel):
    node: str = Field(max_length=64)
    hostname: str = Field(max_length=128)
    agent_version: str = Field(max_length=32)
    sent_at: str
    seq: int
    metrics: dict[str, float | int | None]
    services: dict[str, ServiceState]
    ssh_failures: dict[str, SshInfo] = Field(default_factory=dict)
    ssh_window_s: int = 60

    @field_validator("services", "ssh_failures", "metrics")
    @classmethod
    def bounded(cls, v):
        if len(v) > 200:
            raise ValueError("too many entries")
        return v


class JobResult(BaseModel):
    status: Literal["succeeded", "failed", "rejected"]
    exit_code: int | None = None
    output: str = Field(default="", max_length=8000)
    started_at: str | None = None
    finished_at: str | None = None


# ---------------------------------------------------------------- auth
_rejected_at: dict[str, float] = {}
_last_seen_mono: dict[str, float] = {}


def agent_auth(request: Request) -> str:
    """Bearer token -> node name. The token must also come from that node's own IP."""
    header = request.headers.get("authorization", "")
    token = header[7:] if header.lower().startswith("bearer ") else None
    node = node_for_token(CFG, token)
    src = request.client.host if request.client else "?"
    if not node:
        if time.monotonic() - _rejected_at.get(src, 0) > 10:  # don't let a flood fill the audit log
            _rejected_at[src] = time.monotonic()
            DB.audit("api", "auth_rejected", details={"from": src, "reason": "missing or invalid token"})
        raise HTTPException(401, "invalid token")
    expected = CFG["nodes"][node].get("ip")
    if expected and src != expected:
        DB.audit("api", "auth_rejected", node, details={"from": src, "reason": "token used from unexpected address"})
        raise HTTPException(403, "token not valid from this address")
    return node


def admin_only(request: Request):
    src = request.client.host if request.client else "?"
    if src not in CFG["admin_hosts"]:
        raise HTTPException(403, "admin interface is only available from the controller host")


def admin_write(request: Request):
    """State-changing admin calls must also carry a header that a cross-site page cannot add without a
    CORS preflight (which this server never approves). This blocks a malicious web page open in the
    administrator's browser from approving actions through a plain form POST (CSRF)."""
    admin_only(request)
    if request.headers.get("x-selfheal-ui") != "1":
        raise HTTPException(403, "missing X-Selfheal-UI header")


# ---------------------------------------------------------------- agent API
@app.post("/api/v1/agents/report")
def agent_report(rep: Report, node: str = Depends(agent_auth)):
    if rep.node != node:
        DB.audit("api", "report_rejected", node, details={"claimed": rep.node})
        raise HTTPException(403, "report node does not match token")
    t = now()
    try:
        skew_ms = (t - parse(rep.sent_at)).total_seconds() * 1000
    except (TypeError, ValueError):
        skew_ms = None
    data = rep.model_dump()
    prev = _last_seen_mono.get(node)
    if prev is None or time.monotonic() - prev > CFG["intervals"]["heartbeat_timeout_s"]:
        DB.audit("agent", "agent_connected", node, details={"hostname": rep.hostname, "version": rep.agent_version})
    _last_seen_mono[node] = time.monotonic()
    DB.execute(
        "INSERT INTO nodes(name, hostname, ip, agent_version, last_seen, clock_skew_ms, last_report) "
        "VALUES (?,?,?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET hostname=excluded.hostname, ip=excluded.ip, "
        "agent_version=excluded.agent_version, last_seen=excluded.last_seen, "
        "clock_skew_ms=excluded.clock_skew_ms, last_report=excluded.last_report",
        (node, rep.hostname, CFG["nodes"][node].get("ip"), rep.agent_version, iso(t), skew_ms,
         json.dumps(data)))
    m = rep.metrics
    DB.execute("INSERT INTO samples(node, ts, cpu, mem, swap, disk, load1, net_rx, net_tx) VALUES (?,?,?,?,?,?,?,?,?)",
               (node, iso(t), m.get("cpu"), m.get("mem"), m.get("swap"), m.get("disk"), m.get("load1"),
                m.get("net_rx"), m.get("net_tx")))
    ENGINE.ingest_report(node, data, t)
    pending = DB.one("SELECT COUNT(*) AS n FROM jobs WHERE node=? AND status='PENDING'", (node,))["n"]
    return {"ok": True, "server_time": iso(t), "pending_jobs": pending}


@app.get("/api/v1/agents/jobs")
def agent_claim_jobs(node: str = Depends(agent_auth)):
    """Atomically move this node's pending, unexpired jobs to CLAIMED and hand them out."""
    t = now()
    jobs = []
    with DB.transaction() as c:
        rows = c.execute("SELECT * FROM jobs WHERE node=? AND status='PENDING' AND expires_at > ? "
                         "ORDER BY created_at", (node, iso(t))).fetchall()
        for r in rows:
            c.execute("UPDATE jobs SET status='CLAIMED', claimed_at=?, lease_until=? WHERE id=?",
                      (iso(t), iso(t + timedelta(seconds=r["timeout_s"] + 15)), r["id"]))
            jobs.append({"id": r["id"], "action": r["action"], "target": r["target"],
                         "timeout_s": r["timeout_s"], "expires_at": r["expires_at"],
                         "incident_id": r["incident_id"]})
    for j in jobs:
        DB.audit("agent", "job_claimed", node, j["incident_id"], {"job": j["id"], "action": j["action"],
                                                                   "target": j["target"]})
    return {"jobs": jobs}


@app.post("/api/v1/agents/jobs/{job_id}/result")
def agent_job_result(job_id: str, res: JobResult, node: str = Depends(agent_auth)):
    job = DB.one("SELECT * FROM jobs WHERE id=?", (job_id,))
    if not job or job["node"] != node:
        raise HTTPException(404, "no such job for this node")
    if job["status"] != "CLAIMED":
        DB.audit("agent", "late_result_ignored", node, job["incident_id"], {"job": job_id, "job_status": job["status"]})
        raise HTTPException(409, f"job is {job['status']}")
    status = res.status.upper()
    DB.execute("UPDATE jobs SET status=?, started_at=?, completed_at=?, exit_code=?, output=? "
               "WHERE id=? AND status='CLAIMED'",
               (status, res.started_at, iso(), res.exit_code, res.output[-4000:], job_id))
    DB.audit("agent", f"job_{res.status}", node, job["incident_id"],
             {"job": job_id, "action": job["action"], "target": job["target"], "exit_code": res.exit_code,
              "output": res.output[-300:]})
    return {"ok": True}


# ---------------------------------------------------------------- dashboard data
def dashboard_data():
    t = now()
    nodes = []
    with ENGINE.lock:
        for name, ncfg in CFG["nodes"].items():
            row = DB.one("SELECT * FROM nodes WHERE name=?", (name,)) or {}
            rep = ENGINE.reports.get(name)
            report = rep["report"] if rep else (json.loads(row["last_report"]) if row.get("last_report") else {})
            last = rep["received_at"] if rep else parse(row.get("last_seen"))
            probes = []
            for chk in ncfg["checks"]:
                ps = ENGINE.probes.get((name, chk["name"]), {})
                probes.append({"name": chk["name"], "url": chk["url"], "ok": ps.get("ok"),
                               "text": ENGINE.probe_text(ps) if ps else "pending",
                               "latency": ps.get("latency_ms")})
            nodes.append({
                "name": name, "ip": ncfg.get("ip"), "hostname": row.get("hostname"),
                "online": ENGINE.node_reachable(name, t),
                "age": (t - last).total_seconds() if last else None,
                "skew": row.get("clock_skew_ms"), "version": row.get("agent_version"),
                "metrics": report.get("metrics", {}),
                "services": {s: report.get("services", {}).get(s, {}) for s in ncfg["services"]},
                "probes": probes,
            })
    active = DB.query("SELECT * FROM incidents WHERE status != 'RESOLVED' ORDER BY id DESC")
    recent = DB.query("SELECT * FROM incidents WHERE status = 'RESOLVED' ORDER BY id DESC LIMIT 15")
    jobs = DB.query("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 12")
    audit = DB.query("SELECT * FROM audit ORDER BY id DESC LIMIT 25")
    return {"nodes": nodes, "active": active, "recent": recent, "jobs": jobs, "audit": audit,
            "now": iso(t), "online": sum(n["online"] for n in nodes)}


def change_marker():
    """Cheap fingerprint of everything the dashboard shows; the event stream pushes when it changes."""
    r = DB.one("SELECT (SELECT MAX(id) FROM audit) AS a, (SELECT MAX(updated_at) FROM incidents) AS i, "
               "(SELECT MAX(id) FROM samples) AS s, (SELECT COUNT(*) FROM jobs WHERE status IN "
               "('PENDING','CLAIMED')) AS j")
    return (r["a"], r["i"], r["s"], r["j"])


def incident_detail(iid: int):
    inc = DB.one("SELECT * FROM incidents WHERE id=?", (iid,))
    if not inc:
        return None
    try:
        evidence = json.loads(inc["diagnostics"] or "{}")
    except ValueError:
        evidence = {"raw": inc["diagnostics"]}
    jobs = DB.query("SELECT * FROM jobs WHERE incident_id=? ORDER BY created_at", (iid,))
    audit = DB.query("SELECT * FROM audit WHERE incident_id=? ORDER BY id", (iid,))
    policy = CFG["policies"].get(inc["type"], {})
    return {"incident": inc, "evidence": evidence, "jobs": jobs, "audit": audit,
            "can_approve": inc["status"] in ("AWAITING_APPROVAL", "ESCALATED") and bool(policy.get("action"))}


# ---------------------------------------------------------------- admin API (used by the dashboard)
@app.get("/api/v1/overview", dependencies=[Depends(admin_only)])
def api_overview():
    return dashboard_data()


@app.get("/api/v1/incidents/{iid}", dependencies=[Depends(admin_only)])
def api_incident(iid: int):
    d = incident_detail(iid)
    if not d:
        raise HTTPException(404, "no such incident")
    return d


@app.post("/api/v1/incidents/{iid}/approve", dependencies=[Depends(admin_write)])
def approve(iid: int):
    """Administrator approves the policy action (or forces one more attempt on an escalated incident)."""
    with ENGINE.lock:
        inc = DB.one("SELECT * FROM incidents WHERE id=?", (iid,))
        if not inc or inc["status"] not in ("AWAITING_APPROVAL", "ESCALATED"):
            raise HTTPException(409, "incident is not waiting for approval")
        p = CFG["policies"][inc["type"]]
        if not p.get("action"):
            raise HTTPException(409, "no action configured for this incident type")
        attempts = inc["attempts"] if inc["status"] == "AWAITING_APPROVAL" else max(0, p["max_attempts"] - 1)
        DB.execute("UPDATE incidents SET status='OPEN', approved_by='admin', attempts=?, next_action_at=NULL, "
                   "note=?, updated_at=? WHERE id=?",
                   (attempts, "Approved by administrator.", iso(), iid))
    DB.audit("admin", "action_approved", inc["node"], iid, {"action": p["action"], "target": inc["target"],
                                                             "previous_status": inc["status"]})
    return {"ok": True, "incident": iid, "previous_status": inc["status"]}


@app.get("/api/v1/metrics", dependencies=[Depends(admin_only)])
def api_metrics(node: str, minutes: int = Query(15, ge=1, le=24 * 60)):
    """Resource history for one node, thinned to at most ~300 points."""
    if node not in CFG["nodes"]:
        raise HTTPException(404, "unknown node")
    since = iso(now() - timedelta(minutes=minutes))
    rows = DB.query("SELECT ts, cpu, mem, disk, load1 FROM samples WHERE node=? AND ts >= ? ORDER BY ts",
                    (node, since))
    step = max(1, len(rows) // 300)
    return {"node": node, "minutes": minutes, "points": rows[::step]}


@app.get("/api/v1/stream", dependencies=[Depends(admin_only)])
async def api_stream(request: Request):
    """Server-sent events: pushes a full overview whenever anything on the dashboard changes
    (checked once a second), plus a keep-alive comment every 15 s."""
    async def events():
        last, idle = None, 0
        yield "retry: 3000\n\n"
        while not STOPPING.is_set() and not await request.is_disconnected():
            marker = await run_in_threadpool(change_marker)
            if marker != last:
                last, idle = marker, 0
                data = await run_in_threadpool(dashboard_data)
                yield f"event: overview\ndata: {json.dumps(jsonable_encoder(data))}\n\n"
            else:
                idle += 1
                if idle >= 15:
                    idle = 0
                    yield ": keep-alive\n\n"
            await asyncio.sleep(1)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.get("/api/v1/nodes", dependencies=[Depends(admin_only)])
def api_nodes():
    return dashboard_data()["nodes"]


@app.get("/api/v1/incidents", dependencies=[Depends(admin_only)])
def api_incidents(limit: int = 100):
    return DB.query("SELECT * FROM incidents ORDER BY id DESC LIMIT ?", (min(limit, 1000),))


@app.get("/api/v1/recoveries", dependencies=[Depends(admin_only)])
def api_jobs(limit: int = 100):
    return DB.query("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (min(limit, 1000),))


@app.get("/api/v1/audit", dependencies=[Depends(admin_only)])
def api_audit(limit: int = 200):
    return DB.query("SELECT * FROM audit ORDER BY id DESC LIMIT ?", (min(limit, 2000),))


@app.get("/api/v1/policies", dependencies=[Depends(admin_only)])
def api_policies():
    return CFG["policies"]


@app.get("/healthz")
def healthz():
    return {"ok": True, "time": iso()}


# ---------------------------------------------------------------- dashboard (built React app)
@app.get("/assets/{name}", include_in_schema=False, dependencies=[Depends(admin_only)])
def spa_asset(name: str):
    """Built JS/CSS. Served behind the same admin check as everything else on the dashboard."""
    base = (WEB_DIST / "assets").resolve()
    path = (base / name).resolve()
    if not path.is_relative_to(base) or not path.is_file():
        raise HTTPException(404)
    # file names carry a content hash, so they can be cached for good
    return FileResponse(path, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.get("/", include_in_schema=False, dependencies=[Depends(admin_only)])
@app.get("/incidents/{iid}", include_in_schema=False, dependencies=[Depends(admin_only)])
def spa(iid: int | None = None):
    index = WEB_DIST / "index.html"
    if not index.is_file():
        raise HTTPException(503, "dashboard not built: run 'npm ci && npm run build' in controller/web")
    return FileResponse(index, headers={"Cache-Control": "no-store"})

@app.get("/{path:path}", include_in_schema=False, dependencies=[Depends(admin_only)])
def spa_fallback(path: str):
    """Any other address loads the dashboard, which shows its own not-found page.
    Unknown /api/ and /assets/ paths still get a plain 404."""
    if path.startswith(("api/", "assets/")):
        raise HTTPException(404)
    return spa()