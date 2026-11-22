#!/usr/bin/env python3
"""Phase 5: compare per-trial values of the new run with the run-2 min-max range.

    compare.py <run2 trials.csv> <new trials.csv> [--offset-ms node1=154]

Pass = every new value inside [run-2 min, run-2 max], 100 % as-expected, 0 false positives (checked separately).
Hang downtime: run 2 measured /app/ only for the 'selfheal' label runs (agent on, same policy), so those are the
reference for hang-backend downtime.
"""
import csv
import statistics
import sys

run2 = list(csv.DictReader(open(sys.argv[1])))
new = list(csv.DictReader(open(sys.argv[2])))
METRICS = [("detect_s", "detection"), ("recover_s", "fault->verified"), ("downtime_s", "watcher downtime")]


def nums(rows, key):
    out = []
    for r in rows:
        try:
            out.append(float(r[key]))
        except (TypeError, ValueError):
            pass
    return out


fails = 0
print(f"{'fault':<13}{'metric':<18}{'run 2 (n, median, min-max)':<32}{'final check (n, median, min-max)':<36}result")
for fault in ("crash-nginx", "hang-backend", "brute", "cpu-spike"):
    mine = [r for r in new if r["fault"] == fault and r["label"] == "auto"]
    ref = [r for r in run2 if r["fault"] == fault and r["label"] == "auto"]
    ok_n = sum(r["as_expected"] == "True" for r in mine)
    print(f"{fault:<13}{'as expected':<18}"
          f"{sum(r['as_expected'] == 'True' for r in ref)}/{len(ref):<30}{ok_n}/{len(mine):<34}"
          f"{'PASS' if mine and ok_n == len(mine) else 'FAIL'}")
    fails += not (mine and ok_n == len(mine))
    for key, label in METRICS:
        r2 = nums(ref, key)
        if key == "downtime_s" and fault == "hang-backend":
            r2 = nums([r for r in run2 if r["fault"] == fault and r["label"] == "selfheal"], key)
            label += "*"
        v = nums(mine, key)
        if not r2 and not v:
            continue
        lo, hi = (min(r2), max(r2)) if r2 else (None, None)
        out = [x for x in v if lo is None or not (lo <= x <= hi)]
        if not r2:
            res = "no run-2 data"
        elif not v:
            res = "FAIL (no values measured)"
        else:
            res = "PASS" if not out else f"FAIL {out}"
        fails += res.startswith("FAIL")
        f2 = f"{len(r2)}, {statistics.median(r2):.2f}, {lo:.2f}-{hi:.2f}" if r2 else "-"
        fv = f"{len(v)}, {statistics.median(v):.2f}, {min(v):.2f}-{max(v):.2f}" if v else "-"
        print(f"{'':<13}{label:<18}{f2:<32}{fv:<36}{res}")
print("\n* hang downtime reference = run-2 'selfheal' label trials (the only run-2 hang trials with an /app/ watcher)")
sys.exit(1 if fails else 0)
