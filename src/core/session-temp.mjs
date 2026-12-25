// One temp folder per running Omni, and the sweep that erases the dead ones.
//
//   <system temp>/omni-temp/<pid>-<hex>/        what the session writes there
//   <system temp>/omni-temp/<pid>-<hex>.json    who owns it, when it started
//   <system temp>/omni-temp/<pid>-<hex>.pids    the commands it ran, one a line
//
// The two notes sit beside the folder, not in it, so a command that empties
// its temp folder can't take them along.
//
// The folder is made the first time something needs it. Commands get it as
// TEMP/TMP/TMPDIR (sessionTempEnv); Omni's own tools ask sessionTempDir().
//
// A folder is erased only when its Omni is gone AND no program started from
// it is left (inUse below). Anything that can't be checked is kept: a leftover
// folder costs disk, a wrongly erased one breaks somebody's running work.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { atomicWriteFileSync } from "./atomic-write.mjs";

const NAME = /^(\d+)-[0-9a-f]{6}$/;
const DAY = 86_400_000;
const START_SLACK = 5000; // ms between a process starting and its note, and clock rounding

// The system's temp folder. An Omni started by another Omni's command sees
// that session's folder as its temp; it gets its own beside it, not inside.
export function systemTemp(env = process.env) {
  const now = path.resolve(os.tmpdir());
  if (env.OMNI_SESSION_TEMP && env.OMNI_SYSTEM_TEMP && path.resolve(env.OMNI_SESSION_TEMP) === now) return path.resolve(env.OMNI_SYSTEM_TEMP);
  return now;
}

export const tempRoot = () => path.join(systemTemp(), "omni-temp");

let mine = null; // { root, name, dir }
let commands = 0;

