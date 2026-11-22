// End-to-end check against the real controller and VMs (step 6 of FRONTEND_BRIEF.md).
//   node scripts/check-real.mjs            BASE defaults to http://192.168.122.1:8001
// 1. page goes live; 2. inject.sh crash-nginx node1 appears and resolves without a reload;
// 3. inject.sh stop-nginx node1 waits for approval, Approve works from the page, incident resolves.
// Screenshots (real-*) use the shared capture rules (reduced motion, settled page) and go into
// screenshots/report.json with their overflow and console errors: scripts/shots-lib.mjs.
import { chromium } from "playwright-core";
import { capture, mergeReport, newShotContext, summarize, trackErrors } from "./shots-lib.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const BASE = process.env.BASE ?? "http://192.168.122.1:8001";
const INJECT = new URL("../../../experiments/inject.sh", import.meta.url).pathname;
const ok = (m) => console.log(`ok   [${new Date().toLocaleTimeString("en-GB")}] ${m}`);
const fail = (m) => {
  console.log(`FAIL [${new Date().toLocaleTimeString("en-GB")}] ${m}`);
  process.exitCode = 1;
};

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const ctx = await newShotContext(browser);
const page = await ctx.newPage();
const shotErrs = trackErrors(page);
const shots = [];
const errors = [];
let navigations = 0;
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("framenavigated", (f) => f === page.mainFrame() && navigations++);
const shot = async (name) => shots.push(await capture(page, `real-${name}-light-1440.png`, shotErrs, { source: "real" }));

await page.goto(BASE + "/");
await page.waitForSelector("text=Live, updated", { timeout: 15000 });
ok("page is live (stream open)");
await page.waitForSelector(".allclear__title", { timeout: 60000 });
ok(`starting state: "${(await page.locator(".allclear__title").textContent()).trim()}"`);
await page.waitForTimeout(1500);
await shot("all-clear");

// --- crash-nginx: automatic recovery, observed without reload
const { stdout: c } = await run(INJECT, ["crash-nginx", "node1", "dashboard-check"]);
const injectedAt = Date.now();
ok(`inject: ${c.trim()}`);
await page.waitForSelector('.iblock:has-text("nginx on node1 failed")', { timeout: 20000 });
ok(`incident shown on screen ${((Date.now() - injectedAt) / 1000).toFixed(1)} s after inject returned`);
await shot("crash-open");
const crashId = await page.locator('.iblock:has-text("nginx on node1 failed") a[href^="/incidents/"]').first().getAttribute("href");
await page.waitForSelector(".allclear__title", { timeout: 60000 });
ok(`resolved on screen ${((Date.now() - injectedAt) / 1000).toFixed(1)} s after inject returned (${crashId})`);
const row = page.locator(`.recov__row:has(a[href="${crashId}"])`);
(await row.count())
  ? ok(`recovery row: ${(await row.innerText()).replace(/\s+/g, " ").trim()}`)
  : fail("resolved incident missing from recovery times");
await shot("crash-resolved");

// --- stop-nginx: held for approval; approve from the page
await page.waitForTimeout(3000);
const { stdout: s } = await run(INJECT, ["stop-nginx", "node1", "dashboard-check"]);
const stoppedAt = Date.now();
ok(`inject: ${s.trim()}`);
await page.waitForSelector('button:has-text("Approve restart")', { timeout: 30000 });
ok(`"Approve restart" shown ${((Date.now() - stoppedAt) / 1000).toFixed(1)} s after inject`);
await page.waitForTimeout(1500);
await shot("awaiting-approval");
await page.getByRole("button", { name: "Approve restart" }).first().click();
await page.waitForSelector(".approve__confirm");
ok(`confirmation: ${(await page.locator(".approve__confirm p").first().textContent()).trim()}`);
await shot("confirm-approve");
await page.locator(".approve__confirm .btn--primary").click();
await page.waitForSelector("text=Restart approved.", { timeout: 10000 });
ok("controller accepted the approval");
await page.waitForSelector(".allclear__title", { timeout: 60000 });
ok(`approved incident resolved on screen ${((Date.now() - stoppedAt) / 1000).toFixed(1)} s after inject`);
await shot("approved-resolved");

// incident page for the crash, light and dark, both sizes
for (const [w, h] of [
  [1440, 900],
  [390, 844],
]) {
  for (const scheme of ["light", "dark"]) {
    const c2 = await newShotContext(browser, { width: w, height: h, colorScheme: scheme });
    const p2 = await c2.newPage();
    const e2 = trackErrors(p2);
    await p2.goto(BASE + crashId);
    await p2.waitForSelector(".ihead__title");
    await p2.waitForTimeout(800);
    shots.push(await capture(p2, `real-incident-auto-recovery-${scheme}-${w}.png`, e2, { source: "real" }));
    await p2.goto(BASE + "/");
    await p2.waitForSelector(".allclear__title");
    await p2.waitForTimeout(1500);
    const s = await capture(p2, `real-overview-${scheme}-${w}.png`, e2, { source: "real" });
    if (s.overflow > 0) fail(`horizontal overflow ${s.overflow}px at ${w}`);
    shots.push(s);
    await c2.close();
  }
}

navigations === 1 ? ok("no reloads during the run (1 navigation)") : fail(`${navigations} navigations`);
errors.length ? fail(`console errors: ${errors.join(" | ")}`) : ok("no console errors");
if (summarize(shots, mergeReport(shots))) fail("screenshot report has problems");
await browser.close();
