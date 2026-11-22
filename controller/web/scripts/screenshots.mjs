// Screenshots of every state, light and dark, 1440x900 and 390x844, against `npm run dev:mock`.
// Also records console errors and horizontal overflow per shot.
//   npm run dev:mock          (in another terminal)
//   npm run screenshots       [-- name-filter]
// Uses the system Chrome through playwright-core (CHROME env var to override the path).
// Capture rules (reduced motion, settle before the shot, report entries) are shared: scripts/shots-lib.mjs.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { capture, mergeReport, newShotContext, SHOTS as OUT, summarize, trackErrors } from "./shots-lib.mjs";

const BASE = process.env.BASE ?? "http://127.0.0.1:5173";
const filter = process.argv[2] ?? "";
mkdirSync(OUT, { recursive: true });

const setScenario = (s, keep = false) => fetch(`${BASE}/__mock/scenario?s=${s}${keep ? "&keep=1" : ""}`, { method: "POST" });

/** name, scenario, path, optional interaction before the shot */
const STATES = [
  ["overview-healthy", "healthy", "/"],
  ["overview-incidents", "incidents", "/"],
  ["overview-circuit-breaker", "breaker", "/"],
  ["overview-in-progress", "in-progress", "/"],
  ["overview-node-offline", "offline", "/"],
  ["overview-empty", "empty", "/"],
  ["overview-ten-nodes", "ten-nodes", "/"],
  ["overview-long-error", "long-error", "/"],
  ["overview-stream-down", "stream-down", "/", async (p) => p.waitForSelector(".banner--attn", { timeout: 8000 })],
  [
    "overview-unreachable",
    "incidents",
    "/",
    async (p) => {
      await setScenario("unreachable", true);
      await p.waitForSelector(".banner--fail", { timeout: 12000 });
      await p.waitForTimeout(2500);
    },
  ],
  ["confirm-approve-stopped", "incidents", "/", (p) => openConfirm(p, "Approve restart")],
  ["confirm-retry-exhausted", "incidents", "/", (p) => openConfirm(p, "Retry once")],
  ["confirm-retry-breaker", "breaker", "/", (p) => openConfirm(p, "Retry once")],
  [
    "approve-refused",
    "approve-fails",
    "/",
    async (p) => {
      await openConfirm(p, "Retry once");
      await p.locator(".approve__confirm .btn--primary").click();
      await p.waitForSelector(".approve__error", { timeout: 5000 });
    },
  ],
  ["incident-escalated", "incidents", "/incidents/4"],
  ["incident-awaiting-approval", "incidents", "/incidents/3"],
  ["incident-auto-recovery", "incidents", "/incidents/1"],
  ["incident-hung-backend", "incidents", "/incidents/2"],
  ["incident-circuit-breaker", "breaker", "/incidents/8"],
  ["incident-approved-recovery", "healthy", "/incidents/3"],
  ["incident-long-error", "long-error", "/incidents/4"],
  ["incident-not-found", "incidents", "/incidents/99"],
  ["page-not-found", "incidents", "/nothing-here"],
];

async function openConfirm(p, label) {
  await p.getByRole("button", { name: label }).first().click();
  await p.waitForSelector(".approve__confirm");
}

const SIZES = [
  [1440, 900],
  [390, 844],
];
const THEMES = ["light", "dark"];

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const report = [];
for (const [name, scenario, path, prep] of STATES) {
  if (filter && !name.includes(filter)) continue;
  for (const theme of THEMES) {
    for (const [w, h] of SIZES) {
      await setScenario(scenario);
      const ctx = await newShotContext(browser, { width: w, height: h, colorScheme: theme });
      const page = await ctx.newPage();
      const errs = trackErrors(page);
      await page.goto(`${BASE}${path}${path.includes("?") ? "&" : "?"}shots`);
      await page.waitForSelector("main#main");
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(900); // metrics fetch + ResizeObserver layout
      if (prep) await prep(page);
      // Expected: these states log the failed requests they are designed to cause
      // (stream down 503, unreachable 502, refused approval 409, unknown incident 404).
      const codes = { "overview-stream-down": "503", "overview-unreachable": "502", "approve-refused": "409", "incident-not-found": "404" }[name];
      const expected = (e) => !!codes && e.includes(`the server responded with a status of ${codes}`);
      report.push(await capture(page, `${name}-${theme}-${w}.png`, errs, { source: "mock", expected }));
      await ctx.close();
    }
  }
}
await browser.close();
console.log(`${report.length} screenshots in ${OUT}`);
if (summarize(report, mergeReport(report))) process.exitCode = 1;
