// src/cli/products-page.mjs — the products dashboard page.
//
// One self-contained HTML document: its style and script are inline and it
// loads nothing from anywhere (no fonts, CDNs or images), so it works offline
// and the server's Content-Security-Policy can forbid everything else. It
// talks only to its own server, through relative URLs under the token path.

export function productsPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Omni Products</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f5f6f8; --panel: #ffffff; --line: #dde1e7; --text: #14171c; --dim: #5d6673;
  --accent: #2f6fde; --ok: #1f8a4c; --warn: #b26a00; --bad: #c23934; --off: #9aa3ae;
  --shadow: 0 1px 2px rgba(16, 24, 40, .06);
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #0e1116; --panel: #161b22; --line: #2a313b; --text: #e6e9ee; --dim: #8d97a5;
    --accent: #6ea2ff; --ok: #3fbf74; --warn: #e0a032; --bad: #ef6b63; --off: #59616c; --shadow: none; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
.wrap { max-width: 1120px; margin: 0 auto; padding: 28px 20px 60px; }
header { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { font-size: 22px; margin: 0; letter-spacing: -.01em; }
h2 { font-size: 15px; margin: 30px 0 10px; }
.sub { color: var(--dim); font-size: 13px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 16px; box-shadow: var(--shadow);
  display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.card h3 { margin: 0; font-size: 16px; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.ver { color: var(--dim); font-weight: 400; font-size: 12px; font-variant-numeric: tabular-nums; }
.kind { margin-left: auto; font-size: 11px; font-weight: 500; color: var(--dim); text-transform: uppercase; letter-spacing: .06em; }
.blurb { color: var(--dim); margin: 0; }
.states { display: flex; gap: 8px; flex-wrap: wrap; }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--line); font-size: 12px; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--off); flex: none; }
.pill.ok .dot { background: var(--ok); } .pill.warn .dot { background: var(--warn); } .pill.bad .dot { background: var(--bad); }
.detail { font-size: 12px; color: var(--dim); overflow-wrap: anywhere; }
.problem { font-size: 12px; color: var(--bad); overflow-wrap: anywhere; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: auto; }
button, a.btn { font: inherit; font-size: 13px; padding: 5px 12px; border-radius: 7px; border: 1px solid var(--line);
  background: transparent; color: var(--text); cursor: pointer; text-decoration: none; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: .55; cursor: default; }
