# TESTLOG – final system test, 2026-11-22

Evidence lives in `experiments/results/final-check-2026-11-22/` (called `FC/` below). Incident ids refer to
`controller/selfheal.db` (backed up before the test to `~/selfheal-backup-2026-11-22/`).

## Changes since run 2 (Nov 14) and whether they can affect detection/recovery timing

What could be established:

| File | Changed | What changed | Can it affect timing? |
|---|---|---|---|
| `controller/engine.py` | Nov 18 12:26 | **Not established.** No copy of the Nov 14 version exists: `~/selfheal-run1` holds only data, `~/Downloads/selfheal.zip` (Nov 20) already contains the Nov 18 file, `/tmp` was cleared by the Nov 21 reboot, and the Claude sessions of Nov 20 only read engine.py. The Nov 18 mtime is the archive's own timestamp (bash history: the code was installed with `unzip -o ~/Downloads/selfheal.zip` both for run 2 and for the dashboard). Indirect evidence: every engine-written text in the Nov 14 rows of the DB (observation, diagnosis, notes, resolutions, the circuit-breaker reason, audit event names and fields) is identical to what the current engine writes (`FC/phase0`, incidents #1, #11, #25, #44 vs #49 and Phase 3). | Unknown from the code; **answered by measurement in Phase 5**. |
| `controller/app.py` | Nov 18 (zip) and Nov 20 14:41 | Nov 18: dashboard JSON API + SPA instead of Jinja2 pages (the Nov 14 version is gone as well). Nov 20: only a catch-all SPA route `/{path:path}` (diff against the zip copy), admin-only. | Agent endpoints and the engine are not touched by the Nov 20 diff; the Nov 18 part is unknown, same as engine.py. |
| `controller/run.sh`, `requirements.txt` | Nov 18 | requirements: fastapi, uvicorn, httpx (jinja2 dropped). The venv is from Nov 14 and was never rebuilt (run.sh only installs when `.venv` is missing), so the run-time packages are the run-2 ones. | No. |
| `agent/*`, `experiments/*`, `config.json`, `db.py`, `config.py` | Nov 14 | Unchanged since run 2 (deployed agent.py and selfheal-block-ip were byte-identical to the repo before this test). | No. |

