#!/usr/bin/env python3
"""Per-incident stage durations from the DB, for run 2 vs the final check.
   a  first_bad - injected   (fault -> first unhealthy observation; node clock vs laptop clock)
   b  detected - first_bad   (persistence: waiting for the 2nd report / 2nd probe failure)
   c  dispatched - detected  (engine)
   d  claimed - dispatched   (agent picks up the job: next poll, <= 2 s)
   e  completed - claimed    (restart / block on the node)
   f  verified - completed   (controller's own verification)"""
import csv, sqlite3, statistics, sys
from datetime import datetime as D
db = sqlite3.connect(sys.argv[1]); db.row_factory = sqlite3.Row
T = lambda s: D.fromisoformat(s) if s else None
def rows(trials_csv, label):
    out = []
    for t in csv.DictReader(open(trials_csv)):
        if t["label"] != "auto" or not t["incident"]: continue
        i = db.execute("SELECT * FROM incidents WHERE id=?", (t["incident"],)).fetchone()
        j = db.execute("SELECT * FROM jobs WHERE incident_id=? ORDER BY created_at LIMIT 1", (i["id"],)).fetchone()
        inj = T(t["injected_at"]); s = lambda a, b: round((T(b) - T(a)).total_seconds(), 2) if a and b else None
        out.append(dict(fault=t["fault"], id=i["id"], a=round((T(i["first_bad_at"]) - inj).total_seconds(), 2),
            b=s(i["first_bad_at"], i["detected_at"]), c=s(i["detected_at"], j["created_at"]),
            d=s(j["created_at"], j["claimed_at"]), e=s(j["claimed_at"], j["completed_at"]),
            f=s(j["completed_at"], i["verified_at"]), detect=float(t["detect_s"]), down=t["downtime_s"], attempts=i["attempts"]))
    return out
r2 = rows(sys.argv[2], "run2"); new = rows(sys.argv[3], "new")
for fault in ("crash-nginx", "hang-backend", "brute"):
    print(f"\n== {fault}")
    for name, rs in (("run 2", r2), ("final", new)):
        rs = [r for r in rs if r["fault"] == fault]
        for k in "abcdef":
            v = [r[k] for r in rs if r[k] is not None]
            print(f"  {name:<6}{k}: median {statistics.median(v):6.2f}  min {min(v):6.2f}  max {max(v):6.2f}   {v}")
    for r in [r for r in new if r["fault"] == fault]:
        print(f"  final #{r['id']}: detect {r['detect']} = a {r['a']} + b {r['b']}; claim d {r['d']}; downtime {r['down']}; attempts {r['attempts']}")
