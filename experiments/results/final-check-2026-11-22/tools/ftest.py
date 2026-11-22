#!/usr/bin/env python3
"""Final-check driver: inject a fault, follow the incident through the controller API, save evidence.

  ftest.py run  <name> <fault> <node> <type> <final,states> [timeout_s]
  ftest.py wait <name> <node> <type> <final,states> <since_iso> [timeout_s]
  ftest.py show <name> <incident_id>

Evidence goes to ../phase3/<name>.json (incident + audit + jobs) and one summary line is printed.
Injection log: $INJECT_LOG (defaults to ../injections.csv in this folder, never the run-2 file).
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "phase3"
EXP = HERE.parents[2]                     # experiments/
API = "http://192.168.122.1:8001/api/v1"
os.environ.setdefault("INJECT_LOG", str(HERE.parent / "injections.csv"))
assert "final-check" in os.environ["INJECT_LOG"], "refusing to log outside the final-check folder"


def get(path):
    with urllib.request.urlopen(API + path, timeout=5) as r:
        return json.load(r)


def ts(s):
    return datetime.fromisoformat(s) if s else None


def inject(fault, node, label):
    out = subprocess.run([str(EXP / "inject.sh"), fault, node, label], capture_output=True, text=True,
                         check=True).stdout
    print(out.strip())
    return out.strip().split(" at ")[1].split(" ")[0]


def final_ts(detail, status):
    inc = detail["incident"]
    ev = {"RESOLVED": "incident_resolved", "ESCALATED": "incident_escalated",
          "AWAITING_APPROVAL": "approval_required"}.get(status)
    hits = [a["ts"] for a in detail["audit"] if a["event"] == ev]
    return hits[-1] if hits else inc["updated_at"]


def wait(name, node, typ, finals, since, timeout=90):
    t_since = ts(since)
    deadline = time.time() + timeout
    inc = None
    while time.time() < deadline:
        for i in get("/incidents?limit=50"):
            if i["node"] == node and i["type"] == typ and ts(i["detected_at"]) >= t_since - timedelta(seconds=2):
                inc = i if inc is None or i["id"] < inc["id"] else inc
        if inc and inc["status"] in finals:
            break
        if inc:
            inc = get(f"/incidents/{inc['id']}")["incident"]
            if inc["status"] in finals:
                break
        time.sleep(0.5)
    if not inc:
        print(f"{name}: NO {typ} incident on {node} since {since} within {timeout}s")
        return None
    return show(name, inc["id"], since)


def show(name, iid, since=None):
    d = get(f"/incidents/{iid}")
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{name}.json").write_text(json.dumps(d, indent=1))
    inc = d["incident"]
    fin = final_ts(d, inc["status"])
    t0 = ts(since) if since else ts(inc["first_bad_at"])
    print(f"{name}: incident #{inc['id']} {inc['type']} {inc['target']} on {inc['node']} -> {inc['status']} "
          f"| detect {(ts(inc['detected_at']) - t0).total_seconds():.2f}s | final {(ts(fin) - t0).total_seconds():.2f}s "
          f"| attempts {inc['attempts']} | approved_by {inc['approved_by']}")
    for a in d["audit"]:
        det = json.loads(a["details"] or "{}")
        brief = det.get("reason") or det.get("resolution") or det.get("output") or det.get("observation") or ""
        print(f"   {a['ts'][11:23]} {a['actor']:<7} {a['event']:<20} {str(brief)[:150]}")
    print(f"   note: {inc['note']}")
    return d


if __name__ == "__main__":
    cmd, name = sys.argv[1], sys.argv[2]
    if cmd == "run":
        fault, node, typ, finals = sys.argv[3:7]
        t = inject(fault, node, "phase3")
        wait(name, node, typ, finals.split(","), t, int(sys.argv[7]) if len(sys.argv) > 7 else 90)
    elif cmd == "wait":
        node, typ, finals, since = sys.argv[3:7]
        wait(name, node, typ, finals.split(","), since, int(sys.argv[7]) if len(sys.argv) > 7 else 90)
    elif cmd == "show":
        show(name, int(sys.argv[3]))