button:not(:disabled):hover, a.btn:hover { border-color: var(--accent); }
.table-wrap { overflow-x: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; box-shadow: var(--shadow); }
table { border-collapse: collapse; width: 100%; min-width: 560px; }
th, td { text-align: left; padding: 10px 14px; border-bottom: 1px solid var(--line); vertical-align: top; }
tr:last-child td { border-bottom: 0; }
th { font-size: 12px; color: var(--dim); font-weight: 500; }
td .note { display: block; font-size: 12px; color: var(--dim); margin-top: 4px; max-width: 360px; }
.cell { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
#log { list-style: none; margin: 0; padding: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; }
#log li { padding: 8px 14px; border-bottom: 1px solid var(--line); font-size: 13px; display: flex; gap: 10px; }
#log li:last-child { border-bottom: 0; }
#log .when { color: var(--dim); font-variant-numeric: tabular-nums; flex: none; }
#log .running { color: var(--warn); } #log .failed { color: var(--bad); } #log .done { color: var(--ok); }
.empty { color: var(--dim); padding: 10px 14px; }
select, input.path { font: inherit; font-size: 13px; padding: 5px 8px; border-radius: 7px; border: 1px solid var(--line); background: var(--panel); color: var(--text); }
.vault { display: flex; gap: 8px; width: 100%; flex-wrap: wrap; }
.vault input.path { flex: 1 1 200px; min-width: 0; }
.banner { padding: 10px 14px; border-radius: 8px; border: 1px solid var(--bad); color: var(--bad); margin-bottom: 14px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Omni products</h1>
      <div class="sub">What's installed and running on this PC, and which apps use the shared brains.</div>
    </div>
    <div class="sub" id="checked">checking…</div>
  </header>
  <div id="banner" class="banner" hidden></div>
  <div class="grid" id="products"></div>
  <h2>Brains</h2>
  <div class="sub" style="margin:-4px 0 10px">Pick the brain each app uses and press Switch. The new brain is linked first; the old one is removed only once that worked.</div>
  <div class="table-wrap"><table id="links"></table></div>
  <h2>Activity</h2>
  <ul id="log"><li class="empty">Nothing done yet.</li></ul>
</div>
<script>
(() => {
  const base = location.pathname.endsWith("/") ? location.pathname : location.pathname + "/";
  let state = null;
  let busy = false;
  // What the user picked but hasn't applied yet survives the 4 s refresh.
  const ui = { choice: {}, vault: null };

  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids) if (kid) n.append(kid);
    return n;
  };
  const pill = (cls, text) => el("span", { class: "pill " + cls }, el("span", { class: "dot" }), el("span", { text }));

  function runningJob(kind, id, to) {
    return (state?.jobs || []).find((j) => j.state === "running" && j.kind === kind && j.id === id && (to ? j.to === to : true));
  }

  let offline = false;   // the banner says the dashboard can't be reached

  async function act(action, id, to, extra = {}) {
    showBanner("");
    try {
      const res = await fetch(base + "api/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id, to, ...extra }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || res.statusText);
    } catch (e) {
      showBanner(action + " failed: " + e.message);
    }
    refresh(true);
  }

  function showBanner(text) {
    const b = document.getElementById("banner");
    b.textContent = text || "";
    b.hidden = !text;
  }

  function button(label, opts, onclick) {
    return el("button", { class: opts.primary ? "primary" : "", disabled: opts.disabled, title: opts.title, onclick }, document.createTextNode(label));
  }

  function renderProducts() {
    const box = document.getElementById("products");
    box.replaceChildren();
    for (const p of state.products) {
      const installing = runningJob("install", p.id);
      const starting = runningJob("start", p.id);
      const states = p.onDemand
        ? el("div", { class: "states" }, p.installed ? pill("ok", "Folder found") : pill("bad", "No folder"), pill("", "Starts with each app"))
        : el("div", { class: "states" },
          p.installed ? pill("ok", "Installed") : pill("", "Not installed"),
          p.problem ? pill("bad", p.running ? "Running, with a problem" : "Problem") : p.running ? pill("ok", "Running") : pill("", "Stopped"));
      const actions = el("div", { class: "actions" });
      if (p.id === "obsidian") actions.append(vaultPicker(p));
      else if (!p.installed && p.canInstall) actions.append(button(installing ? "Installing…" : "Install", { primary: true, disabled: !!installing, title: "Opens " + p.label + "'s installer in a PowerShell window" }, () => act("install", p.id)));
      else if (!p.running && p.canStart) actions.append(button(starting ? "Starting…" : "Start", { primary: true, disabled: !!starting }, () => act("start", p.id)));
      if (p.url && p.running) actions.append(el("a", { class: "btn", href: p.url, target: "_blank", rel: "noopener" }, document.createTextNode("Open")));
      if (p.installed && p.canInstall) actions.append(button(installing ? "Updating…" : "Reinstall / update", { disabled: !!installing, title: "Runs " + p.label + "'s installer again" }, () => act("install", p.id)));
      box.append(el("section", { class: "card" },
        el("h3", {}, document.createTextNode(p.label), p.version ? el("span", { class: "ver", text: "v" + p.version }) : null, el("span", { class: "kind", text: p.kind })),
        el("p", { class: "blurb", text: p.blurb }),
        states,
        p.detail ? el("div", { class: "detail", text: p.detail }) : null,
        p.problem ? el("div", { class: "problem", text: p.problem }) : null,
        actions));
    }
  }

  function vaultPicker(p) {
    const saving = runningJob("vault", "obsidian");
    const input = el("input", { type: "text", class: "path", value: ui.vault ?? p.vault ?? "", "aria-label": "Vault folder", spellcheck: "false", title: "Any folder of Markdown notes: an Obsidian vault, or the Global Brain's memory vault" });
    input.addEventListener("input", () => { ui.vault = input.value; });
    const save = button(saving ? "Saving…" : "Use this folder", { disabled: !!saving }, () => { const v = input.value.trim(); ui.vault = null; act("vault", "obsidian", null, { path: v }); });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") save.click(); });
    return el("div", { class: "vault" }, input, save);
  }

  function renderLinks() {
    const byId = Object.fromEntries(state.products.map((p) => [p.id, p]));
    const brains = state.products.filter((p) => p.kind === "brain");
    const apps = [...new Set(state.links.map((l) => l.from))];
    const table = document.getElementById("links");
    table.replaceChildren();
    table.append(el("thead", {}, el("tr", {}, el("th", { text: "App" }), el("th", { text: "Uses" }), ...brains.map((b) => el("th", { text: b.label })))));
    const body = el("tbody");
    for (const a of apps) {
      const row = el("tr", {}, el("td", { text: byId[a]?.label || a }), el("td", {}, brainPicker(a, byId)));
      for (const b of brains) {
        const l = state.links.find((x) => x.from === a && x.to === b.id);
        const td = el("td");
        if (!l) { td.append(el("span", { class: "note", text: "—" })); row.append(td); continue; }
        const linking = runningJob("link", a, b.id) || runningJob("unlink", a, b.id);
        const cell = el("div", { class: "cell" }, l.linked ? pill("ok", "Linked") : l.problem ? pill("warn", "Needs fixing") : l.canLink ? pill("", "Not linked") : pill("", "Not available"));
        if (l.canLink) {
          if (l.linked) cell.append(button(linking ? "Working…" : "Unlink", { disabled: !!linking }, () => act("unlink", a, b.id)));
          else cell.append(button(linking ? "Linking…" : "Link", { primary: true, disabled: !!linking, title: l.how }, () => act("link", a, b.id)));
        }
        td.append(cell, el("span", { class: "note", text: l.note + (linking && linking.log.length ? " · " + linking.log[linking.log.length - 1] : "") }));
        row.append(td);
      }
      body.append(row);
    }
    table.append(body);
  }

  // One brain per app: pick it and Switch. The new brain is linked first and
  // the others are removed only once it's in.
  function brainPicker(appId, byId) {
    const app = (state.apps || []).find((x) => x.id === appId);
    if (!app || !app.options.length) return el("span", { class: "note", text: "no brain setting" });
    const switching = runningJob("use", appId);
    const now = app.current === "several" ? "several" : app.current;
    const sel = el("select", { "aria-label": "Brain for " + app.label });
    if (now === "several") sel.append(el("option", { value: "several", disabled: true, text: app.brains.map((b) => byId[b]?.label || b).join(" + ") }));
    for (const b of app.options) sel.append(el("option", { value: b, text: byId[b]?.label || b }));
    sel.append(el("option", { value: "none", text: "No brain" }));
    sel.value = ui.choice[appId] ?? now;
    const go = button(switching ? "Switching…" : "Switch", { primary: true, disabled: !!switching || sel.value === now }, () => { const to = sel.value; delete ui.choice[appId]; act("use", appId, to); });
    sel.addEventListener("change", () => { ui.choice[appId] = sel.value; go.disabled = !!switching || sel.value === now; });
    const note = switching ? (switching.log[switching.log.length - 1] || "switching…") : now === "several" ? "linked to more than one: pick one to keep" : "";
    return el("div", {}, el("div", { class: "cell" }, sel, go), note ? el("span", { class: "note", text: note }) : null);
  }

  function renderLog() {
    const ul = document.getElementById("log");
    const jobs = state.jobs || [];
    ul.replaceChildren();
    if (!jobs.length) { ul.append(el("li", { class: "empty", text: "Nothing done yet." })); return; }
    const names = Object.fromEntries(state.products.map((p) => [p.id, p.label]));
    for (const j of jobs) {
      const to = j.to === "none" ? "no brain" : names[j.to] || j.to;
      const what = (j.kind === "use" ? "switch brain of" : j.kind === "vault" ? "set the vault of" : j.kind) + " " + (names[j.id] || j.id) + (j.to ? " → " + to : "");
      const when = new Date(j.startedAt).toLocaleTimeString();
      const msg = j.state === "running" ? (j.log[j.log.length - 1] || "working…") : j.message;
      ul.append(el("li", {}, el("span", { class: "when", text: when }), el("span", { class: j.state, text: j.state }), el("span", { text: what + (msg ? " — " + msg : "") })));
    }
  }

  async function refresh(force) {
    if (busy) return;
    const f = document.activeElement;
    if (!force && f && (f.tagName === "SELECT" || f.tagName === "INPUT")) return;
    busy = true;
    try {
      const res = await fetch(base + "api/status", { cache: "no-store" });
      if (!res.ok) throw new Error("the dashboard answered " + res.status);
      state = await res.json();
      // A failed action's message stays until the next action.
      if (offline) { offline = false; showBanner(""); }
      renderProducts();
      renderLinks();
      renderLog();
      document.getElementById("checked").textContent = "checked " + new Date(state.checkedAt).toLocaleTimeString();
    } catch (e) {
      offline = true;
      showBanner("Can't reach Omi: " + e.message + ". Is Omi still running? Open the dashboard again with /dashboard.");
    } finally {
      busy = false;
    }
  }

  refresh();
  setInterval(refresh, 4000);
})();
</script>
</body>
</html>`;
}
