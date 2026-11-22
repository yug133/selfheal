# Selfheal dashboard

React + TypeScript + Vite. `npm run build` type-checks and writes `dist/`, which the controller serves at `/`
and `/incidents/{id}` (assets at `/assets/{name}`). No CDN or remote request at run time: fonts are bundled.

```bash
npm ci
npm run dev          # http://127.0.0.1:5173, API proxied to the controller (CONTROLLER=http://host:port to change)
npm run dev:mock     # same UI on the captured fixtures, with a scenario switcher (bottom right)
npm run build        # type-check + dist/
```

## Mock mode

`npm run dev:mock` serves `controller/web-fixtures/*.json` (captured from a real controller) through a Vite
dev-server plugin in `mock/`. Timestamps are moved to the present so ages and durations tick. Scenarios: open
incidents (captured), escalated by the circuit breaker, recovery in progress, all healthy, a live crash that
recovers, node offline, empty database, stream down, controller unreachable, approve refused, very long error
text, 10 nodes. Anything not captured is marked synthetic in `mock/world.ts` and uses the engine's wording;
`mock/fixtures/incident-8-circuit-breaker.json` is the synthetic circuit-breaker incident. The mock is only
loaded by `vite.config.ts` in `serve` + `mock` mode, so none of it is in `dist/`.

## Checks

```bash
npm run dev:mock &                       # then:
npm run screenshots                      # every state, light/dark, 1440x900 and 390x844 -> screenshots/
node scripts/check-flows.mjs             # keyboard-only approve/cancel, live fault without reload (mock)
node scripts/check-real.mjs              # real controller + VMs: crash-nginx and stop-nginx + Approve
```

The scripts use the system Chrome through `playwright-core` (`CHROME=/path/to/chrome` to override).

## Structure

- `src/lib/live.ts`: the one data layer. One `EventSource` on `/api/v1/stream` for the whole app; polls
  `/api/v1/overview` every 3 s while the stream is down; tracks data age. Both pages read from it.
- `src/lib/incident.ts`: every sentence about an incident (headline, state words, confirmation copy) is
  derived here from the incident's own data.
- `src/lib/timeline.ts` + `src/components/Track.tsx`: the recovery track, drawn to scale in seconds from the
  first bad observation; used in the open-incident area, the recovery-times chart and the incident page.
- `src/styles/tokens.css`: colour and type tokens for both themes. Colour is used for status only.