Phase 4 check of the run-2 numbers (`FC/phase0/report-run2-recomputed.txt`): `report.py` run exactly as after the UI
tests (bash history: `--watch results/watch-node1.csv results/watch-node1-b.csv --watch-app results/watch-app-node1.csv`)
against `injections-final.csv` and a copy of the DB reproduces every figure of the results doc: crash 10/10, 4.67 /
8.09 / 5.86 s; hang 10/10, 7.42 / 10.23 s; brute 5/5, 4.70 / 27.66 s; cpu-spike 0 false alerts; manual downtime
5.99 s. `trials.csv` (modified Nov 20 14:39) is **byte-identical** to this output (md5 2ec52c2c…): on Nov 20 it was
regenerated from the restored `injections-final.csv`, so no rows were added or changed and nothing was restored.
The 6 `dashboard-check` rows of Nov 20 are only in `injections-after-ui-tests.csv` (incidents #49–#54).

## Bugs found

### 1. Escalated incidents never contain the nginx error (Phase 3 step 4, break-nginx)
- **Symptom:** #59 escalated correctly after 2 attempts, but neither the evidence, the job output nor the note
  contained nginx's error; the job output was only `Job for nginx.service failed … See "systemctl status …"` and
  `post-action state: failed/failed`. README promises "with the nginx error in the evidence".
- **Root cause:** the `[emerg]` line goes to the journal only (`journalctl -u nginx` on node1 shows
  `[emerg] unknown directive "this" in /etc/nginx/conf.d/zz-broken.conf:1`). The agent's job output contains only
  systemctl's own stderr (`agent/agent.py`, `execute()`), and the incident evidence is captured at detection, before
  any restart was tried (`engine.py:242-247`). Not a regression: agent.py was unchanged since Nov 14. (The
  dashboard fixture `web-fixtures/incident-4.json` shows the line inside systemctl's output, which real systemd
  does not print.)
- **Fix:** `agent/agent.py:200-204` (`execute`) and `agent/agent.py:212-226` (`start_error`): when a restart fails,
  append the first error line the unit's own processes logged during the attempt
  (`journalctl _SYSTEMD_UNIT=<unit> --since <job start> -o cat`, 3 tries 0.3 s apart). It is the last line of the
  output, which the engine already quotes. Success path unchanged (unit test proves no journal read on success).
  Commit `58525d7`.
- **Evidence:** before: `FC/phase3/s4.txt`, `s4-break-nginx.json` (#59). After: `FC/phase3/s4-rerun.txt`,
  `s4-rerun-break-nginx.json` (#71): both jobs end with
  `2026/11/22 09:24:47 [emerg] 8529#8529: unknown directive "this" in /etc/nginx/conf.d/zz-broken.conf:1`, note:
  `Escalated to administrator. Attempt 2 failed: job failed (exit 1): … [emerg] … unknown directive "this" … All 2 attempts used.`
- **Re-tests passed:** `agent/test_agent.py` 10/10; Phase 3 step 4 re-run (#71, retry spacing 10.04 s,
  `./reset.sh node1` clears it); steps 3, 6, 7 re-run (#74, #73, #91–#94); Phase 4e re-run (#72); Phase 5
  crash-nginx and hang-backend (#76–#85) ran on this agent.

### 2. False NODE_UNREACHABLE for healthy nodes after every controller restart (Phase 4e)
- **Symptom:** after the 30 s controller outage both healthy nodes were flagged NODE_UNREACHABLE ("No report from the
  agent for ever (since controller start)", #68/#69, opened 12 s after the controller started). Same pattern at
  every earlier restart in the DB: #45/#46 (Nov 14), #47/#48 (Nov 20), #55 (today).
- **Root cause:** the engine gives agents `heartbeat_timeout_s` = 12 s after start (`engine.py:198`), but the agent's
  retry backoff grows to 30 s (`agent.py`, `run_forever`, `min(30.0, …)`). The agents slept 30 s and reconnected 24 s
  after the controller started (agent log: `retrying in 30s` at 08:56:26, `reachable again` 08:56:56).
- **Fix:** `agent/agent.py:265-267`: backoff cap 8 s (2, 4, 8, 8 …), below the 12 s grace. No detection
  threshold, report interval, persistence, cooldown or breaker value changed. Commit `35facb6`.
- **Evidence:** before: `FC/phase4/4e-outage.txt`, `4e-agent-logs.txt`. After: `FC/phase4/4e-rerun.txt`,
  `4e-rerun-agent-logs.txt`: agents retried every 8 s, reconnected 7.7–7.8 s after start, **0** NODE_UNREACHABLE.
- **Re-tests passed:** Phase 4e re-run (#72, 0 false alerts); Phase 3 step 6 re-run (#73), step 3 re-run (#74),
  step 7 re-run (#91–#94) on the deployed agent; Phase 5 crash/hang/brute ran on it.

### 3. Dashboard: status label overlaps "open for N s" at 390 px (Phase 6)
- **Root cause:** `.mark { white-space: nowrap }` (`StatusMark.css:5`) inside the `minmax(0,1fr)` grid cell; the long
  label ran into the `auto` timer cell; a grid cell cannot wrap under its neighbour.
- **Fix:** `Attention.tsx:93-103`, `Attention.css:68-76`: label and timer share one flex-wrap row (`.iblock__top`);
  the timer wraps under the label when the row is too narrow, otherwise stays right-aligned. Commit `60f98bb`.
- **Evidence/re-test:** new text check reports the overlap on the old CSS
  (`span.mark__text "Medium-severity alert…" <> p.iblock__open "open for 48 s": 19x11px`) and none after.

### 4. Dashboard: RecoveryTimes row header overflows its cell (390 px and 1440 px)
- **Root cause:** two rules beat the intended mobile `white-space: normal` (RecoveryTimes.css): `.dense th
  { white-space: nowrap }` (Tables.css:22, higher specificity) and the desktop column width
  `.recov__table th:first-child { width: 34% }`, which also matches the row header `th.recov__inc` and squeezes it in
  the mobile grid. Measured: "#5 192.168.122.12 on node1" 168 px of text in an 83 px cell; at 1440 px
  "Service stopped, approved by a person" 8 px outside (found by the new check, not on the original list).
- **Fix:** `RecoveryTimes.css` `.recov__table th.recov__inc { white-space: normal }` (all widths) and
  `width: auto` in the mobile query. The IP is never split. Commit `60f98bb`.

### 5. Dashboard: refused approval pushes the meta line down (approve-refused-1440)
- **Root cause:** the action area spans only the head and meta rows; button + error (101 px) is taller than those
  rows, so the grid stretched them (meta line ~40 px below the headline).
- **Fix:** `Attention.css` `.iblock:has(.approve__error)` lets the action column also span the body row (mobile
  layout unchanged). Measured after: meta 8 px (row gap) under the headline, error still in the right column.
- Bugs 3–5 re-test: `npm run screenshots` (92 mock), `check-flows.mjs` (4 live, 18 checks), `check-real.mjs`
  (14 real, 13 checks): report.json 110 shots, 0 overflow, 0 clipped, 0 overlapping, 0 unexpected console errors
  (`FC/phase6/report-summary.txt`). tsc, build (no warnings) and `npm test` 6/6 pass after the change.

### 6. My own new text check reported a false overlap (Phase 6, test tooling)
- **Symptom:** after adding `findTextProblems()`, `incident-hung-backend-*` (4 shots) reported the evidence JSON
  "overlapping" the Audit trail.
- **Root cause:** `.evidence__pre` is a scroll box (`pages.css:192-193`, `max-height: 32rem; overflow: auto`). Its
  scrolled-out lines have layout rects below the box but are not painted there; the check used the raw rects.
- **Fix:** `controller/web/scripts/shots-lib.mjs` `visiblePart()`: overlap is measured on the part of each text rect
  inside every scrolling ancestor, starting with the element itself. Commit `df9c322`.
- **Re-test:** the pre-fix dashboard CSS (checked out from `35facb6` temporarily) is still flagged
  (label/timer 19x11 px at 390), the current one is clean; all 110 shots clean.

### Brute window: brute-force trials less than 60 s + attack apart are not independent (not fixed in code)
- **Symptom:** in Phase 5, #87/#88 showed "detected after 1 min, verified 1 min 22 s" on the dashboard, and their
  `first_bad_at` lay ~55 s *before* the injection (`FC/phase5/breakdown.txt`: a = −55.84 s, −56.80 s). Run 2 had the
  same in trials 2–5 (#22–#25: a = −53.27, −57.30, −53.15, −52.75 s); only trial 1 (#21, a = +2.36 s) was clean.
- **Cause:** `controller/engine.py:323–330`. The rule counts the agent's whole 60 s SSH window (`info["count"] >=
  threshold`); the block check (`last <= blocked_at + grace_s`) stops skipping as soon as ONE new failure arrives
  after the previous block; and `first_bad` is the oldest failure in the window. With trials 60–65 s apart
  (`run_trials.sh brute node1 5 60`) the window still held the previous attack's ~8–20 failures, so the first new
  failure re-opened the incident: detection was shortened (not only the dashboard's "first bad"), and report.py's
  detection and fault→verified times for those trials are biased low. **Correction:** earlier in this log I wrote
  that report.py's numbers were unaffected; that was wrong.
- **Why the engine was not changed:** the user decided not to change engine.py/agent.py in the final test. The rule
  "≥ 5 failures from one IP in 60 s" is what README specifies and what run 2 measured; a correct fix needs
  per-failure times from the agent (or resetting the count at each block) and would change detection behaviour and
  invalidate every brute number. It is a property of back-to-back attacks from the same address, not of a single
  attack (#60, #86 and run-2 #21 are correct).
- **Evidence / re-measurement (Phase 5b, `FC/phase5b/`):** `run_trials.sh brute node1 5 130` after checking node1
  had 0 failures from 192.168.122.12 in the last 60 s. All 5 trials clean: a = +2.06 … +2.73 s (`table.txt`).
  Detection median 6.59 s (5.71–9.82), fault→verified 28.64 s (26.72–31.82), 5/5 blocked and verified, 0 false
  positives (`report.txt`). Run 2 brute (4.70 s / 27.66 s) therefore understates detection; for the report use the
  Phase 5b figures (or run-2 trial 1 only: 4.70 s / 25.70 s, n = 1).
- **Dashboard:** `check-real.mjs` was run twice (the panel lists the 15 most recent resolved incidents, `app.py`
  `LIMIT 15`; one run would have left #87/#88 as the last two rows). real-overview now shows #89–#103, brute rows
  #95–#99 at 3.7–7.1 s detected / 24.7–29.1 s verified; no "1 min" row (`FC/phase5b/check-real.txt`).

### Not fixed / noted
- **Brute window**: see the entry "Brute window" above (not fixed in code; re-measured in Phase 5b).
- **Phase 4a, correct token from the wrong IP** was tested in-process (real app.py, test tokens, temp DB,
  `FC/phase4/4a-inprocess.txt`, 8/8), not live: reading the real tokens from `~/.bash_history` was blocked by the
  permission classifier, and the nodes' `/etc/selfheal/agent.json` needs root.
- **Phase 4b, expired job:** the controller never hands out an expired job (claim query filters `expires_at > now`;
  the expired test row stayed PENDING), so the agent's own expiry check is covered by `agent/test_agent.py` only.
- **Phase 4f, cooldown** could not be read from Phase 3 (no fault landed within 30 s of a recovery; cooldown waits
  leave no audit event), so one targeted run was added: #67 dispatched at verified(#66) + 30.04 s.
- **Clock offset:** nodes report NTP-synced, but measured directly node1 − laptop was +154 ms at 08:43, −62 ms at
  09:30 and +8 ms at 09:55 UTC (node2 +62, +15, +29 ms); the laptop's NTP sources are ±160–236 ms. Cross-clock
  times (detection, fault→verified) carry roughly ±0.2 s of clock uncertainty. Not changed.
- **Plaintext agent tokens in `~/.bash_history`** (the original `install.sh --token …` commands). Not touched; the
  user should delete those lines or rotate the tokens.
- **`impeccable detect` on the rendered page** could not run (navigation times out: the page keeps an SSE stream
  open). `FC/phase6/impeccable-audit.md`.

## Phase 5 – regression measurement (2026-11-22 09:30–09:55 UTC, fixed agent f1a38389)

`FC/phase5/` : `report.txt` (report.py), `compare.txt` (vs run-2 min–max), `breakdown.txt` (stage durations from
the DB), `stats.txt`, `trials.csv`, `injections.csv`, `watch-node1.csv`, `watch-app-node1.csv`, clock offsets
`clock-before.txt` / `clock-after.txt` (node1 −62 → +8 ms, node2 +15 → +29 ms).
A first attempt at 09:28 was aborted (`FC/phase5-aborted-0928/README.txt`): my start-time wait was computed in local
time, so trial 1 started inside the node1/nginx breaker window and was (correctly) escalated (#75). Not used.

Result: 13/13 automatic recoveries, cpu-spike 3/3 no incident, 0 false positives. **By the prompt's rule (every
value inside the run-2 min–max) Phase 5 FAILS on 5 values**: crash downtime 7.63 (run 2: 3.90–6.76), hang detection
8.96 (6.07–7.97), hang downtime 9.08 (6.79–9.05), brute detection 6.81 and 3.56 (3.67–5.68), brute fault→verified
25.57 (25.67–62.65, i.e. faster).

Cause (from `breakdown.txt`): no stage the code controls changed. Engine dispatch 0.00 s in both runs, restart
0.04–0.07 s, verification 1.2–2.4 s (run 2: 1.2–3.0 s). The out-of-range values come from two random phases that
the design bounds: fault → first unhealthy report (0–3 s, agent report interval) and dispatch → claim (0–2 s, poll
interval), plus the 6.1 s / 7.0 s persistence modes for hangs (both present in run 2) and hydra's attempt timing
(brute values fall on both sides; note that Phase 5 brute trials 2–3, like run-2 trials 2–5, did not have a clean SSH
window: see "Brute window" and Phase 5b). E.g. #80 = a 2.43 s + d 1.71 s together; run 2 had a ≤ 2.77, d ≤ 1.61, never both.
Clock offset changes (< 0.1 s) cannot explain it. Not a regression → nothing fixed, nothing re-run.

Why the criterion itself is the problem (`stats.txt`): if run 2 and the new run come from the same system, the
chance that all 5 new values land inside the range of 10 old ones is 10·9/(15·14) = 0.43 per metric (0.36 for
brute, 3 vs 5); over the 8 metrics the chance that an **unchanged** system passes is 0.0008. Permutation tests on
the medians: p = 0.13–1.00 for every metric, i.e. no detectable difference from run 2. Raised with the user
before going on; the rule was not changed.

## Test infrastructure changes (no effect on the system under test)
- `experiments/inject.sh`: `INJECT_LOG` override (default unchanged) so new runs never append to the run-2
  `results/injections.csv` (commit `2179372`).
- `FC/tools/ftest.py` (inject + follow incident via API), `FC/tools/auth_test.py` (in-process auth test with test
  tokens and a temp DB), `FC/tools/needs-sudo.sh` (steps needing the nodes' sudo password, run by the user).
- `controller/web/scripts/shots-lib.mjs`: clipped/overlapping-text check (`clipped`, `overlapping`, `textProblems`
  in report.json; PROBLEM lines).
- `.gitignore`: `*.db`, `node_modules/`, `dist/`, `.venv/`, screenshot PNGs added; `final-check-*` results are
  committed, run-1/run-2 result files stay out of git.
