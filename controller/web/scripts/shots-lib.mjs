// Shared capture rules for every screenshot script (screenshots.mjs, check-flows.mjs, check-real.mjs), so mock,
// live and real shots are all taken the same way and all land in screenshots/report.json.
//   - contexts use reducedMotion: "reduce" (no mid-fade frames);
//   - before a shot: fonts loaded, running animations/transitions finished, a frame for ResizeObserver layout;
//   - each shot records horizontal overflow and the console errors logged since the previous shot.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const SHOTS = new URL("../screenshots/", import.meta.url).pathname;
const REPORT = SHOTS + "report.json";

export function newShotContext(browser, { width = 1440, height = 900, colorScheme = "light" } = {}) {
  return browser.newContext({ viewport: { width, height }, colorScheme, deviceScaleFactor: 1, reducedMotion: "reduce" });
}

/** Waits until the page is visually settled: fonts, animations and transitions done, layout measured. */
export async function settle(page, extraMs = 150) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(async () => {
    const deadline = performance.now() + 3000;
    while (performance.now() < deadline) {
      const running = document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity);
      if (!running.length) break;
      await Promise.allSettled(running.map((a) => a.finished));
    }
    // two frames: ResizeObserver callbacks (track widths) run, then React re-renders with the measured width
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(extraMs);
}

/** Collects console errors per page; `take()` returns those since the last call. */
export function trackErrors(page) {
  let errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  return {
    take() {
      const e = errors;
      errors = [];
      return e;
    },
    peek: () => [...errors],
  };
}

/**
 * Settles, measures overflow, takes a full-page screenshot and returns its report entry.
 * `expected(e)` marks console errors the state is designed to cause (e.g. a refused approval's 409).
 */
export async function capture(page, file, errs, { source, expected = () => false } = {}) {
  await settle(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: SHOTS + file, fullPage: true });
  const all = errs ? errs.take() : [];
  return { file, source, overflow, errors: all.filter((e) => !expected(e)), expectedErrors: all.filter(expected).length };
}

/** Merges entries into report.json, replacing any earlier entry for the same file. Returns the merged report. */
export function mergeReport(entries) {
  let report = [];
  if (existsSync(REPORT)) {
    try {
      report = JSON.parse(readFileSync(REPORT, "utf8"));
    } catch {
      report = [];
    }
  }
  const mine = new Set(entries.map((e) => e.file));
  report = [...report.filter((r) => !mine.has(r.file)), ...entries].sort((a, b) => a.file.localeCompare(b.file));
  writeFileSync(REPORT, JSON.stringify(report, null, 2));
  return report;
}

/** Prints problems for the given entries and for the whole report; returns the number of bad shots overall. */
export function summarize(entries, report) {
  const bad = (rs) => rs.filter((r) => r.overflow > 0 || r.errors.length);
  for (const r of bad(entries)) console.log("PROBLEM", r.file, r.overflow > 0 ? `overflow ${r.overflow}px` : "", r.errors.join(" | "));
  const all = bad(report);
  const bySource = report.reduce((m, r) => ((m[r.source ?? "?"] = (m[r.source ?? "?"] ?? 0) + 1), m), {});
  console.log(
    `${entries.length} shots taken now; report.json holds ${report.length} (${Object.entries(bySource).map(([k, v]) => `${v} ${k}`).join(", ")}).`,
  );
  console.log(all.length ? `${all.length} shots in report.json have overflow or unexpected console errors.` : "No horizontal overflow and no unexpected console errors in any shot.");
  return all.length;
}
