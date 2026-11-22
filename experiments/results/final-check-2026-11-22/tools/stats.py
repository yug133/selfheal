#!/usr/bin/env python3
"""How strict is "every new value inside the run-2 min-max"?  And do the distributions differ?
 1. If run 2 (n values) and the new run (m values) come from the SAME distribution, the chance that all m new
    values fall inside the run-2 range is n(n-1)/((n+m)(n+m-1)) (exchangeability, continuous values).
 2. Two-sided permutation test (20000 shuffles) on the difference of medians, per metric."""
import csv, random, statistics, sys
random.seed(1)
r2 = list(csv.DictReader(open(sys.argv[1]))); new = list(csv.DictReader(open(sys.argv[2])))
def nums(rows, fault, key, label="auto"):
    return [float(r[key]) for r in rows if r["fault"] == fault and r["label"] == label and r[key] not in ("", "None")]
p_all = 1.0
print(f"{'fault/metric':<30}{'n':>3}{'m':>3}  P(all new in range | same system)   median diff   permutation p")
for fault in ("crash-nginx", "hang-backend", "brute"):
    for key in ("detect_s", "recover_s", "downtime_s"):
        a = nums(r2, fault, key, "selfheal" if (fault, key) == ("hang-backend", "downtime_s") else "auto")
        b = nums(new, fault, key)
        if not a or not b: continue
        n, m = len(a), len(b)
        p_in = n * (n - 1) / ((n + m) * (n + m - 1)); p_all *= p_in
        d0 = statistics.median(b) - statistics.median(a); pool = a + b; hits = 0
        for _ in range(20000):
            random.shuffle(pool)
            hits += abs(statistics.median(pool[n:]) - statistics.median(pool[:n])) >= abs(d0) - 1e-9
        print(f"{fault + ' ' + key:<30}{n:>3}{m:>3}  {p_in:>10.2f}{'':<26}{d0:>+8.2f} s   {hits / 20000:>8.2f}")
print(f"\nP(every metric passes the min-max rule | system unchanged) = {p_all:.4f}")
