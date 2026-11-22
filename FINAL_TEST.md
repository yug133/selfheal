# Final system test – Self-Healing Linux Infrastructure Manager

**Date:** 2026-11-22, 08:40–10:10 UTC (14:10–15:40 IST). **Code:** git `master`, agent.py md5 `f1a38389` on both
nodes (deployed 09:23 UTC). Evidence folder `experiments/results/final-check-2026-11-22/` (below: `FC/`).
Incident ids are rows in `controller/selfheal.db`. Bugs, root causes and fixes: `TESTLOG.md`.

**Totals: 49 tests: 45 PASS, 3 FAIL, 1 not established.** The 3 FAILs are P5.1–P5.3 (Phase 5, strict run-2
min–max rule; not a regression). Phase 5b (3 tests) re-measured brute force with a clean SSH window. Not established: the code-level answer to P0.3. Two tests (P3.4, P4e.2) failed
first and pass after a fix (counted as PASS, both runs shown); the three Phase 6 layout bugs were known before.

## Results

| Test | Expectation | Result | Evidence |
|---|---|---|---|
| P0.1 | git snapshot; .gitignore covers .venv, node_modules, dist, \_\_pycache\_\_, \*.db, config.json | PASS | commit `b1b87ce`; `.gitignore` (node_modules, dist, \*.db added) |
| P0.2 | backup of selfheal.db and results/ | PASS | `~/selfheal-backup-2026-11-22/` (md5s match the originals) |
| P0.3 | changes since run 2 and timing impact | NOT ESTABLISHED (code) | Nov 14 engine.py/app.py no longer exist anywhere; all engine texts in the Nov 14 DB rows match today's engine; timing answered by Phase 5. TESTLOG "Changes since run 2" |
| P0.4 | report.py on run-2 files = results doc (crash 10/10 4.67/8.09/5.86; hang 10/10 7.42/10.23; brute 5/5 4.70/27.66; cpu-spike 0; manual 5.99) | PASS | `FC/phase0/report-run2-recomputed.txt`; `trials.csv` byte-identical (md5 2ec52c2c), nothing restored |
| P1.1 | py_compile controller/\*.py, agent/agent.py | PASS | system python and controller venv (3.10.14) |
| P1.2 | shellcheck agent/\*.sh, selfheal-block-ip, experiments/\*.sh | PASS | ShellCheck 0.11.0: 0 findings (also after the changes) |
| P1.3 | tsc -b, npm run build, npm test, 0 warnings | PASS | `FC/phase1/tsc.txt`, `build.txt`, `test.txt` (6/6); re-run after Phase 6 changes |
| P1.4 | config.json: only token_sha256 | PASS | no `token` fields, 2 hashes |
| P2.1 | both VMs running | PASS | `virsh list`: node1, node2 running |
| P2.2 | NTP synced, offset recorded | PASS (with caveat) | all 3 synced; measured node−laptop: node1 +154/−62/+8 ms, node2 +62/+15/+29 ms (`FC/environment.txt`, `FC/phase5/clock-*.txt`) |
| P2.3 | controller reachable, both nodes ONLINE, agents active | PASS | `/api/v1/overview`; `systemctl is-active selfheal-agent` |
| P2.4 | reset.sh all → no incidents, nginx + backend active, no ufw block | PASS | `FC/phase2-clean-state.txt` |
| P3.1 | crash-nginx node1 → SERVICE_FAILED → restart → verified → RESOLVED ~5–10 s | PASS | #56, RESOLVED 7.62 s after injection (`FC/phase3/s1.txt`) |
| P3.2 | hang-backend → APP_UNHEALTHY (systemd active) → restart demo-backend → verified | PASS | #57, evidence shows both units active/running; RESOLVED 10.34 s (`s2.txt`) |
| P3.3 | stop-nginx → SERVICE_STOPPED → AWAITING_APPROVAL, no auto restart; approve via API → verified | PASS | #58: 0 jobs after 15 s, nginx inactive; approve without header 403, with `X-Selfheal-UI` 200; RESOLVED 3.16 s after approval (`s3a.txt`, `s3b.txt`); re-run on new agent #74 PASS |
| P3.4 | break-nginx → 2 failed attempts → ESCALATED, nginx error in evidence; reset clears | FAIL → fixed → PASS | before: #59 no nginx error (`s4.txt`). After agent fix: #71, both jobs and the note quote `[emerg] unknown directive "this" in /etc/nginx/conf.d/zz-broken.conf:1`; reset → RESOLVED (`s4-rerun.txt`) |
| P3.5 | brute → SSH_BRUTEFORCE → 192.168.122.12 blocked on node1 22/tcp → verified; reset removes block | PASS | #60 RESOLVED 27.61 s; `s5-ufw-during.txt` DENY present; after reset 0 DENY, node2 reaches node1:22 (`s5-reset.txt`) |
| P3.6 | stop-agent node2 → NODE_UNREACHABLE "node still answers HTTP", alert only | PASS | #61: diagnosis "still answers HTTP (web)", 0 jobs, can_approve false; cleared after reset; re-run #73 PASS |
| P3.7 | crash-nginx node2 ×4, 45 s apart → 3 recoveries, 4th ESCALATED by breaker | PASS | #62–#64 RESOLVED, #65 ESCALATED, 0 jobs, "Circuit breaker open: 3 automatic recoveries of nginx on node2 in the last 300s…" (`s7.txt`); re-run #91–#94 PASS (`s7-rerun.txt`) |
| P4a.1 | wrong / no token rejected, from laptop and both nodes | PASS | 401 ×9, `auth_rejected` audited per source (`FC/phase4/4a-live.txt`) |
| P4a.2 | correct token from the wrong IP rejected | PASS (in-process) | real app.py with test tokens: node1 token from node2 / laptop → 403, node2 token from node1 → 403, own IP → 200, report claiming another node → 403; 8/8 (`4a-inprocess.txt`). Not run live (TESTLOG) |
| P4a.3 | admin API only from the controller host | PASS | `/api/v1/overview` and approve from node1/node2 → 403 |
| P4b.1 | agent refuses a job not on its allowlist | PASS | live: `restart_service ssh` → REJECTED "'ssh' is not in this node's restart allowlist"; ssh not restarted (`4b-live.txt`) |
| P4b.2 | agent refuses an unknown action | PASS | live: `run_command id` → REJECTED "unknown action 'run_command'" |
| P4b.3 | agent refuses an expired job | PASS (unit test) | controller never hands it out (stayed PENDING); `agent/test_agent.py` `test_expired_job_refused`, 10/10 |
| P4c | sudo -l -U selfheal: only systemctl restart \<allowlisted\> and selfheal-block-ip | PASS | node1: restart nginx, restart demo-backend, selfheal-block-ip; node2: restart nginx, selfheal-block-ip (`needs-sudo-node1/2.txt`) |
| P4d.1 | block-ip rejects no argument, "1.2.3.4; id", IPv6/garbage | PASS | exit 2 for all (as root and unprivileged; `4d-unprivileged.txt`, `needs-sudo-node1.txt`) |
| P4d.2 | block-ip rejects 192.168.122.1 (never-block) | PASS | as root: exit 3 "refused: 192.168.122.1 is on /etc/selfheal/never-block" |
| P4d.3 | block-ip accepts 192.168.122.12, cleaned up | PASS | exit 0 "blocked", again "already blocked"; rule deleted, 0 DENY left |
| P4e.1 | controller down 30 s with a fault: agents back off, take no local action | PASS | agent logs "Services are left untouched"; nginx failed for the whole outage; only restart came from a controller job after reconnect (`4e-outage.txt`, `4e-agent-logs.txt`) |
| P4e.2 | controller back: incident handled, agents reconnect | FAIL → fixed → PASS | before: handled (#70) but healthy nodes flagged NODE_UNREACHABLE (#68/#69). After backoff fix: reconnect 7.7 s after start, 0 NODE_UNREACHABLE, #72 recovered (`4e-rerun.txt`) |
| P4f.1 | max 2 attempts per incident | PASS | #59, #71: escalated after attempt 2 |
| P4f.2 | 10 s between attempts | PASS | #59: 10.04 s, #71: 10.04 s (attempt_failed → job_dispatched) |
| P4f.3 | 30 s cooldown | PASS (extra run) | #67 job dispatched at #66 verified + 30.04 s (`phase3/f-cooldown.txt`) |
| P5.1 | crash-nginx node1 ×5: 100 % recovery, values in run-2 range | FAIL (1 value) | 5/5 recovered; downtime 7.63 s > 6.76 s (#80). Cause: random report/poll phases, not a regression (`FC/phase5/breakdown.txt`) |
| P5.2 | hang-backend node1 ×5 | FAIL (2 values) | 5/5; detection 8.96 s > 7.97 s (#83), downtime 9.08 s > 9.05 s. Same cause |
| P5.3 | brute node1 ×3 | FAIL (3 values) | 3/3; detection 6.81 s and 3.56 s outside 3.67–5.68; fault→verified 25.57 s < 25.67 s (faster). Trials 2–3 (#87/#88) had a stale SSH window, like run-2 trials 2–5: see Phase 5b |
| P5.4 | cpu-spike node2 ×3: 0 false positives | PASS | 3/3 no incident; 0 false positives over the whole run |
| P5 overall | every value inside run-2 min–max, 100 % recovery, 0 FP | **FAIL** | 13/13 recovered, 0 FP, 5 values outside; kept as FAIL by decision; cause analysis in TESTLOG |
| P6.1 | 390 px: status label no longer overlaps timer, label kept | PASS | commit `60f98bb`; text check clean |
| P6.2 | 390 px: RecoveryTimes IP wraps, full IP visible | PASS | also fixed at 1440 ("Service stopped, approved by a person") |
| P6.3 | approve-refused-1440: error stays in right column, no gap | PASS | meta 8 px under headline (was ~40 px) |
| P6.4 | clipped/overlapping-text check in shots-lib.mjs, in report.json, PROBLEM lines | PASS | `findTextProblems()`; detects the old bugs; false positive in scroll boxes fixed (`df9c322`) |
| P6.5 | /impeccable audit cross-check, real bugs only | PASS (partial) | file scan 0 findings; rendered scan could not run (SSE keeps network busy); manual review: 1 P3 noted, not changed (`FC/phase6/impeccable-audit.md`) |
| P6.6 | report.json: 110 shots, 0 overflow, 0 clipped, 0 unexpected console errors | PASS | 92 mock + 4 live + 14 real; 0/0/0/0 (`FC/phase6/report-summary.txt`) |
| P6.7 | real shots reviewed: no fade artifacts, key complete, caption counts only automatic recoveries, UTC note | PASS | checked real-overview (light/dark, 1440/390), crash-open, incident-auto-recovery, awaiting-approval, confirm-approve, approved-resolved. First review showed brute rows #87/#88 with "1 min" (stale SSH window); re-taken in Phase 5b, see P5b.3 |
| P5b.1 | brute ×5 at 130 s: every trial has a clean SSH window (a = first_bad − injection > 0) | PASS | a = +2.06 … +2.73 s for #95–#99 (`FC/phase5b/table.txt`) |
| P5b.2 | brute ×5: detected, blocked, verified, 0 false positives | PASS | 5/5 detected, 5/5 blocked, 5/5 verified; 0 FP (`FC/phase5b/report.txt`) |
| P5b.3 | real-overview "Time to detect" panel: no brute row "detected after 1 min" | PASS | after 2 check-real runs the panel lists #89–#103; brute #95–#99 at 3.7–7.1 s (`FC/phase5b/check-real.txt`, real-overview-light-1440) |
| C | cleanup: reset all, agents running, no ufw blocks, controller running | PASS | `FC/cleanup-final-state.txt` |

## Phase 5 – regression measurement vs run 2

Run 2 = Nov 14, recomputed in `FC/phase0/`. Final check = 2026-11-22 09:30–09:55 UTC, same scripts and spacing as
README (`run_trials.sh … 5 110 / 5 110 / 3 60 / 3 30`), watchers on `/` and `/app/`, output in `FC/phase5/`.
Values: n, median, min–max, seconds. Detection and fault→verified are measured from the injection time on the node.

| Fault | Metric | Run 2 | Final check | Inside run-2 range? |
|---|---|---|---|---|
| crash-nginx | recovered | 10/10 | 5/5 | yes |
| | detection | 10, 4.67, 3.91–6.61 | 5, 5.53, 4.18–5.88 | yes |
| | fault→verified | 10, 8.09, 6.96–9.61 | 5, 8.53, 7.18–8.88 | yes |
| | watcher downtime | 10, 5.86, 3.90–6.76 | 5, 6.25, 5.42–7.63 | **no** (7.63) |
| hang-backend | recovered | 10/10 | 5/5 | yes |
| | detection | 10, 7.42, 6.07–7.97 | 5, 7.59, 7.24–8.96 | **no** (8.96) |
| | fault→verified | 10, 10.23, 8.30–11.53 | 5, 9.69, 9.30–10.96 | yes |
| | watcher downtime\* | 10, 9.01, 6.79–9.05 | 5, 7.86, 6.84–9.08 | **no** (9.08) |
| brute | recovered | 5/5 | 3/3 | yes |
| | detection | 5, 4.70, 3.67–5.68 | 3, 4.66, 3.56–6.81 | **no** (6.81, 3.56) |
| | fault→verified | 5, 27.66, 25.67–62.65 | 3, 25.67, 25.57–27.81 | **no** (25.57, faster) |
| cpu-spike | false alerts | 0 of 5 | 0 of 3 | yes |
| all | recovery success / false positives | 35/35, 0 | 13/13, 0 | yes |

\* run 2 measured `/app/` only during the `selfheal`-label hang trials (agent on, same policy); those are the reference.

**Verdict: FAIL** under the stated rule. Cause (`FC/phase5/breakdown.txt`, `stats.txt`): no stage the code controls
changed (engine dispatch 0.00 s, restart 0.04–0.07 s, verification 1.2–2.4 s in both runs). The out-of-range values
come from where a fault lands in the agent's 3 s report cycle (0–3 s), where a job lands in its 2 s poll cycle
(0–2 s), the two hang persistence modes (6.1 s / 7.0 s, both in run 2) and hydra's timing (brute values on both
sides). An unchanged system passes this rule with probability 0.0008 (n = 10 vs m = 5 per metric); permutation tests
on the medians give p = 0.13–1.00 for every metric. **Run-2 crash, hang and cpu-spike numbers remain usable for the
report**: the medians are not distinguishable from today's, recovery is 100 % and false positives 0. **Run-2 brute
numbers do not**: see Phase 5b.

## Phase 5b – brute force with a clean SSH window

Run 2 ran brute trials 60–65 s apart. The engine counts the agent's whole 60 s SSH window
(`engine.py:323–330`), so from trial 2 on the window still held the previous attack's failures and one new failure
re-opened the incident (first_bad_at ~55 s before the injection). Re-measured without changing engine.py or agent.py:
node1 checked for 0 failures from 192.168.122.12 in the last 60 s, then `run_trials.sh brute node1 5 130`
(2026-11-22 10:21–10:32 UTC; clock node1 − laptop +29 → +36 ms). Output `FC/phase5b/`.

| | detection (n, median, min–max) s | fault→verified (n, median, min–max) s | blocked |
|---|---|---|---|
| run 2, all 5 | 5, 4.70, 3.67–5.68 | 5, 27.66, 25.67–62.65 | 5/5 |
| run 2, trial 1 only (clean) | 1, 4.70, 4.70–4.70 | 1, 25.70, 25.70–25.70 | 1/1 |
| final #86 (clean) | 1, 6.81, 6.81–6.81 | 1, 27.81, 27.81–27.81 | 1/1 |
| **phase 5b (130 s)** | **5, 6.59, 5.71–9.82** | **5, 28.64, 26.72–31.82** | **5/5** |

All 5 Phase 5b trials are clean (a = +2.06 … +2.73 s: the first failure in the window is the new attack's). Run 2's
trials 2–5 had a = −52.8 … −57.3 s. Run 2's brute detection (median 4.70 s) is therefore biased low; the clean figures
are about 2 s longer. Use the Phase 5b row for brute force in the report.

## Environment

| | |
|---|---|
| Laptop (controller) | Ubuntu 25.10, kernel 6.17.0-41-generic, Python 3.10.14 (venv: fastapi 0.162.5, uvicorn 0.54.0, httpx 0.28.1), Node v25.2.1, npm 11.6.2, Chrome 157.0.8103.38, libvirt 11.6.0, chrony |
| node1, node2 | Ubuntu 24.04.5 LTS, kernel 6.8.0-149-generic, nginx 1.24.0, Python 3.12.3, psutil 5.9.8, ufw 0.36.2, stress-ng 0.17.06, systemd-timesyncd; hydra v9.5 on node2 |
| NTP offset (node − laptop, measured) | 08:43 UTC: node1 +154.0 ms, node2 +62.3 ms · 09:30: −61.7 / +15.2 ms · 09:55: +8.1 / +29.4 ms. Laptop chrony: 8–12 ms from NTP, RMS 154 ms |
| Policies | unchanged from run 2 (config.json, Nov 14): persistence 2, max attempts 2, retry 10 s, cooldown 30 s, breaker 3/300 s, heartbeat 12 s |
