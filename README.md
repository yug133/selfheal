# Self-Healing Linux Infrastructure Manager

A central controller watches Linux servers through small agents. When a monitored service crashes, an application hangs or an SSH brute-force attack starts, it opens an incident, collects bounded evidence, runs one pre-approved recovery action, and **checks for itself** that the problem is gone before closing the incident. Every step is written to an audit log and shown on a dashboard.

## Lab

| Machine | Role | Address |
|---|---|---|
| Laptop (Ubuntu 25.10, KVM host) | Controller + dashboard | `192.168.122.1:8001` |
| node1 (Ubuntu Server 24.04) | Agent, nginx, demo backend behind nginx `/app/` | `192.168.122.11` |
| node2 (Ubuntu Server 24.04) | Agent, nginx; attacker for the SSH brute-force test | `192.168.122.12` |

## Layout

```
controller/   FastAPI app, SQLite, detection/recovery engine, dashboard
  app.py        agent API, admin JSON API, live event stream, serves the built dashboard
  engine.py     rules, incident state machine, verification, cooldown, circuit breaker
  db.py         schema (one unresolved incident per node/type/target is enforced by a unique index)
  config.py     config loading; tokens are stored only as SHA-256 hashes
  config.example.json   nodes, HTTP checks, policies
  new_token.py  generates a node token + its hash
  run.sh        creates the venv on first run and starts uvicorn on 192.168.122.1
  web/          dashboard: React + TypeScript + Vite (built into web/dist, which the controller serves)
agent/        everything installed on a node
  agent.py               the agent (stdlib + psutil only)
  install.sh             one-command install
  selfheal-agent.service systemd unit (runs as user 'selfheal')
  selfheal-block-ip      the only firewall command the agent can run; validates its argument
  demo-backend.service   small backend app on 127.0.0.1:8080 (node1)
  nginx-selfheal-demo.conf  nginx site proxying /app/ to the backend (node1)
experiments/  fault injection and measurement (run from the laptop)
  inject.sh  reset.sh  watch.sh  run_trials.sh  report.py
```

## Setup

### 1. Controller (laptop)

```bash
cd ~/selfheal/controller
python3 new_token.py node1          # keep both lines of output
python3 new_token.py node2
cp config.example.json config.json
nano config.json                     # paste each token_sha256 into its node
./run.sh                             # first run creates .venv and installs FastAPI etc.
```

Open **http://192.168.122.1:8001**. Both nodes show OFFLINE until their agents are installed. The top bar shows **Live** while the dashboard is receiving pushed updates from the controller. The controller listens only on the libvirt network, not on Wi-Fi.

If the laptop runs ufw, allow the VMs to reach it: `sudo ufw allow from 192.168.122.0/24 to any port 8001`.

### 2. Agents (from the laptop)

```bash
scp -r ~/selfheal/agent yug@192.168.122.11:~/
scp -r ~/selfheal/agent yug@192.168.122.12:~/

ssh -t yug@192.168.122.11 'cd ~/agent && sudo ./install.sh --node node1 --token <NODE1_TOKEN> \
    --services nginx,demo-backend --demo-backend --lab-operator yug'
ssh -t yug@192.168.122.12 'cd ~/agent && sudo ./install.sh --node node2 --token <NODE2_TOKEN> \
    --services nginx --lab-operator yug'
```

The installer creates the `selfheal` service account, writes `/etc/selfheal/agent.json` (mode 640), installs the sudoers rule (checked with `visudo -c` first), enables ufw allowing only SSH and HTTP, and starts the agent. At the end it prints exactly what the agent may run as root.

Both nodes should turn ONLINE on the dashboard within a few seconds. Check with `journalctl -u selfheal-agent -f` on a node.

### 3. Dashboard (only if you change it)

The controller serves the built dashboard from `controller/web/dist`; until it has been built, `/` answers 503 with a hint. Building or changing it needs Node.js 20.19+ or 22.12+:

```bash
cd ~/selfheal/controller/web
npm ci                 # once
npm run dev            # live-reloading UI on http://127.0.0.1:5173, API calls go to the running controller
npm run build          # type-check and rebuild dist/; the controller serves the new files immediately
```

How it works:

- The page opens one **server-sent events** stream (`/api/v1/stream`). The controller checks once a second whether anything changed (new audit entry, incident update, new sample, job in flight) and pushes a fresh overview only then. If the stream drops, the browser reconnects by itself and the page polls every 3 s in the meantime, so it never goes stale silently.
- Charts: CPU and memory per node for the last 15 minutes (`/api/v1/metrics`), and detection and recovery times for recent incidents.
- **Approve / Retry once** calls `POST /api/v1/incidents/{id}/approve`. Like every admin route it only answers the controller host, and it also requires an `X-Selfheal-UI: 1` header. A page on another site cannot add that header without a CORS preflight, which the controller never grants, so a malicious tab in the same browser cannot approve actions (CSRF).

Admin JSON API (controller host only): `/api/v1/overview`, `/api/v1/incidents`, `/api/v1/incidents/{id}`, `/api/v1/recoveries`, `/api/v1/audit`, `/api/v1/metrics?node=node1&minutes=15`, `/api/v1/policies`, `/api/v1/stream`.

## Demo script

Run from `~/selfheal/experiments` on the laptop, with the dashboard open.

