# /impeccable audit cross-check (2026-11-22), scoped to Attention, RecoveryTimes, ApproveControl, StatusMark

- `impeccable detect` on the 7 source files: 0 findings (regex rules only; it says element rules did not run).
- `impeccable detect <dev:mock URL>` at 1440x900 and 390x844: did NOT run. Every navigation timed out
  (30 s) because the page keeps its server-sent-events stream open and the detector waits for network idle.
  The rendered checks were done instead by scripts/shots-lib.mjs (overflow + clipped/overlapping text) on all shots.
- Manual review for real bugs only (no layout, palette or type-scale changes):
  - P1 (fixed): label/timer overlap at 390 px, Attention.tsx/.css.
  - P1 (fixed): RecoveryTimes row header overflow at 390 px (IP) and at 1440 px ("Service stopped, approved by a person").
  - P2 (fixed): approve-refused error stretched the headline/meta rows apart at 1440 px.
  - P3 (not changed): RecoveryTimes `.recov__tip role="tooltip"` is not referenced by aria-describedby,
    so screen readers do not announce it; the same times are on the linked incident page.
  - Confirm dialog: role=group + aria-labelledby, Escape cancels, error uses role=alert, result uses role=status: OK.