// This session's folder, made on first use. Null only when it can't be made.
function own() {
  if (mine) {
    try { fs.mkdirSync(mine.dir, { recursive: true }); return mine; } catch { return null; }
  }
  try {
    const root = tempRoot();
    const name = `${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
    const dir = path.join(root, name);
    fs.mkdirSync(root, { recursive: true });
    // The note first: a folder is never there without its owner.
    atomicWriteFileSync(path.join(root, `${name}.json`), JSON.stringify({ pid: process.pid, started: Math.round(Date.now() - process.uptime() * 1000), cwd: process.cwd() }));
    fs.mkdirSync(dir, { mode: 0o700 });
    mine = { root, name, dir };
    process.on("exit", releaseSessionTemp);
    return mine;
  } catch { return null; }
}

export function sessionTempDir() {
  return own()?.dir || os.tmpdir();
}

// The environment for a command Omni runs on this PC.
export function sessionTempEnv(env = process.env) {
  const system = systemTemp();
  const o = own();
  if (!o) return env;
  const out = {};
  // Windows names are case-insensitive: a "Temp" beside our "TEMP" would win.
  for (const [k, v] of Object.entries(env)) if (!/^(TEMP|TMP|TMPDIR)$/i.test(k)) out[k] = v;
  return { ...out, TEMP: o.dir, TMP: o.dir, TMPDIR: o.dir, OMNI_SESSION_TEMP: o.dir, OMNI_SYSTEM_TEMP: system };
}

// Remember a command, so what it leaves running is found later.
export function noteCommand(pid) {
  if (!mine || !Number.isInteger(pid)) return;
  commands++;
  try { fs.appendFileSync(path.join(mine.root, `${mine.name}.pids`), `${pid} ${Date.now()}\n`); } catch { /* then the folder is only judged by its open files */ }
}

// At exit. With no command run, nothing else can be using the folder. After
// commands, a small helper outlives this process, checks and erases: the
// check takes a second or two, and quitting must not.
export function releaseSessionTemp() {
  if (!mine) return;
  const { root, name } = mine;
  mine = null;
  if (!commands) { erase(root, name); return; }
  try {
    const system = path.dirname(root);
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--after", String(process.pid), root], {
      cwd: system, detached: true, stdio: "ignore", windowsHide: true,
      env: { ...process.env, TEMP: system, TMP: system, TMPDIR: system, OMNI_SESSION_TEMP: "", OMNI_SYSTEM_TEMP: "" },
    });
    child.on("error", () => { /* the next Omni sweeps it */ });
    child.unref();
  } catch { /* the next Omni sweeps it */ }
}

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; }
}

// Every process as { pid, ppid, started, temp? } (started in ms, or null when
// the system doesn't say; temp: the session folder it was given, on Linux). Null when the list can't be had.
export function listProcesses() {
  return new Promise((resolve) => {
    const read = (text) => {
      const out = [];
      for (const line of String(text).split(/\r?\n/)) {
        const m = /^\s*(\d+)\s+(\d+)(?:\s+(\d+))?\s*$/.exec(line);
        if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), started: m[3] ? Number(m[3]) : null });
      }
      // This process has to be on its own list, or the list is no good.
      return out.some((p) => p.pid === process.pid) ? out : null;
    };
    if (process.platform === "win32") {
      const script = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { $t = 0; if ($_.CreationDate) { $t = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }; \"$($_.ProcessId) $($_.ParentProcessId) $t\" }";
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 60_000, maxBuffer: 16 << 20 }, (e, out) => {
        const list = e ? null : read(out);
        resolve(list && list.map((p) => ({ ...p, started: p.started || null })));
      });
      return;
    }
    execFile("ps", ["-A", "-o", "pid=,ppid="], { timeout: 30_000, maxBuffer: 16 << 20 }, (e, out) => {
      const list = e ? null : read(out);
      // An orphan here belongs to init, not to its dead parent, so ask each
      // program which session's temp folder it was given (Linux, Android).
      for (const p of list || []) {
        try { p.temp = /(?:^|\0)OMNI_SESSION_TEMP=([^\0]+)/.exec(fs.readFileSync(`/proc/${p.pid}/environ`, "utf8"))?.[1]; } catch { /* another user's, gone, or no /proc */ }
      }
      resolve(list);
    });
  });
}

function readNotes(root, name) {
  let owner = null;
  try { owner = JSON.parse(fs.readFileSync(path.join(root, `${name}.json`), "utf8")); } catch { /* none */ }
  const ran = [];
  try {
    for (const line of fs.readFileSync(path.join(root, `${name}.pids`), "utf8").split("\n")) {
      const [pid, at] = line.trim().split(" ").map(Number);
      if (pid) ran.push({ pid, at: at || 0 });
    }
  } catch { /* ran none */ }
  return { owner, ran };
}

// Why a folder must stay, or null when nothing needs it any more.
// processes: listProcesses()'s answer. boot: when this PC started, ms.
export function inUse({ name, owner, ran = [], touched = 0 }, { processes, alive = pidAlive, now = Date.now(), boot = now - os.uptime() * 1000, self = mine?.name } = {}) {
  if (name === self) return "this session";
  const pid = owner?.pid || Number(NAME.exec(name)?.[1]);
  const born = owner?.started || 0;
  const last = Math.max(born, touched, ...ran.map((r) => r.at));
  // Written before the PC last started: every program of that time is gone.
  if (last && last < boot - 60_000) return null;
  if (!owner) return now - touched > 7 * DAY && !alive(pid) ? null : "unknown owner";
  const byPid = new Map((processes || []).map((p) => [p.pid, p]));
  if (alive(pid)) {
    // The number may have gone to another program since: it then started later.
    const p = byPid.get(pid);
    if (!p?.started || p.started <= born + START_SLACK) return "a running session";
  }
  if (!ran.length) return null;
  if (!processes) return "its programs couldn't be checked";
  // A command, or anything started by it (however deep), still running.
  // Windows keeps a dead parent's number on its children, so they are found.
  const family = new Map(ran.map((r) => [r.pid, r.at]));
  for (const { pid: p, at } of ran) {
    const q = byPid.get(p);
    if (q && (!q.started || Math.abs(q.started - at) <= START_SLACK)) return "a program it started";
  }
  for (const p of processes) {
    if (p.temp && path.basename(p.temp) === name) return "a program it started";
    if (!family.has(p.ppid)) continue;
    if (!p.started || p.started >= family.get(p.ppid) - START_SLACK) return "a program it started";
  }
  return null;
}

// Erase a folder and its notes. On Windows a folder with an open file, or one
// a program is standing in, can't be renamed: that is the last check, and it
// comes before anything is deleted, so nothing is ever half erased.
function erase(root, name) {
  const dir = path.join(root, name);
  const gone = path.join(root, `${name}.gone`);
  try {
    if (fs.existsSync(dir)) fs.renameSync(dir, gone);
  } catch { return false; }
  try { fs.rmSync(gone, { recursive: true, force: true, maxRetries: 3 }); } catch { return false; } // the next sweep finishes a .gone
  for (const ext of [".json", ".pids"]) try { fs.rmSync(path.join(root, name + ext), { force: true }); } catch { /* next time */ }
  try { fs.rmdirSync(root); } catch { /* other sessions are in it */ }
  return true;
}

export function treeSize(p) {
  let bytes = 0, files = 0;
  const walk = (f) => {
    let st;
    try { st = fs.lstatSync(f); } catch { return; }
    if (st.isDirectory()) { let names = []; try { names = fs.readdirSync(f); } catch { /* */ } for (const n of names) walk(path.join(f, n)); }
    else { bytes += st.size; files++; }
  };
  walk(p);
  return { bytes, files };
}

// Files Omni's tools left in the system temp folder before sessions had their
// own, or left by an install that crashed. Exactly the names those tools use;
// the number in a name is the pid. Browser profiles are not here: the browser
// tool closes and erases its own (extensions/browser-use.js).
const OLD = [
  { re: /^omni-(?:video|stt|pdf|dxdiag)-(\d+)[-.]/, pid: true },
  { re: /^omni-(?:code|pkg|(?:llama|runtime)-[\w.-]+)-[A-Za-z0-9]{6}$/, pid: false },
];
function oldLeftovers(system, { now, alive }) {
  let names = [];
  try { names = fs.readdirSync(system); } catch { return []; }
  const out = [];
  for (const name of names) {
    const hit = OLD.map((o) => ({ o, m: o.re.exec(name) })).find((x) => x.m);
    if (!hit) continue;
    const file = path.join(system, name);
    let touched = now;
    try { touched = fs.statSync(file).mtimeMs; } catch { continue; }
    const running = hit.o.pid && alive(Number(hit.m[1]));
    const keep = running ? "a running session" : now - touched < DAY ? "written in the last day" : null;
    out.push({ kind: "old", name, dir: file, keep });
  }
  return out;
}

// What is there: [{ kind, name, dir, keep }], keep = why it stays, or null.
export async function surveySessionTemps({ root = tempRoot(), old = false, now = Date.now(), alive = pidAlive, list = listProcesses, boot } = {}) {
  let entries = [];
  try { entries = fs.readdirSync(root); } catch { /* none yet */ }
  const names = [...new Set(entries.map((n) => n.replace(/\.(json|pids|gone)$/, "")))].filter((n) => NAME.test(n));
  const found = names.map((name) => {
    let touched = 0;
    for (const n of [name, `${name}.gone`, `${name}.json`]) try { touched = Math.max(touched, fs.statSync(path.join(root, n)).mtimeMs); } catch { /* */ }
    return { name, touched, ...readNotes(root, name) };
  });
  const others = found.filter((f) => f.name !== mine?.name);
  const processes = others.length ? await list() : [];
  return [
    ...found.map((f) => ({ kind: "session", name: f.name, dir: path.join(root, f.name), cwd: f.owner?.cwd || null, keep: inUse(f, { processes, alive, now, ...(boot != null ? { boot } : {}) }) })),
    ...(old ? oldLeftovers(path.dirname(root), { now, alive }) : []),
  ];
}

// Erase everything a survey found that nothing needs. { erased, kept, bytes }.
export async function sweepSessionTemps({ root = tempRoot(), old = false, ...rest } = {}) {
  const result = { erased: 0, kept: 0, bytes: 0 };
  for (const e of await surveySessionTemps({ root, old, ...rest })) {
    if (e.keep) { result.kept++; continue; }
    const { bytes } = treeSize(e.dir);
    let ok;
    if (e.kind === "session") ok = erase(root, e.name);
    else { try { fs.rmSync(e.dir, { recursive: true, force: true }); ok = true; } catch { ok = false; } }
    if (ok) { result.erased++; result.bytes += bytes; } else result.kept++;
  }
  return result;
}

// node session-temp.mjs --after <pid> <root>: the helper releaseSessionTemp starts.
if (process.argv[2] === "--after" && process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === pathToFileURL(fs.realpathSync(fileURLToPath(import.meta.url))).href) {
  const pid = Number(process.argv[3]);
  for (let i = 0; i < 100 && pidAlive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  await sweepSessionTemps({ root: process.argv[4] });
}
