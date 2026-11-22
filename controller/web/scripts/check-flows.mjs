// Interaction checks against `npm run dev:mock` (or BASE pointing at a real controller for `live` only).
//   node scripts/check-flows.mjs [keyboard|live|all]
// keyboard: keyboard-only run through Cancel (focus returns) and Approve, until the incident resolves.
// live:     a fault appears and resolves on screen without a reload (mock "crash-demo" scenario), light and
//           dark; its screenshots (live-*) use the shared capture rules and go into screenshots/report.json.
import { chromium } from "playwright-core";
import { capture, mergeReport, newShotContext, summarize, trackErrors } from "./shots-lib.mjs";

const BASE = process.env.BASE ?? "http://127.0.0.1:5173";
const which = process.argv[2] ?? "all";
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const fail = (m) => {
  console.log("FAIL", m);
  process.exitCode = 1;
};
const ok = (m) => console.log("ok  ", m);
const setScenario = (s) => fetch(`${BASE}/__mock/scenario?s=${s}`, { method: "POST" });
const focused = (p) =>
  p.evaluate(() => {
    const a = document.activeElement;
    const cs = a ? getComputedStyle(a) : null;
    return { text: a?.textContent?.trim().slice(0, 60) ?? "", tag: a?.tagName, outline: cs ? `${cs.outlineStyle} ${cs.outlineWidth}` : "" };
  });

async function tabTo(p, label, max = 60) {
  for (let n = 1; n <= max; n++) {
    await p.keyboard.press("Tab");
    const f = await focused(p);
    if (f.tag === "BUTTON" && f.text === label) return { presses: n, ...f };
  }
  return null;
}

if (which === "keyboard" || which === "all") {
  await setScenario("incidents");
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${BASE}/?shots`);
  await p.waitForSelector(".iblock");

  const r = await tabTo(p, "Retry once");
  if (!r) fail("could not reach Retry once with Tab");
  else ok(`Tab reaches "Retry once" in ${r.presses} presses; focus outline: ${r.outline}`);
  await p.keyboard.press("Enter");
  let f = await focused(p);
  f.text === "Retry once" && (await p.locator(".approve__confirm").count())
    ? ok("Enter opens the confirmation; focus is on its Retry once button")
    : fail(`after Enter focus is on ${JSON.stringify(f)}`);
  await p.keyboard.press("Tab");
  f = await focused(p);
  f.text === "Cancel" ? ok("Tab moves to Cancel") : fail(`expected Cancel, got ${f.text}`);
  await p.keyboard.press("Enter");
  f = await focused(p);
  f.text === "Retry once" && !(await p.locator(".approve__confirm").count())
    ? ok("Cancel closes the confirmation and returns focus to the Retry once button")
    : fail(`after Cancel focus is on ${JSON.stringify(f)}`);
  await p.keyboard.press("Enter");
  await p.keyboard.press("Escape");
  f = await focused(p);
  f.text === "Retry once" && !(await p.locator(".approve__confirm").count())
    ? ok("Escape also cancels and returns focus")
    : fail(`after Escape focus is on ${JSON.stringify(f)}`);

  const a = await tabTo(p, "Approve restart");
  if (!a) fail("could not reach Approve restart");
  else ok(`Tab reaches "Approve restart" (${a.presses} more presses)`);
  await p.keyboard.press("Enter");
  await p.keyboard.press("Enter"); // confirm (focus starts on the confirm button)
  try {
    await p.waitForSelector("text=Restart approved.", { timeout: 4000 });
    ok('Confirming shows "Restart approved." (button and result use the same words)');
  } catch {
    fail("no approval result shown");
  }
  try {
    await p.waitForFunction(() => !document.body.textContent.includes("nginx on node1 was stopped"), null, { timeout: 15000 });
    ok("incident #3 moved from open to resolved without a reload");
  } catch {
    fail("incident #3 did not resolve on screen");
  }
  const said = await p.evaluate(() => [...document.querySelectorAll('[aria-live="polite"]')].map((e) => e.textContent).join(" | "));
  /Incident 3 resolved/.test(said) ? ok(`live region announced: "${said.match(/Incident 3 resolved[^|]*/)[0].trim()}"`) : fail(`live region said: ${said}`);
  errors.length ? fail(`page errors: ${errors.join("; ")}`) : ok("no page errors");
  await p.close();
}

if (which === "live" || which === "all") {
  const shots = [];
  for (const scheme of ["light", "dark"]) {
    await setScenario("crash-demo");
    const ctx = await newShotContext(browser, { colorScheme: scheme });
    const p = await ctx.newPage();
    const errs = trackErrors(p);
    await p.goto(`${BASE}/?shots`);
    await p.waitForSelector(".allclear__title");
    ok(`[${scheme}] starts all clear`);
    await p.waitForSelector(".iblock", { timeout: 10000 });
    const t0 = Date.now();
    const head = await p.locator(".iblock__headline").first().textContent();
    ok(`[${scheme}] incident appeared without reload: "${head}"`);
    const said = await p.evaluate(() => [...document.querySelectorAll('[aria-live="polite"]')].map((e) => e.textContent).join(" | "));
    /New incident/.test(said) ? ok(`announced: "${said.match(/New incident[^|]*/)[0].trim()}"`) : fail(`no announcement (${said})`);
    // the first seconds of an incident: the state the t~0 timeline fix is about
    shots.push(await capture(p, `live-crash-appears-${scheme}-1440.png`, errs, { source: "live" }));
    await p.waitForSelector(".allclear__title", { timeout: 15000 });
    ok(`[${scheme}] resolved on screen ${((Date.now() - t0) / 1000).toFixed(1)} s later, back to "${await p.locator(".allclear__title").textContent()}"`);
    shots.push(await capture(p, `live-crash-resolved-${scheme}-1440.png`, errs, { source: "live" }));
    await ctx.close();
  }
  if (summarize(shots, mergeReport(shots))) fail("screenshot report has problems");
}

await browser.close();
