#!/usr/bin/env python3
"""Phase 5b: brute-force trials with a clean 60 s SSH window.

    brute_table.py <db> <run2 trials.csv> <phase5 trials.csv> <phase5b trials.csv>

1. Per phase-5b trial: a = first_bad_at - injected_at (same as breakdown.py). a < 0 means the agent's 60 s window
   still held an earlier attack's failures -> the spacing is too short; exits with status 2.
2. Table: run 2 all | run 2 trial 1 (the only one with a clean window) | final #86 (clean) | phase 5b.
   blocked = trials whose incident has a SUCCEEDED block_ip job.
"""
import csv
import sqlite3
import statistics
import sys
from datetime import datetime as D

db = sqlite3.connect(sys.argv[1]); db.row_factory = sqlite3.Row
T = D.fromisoformat


def brute(path):
    return [r for r in csv.DictReader(open(path)) if r["fault"] == "brute" and r["label"] == "auto"]


def info(t):
    if not t["incident"]:
        return dict(t=t, a=None, blocked=False, first_bad=None)
    i = db.execute("SELECT * FROM incidents WHERE id=?", (t["incident"],)).fetchone()
    blocked = db.execute("SELECT COUNT(*) FROM jobs WHERE incident_id=? AND action='block_ip' AND status='SUCCEEDED'",
                         (i["id"],)).fetchone()[0] > 0
    return dict(t=t, a=round((T(i["first_bad_at"]) - T(t["injected_at"])).total_seconds(), 2), blocked=blocked,
                first_bad=i["first_bad_at"], obs=i["observation"])


run2, p5, p5b = brute(sys.argv[2]), brute(sys.argv[3]), brute(sys.argv[4])
print("Phase 5b trials (a = first_bad_at - injected_at; must be > 0):")
bad = 0
for t in p5b:
    x = info(t)
    ok = x["a"] is not None and x["a"] > 0
    bad += not ok
    print(f"  #{t['incident'] or '-':<4} injected {t['injected_at'][11:23]}  first_bad {str(x['first_bad'])[11:23]}  "
          f"a = {x['a']:+.2f} s  {'OK' if ok else 'NEGATIVE -> window not clean'}  detect {t['detect_s']} s  "
          f"verified {t['recover_s']} s  blocked {x['blocked']}  | {x.get('obs', '')[:60]}")
print("  run 2 a per trial:", [info(t)["a"] for t in run2], "  phase 5 a per trial:", [info(t)["a"] for t in p5])


def col(rows):
    xs = [info(t) for t in rows]
    out = []
    for key in ("detect_s", "recover_s"):
        v = [float(t[key]) for t in rows if t[key] not in ("", "None")]
        out.append(f"{len(v)}, {statistics.median(v):.2f}, {min(v):.2f}–{max(v):.2f}" if v else "-")
    out.append(f"{sum(x['blocked'] for x in xs)}/{len(rows)}")
    return out


groups = [("run 2, all 5", run2), ("run 2, trial 1 only (clean)", run2[:1]),
          ("final #86 (clean)", [t for t in p5 if t["incident"] == "86"]), ("phase 5b (130 s)", p5b)]
print("\n| | detection (n, median, min–max) s | fault→verified (n, median, min–max) s | blocked |")
print("|---|---|---|---|")
for name, rows in groups:
    d, r, b = col(rows)
    print(f"| {name} | {d} | {r} | {b} |")
sys.exit(2 if bad else 0)
