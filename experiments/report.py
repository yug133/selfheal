#!/usr/bin/env python3
"""Turn experiment logs into the results table.

    python3 report.py [--db ../controller/selfheal.db] [--watch results/watch-node1.csv ...]

For every injected fault it finds the matching incident and computes:
  * detection time  = incident detected_at - injection time   (MTTD)
  * recovery time   = incident verified_at - injection time    (only for verified automatic recoveries)
  * downtime        = from the independent watcher: first non-200 after injection -> first 200 again
It also counts false positives: incidents that no injected fault explains.
"""
import argparse
import csv
import sqlite3
import statistics
from datetime import datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent

# fault -> (expected incident type, expected target or None for any, expected outcome)
EXPECTED = {
    "crash-nginx":   ("SERVICE_FAILED", "nginx", "auto-recovered"),
    "crash-backend": ("SERVICE_FAILED", "demo-backend", "auto-recovered"),
    "hang-backend":  ("APP_UNHEALTHY", "demo-backend", "auto-recovered"),
    "stop-nginx":    ("SERVICE_STOPPED", "nginx", "held for approval"),
    "break-nginx":   ("SERVICE_FAILED", "nginx", "escalated"),
    "brute":         ("SSH_BRUTEFORCE", None, "auto-recovered"),
    "stop-agent":    ("NODE_UNREACHABLE", "agent", "alert"),
    "cpu":           ("CPU_HIGH", "cpu", "alert"),
    "cpu-spike":     (None, None, "no incident"),
}


WEB_FAULTS = {"crash-nginx", "stop-nginx", "break-nginx"}   # break "/"   -> measured by --watch
APP_FAULTS = {"hang-backend", "crash-backend"}               # break "/app/" -> measured by --watch-app
# Labels for runs where the self-healing agent was OFF and something else (or a person) did the fixing.
BASELINES = {"manual", "systemd", "monit"}
NOT_RECOVERED = "not recovered"


def ts(s):
    return datetime.fromisoformat(s) if s else None


def secs(a, b):
    return round((b - a).total_seconds(), 2) if a and b else None


def load_watch(paths):
    samples = []
    for p in paths:
        with open(p) as f:
            for row in csv.DictReader(f):
                samples.append((ts(row["ts"]), row["code"]))
    samples.sort()
    return samples


def downtime(samples, start, horizon=60):
    """First non-200 at/after start, then first 200 after that.
    Returns seconds, 0.0 if the watcher never saw an error, NOT_RECOVERED if the service was still
    down `horizon` seconds after the fault, or None if the watcher has no samples for this trial."""
    end = start + timedelta(seconds=horizon)
    down_at, seen = None, False
    for t, code in samples:
        if t < start - timedelta(seconds=1) or t > end:
            continue
        seen = True
        if down_at is None and code != "200":
            down_at = t
        elif down_at is not None and code == "200":
            return round((t - down_at).total_seconds(), 2)
    if not seen:
        return None
    return 0.0 if down_at is None else NOT_RECOVERED


def judge(conn, inc, exp_type, exp_outcome, label=""):
    """Describe what happened to the incident and whether it matches the policy's intent."""
    if exp_type is None:
        return ("no incident (correct)", True) if not inc else ("UNEXPECTED incident", False)
    if not inc and exp_outcome == "auto-recovered" and label in BASELINES:
        return f"{label} baseline (agent off)", True
    if not inc:
        return "NOT DETECTED", False
    events = {r[0] for r in conn.execute("SELECT event FROM audit WHERE incident_id=?", (inc["id"],))}
    engine_jobs = conn.execute("SELECT COUNT(*) FROM jobs WHERE incident_id=? AND initiated_by='engine'",
                               (inc["id"],)).fetchone()[0]
    all_jobs = conn.execute("SELECT COUNT(*) FROM jobs WHERE incident_id=?", (inc["id"],)).fetchone()[0]
    steps = []
    if "approval_required" in events:
        steps.append("held for approval")
    if "incident_escalated" in events:
        steps.append("escalated")
    if inc["verified_at"]:
        steps.append("recovered after approval" if inc["approved_by"] else "auto-recovered")
    elif inc["status"] == "RESOLVED":
        steps.append("cleared (no automated fix)")
    elif not steps:
        steps.append("alert only" if all_jobs == 0 else inc["status"].lower())
    outcome = " -> ".join(steps)
    ok = {
        "auto-recovered": bool(inc["verified_at"]) and not inc["approved_by"],
        "held for approval": "approval_required" in events and engine_jobs == 0,
        "escalated": "incident_escalated" in events,
        "alert": all_jobs == 0,
    }.get(exp_outcome, False)
    return outcome, ok


