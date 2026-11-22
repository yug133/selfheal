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
  `./reset.sh node1` clears it); Phase 4e re-run (#72); Phase 5 crash-nginx and hang-backend run on this agent.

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
- **Re-tests passed:** Phase 4e re-run; Phase 3 step 6 (stop-agent) see Phase 5 section / FINAL_TEST.md.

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

### Not fixed / noted
- **Clock offset:** nodes report NTP-synced, but measured directly node1 is ~+154 ms and node2 ~+62 ms ahead of the
  laptop (laptop's NTP sources ±160–236 ms). Detection/recovery times on node1 read ~0.15 s short. Not changed.
- **Plaintext agent tokens in `~/.bash_history`** (the original `install.sh --token …` commands). Not touched; the
  user should delete those lines or rotate the tokens.
- **`impeccable detect` on the rendered page** could not run (navigation times out: the page keeps an SSE stream
  open). `FC/phase6/impeccable-audit.md`.

## Test infrastructure changes (no effect on the system under test)
- `experiments/inject.sh`: `INJECT_LOG` override (default unchanged) so new runs never append to the run-2
  `results/injections.csv` (commit `2179372`).
- `FC/tools/ftest.py` (inject + follow incident via API), `FC/tools/auth_test.py` (in-process auth test with test
  tokens and a temp DB), `FC/tools/needs-sudo.sh` (steps needing the nodes' sudo password, run by the user).
- `controller/web/scripts/shots-lib.mjs`: clipped/overlapping-text check (`clipped`, `overlapping`, `textProblems`
  in report.json; PROBLEM lines).
- `.gitignore`: `*.db`, `node_modules/`, `dist/`, `.venv/`, screenshot PNGs added; `final-check-*` results are
  committed, run-1/run-2 result files stay out of git.
