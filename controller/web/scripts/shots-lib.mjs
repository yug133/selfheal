// Shared capture rules for every screenshot script (screenshots.mjs, check-flows.mjs, check-real.mjs), so mock,
// live and real shots are all taken the same way and all land in screenshots/report.json.
//   - contexts use reducedMotion: "reduce" (no mid-fade frames);
//   - before a shot: fonts loaded, running animations/transitions finished, a frame for ResizeObserver layout;
//   - each shot records horizontal overflow, clipped/overlapping text (findTextProblems) and the console errors
//     logged since the previous shot.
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
 * Text that a reader cannot fully see. Runs in the page; returns descriptions of
 *   - clipped:     text cut off by an ancestor with overflow hidden/clip (not a scroll container), or by
 *                  text-overflow: ellipsis, or running outside its own box (e.g. a nowrap IP leaving its cell);
 *   - overlapping: two pieces of text from different elements drawn over each other.
 * Ignored on purpose: visually hidden text (.sr-only / clip), tooltips (overlays by design), hidden elements.
 */
function findTextProblems() {
  const TOL = 1;
  const describe = (el) => {
    const t = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 50);
    return `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""} "${t}"`;
  };
  const skip = (el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (a.getAttribute("role") === "tooltip" || cs.clip !== "auto" || (cs.clipPath !== "none" && cs.clipPath !== "")) return true;
    }
    return !el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const boxOf = (el) => {
    let b = el;
    while (b && ["inline", "contents"].includes(getComputedStyle(b).display)) b = b.parentElement;
    return b;
  };
  // The part of a text rect that is actually painted: cut to every scrolling ancestor (overflow auto/scroll),
  // e.g. the evidence <pre> with max-height. Text scrolled out of view is not drawn over what follows it.
  const visiblePart = (el, r) => {
    let { left, top, right, bottom } = r;
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (!/auto|scroll/.test(cs.overflowX + cs.overflowY)) continue;
      const b = a.getBoundingClientRect();
      left = Math.max(left, b.left); top = Math.max(top, b.top);
      right = Math.min(right, b.right); bottom = Math.min(bottom, b.bottom);
    }
    return right - left > 1 && bottom - top > 1 ? { left, top, right, bottom, height: bottom - top } : null;
  };
  const pieces = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.data.trim()) continue;
    const el = n.parentElement;
    if (!el || skip(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1) pieces.push({ el, r, vis: visiblePart(el, r) });
  }
  const clipped = new Map();
  const note = (el, why) => clipped.has(el) || clipped.set(el, `${describe(el)}: ${why}`);
  for (const { el, r } of pieces) {
    const own = boxOf(el);
    if (own && own instanceof HTMLElement) {
      const cs = getComputedStyle(own);
      const scrolls = /auto|scroll/.test(cs.overflowX);
      const b = own.getBoundingClientRect();
      if (!scrolls && (r.right > b.right + TOL || r.left < b.left - TOL))
        note(el, `runs ${Math.round(Math.max(r.right - b.right, b.left - r.left))}px outside its box`);
      if (cs.textOverflow === "ellipsis" && own.scrollWidth > own.clientWidth + TOL) note(el, "truncated with an ellipsis");
    }
    for (let a = own?.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (/auto|scroll/.test(cs.overflowX + cs.overflowY)) break; // reachable by scrolling
      if (/hidden|clip/.test(cs.overflowX + cs.overflowY)) {
        const b = a.getBoundingClientRect();
        if (r.right > b.right + TOL || r.left < b.left - TOL || r.bottom > b.bottom + TOL || r.top < b.top - TOL)
          note(el, `cut off by ${describe(a).split(" ")[0]}`);
        break;
      }
    }
  }
  const overlapping = [];
  const seen = new Set();
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const p = pieces[i], q = pieces[j];
      if (!p.vis || !q.vis || p.el === q.el || p.el.contains(q.el) || q.el.contains(p.el)) continue;
      const w = Math.min(p.vis.right, q.vis.right) - Math.max(p.vis.left, q.vis.left);
      const h = Math.min(p.vis.bottom, q.vis.bottom) - Math.max(p.vis.top, q.vis.top);
      // line boxes of neighbouring lines may touch; only count real overlap of the glyph areas
      if (w > 2 && h > 0.4 * Math.min(p.vis.height, q.vis.height)) {
        const key = `${describe(p.el)} <> ${describe(q.el)}`;
        if (!seen.has(key)) seen.add(key) && overlapping.push(`${key}: ${Math.round(w)}x${Math.round(h)}px`);
      }
    }
  }
  return { clipped: [...clipped.values()], overlapping };
}

/**
 * Settles, measures overflow and clipped/overlapping text, takes a full-page screenshot and returns its report entry.
 * `expected(e)` marks console errors the state is designed to cause (e.g. a refused approval's 409).
 */
export async function capture(page, file, errs, { source, expected = () => false } = {}) {
  await settle(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const text = await page.evaluate(findTextProblems);
  await page.screenshot({ path: SHOTS + file, fullPage: true });
  const all = errs ? errs.take() : [];
  return {
    file, source, overflow,
    clipped: text.clipped.length, overlapping: text.overlapping.length,
    ...(text.clipped.length || text.overlapping.length ? { textProblems: [...text.clipped, ...text.overlapping].slice(0, 20) } : {}),
    errors: all.filter((e) => !expected(e)), expectedErrors: all.filter(expected).length,
  };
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
  // an entry without a "clipped" field was taken before the text check existed: it counts as unchecked
  const textBad = (r) => r.clipped === undefined || r.clipped > 0 || r.overlapping > 0;
  const bad = (rs) => rs.filter((r) => r.overflow > 0 || r.errors.length || textBad(r));
  for (const r of bad(entries)) {
    const what = [
      r.overflow > 0 ? `overflow ${r.overflow}px` : "",
      r.clipped > 0 ? `${r.clipped} clipped text` : "",
      r.overlapping > 0 ? `${r.overlapping} overlapping text` : "",
      r.errors.join(" | "),
    ].filter(Boolean);
    console.log("PROBLEM", r.file, what.join(", "));
    for (const t of r.textProblems ?? []) console.log("        ", t);
  }
  const all = bad(report);
  const bySource = report.reduce((m, r) => ((m[r.source ?? "?"] = (m[r.source ?? "?"] ?? 0) + 1), m), {});
  console.log(
    `${entries.length} shots taken now; report.json holds ${report.length} (${Object.entries(bySource).map(([k, v]) => `${v} ${k}`).join(", ")}).`,
  );
  const unchecked = report.filter((r) => r.clipped === undefined).length;
  console.log(
    all.length
      ? `${all.length} shots in report.json have overflow, clipped/overlapping text or unexpected console errors` +
          (unchecked ? ` (${unchecked} predate the text check; re-take them)` : "") + "."
      : "No horizontal overflow, no clipped or overlapping text and no unexpected console errors in any shot.",
  );
  return all.length;
}
