# Brief: design and build the dashboard for the Self-Healing Linux Infrastructure Manager

You are building the web dashboard in `controller/web/`. The backend is finished and tested; your job is the
front end only. Read this whole brief before writing anything, then follow the process at the end.

## 1. What this product is

A FastAPI controller (`controller/app.py`, `controller/engine.py`) watches two Ubuntu Server VMs through small
agents. When nginx crashes, a backend hangs, or an SSH brute-force attack starts, it opens an **incident**, runs
**one pre-approved recovery action** (restart a service, block an IP), and then **verifies from outside the node**
that the service really recovered before closing the incident. Some actions wait for an administrator's
approval. Repeated failures are **escalated** to a person (retry limit, circuit breaker). Everything is
written to an **audit log**.

Who uses the dashboard:

- **One administrator** on the controller laptop, with the VMs running in KVM. Two nodes today; design for up to
  about 10 without changing the layout.
- **A university examiner** watching a live demo (a fault is injected; the screen should make it obvious within
  seconds what broke, what the system did, and that it checked its own work).
- **A printed report**: screenshots of this UI go into an academic report (LaTeX, A4, may be printed in
  greyscale). Screens must read well as static images at about 16 cm wide.

The one question the main screen must answer at a glance: **"Is anything broken right now, and what is the
system doing about it?"** Everything else is secondary.

## 2. Hard constraints (do not change)

- Stack: **React + TypeScript + Vite**, inside `controller/web/`. `npm run build` must type-check and write
  `controller/web/dist/`; FastAPI already serves `dist/index.html` at `/` and `/incidents/{id}`, and files at
  `/assets/{name}`. Keep Vite's default `assets/` output folder and hashed file names.
- **No CDNs or remote requests at run time.** Fonts, icons and everything else are bundled (for example
  `@fontsource/*` packages, inline SVG icons). The lab network may be offline, and an admin console should not
  load third-party code.
- **Do not modify** `controller/engine.py`, `controller/db.py`, `agent/`, `experiments/`. Only touch
  `controller/app.py` if an endpoint is genuinely missing, keep every admin route behind `admin_only` /
  `admin_write`, and say exactly what you changed and why.
- Routes: `/` (overview) and `/incidents/:id` (incident detail). Client-side routing with the History API;
  unknown paths show a small not-found state.
- Dependencies: keep them few and justified. A chart library is fine (Recharts is acceptable; uPlot or visx are
  fine if you prefer). No UI kit that brings its own look (no MUI, Ant, Chakra, default shadcn theme).
  Tailwind is allowed only if you define your own tokens rather than using its default palette and look.
- Node.js 20.19+ / 22.12+.

## 3. The API (already implemented, same origin)