def summary(values):
    v = [x for x in values if isinstance(x, (int, float))]
    if not v:
        return "-"
    return f"mean {statistics.mean(v):.2f} | median {statistics.median(v):.2f} | min {min(v):.2f} | max {max(v):.2f}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=str(HERE.parent / "controller" / "selfheal.db"))
    ap.add_argument("--injections", default=str(HERE / "results" / "injections.csv"))
    ap.add_argument("--watch", nargs="*", default=[], help="watcher CSVs for the node's /")
    ap.add_argument("--watch-app", nargs="*", default=[], help="watcher CSVs for the node's /app/")
    ap.add_argument("--horizon", type=float, default=60,
                    help="a service still down this many seconds after the fault counts as not recovered")
    ap.add_argument("--watch-node", default="node1", help="node whose web URL the watcher polled")
    ap.add_argument("--out", default=str(HERE / "results" / "trials.csv"))
    args = ap.parse_args()

    with open(args.injections) as f:
        injections = [r for r in csv.DictReader(f) if r["injected_at"]]
    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    incidents = [dict(r) for r in conn.execute("SELECT * FROM incidents ORDER BY detected_at")]
    watch = load_watch(args.watch) if args.watch else []
    watch_app = load_watch(args.watch_app) if args.watch_app else []

    def trial_downtime(inj, t0):
        if inj["node"] != args.watch_node:
            return None
        if inj["fault"] in WEB_FAULTS and watch:
            return downtime(watch, t0, args.horizon)
        if inj["fault"] in APP_FAULTS and watch_app:
            return downtime(watch_app, t0, args.horizon)
        return None

    used = set()
    trials = []
    for inj in injections:
        t0 = ts(inj["injected_at"])
        exp_type, exp_target, exp_outcome = EXPECTED.get(inj["fault"], (None, None, "?"))
        match = None
        for inc in incidents:
            if inc["id"] in used or inc["node"] != inj["node"]:
                continue
            det = ts(inc["detected_at"])
            # 60 s window: trials are >= 60 s apart, so a later trial's incident is never borrowed.
            if not (t0 - timedelta(seconds=2) <= det <= t0 + timedelta(seconds=60)):
                continue
            if exp_type and inc["type"] == exp_type and (exp_target is None or inc["target"] == exp_target):
                match = inc
                break
        if match:
            used.add(match["id"])
        outcome, as_expected = judge(conn, match, exp_type, exp_outcome, inj.get("label", ""))
        trials.append({
            "fault": inj["fault"], "node": inj["node"], "label": inj.get("label", ""),
            "injected_at": inj["injected_at"], "incident": match["id"] if match else "",
            "type": match["type"] if match else "", "detect_s": secs(t0, ts(match["detected_at"])) if match else None,
            "recover_s": secs(t0, ts(match["verified_at"])) if match else None,
            "attempts": match["attempts"] if match else "", "outcome": outcome, "expected": exp_outcome,
            "as_expected": as_expected,
            # nginx faults are measured on "/", backend faults on "/app/"; brute and cpu don't touch HTTP.
            "downtime_s": trial_downtime(inj, t0),
        })

    first = min((ts(i["injected_at"]) for i in injections), default=None)
    last = max((ts(i["injected_at"]) for i in injections), default=None)
    false_pos = [i for i in incidents if i["id"] not in used and first and
                 first - timedelta(seconds=30) <= ts(i["detected_at"]) <= last + timedelta(seconds=180)
                 and i["type"] != "NODE_UNREACHABLE"]

    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    with open(args.out, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(trials[0].keys()) if trials else ["fault"])
        w.writeheader()
        w.writerows(trials)

    print(f"\n{len(trials)} trials -> {args.out}\n")
    print(f"{'fault':<14}{'label':<8}{'n':>3}{'detected':>10}{'as expected':>13}  detection s / recovery s / downtime s")
    groups = {}
    for t in trials:
        groups.setdefault((t["fault"], t["label"]), []).append(t)
    for (fault, label), rows in groups.items():
        detected = sum(1 for r in rows if r["incident"])
        as_exp = sum(1 for r in rows if r["as_expected"])
        print(f"{fault:<14}{label:<8}{len(rows):>3}{detected:>10}{as_exp:>13}")
        print(f"{'':<14}  detection : {summary([r['detect_s'] for r in rows])}")
        if any(r["recover_s"] is not None for r in rows):
            print(f"{'':<14}  recovery  : {summary([r['recover_s'] for r in rows])}")
        measured = [r["downtime_s"] for r in rows if r["downtime_s"] is not None]
        if measured:
            back = sum(1 for d in measured if d != NOT_RECOVERED)
            print(f"{'':<14}  downtime  : {summary(measured)}")
            print(f"{'':<14}  service back within {args.horizon:.0f} s (watcher): {back}/{len(measured)}")
    eligible = [t for t in trials if t["expected"] == "auto-recovered" and t["label"] not in BASELINES]
    if eligible:
        ok = sum(1 for t in eligible if t["as_expected"])
        print(f"\nRecovery success rate: {ok}/{len(eligible)} = {100 * ok / len(eligible):.0f}% "
              f"(eligible = trials whose policy allows automatic recovery)")
    print(f"False positives (incidents no injected fault explains): {len(false_pos)}")
    for i in false_pos:
        print(f"   #{i['id']} {i['type']} {i['target']} on {i['node']} at {i['detected_at']}")


if __name__ == "__main__":
    main()
