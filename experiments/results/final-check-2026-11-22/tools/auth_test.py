#!/usr/bin/env python3
"""Phase 4a (in-process): the real controller app.py, loaded with a temporary config whose node tokens
are known test tokens, and a temporary database. Requests are sent with chosen source addresses.

    SELFHEAL_CONFIG is set by this script; run with controller/.venv/bin/python.
The lab's real tokens are never read; only the token -> node -> IP logic is exercised.
"""
import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path

CTRL = Path(__file__).resolve().parents[4] / "controller"
tmp = Path(tempfile.mkdtemp(prefix="selfheal-authtest-"))
cfg = json.loads((CTRL / "config.json").read_text())
TOK = {n: f"test-token-{n}-0123456789abcdef" for n in cfg["nodes"]}
for n, t in TOK.items():
    cfg["nodes"][n]["token_sha256"] = hashlib.sha256(t.encode()).hexdigest()
cfg["database"] = str(tmp / "auth-test.db")
(tmp / "config.json").write_text(json.dumps(cfg))
os.environ["SELFHEAL_CONFIG"] = str(tmp / "config.json")
sys.path.insert(0, str(CTRL))
os.chdir(CTRL)

from fastapi.testclient import TestClient  # noqa: E402
import app as controller  # noqa: E402

assert controller.CFG["database"].startswith(str(tmp)), "must not touch the real selfheal.db"


def report(node):
    return {"node": node, "hostname": node, "agent_version": "test", "sent_at": "2026-11-22T00:00:00+00:00",
            "seq": 1, "metrics": {}, "services": {}}


cases = [
    # (description, source ip, token, claimed node in report body, expected report code, expected jobs code)
    ("node1 token from node1's IP",            "192.168.122.11", TOK["node1"], "node1", 200, 200),
    ("node1 token from node2's IP",            "192.168.122.12", TOK["node1"], "node1", 403, 403),
    ("node1 token from the laptop",            "192.168.122.1",  TOK["node1"], "node1", 403, 403),
    ("node2 token from node1's IP",            "192.168.122.11", TOK["node2"], "node2", 403, 403),
    ("node2 token from node2's IP",            "192.168.122.12", TOK["node2"], "node2", 200, 200),
    ("node2 token, report claims node1",       "192.168.122.12", TOK["node2"], "node1", 403, 200),
    ("wrong token from node1's IP",            "192.168.122.11", "not-a-token", "node1", 401, 401),
    ("no token",                               "192.168.122.11", None, "node1", 401, 401),
]
fail = 0
for desc, ip, tok, claimed, want, want_j in cases:
    c = TestClient(controller.app, client=(ip, 40000))
    h = {"Authorization": f"Bearer {tok}"} if tok else {}
    r = c.post("/api/v1/agents/report", json=report(claimed), headers=h)
    j = c.get("/api/v1/agents/jobs", headers=h)
    ok = r.status_code == want and j.status_code == want_j
    fail += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {desc:<34} from {ip:<15} report -> {r.status_code} (want {want})"
          f"  jobs -> {j.status_code} (want {want_j})  {r.json().get('detail', '') if r.status_code != 200 else ''}")
print(f"\n{len(cases) - fail}/{len(cases)} passed  (temp dir {tmp})")
sys.exit(1 if fail else 0)
