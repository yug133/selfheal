// Unit tests for src/lib/timeline.ts (the recovery track's data). No test framework: node:test, with the
// TypeScript loaded through Vite's own module runner (already a dev dependency).
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { runnerImport } from "vite";

const { module: tl } = await runnerImport(new URL("../src/lib/timeline.ts", import.meta.url).pathname, { configFile: false, logLevel: "silent" });
const { buildTimeline, axisSpan, tickStep, MIN_AXIS_S } = tl;

const T0 = Date.parse("2026-11-20T07:48:09.000Z");
const iso = (ms) => new Date(ms).toISOString();

/** A SERVICE_FAILED incident like the live crash: first bad at T0, detected 1.9 s later, job just sent. */
function crash(over = {}) {
  return {
    id: 6, node: "node1", type: "SERVICE_FAILED", target: "nginx", severity: "high", status: "RECOVERING",
    first_bad_at: iso(T0), detected_at: iso(T0 + 1900), updated_at: iso(T0 + 1900), action_started_at: iso(T0 + 1900),
    verified_at: null, resolved_at: null, observation: "", diagnosis: "", action: "restart_service", attempts: 1,
    approved_by: null, note: null, resolution: null, ...over,
  };
}

/** What Track.tsx draws for a timeline on its own scale: ticks (step for a ~1000 px track) and shapes in range. */
function drawn(timeline) {
  const span = axisSpan(timeline);
  const step = tickStep(span, 14);
  const ticks = [];
  for (let t = 0; t <= span + 1e-6; t += step) ticks.push(t);
  return { span, ticks, shapes: timeline.moments.filter((m) => m.at <= span).map((m) => m.shape) };
}

for (const [name, elapsedMs] of [
  ["elapsed = 0 (clock not yet at first bad)", 0],
  ["elapsed < 1 s", 400],
  ["now behind detection (client tick lag)", 1200],
  ["now before first bad (clock skew)", -800],
]) {
  test(`open incident, ${name}: axis >= 5 s, ticks, Detected diamond and Now after it`, () => {
    const t = buildTimeline(crash(), [], [], T0 + elapsedMs);
    const d = drawn(t);
    assert.ok(d.span >= MIN_AXIS_S, `span ${d.span}`);
    assert.ok(d.ticks.length >= 3, `ticks ${d.ticks}`);
    assert.ok(d.shapes.includes("diamond"), "Detected diamond is drawn");
    assert.ok(d.shapes.includes("square"), "First action square is drawn");
    const det = t.moments.find((m) => m.key === "detected").at;
    const now = t.moments.find((m) => m.key === "now").at;
    assert.ok(now >= det, `Now (${now}) is not before Detected (${det})`);
    assert.ok(t.end >= det, "end is not before detection");
    const detect = t.segments.find((g) => g.kind === "detect");
    assert.ok(detect.to < d.span, "Detecting bar does not fill the whole axis");
  });
}

test("long-open incident: axis follows elapsed time, not the 5 s floor", () => {
  const t = buildTimeline(crash(), [], [], T0 + 47_000);
  assert.equal(axisSpan(t), 47);
});

test("resolved incident: axis ends at the last moment", () => {
  const t = buildTimeline(crash({ status: "RESOLVED", verified_at: iso(T0 + 6300), resolved_at: iso(T0 + 6300) }), [], [], T0 + 60_000);
  assert.equal(axisSpan(t), 6.3);
  assert.ok(!t.moments.some((m) => m.shape === "now"));
});