Types: `controller/web-fixtures/types.ts`. Real responses captured from a running controller:
`controller/web-fixtures/*.json` (an overview with one ESCALATED and one AWAITING_APPROVAL incident, four
incident details covering automatic recovery, a hung backend, a held stop and an escalation, and 15 minutes of
metrics per node).

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/overview` | `{now, online, nodes[], active[], recent[], jobs[], audit[]}` |
| GET | `/api/v1/stream` | **Server-sent events.** Event name `overview`, data = the same object as `/api/v1/overview`. Pushed only when something changes (checked every 1 s); keep-alive comment every 15 s; `retry: 3000`. |
| GET | `/api/v1/incidents/{id}` | `{incident, evidence, jobs[], audit[], can_approve}`; 404 if unknown |
| POST | `/api/v1/incidents/{id}/approve` | **Must send header `X-Selfheal-UI: 1`** (CSRF guard; 403 without it). Approves an AWAITING_APPROVAL incident or allows one more attempt on an ESCALATED one. 409 if not waiting. |
| GET | `/api/v1/metrics?node=node1&minutes=15` | `{node, minutes, points:[{ts,cpu,mem,disk,load1}]}`, at most ~300 points |
| GET | `/api/v1/incidents`, `/recoveries`, `/audit`, `/policies`, `/nodes` | Older read-only lists; use only if useful |

Data facts that matter for the design:

- Incident states: `OPEN → RECOVERING → VERIFYING → RESOLVED`; `AWAITING_APPROVAL` (needs a click);
  `ESCALATED` (a person must act; offer "Retry once"). Types: `SERVICE_FAILED`, `SERVICE_STOPPED`,
  `APP_UNHEALTHY`, `SSH_BRUTEFORCE`, `NODE_UNREACHABLE`, `CPU_HIGH`, `MEM_HIGH`, `DISK_HIGH`.
- The key numbers per incident are durations, not timestamps: first bad observation → detected (typically
  3–8 s), and first bad → verified healthy (typically 6–12 s; ~25 s for SSH because of a 20 s verification
  window; minutes if a human approved). Show these prominently.
- Job outputs and evidence contain real `nginx` / `systemd` error text and journal lines. They must be readable
  (monospace, wrapping, copyable).
- Timestamps are ISO-8601 UTC; show them in local time, `HH:MM:SS`, 24-hour.
- A node is OFFLINE when it has not reported for 12 s. Agents report every 3 s.

## 4. What each screen must do

**Overview (`/`)**

1. An attention area that is empty and quiet when all is well, and impossible to miss when an incident is
   open. Each open incident: what broke (type, target, node), its state in words, how long it has been open,
   the observation sentence, and the action button when one applies (Approve / Retry once, with a
   confirmation step that is not `window.confirm`).
2. Node health, compact: online/offline, last report age, CPU / memory / disk, each systemd service's state,
   each HTTP check's result, and a small 15-minute CPU and memory trend.
3. Recent recoveries with their two durations, plus one chart that makes detection vs. recovery time
   comparable across incidents.
4. Recovery jobs and the audit log (filterable). These are dense reference tables; treat them that way.
5. A connection indicator: live (stream open), reconnecting (fall back to polling `/api/v1/overview` every
   3 s until the stream returns), unreachable. Never let the screen go stale silently: show data age.

**Incident (`/incidents/:id`)**

What happened (observation, diagnosis, policy action, current state, resolution), a timeline of the five
moments (first bad, detected, first action, verified, resolved) with the durations between them, recovery
jobs with their outputs, the bounded evidence (JSON, readable), and the incident's audit trail. The
approve/retry action sits where the eye lands first when it applies. Live-updates while open.

**States to design, not just the happy path:** all healthy; open incidents of each kind; a node offline;
empty database (first start); stream disconnected; controller unreachable; approve request failing (show
the server's message); very long error text; 10 nodes.

## 5. Design direction: make it look designed, not generated

Use the **frontend-design** skill for this (see process). On top of what it says, hold to these:

**Aim for:** an operations console with a point of view. Think of the clarity of a well-run control room or a
good incident-management tool, not a startup landing page. Information density is a feature here. Commit to
one coherent aesthetic and write it down in a few sentences before coding.

**Rules:**

- Colour carries meaning, so keep it scarce. Neutral surfaces; status colours (healthy / attention / failed /
  in progress) used only for status; at most one accent. Every status is also stated in text or shape, never
  colour alone (greyscale printing, colour-blind viewers).
- Typography does the hierarchy, not boxes. Choose a deliberate pairing (a characterful sans or grotesk for
  UI, a real monospace for identifiers, durations, service names, logs). Bundle the fonts. Tabular numerals
  for every number that changes.
- Provide **both a light and a dark theme** (follows the OS, with a manual toggle remembered in
  `localStorage`). The light theme is the one for report screenshots, so it must be first-class.
- Layout follows the priority in section 4. Not every section is a card; not every card is the same size.
- Motion only where it carries information (a new incident arriving, a state changing); honour
  `prefers-reduced-motion`.

**Avoid (these are what make dashboards look AI-made):** purple/blue gradients, gradient text, glassmorphism,
glows and coloured shadows, a row of identical big-number "stat cards" as the first thing on the page, emoji
or decorative icons, everything in rounded-2xl cards with the same padding, Inter/Roboto by default without a
reason, placeholder copy, fake sparklines, charts that decorate rather than answer a question, centred
hero-style headings, and generic words like "Insights" or "Overview" as section titles where a specific one
would say more.

**Accessibility:** WCAG AA contrast in both themes; full keyboard use with visible focus; buttons are
buttons; tables have headers; live regions announce new incidents politely.

## 6. Process

1. **Skills.** Use the `frontend-design` skill for the design work. If the `webapp-testing` skill is available,
   use it for the browser checks; otherwise drive Playwright directly.
2. **Read** `controller/app.py` (admin API section), `controller/web-fixtures/`, and `README.md` sections
   "How it decides" and "Security design" so the copy uses the system's real vocabulary.
3. **Design brief first, then stop.** Before writing components, give me: the aesthetic in 3–5 sentences, the
   type pairing and why, the colour tokens for both themes, a sketch of the overview layout (ASCII is fine)
   showing what sits where at 1440 px and at 390 px, and how an open ESCALATED incident looks. Wait for my
   go-ahead.
4. **Build** with design tokens as CSS custom properties, small typed components, and one data layer
   (one SSE connection for the whole app, shared by both pages).
5. **Mock mode** for development without the VMs: `npm run dev:mock` serves the fixtures (and lets me switch
   between scenarios: healthy, incidents, node offline, empty, stream down). Keep mock code out of the
   production bundle.
6. **Verify, with evidence:**
   - `npm run build` passes with no type errors; report the gzipped JS size (target under 250 kB).
   - Screenshots of every state in section 4, in light and dark, at 1440 × 900 and 390 × 844, saved to
     `controller/web/screenshots/`. Look at them yourself and fix what looks off before showing me.
   - No horizontal scrolling at 390 px; no console errors; keyboard-only run through approve.
   - Against the real controller (`./run.sh` on 192.168.122.1:8001, or `npm run dev` proxying to it):
     the page goes live, an injected fault (`experiments/inject.sh crash-nginx node1`) appears and resolves
     on screen without a reload, and Approve works on `inject.sh stop-nginx node1`.
7. **Report back** what you built, what you changed outside `controller/web/` (should be nothing), anything
   you could not verify, and the screenshot paths. Do not claim a check passed unless you ran it.
