// The Omni product line on this PC: what is installed, what is running, and
// which apps are linked to the shared brains. The /dashboard page
// (cli/products-server.mjs) reads and drives everything through here.
//
//   Omi          omni-agent, npm global, home ~/.omni/agent
//   omni.brains  ~/.omni.brains-bin/omni-brains.exe, shared HTTP server on localhost:3131
//   Global Brain ~/.brain-skills/app/bin/brain-system.exe, tray + 127.0.0.1:6789, stdio MCP with --mcp
//   OmniOne      ~/.omnione/app/bin/OmniOne.exe, server on 127.0.0.1:5180
//   OmniBots     ~/.omnibots, `pythonw -m omnibots` from its own .venv
//   Omniverse    ~/.omni-verse, node server on 127.0.0.1:4777
//   OmniCode     ~/.omnicode/bin/omnicode.exe
//
// "Linked" means an app has a brain among its MCP servers:
//   Omi     <HOME>/mcp/<name>.json (the files /connect writes)
//   OmniOne ~/.omnione/app/.gwn-mcp.json ({ mcpServers })
// OmniOne's HTTP MCP client sends fixed headers only, so it can't do the
// OAuth sign-in omni.brains asks for; that pair says so instead of writing an
// entry that would only answer 401. OmniBots takes its MCP servers from
// Omni's omni.config.json, so it has no brain setting of its own.
//
// Installing opens each product's own installer in a PowerShell window the
// user can watch (some ask questions). Nothing here downloads on its own.
//
// Every function takes an `env` (defaultEnv() for the real PC), so tests can
// point it at a scratch home with fake processes, probes and spawns.

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { INSTALL_ROOT } from "../paths.mjs";
import { HOME } from "../core/config.mjs";
import { atomicWriteFileSync } from "../core/atomic-write.mjs";
import { listServiceDefs, writeServiceDef, deleteServiceDef, readServiceDef, displayPath } from "./services.mjs";

const BRAIN_SERVICE = "omnibrains";
const GLOBAL_BRAIN_SERVICE = "global-brain";
// localhost for omni.brains: it issues its sign-in for the host it was
// reached on. Probes use 127.0.0.1, where the server is bound.
const BRAIN_BASE = "http://localhost:3131";
const BRAIN_PROBE = "http://127.0.0.1:3131";
const GLOBAL_BRAIN_BASE = "http://127.0.0.1:6789";
const OMNIONE_BASE = "http://127.0.0.1:5180";
const OMNIVERSE_BASE = "http://127.0.0.1:4777";
const RAW = "https://raw.githubusercontent.com/tattooinmtl";

// ---- the environment ----------------------------------------------------------

// The process names worth a command-line look. Asking Windows for every
// process's command line takes a few seconds; these few are quick.
const WATCHED = ["node.exe", "python.exe", "pythonw.exe", "OmniOne.exe", "brain-system.exe", "omni-brains.exe", "gbrain.exe", "omnicode.exe"];

// [{ pid, name, cmd }] for the watched processes.
export function listProcesses() {
  return new Promise((resolve) => {
    if (process.platform !== "win32") {
      execFile("ps", ["-eo", "pid=,comm=,args="], { maxBuffer: 8 << 20 }, (err, out) => {
        if (err) return resolve([]);
        resolve(String(out).split("\n").map((l) => /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean)
          .map((m) => ({ pid: Number(m[1]), name: path.basename(m[2]), cmd: m[3] })));
      });
      return;
    }
    const filter = WATCHED.map((n) => `Name='${n}'`).join(" OR ");
    const ps = `Get-CimInstance Win32_Process -Filter "${filter}" | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress`;
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, maxBuffer: 8 << 20, timeout: 15_000 }, (err, out) => {
      if (err) return resolve([]);
      try {
        const j = JSON.parse(String(out).trim() || "[]");
        resolve((Array.isArray(j) ? j : [j]).map((p) => ({ pid: p.ProcessId, name: p.Name || "", cmd: p.CommandLine || "" })));
      } catch {
        resolve([]);
      }
    });
  });
}