| Step | Command | What the dashboard shows |
|---|---|---|
| 1. Crash | `./inject.sh crash-nginx node1` | SERVICE_FAILED, "killed by a signal", restart, verified, RESOLVED in ~5 s |
| 2. Running but broken | `./inject.sh hang-backend node1` | systemd says everything is active, but `/app/` returns 504 → APP_UNHEALTHY → restart demo-backend → verified |
| 3. Deliberate stop | `./inject.sh stop-nginx node1` | SERVICE_STOPPED → AWAITING_APPROVAL (no automatic restart). Click **Approve** → restarted and verified |
| 4. Broken config | `./inject.sh break-nginx node1` | Restart fails twice → ESCALATED, with the nginx error in the evidence. Then `./reset.sh node1` → cleared |
| 5. Brute force | `./inject.sh brute node1` | node2 runs hydra against node1 → SSH_BRUTEFORCE → node2 blocked on node1's firewall → verified: no new failures |
| 6. Agent down | `./inject.sh stop-agent node2` | NODE_UNREACHABLE, "the node still answers HTTP, so the agent has failed"; alert only |
| 7. Circuit breaker | `./inject.sh crash-nginx node2` four times, ~45 s apart (wait for each to recover) | Three restarts succeed; the 4th incident is escalated: "Circuit breaker open: 3 automatic recoveries … in the last 300s" |

`./reset.sh all` puts both nodes back into a clean state at any time.

## Measuring (results table)

```bash
./watch.sh http://192.168.122.11/ results/watch-node1.csv &      # independent ground truth
./run_trials.sh crash-nginx node1 10 110
./run_trials.sh hang-backend node1 10 110
./run_trials.sh brute node1 5 60
./run_trials.sh cpu-spike node2 5 30                               # false-positive check
python3 report.py --watch results/watch-node1.csv
```

Baselines for comparison (agent off on node1, `AGENT=off` keeps `reset.sh` from restarting it):

- `manual`: run `./inject.sh crash-nginx node1 manual` and fix it by hand over SSH.
- `systemd`: `experiments/baseline/restart-baseline.conf` as a drop-in for nginx and demo-backend (`Restart=on-failure`).
- `monit`: `experiments/baseline/monit-baseline.conf` with `set daemon 2`, the same 2-failures-in-a-row rule.

Use `--watch-app` for a second watcher on `/app/` so backend hangs get a downtime figure; a service still down 60 s after the fault (`--horizon`) is reported as not recovered.

Keep trial spacing at 110 s or more for recovery trials. The circuit breaker opens after 3 automatic recoveries of the same target within 300 s, so faster trials would (correctly) escalate.

`report.py` prints, per fault: detection time (MTTD), recovery time (fault → verified), downtime from the watcher, whether the outcome matched the policy, the recovery success rate, and false positives.

## How it decides

| Incident | Detected when | Action | Verified by |
|---|---|---|---|
| SERVICE_FAILED | unit `failed` or Result ≠ success, 2 reports in a row | restart (automatic) | fresh report says active **and** the controller's own HTTP checks pass |
| SERVICE_STOPPED | unit inactive with Result=success (clean stop) | restart **after approval** | same |
| APP_UNHEALTHY | controller's HTTP check fails twice while systemd says every service is active (confirmed by an agent report newer than the first failure; if a lower-layer check such as nginx's `/` also fails, only the lower layer is blamed) | restart the check's recovery target | HTTP checks pass from the controller |
| SSH_BRUTEFORCE | ≥ 5 failed passwords from one IP in 60 s | block that IP on 22/tcp | no new failures from that IP in the 20 s after the block |
| NODE_UNREACHABLE | no report for 12 s | none (alert) | — |
| CPU/MEM/DISK_HIGH | over 90 % for 10 reports (disk: 2) | none (alert); data is never deleted | — |

Safety limits: at most 2 attempts per incident (10 s apart), 30 s cooldown after a successful recovery of the same target, circuit breaker after 3 automatic recoveries in 300 s, jobs expire after 30 s, and a job that is claimed but never answered is marked LOST.

## Security design

- **Agent identity:** each node has its own token. The controller stores only the SHA-256 hash, compares in constant time, and also requires the request to come from that node's IP.
- **Least privilege:** the agent runs as `selfheal` (no login shell). sudo allows exactly `systemctl restart <allowlisted service>` and `/usr/local/sbin/selfheal-block-ip`, nothing else.
- **Two allowlists:** the controller only creates known actions, and the agent independently checks every job against its own allowlist and refuses expired jobs. A compromised controller still cannot make a node run arbitrary commands.
- **No shell anywhere:** commands run as argument lists. `selfheal-block-ip` validates the IP itself, because a sudoers rule cannot restrict arguments safely.
- **Never-block list:** the controller's address can never be blocked, so the system cannot lock itself out.
- **Controller outage:** agents retry with backoff and never act on their own; workloads keep running.
- **Lab-only shortcut:** `--lab-operator yug` gives the `yug` account passwordless sudo for the fault-injection commands, so experiment timing isn't distorted by password prompts. That rule includes all of `systemctl`, so it is effectively root. Don't use it outside an isolated lab.
- **Dashboard writes need a custom header:** approvals require `X-Selfheal-UI: 1`, which blocks cross-site form posts (CSRF).
- **Not done (future work):** TLS between agent and controller, dashboard login, credential rotation.

## Questions to expect in the viva

- **Why not `Restart=on-failure` in systemd or a Nagios event handler?** Those restart a process on one machine. This system verifies the fix from outside the node (HTTP), catches failures systemd cannot see (a hung backend that is still "active"), refuses to undo a deliberate stop, limits itself with a circuit breaker, works across nodes, and records an audit trail.
- **What stops a restart loop?** Max attempts, cooldown, circuit breaker, and escalation to a human.
- **What if the controller is compromised?** It can only request allowlisted actions; the node re-checks every job and has no general command endpoint.
- **How do you know the numbers are right?** Fault times are taken on the node itself (NTP-synced), and downtime comes from an independent curl watcher, not from the system grading itself.
