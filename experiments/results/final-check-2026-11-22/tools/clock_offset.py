#!/usr/bin/env python3
"""Node clock minus laptop clock, from 30 timestamps over one SSH connection (best-RTT third)."""
import statistics, subprocess, sys, time
for ip in sys.argv[1:] or ["192.168.122.11", "192.168.122.12"]:
    p = subprocess.Popen(["ssh", "-o", "BatchMode=yes", f"yug@{ip}", "while read x; do date +%s.%N; done"],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
    res = []
    for _ in range(30):
        t0 = time.time(); p.stdin.write("x\n"); p.stdin.flush(); r = float(p.stdout.readline()); t1 = time.time()
        res.append((t1 - t0, r - (t0 + t1) / 2)); time.sleep(0.05)
    p.stdin.close(); p.wait()
    best = sorted(res)[:10]
    print(f"{time.strftime('%H:%M:%S')} {ip}: node - laptop = {statistics.median(o for _, o in best) * 1000:+.1f} ms "
          f"(RTT {best[0][0] * 1000:.1f}-{best[-1][0] * 1000:.1f} ms)")