// GET a local URL: { up } when anything answered, { ok } for a 2xx, plus the
// parsed JSON body when there is one.
// Plain node:http with no keep-alive by default: fetch pools its sockets, and
// on Windows a process.exit() with a pooled socket still closing trips a
// libuv assertion (`omni products status` crashed on its way out).
function httpGet(url, timeoutMs) {
  return new Promise((resolve) => {
    let req;
    try {
      req = http.get(url, { agent: false, timeout: timeoutMs, headers: { Connection: "close" } }, (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (c) => { size += c.length; if (size <= 1 << 20) chunks.push(c); });
        res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", () => resolve({ status: res.statusCode, text: "" }));
      });
    } catch {
      return resolve(null);
    }
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(null));
  });
}

export async function probe(url, { fetchImpl = null, timeoutMs = 1500 } = {}) {
  if (!fetchImpl) {
    const r = await httpGet(url, timeoutMs);
    if (!r) return { up: false, ok: false, status: 0, json: null, text: "" };
    let json = null;
    try { json = JSON.parse(r.text); } catch { /* not JSON */ }
    return { up: true, ok: r.status >= 200 && r.status < 300, status: r.status, json, text: r.text };
  }
  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return { up: false, ok: false, status: 0, json: null, text: "" };
  }
  let text = "";
  try { text = typeof res.text === "function" ? await res.text() : ""; } catch { /* no body */ }
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { up: true, ok: !!res.ok, status: res.status, json, text };
}

function which(name) {
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? String(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const d of dirs) {
    for (const e of ["", ...exts]) {
      const p = path.join(d, name + e.toLowerCase());
      try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
    }
  }
  return null;
}

export function defaultEnv(overrides = {}) {
  return {
    home: os.homedir(),
    installRoot: INSTALL_ROOT,
    platform: process.platform,
    selfPid: process.pid,
    // Served from inside an Omi session, this Omi counts as running.
    selfIsSession: false,
    // null: probes use node:http. Tests pass a fake fetch.
    fetchImpl: null,
    listProcesses,
    spawnImpl: spawn,
    which,
    ...overrides,
  };
}

// ---- small helpers --------------------------------------------------------------

const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
}
const at = (env, ...parts) => path.join(env.home, ...parts);

// Single quotes for a PowerShell literal.
export function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

// Run a PowerShell script in its own window that stays open, so the user can
// watch an install, answer its questions and read how it ended.
export function openPowerShellWindow(env, script, title) {
  const full = `$Host.UI.RawUI.WindowTitle = ${psQuote(title)}\n${script}\nWrite-Host ''\nWrite-Host '  Done. You can close this window.' -ForegroundColor Green`;
  const encoded = Buffer.from(full, "utf16le").toString("base64");
  const child = env.spawnImpl("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-EncodedCommand", encoded], {
    detached: true, // its own console window on Windows
    stdio: "ignore",
    cwd: env.home,
  });
  child.unref?.();
  return child;
}

