// Scenario switcher for `npm run dev:mock` only (injected by mock/plugin.ts; never in the build).
// Hidden while the URL has ?shots so screenshots show only the app.
(async () => {
  if (new URLSearchParams(location.search).has("shots")) return;
  const r = await fetch("/__mock/scenarios");
  const { current, all } = (await r.json()) as { current: string; all: Record<string, string> };
  const box = document.createElement("div");
  box.setAttribute("style", "position:fixed;right:12px;bottom:12px;z-index:99;background:#fff;color:#111;border:2px dashed #b42318;padding:6px 8px;font:12px system-ui");
  const label = document.createElement("label");
  label.textContent = "Mock scenario ";
  const sel = document.createElement("select");
  for (const [k, v] of Object.entries(all)) {
    const o = document.createElement("option");
    o.value = k;
    o.textContent = v;
    o.selected = k === current;
    sel.append(o);
  }
  sel.onchange = async () => {
    await fetch(`/__mock/scenario?s=${sel.value}&keep=1`, { method: "POST" });
    if (sel.value !== "unreachable") location.reload();
  };
  label.append(sel);
  box.append(label);
  document.body.append(box);
})();