function startDetached(env, command, args, { cwd, hidden = true, extraEnv } = {}) {
  const child = env.spawnImpl(command, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: hidden,
    cwd: cwd || env.home,
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
  child.unref?.();
  return child;
}

function isBrainSystemMcp(def) {
  if (!def || typeof def !== "object" || typeof def.command !== "string") return false;
  const args = Array.isArray(def.args) ? def.args.map(String) : [];
  return /brain-system(\.exe)?$/i.test(def.command) && args.includes("--mcp");
}

function irm(url) {
  return `irm ${psQuote(url)} | iex`;
}

// A git checkout to make or update, then the product's own steps, each
// stopping the script when it fails.
function step(cmd) {
  return `${cmd}\nif ($LASTEXITCODE) { Write-Host '  That step failed (exit code' $LASTEXITCODE').' -ForegroundColor Red; return }`;
}
function cloneOrPull(repoUrl, dir) {
  return [
    `if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Write-Host '  Git is needed: install it from git-scm.com, then try again.' -ForegroundColor Red; return }`,
    `if (Test-Path (Join-Path ${psQuote(dir)} '.git')) {`,
    step(`  git -C ${psQuote(dir)} pull --ff-only`),
    `} else {`,
    step(`  git clone ${psQuote(repoUrl)} ${psQuote(dir)}`),
    `}`,
  ].join("\n");
}

// ---- the products -----------------------------------------------------------------

function omniRunning(env, procs) {
  return procs.filter((p) => /node/i.test(p.name) && /[\\/]bin[\\/]omni\.mjs\b/i.test(p.cmd) && p.pid !== env.selfPid);
}

const brainExe = (env) => at(env, ".omni.brains-bin", "omni-brains.exe");
const globalBrainExe = (env) => at(env, ".brain-skills", "app", "bin", "brain-system.exe");
const omnioneExe = (env) => at(env, ".omnione", "app", "bin", "OmniOne.exe");
const omnioneMcpFile = (env) => at(env, ".omnione", "app", ".gwn-mcp.json");

export const PRODUCTS = [
  {
    id: "omni",
    label: "Omi",
    kind: "app",
    blurb: "The Omni agent in your terminal (omni-agent). Serves this dashboard.",
    repo: "tattooinmtl/omni",
    async status(env, procs) {
      const pkg = readJson(path.join(env.installRoot, "package.json"));
      const onPath = env.which("omni");
      const installed = !!onPath;
      const others = omniRunning(env, procs);
      const count = others.length + (env.selfIsSession ? 1 : 0);
      return {
        installed,
        version: pkg?.version || null,
        running: count > 0,
        detail: installed
          ? `${count} session${count === 1 ? "" : "s"} open · home ${displayPath(env.omniHome || HOME)}`
          : `the source is at ${displayPath(env.installRoot)}, but \`omni\` isn't on PATH`,
      };
    },
    installScript(env) {
      const local = path.join(env.installRoot, "install", "install.ps1");
      return exists(local) ? `& ${psQuote(local)}` : irm(`${RAW}/omni/main/install/install.ps1`);
    },
    async start(env) {
      const onPath = env.which("omni");
      const [cmd, args] = onPath ? ["cmd.exe", ["/k", "omni"]] : ["cmd.exe", ["/k", "node", path.join(env.installRoot, "bin", "omni.mjs")]];
      startDetached(env, cmd, args, { hidden: false });
      return "opened Omi in a new terminal window";
    },
  },
  {
    id: "omnibrains",
    label: "omni.brains",
    kind: "brain",
    blurb: "Shared memory (pages, facts, links): one HTTP server every app signs in to.",
    repo: "tattooinmtl/Omni.Brains",
    url: `${BRAIN_BASE}/admin/`,
    async status(env, procs) {
      const exe = brainExe(env);
      const installed = exists(exe);
      const h = await probe(`${BRAIN_PROBE}/health`, { fetchImpl: env.fetchImpl });
      // `omni-brains serve` without --http: an app's private stdio brain. It
      // holds the database, and the shared server can't open it.
      const stdio = procs.filter((p) => /^(omni-brains|gbrain)(\.exe)?$/i.test(p.name) && /\sserve\b/.test(p.cmd) && !/--http\b/.test(p.cmd));
      let detail = h.ok ? `shared server on ${BRAIN_BASE}` : "not running";
      let problem = null;
      if (h.up && !h.ok) {
        const why = h.json?.user_message || h.json?.why || h.json?.reason || `HTTP ${h.status}`;
        problem = `the server on ${BRAIN_BASE} answers but can't serve: ${String(why).slice(0, 200)}`;
      }
      if (stdio.length) {
        problem = `${problem ? problem + "; " : ""}a private stdio brain (pid ${stdio.map((p) => p.pid).join(", ")}) holds the brain database — an Omi window opened before the shared server: close it`;
      }
      if (!installed && exists(at(env, ".omni.brains", ".git"))) detail = "source checkout at ~/.omni.brains, not built yet";
      return { installed, version: h.json?.version || null, running: h.ok, detail, problem };
    },
    installScript(env) {
      const src = at(env, ".omni.brains");
      const bin = at(env, ".omni.brains-bin");
      return [
        `$ErrorActionPreference = 'Stop'`,
        `Write-Host '  omni.brains has no release download: it is built from its source with Bun.'`,
        `if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { Write-Host '  Bun is needed to build omni.brains (bun.sh). Install it, then try again.' -ForegroundColor Red; return }`,
        cloneOrPull("https://github.com/tattooinmtl/Omni.Brains.git", src),
        `Push-Location ${psQuote(src)}`,
        step(`bun install`),
        step(`bun run build`),
        `Pop-Location`,
        `New-Item -ItemType Directory -Force -Path ${psQuote(bin)} | Out-Null`,
        `Copy-Item (Join-Path ${psQuote(src)} 'bin\\gbrain.exe') (Join-Path ${psQuote(bin)} 'omni-brains.exe') -Force`,
        `Copy-Item (Join-Path ${psQuote(src)} 'bin\\gbrain.exe') (Join-Path ${psQuote(bin)} 'gbrain.exe') -Force`,
        `Write-Host '  omni.brains is in ${bin.replace(/'/g, "''")}' -ForegroundColor Green`,
      ].join("\n");
    },
    async start(env) {
      const { ensureBrainServer } = await import("./omnibrains.mjs");
      const exe = brainExe(env);
      const r = await ensureBrainServer({ base: BRAIN_BASE, bin: exists(exe) ? exe : undefined, ...(env.fetchImpl ? { fetchImpl: env.fetchImpl } : {}), spawnImpl: env.spawnImpl });
      return r.started ? `started the shared brain on ${BRAIN_BASE}` : `the shared brain was already running on ${BRAIN_BASE}`;
    },
  },
  {
    id: "globalbrain",
    label: "Global Brain",
    kind: "brain",
    blurb: "Every past agent session, the memory vault and the skills library, with a 3D neural view.",
    repo: "tattooinmtl/Brain.Skills",
    url: `${GLOBAL_BRAIN_BASE}/`,
    async status(env) {
      const installed = exists(globalBrainExe(env));
      const st = await probe(`${GLOBAL_BRAIN_BASE}/api/status`, { fetchImpl: env.fetchImpl });
      const info = readJson(at(env, ".brain-skills", "installed.json"));
      const running = st.ok && st.json?.ready !== false;
      const detail = running && st.json
        ? `${st.json.conversations ?? "?"} sessions · ${st.json.notes ?? "?"} notes · ${st.json.skills ?? "?"} skills`
        : "not running";
      return { installed, version: info?.version || null, running, detail };
    },
    installScript() {
      return irm(`${RAW}/Brain.Skills/main/install.ps1`);
    },
    async start(env) {
      const exe = globalBrainExe(env);
      if (!exists(exe)) throw new Error("the Global Brain isn't installed");
      startDetached(env, exe, [], { cwd: path.dirname(exe) });
      return "started the Global Brain (tray icon)";
    },
  },
  {
    id: "omnione",
    label: "OmniOne",
    kind: "app",
    blurb: "Omi-One: the desktop companion with voice, presence and its own mind.",
    repo: "tattooinmtl/omnione",
    url: `${OMNIONE_BASE}/`,
    async status(env, procs) {
      const installed = exists(omnioneExe(env));
      const info = readJson(at(env, ".omnione", "installed.json"));
      const proc = procs.some((p) => /^OmniOne(\.exe)?$/i.test(p.name));
      const web = await probe(OMNIONE_BASE + "/", { fetchImpl: env.fetchImpl });
      const running = proc || web.up;
      return { installed, version: info?.version || null, running, detail: running ? `on ${OMNIONE_BASE}` : "not running" };
    },
    installScript() {
      return irm(`${RAW}/omnione/main/install.ps1`);
    },
    async start(env) {
      const exe = omnioneExe(env);
      if (!exists(exe)) throw new Error("OmniOne isn't installed");
      startDetached(env, exe, [], { cwd: path.dirname(path.dirname(exe)) });
      return "started OmniOne";
    },
  },
  {
    id: "omnibots",
    label: "OmniBots",
    kind: "app",
    blurb: "The bot team: orchestrator, workers and a message board (tray app).",
    repo: "tattooinmtl/Omnibots",
    async status(env, procs) {
      const root = at(env, ".omnibots");
      const init = path.join(root, "omnibots", "__init__.py");
      const installed = exists(init);
      let version = null;
      try { version = /__version__\s*=\s*["']([^"']+)/.exec(fs.readFileSync(init, "utf8"))?.[1] || null; } catch { /* not installed */ }
      const running = procs.some((p) => /^pythonw?(\.exe)?$/i.test(p.name) && /-m\s+omnibots\b/.test(p.cmd));
      return { installed, version, running, detail: running ? "tray app running" : "not running" };
    },
    installScript() {
      return irm(`${RAW}/Omnibots/master/install.ps1`);
    },
    async start(env) {
      const root = at(env, ".omnibots");
      const venv = path.join(root, ".venv", env.platform === "win32" ? "Scripts\\pythonw.exe" : "bin/python");
      const py = exists(venv) ? venv : (env.platform === "win32" ? "pythonw" : "python3");
      startDetached(env, py, ["-m", "omnibots"], { cwd: root, extraEnv: { OMNIBOTS_LAUNCHED_BY: "omni" } });
      return "started OmniBots (tray icon)";
    },
  },
  {
    id: "omniverse",
    label: "Omniverse",
    kind: "app",
    blurb: "A TRON-style city where agents build their knowledge into skyscrapers.",
    repo: "tattooinmtl/omni-verse",
    url: `${OMNIVERSE_BASE}/`,
    async status(env) {
      const root = at(env, ".omni-verse");
      const installed = exists(path.join(root, "server", "server.mjs"));
      const pkg = readJson(path.join(root, "package.json"));
      const web = await probe(OMNIVERSE_BASE + "/", { fetchImpl: env.fetchImpl });
      return { installed, version: pkg?.version || null, running: web.up, detail: web.up ? `on ${OMNIVERSE_BASE}` : "not running" };
    },
    installScript(env) {
      const root = at(env, ".omni-verse");
      return [cloneOrPull("https://github.com/tattooinmtl/omni-verse.git", root), `Push-Location ${psQuote(root)}`, step("npm install"), `Pop-Location`].join("\n");
    },
    async start(env) {
      const root = at(env, ".omni-verse");
      const vbs = path.join(root, "Start Omniverse.vbs");
      if (exists(vbs)) startDetached(env, "wscript.exe", [vbs], { cwd: root });
      else startDetached(env, process.execPath, [path.join(root, "server", "server.mjs")], { cwd: root });
      return "started the Omniverse (tray icon)";
    },
  },
  {
    id: "omnicode",
    label: "OmniCode",
    kind: "app",
    blurb: "Local coding IDE: Go server, browser UI and the Rust claw-core agent.",
    repo: "tattooinmtl/omnicode",
    async status(env, procs) {
      const exe = at(env, ".omnicode", "bin", "omnicode.exe");
      const installed = exists(exe);
      const running = procs.some((p) => /^omnicode(\.exe)?$/i.test(p.name));
      return { installed, version: null, running, detail: running ? "running" : "not running" };
    },
    installScript(env) {
      const root = at(env, ".omnicode");
      return [cloneOrPull("https://github.com/tattooinmtl/omnicode.git", root), `& (Join-Path ${psQuote(root)} 'install.ps1')`].join("\n");
    },
    async start(env) {
      const exe = at(env, ".omnicode", "bin", "omnicode.exe");
      if (!exists(exe)) throw new Error("OmniCode isn't installed");
      startDetached(env, exe, [], { cwd: path.dirname(exe), hidden: false });
      return "started OmniCode";
    },
  },
];

export function findProduct(id) {
  return PRODUCTS.find((p) => p.id === id) || null;
}

// ---- links ------------------------------------------------------------------------

function globalBrainDef(env) {
  return {
    command: globalBrainExe(env),
    args: ["--mcp"],
    description: "Global Brain — every past agent session, the memory vault and the skills library",
  };
}

function readOmniOneMcp(env) {
  const file = omnioneMcpFile(env);
  const j = readJson(file);
  if (j && typeof j === "object" && j.mcpServers && typeof j.mcpServers === "object") return j;
  return { mcpServers: {} };
}

function writeOmniOneMcp(env, cfg) {
  atomicWriteFileSync(omnioneMcpFile(env), JSON.stringify({ ...cfg, mcpServers: cfg.mcpServers }, null, 2));
}

async function reloadOmniServer(name, def) {
  // Make the change live in this Omi session too, when one is running here.
  try {
    const mcp = await import("./mcp.mjs");
    if (def) mcp.addServer(name, def, { service: true });
    else mcp.removeServer(name);
  } catch { /* no MCP client loaded */ }
}

export const LINKS = [
  {
    from: "omni",
    to: "omnibrains",
    how: `~/.omni/agent/mcp/${BRAIN_SERVICE}.json (HTTP, with a sign-in)`,
    async status() {
      const def = readServiceDef(BRAIN_SERVICE);
      if (!def) return { linked: false, canLink: true, note: "" };
      if (typeof def.url !== "string") {
        return { linked: false, canLink: true, problem: true, note: "an old stdio entry: each Omi starts its own brain, which locks the shared one out. Link rewrites it to the shared server." };
      }
      const { signInState } = await import("./mcp-auth.mjs");
      const s = signInState(BRAIN_SERVICE, def.url).state;
      if (s === "ok" || s === "refreshable") return { linked: true, canLink: true, note: `signed in to ${new URL(def.url).origin}` };
      return { linked: false, canLink: true, note: "saved, but not signed in yet: Link opens the brain's sign-in" };
    },
    async link(env, { log = () => {} } = {}) {
      const { connectBrain } = await import("./omnibrains.mjs");
      const exe = brainExe(env);
      const r = await connectBrain({ url: BRAIN_BASE, bin: exists(exe) ? exe : undefined, log, ...(env.fetchImpl ? { fetchImpl: env.fetchImpl } : {}), spawnImpl: env.spawnImpl });
      const who = r.identity?.json?.name || r.identity?.json?.brain_name || "";
      return `Omi is linked to omni.brains${who ? ` (${who})` : ""}${r.signedIn ? " — signed in" : ""}`;
    },
    async unlink() {
      const { disconnectBrain } = await import("./omnibrains.mjs");
      disconnectBrain();
      return "Omi is no longer linked to omni.brains";
    },
  },
  {
    from: "omni",
    to: "globalbrain",
    how: `~/.omni/agent/mcp/${GLOBAL_BRAIN_SERVICE}.json (stdio, brain-system.exe --mcp)`,
    async status() {
      const names = Object.entries(listServiceDefs()).filter(([, d]) => isBrainSystemMcp(d)).map(([n]) => n);
      return names.length
        ? { linked: true, canLink: true, note: `service "${names[0]}"` }
        : { linked: false, canLink: true, note: "" };
    },
    async link(env) {
      if (!exists(globalBrainExe(env))) throw new Error("install the Global Brain first");
      const def = globalBrainDef(env);
      writeServiceDef(GLOBAL_BRAIN_SERVICE, def);
      await reloadOmniServer(GLOBAL_BRAIN_SERVICE, def);
      return "Omi is linked to the Global Brain";
    },
    async unlink() {
      for (const [name, def] of Object.entries(listServiceDefs())) {
        if (!isBrainSystemMcp(def)) continue;
        deleteServiceDef(name);
        await reloadOmniServer(name, null);
      }
      return "Omi is no longer linked to the Global Brain";
    },
  },
  {
    from: "omnione",
    to: "omnibrains",
    how: "OmniOne's .gwn-mcp.json",
    async status() {
      return { linked: false, canLink: false, note: "OmniOne can't sign in to omni.brains yet: its MCP client has no OAuth" };
    },
  },
  {
    from: "omnione",
    to: "globalbrain",
    how: "~/.omnione/app/.gwn-mcp.json (stdio, brain-system.exe --mcp)",
    async status(env) {
      if (!exists(omnioneExe(env))) return { linked: false, canLink: false, note: "install OmniOne first" };
      const names = Object.entries(readOmniOneMcp(env).mcpServers).filter(([, d]) => isBrainSystemMcp(d) && !d.disabled).map(([n]) => n);
      return names.length
        ? { linked: true, canLink: true, note: `server "${names[0]}" (OmniOne loads it when it starts)` }
        : { linked: false, canLink: true, note: "" };
    },
    async link(env) {
      if (!exists(omnioneExe(env))) throw new Error("install OmniOne first");
      if (!exists(globalBrainExe(env))) throw new Error("install the Global Brain first");
      const cfg = readOmniOneMcp(env);
      cfg.mcpServers[GLOBAL_BRAIN_SERVICE] = globalBrainDef(env);
      writeOmniOneMcp(env, cfg);
      return "OmniOne is linked to the Global Brain — restart OmniOne to load it";
    },
    async unlink(env) {
      const cfg = readOmniOneMcp(env);
      for (const [name, def] of Object.entries(cfg.mcpServers)) if (isBrainSystemMcp(def)) delete cfg.mcpServers[name];
      writeOmniOneMcp(env, cfg);
      return "OmniOne is no longer linked to the Global Brain";
    },
  },
  {
    from: "omnibots",
    to: "omnibrains",
    async status() {
      return { linked: false, canLink: false, note: "OmniBots uses the MCP servers in Omni's omni.config.json; it has no brain setting of its own" };
    },
  },
  {
    from: "omnibots",
    to: "globalbrain",
    async status() {
      return { linked: false, canLink: false, note: "OmniBots uses the MCP servers in Omni's omni.config.json; it has no brain setting of its own" };
    },
  },
];

export function findLink(from, to) {
  return LINKS.find((l) => l.from === from && l.to === to) || null;
}

// ---- the whole picture ---------------------------------------------------------------

export async function productsStatus(env = defaultEnv()) {
  const procs = await env.listProcesses().catch(() => []);
  const products = await Promise.all(PRODUCTS.map(async (p) => {
    let s;
    try {
      s = await p.status(env, procs);
    } catch (e) {
      s = { installed: false, running: false, problem: e.message || String(e) };
    }
    return {
      id: p.id, label: p.label, kind: p.kind, blurb: p.blurb, repo: p.repo, url: p.url || null,
      installed: !!s.installed, version: s.version || null, running: !!s.running,
      detail: s.detail || "", problem: s.problem || null,
    };
  }));
  const links = await Promise.all(LINKS.map(async (l) => {
    let s;
    try {
      s = await l.status(env);
    } catch (e) {
      s = { linked: false, canLink: false, note: e.message || String(e), problem: true };
    }
    return { from: l.from, to: l.to, how: l.how || "", linked: !!s.linked, canLink: !!s.canLink && typeof l.link === "function", problem: !!s.problem, note: s.note || "" };
  }));
  return { products, links, checkedAt: new Date().toISOString() };
}

export async function installProduct(id, env = defaultEnv()) {
  const p = findProduct(id);
  if (!p) throw new Error(`no product "${id}"`);
  openPowerShellWindow(env, p.installScript(env), `Install ${p.label}`);
  return `the ${p.label} installer is running in a new PowerShell window`;
}

export async function startProduct(id, env = defaultEnv()) {
  const p = findProduct(id);
  if (!p) throw new Error(`no product "${id}"`);
  const s = await p.status(env, await env.listProcesses().catch(() => []));
  if (!s.installed && p.id !== "omni") throw new Error(`${p.label} isn't installed — install it first`);
  return p.start(env);
}

export async function linkProducts(from, to, env = defaultEnv(), io = {}) {
  const l = findLink(from, to);
  if (!l || typeof l.link !== "function") throw new Error(`${from} can't be linked to ${to}`);
  return l.link(env, io);
}

export async function unlinkProducts(from, to, env = defaultEnv()) {
  const l = findLink(from, to);
  if (!l || typeof l.unlink !== "function") throw new Error(`${from} can't be unlinked from ${to}`);
  return l.unlink(env);
}
