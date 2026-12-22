// GGUF scanner: checks model files for hidden malware and poisoned chat
// templates with GGUF Radar (MIT, py/gguf_radar, vendored unchanged).
//
//   /gguf-scan <file | folder | owner/repo> [--mem MB]
//   /gguf-scan sanitize <file> [-o <out.gguf>] [--mem MB]
//   /gguf-scan compare <file | owner/repo> [--base owner/repo]
//   gguf_scan tool (deferred): the agent scans a file, folder or repo
//
// How it stays small and clean:
// - A scan reads the model in place, 16 MB at a time. It never copies the
//   file and writes nothing to disk (the job goes to Python on stdin).
// - Each file runs in its own Python process, one after another. A watchdog
//   in the process stops it past the memory cap (settings.ggufScan.maxMemoryMB,
//   512 by default). When the process exits its memory goes back to the OS.
// - Omni stops the process tree on Esc or after a time limit.
// - Only sanitize writes: <out>.partial after a free-space check, renamed when
//   it succeeds, deleted when it fails or is stopped; a leftover from a crash
//   is deleted the next time Omni starts.
// - Only a result that isn't CLEAN keeps a report, in <HOME>/reports/gguf,
//   deleted after 30 days.
// - Hugging Face is contacted only when the user names a repo, without the
//   user's token. A local scan never uses the network.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOME } from "../../src/core/config.mjs";
import { killTree } from "../../src/core/kill-tree.mjs";
import { atomicWriteFileSync } from "../../src/core/atomic-write.mjs";
import { infoLine, warnLine, errorLine } from "../../src/ui.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(HERE, "py", "omni_runner.py");
const MB = 1024 * 1024;
export const DEFAULTS = { maxMemoryMB: 512, chunkMB: 16, aiMaxMemoryMB: 2048, userMaxMemoryMB: 16384, keepReportsDays: 30, networkTimeoutSec: 30 };
// Tests swap in a fake interpreter/runner here (tests/gguf-scan.test.mjs).
export const _test = { python: null, pythonArgs: null, runner: null };
const STATE_DIR = () => path.join(HOME, "gguf-scan");
const LEDGER = () => path.join(STATE_DIR(), "partials.json");
const REPORTS = () => path.join(HOME, "reports", "gguf");

// ---- settings ---------------------------------------------------------------

function settingsFrom(ctxSettings) {
  let s = ctxSettings?.ggufScan;
  if (!s) {
    try { s = JSON.parse(fs.readFileSync(path.join(HOME, "settings.json"), "utf8").replace(/^\s*\/\/.*$/gm, "")).ggufScan; } catch { /* defaults */ }
  }
  const o = s && typeof s === "object" ? s : {};
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    python: typeof o.python === "string" && o.python.trim() ? o.python.trim() : null,
    maxMemoryMB: Math.min(num(o.maxMemoryMB, DEFAULTS.maxMemoryMB), DEFAULTS.userMaxMemoryMB),
    chunkMB: num(o.chunkMB, DEFAULTS.chunkMB),
  };
}

// ---- Python -----------------------------------------------------------------

let pythonCache = null;

// The Windows Store "python.exe" stub in WindowsApps only opens the Store.
export function isStoreStub(p) {
  return /[\\/]WindowsApps[\\/]/i.test(String(p || ""));
}

function whereAll(name) {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", process.platform === "win32" ? [name] : ["-a", name], { encoding: "utf8", windowsHide: true, timeout: 10000 });
  return r.status === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
}

// Each candidate is [command, ...args]. Returns { exe } (the interpreter's own
// sys.executable, so later runs skip launchers) or { error, missing }.
export function findPython(configured = null, { candidates = null } = {}) {
  if (!configured && !candidates && pythonCache) return pythonCache;
  const list = candidates || [];
  if (!candidates) {
    if (configured) list.push([configured]);
    if (process.platform === "win32") {
      list.push(["py", "-3"]);
      for (const p of whereAll("python")) if (!isStoreStub(p)) list.push([p]);
    } else {
      for (const n of ["python3", "python"]) for (const p of whereAll(n)) list.push([p]);
    }
  }
  const probe = "import sys\nif sys.version_info < (3, 10): print('OLD ' + sys.version.split()[0]); raise SystemExit\nmissing = []\nfor m in ('numpy', 'jinja2'):\n    try: __import__(m)\n    except ImportError: missing.append(m)\nprint(('MISSING ' + ','.join(missing)) if missing else ('OK ' + sys.executable))";
  let missing = null;
  let old = null;
  for (const [cmd, ...pre] of list) {
    if (isStoreStub(cmd)) continue;
    const r = spawnSync(cmd, [...pre, "-E", "-c", probe], { encoding: "utf8", windowsHide: true, timeout: 20000, env: { ...process.env, OPENBLAS_NUM_THREADS: "1" } });
    const out = String(r.stdout || "").trim().split(/\r?\n/).pop() || "";
    if (out.startsWith("OK ")) {
      const found = { exe: out.slice(3).trim() };
      if (!configured && !candidates) pythonCache = found;
      return found;
    }
    if (out.startsWith("MISSING ")) missing = missing || { cmd: [cmd, ...pre].join(" "), modules: out.slice(8).split(",") };
    if (out.startsWith("OLD ")) old = old || out.slice(4);
  }
  if (missing) return { error: `Python (${missing.cmd}) is missing ${missing.modules.join(" and ")}`, missing: missing.modules };
  if (old) return { error: `Python ${old} is too old: GGUF Radar needs 3.10 or newer`, missing: [] };
  return { error: "no Python 3.10+ found", missing: null };
}

export function installHelp(py) {
  const mods = py?.missing?.length ? py.missing.join(" ") : "numpy jinja2";
  if (process.platform === "android" || process.env.PREFIX?.includes("com.termux")) {
    return py?.missing ? `pkg install python-numpy && pip install jinja2` : `pkg install python python-numpy && pip install jinja2`;
  }
  if (process.platform === "win32") {
    return py?.missing ? `py -m pip install ${mods}` : `winget install Python.Python.3.12   then   py -m pip install numpy jinja2`;
  }
  return `python3 -m pip install ${mods}`;
}

// ---- running one job --------------------------------------------------------

// Run one job in its own Python process. Resolves { code, out, stderr, stopped }
// only after the process (tree) has exited, so its memory is released.
export function runJob(job, { python, timeoutMs, signal, runner = _test.runner || RUNNER, pythonArgs = _test.pythonArgs || ["-E", "-B"] } = {}) {
  return new Promise((resolve) => {
    const child = spawn(python, [...pythonArgs, runner], {
      cwd: path.dirname(runner), windowsHide: true, detached: process.platform !== "win32",
      env: { ...process.env, OPENBLAS_NUM_THREADS: "1", OMP_NUM_THREADS: "1", MKL_NUM_THREADS: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let stopped = null;
    const stop = (why) => { if (!stopped) { stopped = why; killTree(child); } };
    const timer = setTimeout(() => stop("timeout"), Math.max(1000, timeoutMs || 600000));
    const onAbort = () => stop("cancelled");
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true }); }
    child.stdout.on("data", (d) => { if (stdout.length < 8 * MB) stdout += d; });
    child.stderr.on("data", (d) => { if (stderr.length < 64 * 1024) stderr += d; });
    child.on("error", (e) => { stderr += e.message; });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      let out = null;
      const line = stdout.trim().split(/\r?\n/).pop();
      try { out = line ? JSON.parse(line) : null; } catch { /* not JSON */ }
      resolve({ code, out, stderr: stderr.trim(), stopped });
    });
    child.stdin.on("error", () => { /* exited before reading */ });
    child.stdin.end(JSON.stringify(job));
  });
}

// Generous: a slow hard disk reads ~40 MB/s.
function fileTimeoutMs(bytes) {
  return Math.max(120000, Math.ceil((bytes || 0) / (40 * MB)) * 1000 + 60000);
}

// ---- targets ----------------------------------------------------------------

export function looksLikeHfRepo(t) {
  const s = String(t || "").trim();
  return /^https?:\/\/(www\.)?(huggingface\.co|hf\.co)\//i.test(s) || /^[A-Za-z0-9][\w.-]*\/[\w.-]+(\/.*)?$/.test(s) && !/^[A-Za-z]:/.test(s) && !s.startsWith(".") && !s.startsWith("/");
}

function fmtBytes(n) {
  if (!Number.isFinite(n)) return "?";
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(1) + " GB";
  if (n >= MB) return (n / MB).toFixed(0) + " MB";
  return Math.max(1, Math.round(n / 1024)) + " KB";
}

// ---- summaries ---------------------------------------------------------------

// Said with every result that isn't CLEAN because of the chat template:
// template checks flag normal features of many models.
export const FALSE_POSITIVE_NOTE = "Chat-template findings are often false positives. Multimodal models (audio, microphone, images, like the small Omni models) and tool-calling templates test the message text for words such as audio_out or tool names, which looks like a hidden trigger. Appended data, hidden bytes or zero-scale content are stronger signs.";

export function templateOnly(r) {
  const files = (r.files || []).filter((f) => f.verdict !== "CLEAN");
  return files.length > 0 && files.every((f) => !f.error && !f.overlay_bytes && !f.slack_nonzero_bytes && !f.zero_scale_content?.length && !f.dead_block_payloads && (f.template_findings || []).some((t) => t.severity !== "INFO"));
}

function findingsOf(f) {
  const lines = [];
  if (f.error) lines.push(`could not be read: ${f.error}`);
  if (f.overlay_bytes) lines.push(`${fmtBytes(f.overlay_bytes)} of data appended after the model${f.overlay_magic?.length ? ` (looks like: ${f.overlay_magic.join(", ")})` : ""}`);
  if (f.slack_nonzero_bytes) lines.push(`${f.slack_nonzero_bytes.toLocaleString("en-US")} hidden bytes in padding between tensors`);
  if (f.zero_scale_content?.length) lines.push(`hidden content in zero-scale weight blocks: ${f.zero_scale_content.join(", ")}`);
  if (f.dead_block_payloads) lines.push(`${f.dead_block_payloads.toLocaleString("en-US")} unused weight blocks hold data`);
  if (f.neg_zero_scales) lines.push(`${f.neg_zero_scales.toLocaleString("en-US")} scales stored as negative zero`);
  if (f.duplicate_keys?.length) lines.push(`duplicate metadata keys: ${f.duplicate_keys.slice(0, 5).join(", ")}`);
  for (const a of (f.anomalies || []).slice(0, 4)) lines.push(a);
  const tf = (f.template_findings || []).filter((t) => t.severity !== "INFO");
  for (const t of tf.slice(0, 5)) lines.push(`chat template ${t.severity}: ${t.category.replace(/_/g, " ")}: ${String(t.description).slice(0, 220)}`);
  const info = (f.template_findings || []).length - tf.length;
  if (info) lines.push(`${info} more template note(s) of severity INFO`);
  return lines;
}

function clip(s, n) {
  s = String(s);
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

// The chat summary of one target: at most ~1.5k characters.
export function summarize(result) {
  const lines = [`${result.verdict}  ${result.label}`];
  for (const f of result.files || []) {
    if (f.verdict === "CLEAN" && result.files.length > 1) continue;
    const head = result.files.length > 1 ? `  ${f.verdict}  ${path.basename(f.target)}` : null;
    if (head) lines.push(head);
    for (const l of findingsOf(f)) lines.push(`    - ${clip(l, 240)}`);
  }
  if (result.error && !(result.files || []).length) lines.push(`    - ${clip(result.error, 240)}`);
  return clip(lines.join("\n"), 1500);
}

function saveReport(result) {
  try {
    fs.mkdirSync(REPORTS(), { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const slug = String(result.label).replace(/[^A-Za-z0-9._-]+/g, "_").slice(-60);
    const file = path.join(REPORTS(), `${stamp}-${result.verdict}-${slug}.json`);
    atomicWriteFileSync(file, JSON.stringify(result, null, 2));
    return file;
  } catch { return null; }
}

export function pruneReports({ now = Date.now(), days = DEFAULTS.keepReportsDays } = {}) {
  let removed = 0;
  let names = [];
  try { names = fs.readdirSync(REPORTS()); } catch { return 0; }
  for (const n of names) {
    const f = path.join(REPORTS(), n);
    try { if (now - fs.statSync(f).mtimeMs > days * 86400000) { fs.rmSync(f, { force: true }); removed++; } } catch { /* gone */ }
  }
  return removed;
}

// ---- sanitize leftovers ---------------------------------------------------------

function readLedger() {
  try { const l = JSON.parse(fs.readFileSync(LEDGER(), "utf8")); return Array.isArray(l) ? l : []; } catch { return []; }
}

function writeLedger(list) {
  try {
    fs.mkdirSync(STATE_DIR(), { recursive: true });
    if (list.length) atomicWriteFileSync(LEDGER(), JSON.stringify(list, null, 1));
    else fs.rmSync(LEDGER(), { force: true });
  } catch { /* advisory */ }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

// Delete .partial files a crashed or killed sanitize left behind.
export function sweepPartials() {
  const keep = [];
  let removed = 0;
  for (const e of readLedger()) {
    if (e.pid !== process.pid && pidAlive(e.pid)) { keep.push(e); continue; }
    if (e.pid === process.pid) { keep.push(e); continue; }
    try { if (fs.existsSync(e.path)) { fs.rmSync(e.path, { force: true }); removed++; } } catch { keep.push(e); }
  }
  writeLedger(keep);
  return removed;
}

// ---- the work ---------------------------------------------------------------

export function resolveMemory({ requested, settings, by = "user", reason = "" }) {
  const base = settings.maxMemoryMB;
  if (!requested) return { mb: base };
  const n = Math.round(Number(requested));
  if (!Number.isFinite(n) || n < 128) return { mb: base, note: `memory cap ${requested} ignored (128 MB minimum): using ${base} MB` };
  if (by === "ai") {
    if (n > base && !String(reason).trim()) return { mb: base, note: `the AI asked for ${n} MB without saying why: using ${base} MB` };
    const mb = Math.min(n, DEFAULTS.aiMaxMemoryMB);
    return { mb, note: mb > base ? `using ${mb} MB for this scan (AI: ${clip(reason, 160)})${n > mb ? `; capped at ${DEFAULTS.aiMaxMemoryMB} MB` : ""}` : null };
  }
  const mb = Math.min(n, DEFAULTS.userMaxMemoryMB);
  return { mb, note: mb !== base ? `using ${mb} MB for this scan` : null };
}

// Scan a file, folder or Hugging Face repo. Returns { results, notes, peakMB, envError }.
export async function scan(target, { settings, memoryMB, signal, onProgress = () => {}, pythonOverride = null } = {}) {
  const t = String(target || "").trim().replace(/^["']|["']$/g, "");
  if (!t) throw new Error("say what to scan: a .gguf file, a folder, or a Hugging Face repo (owner/name)");
  const py = pythonOverride || _test.python ? { exe: pythonOverride || _test.python } : findPython(settings.python);
  if (!py.exe) return { results: [], envError: py };
  const abs = path.resolve(t);
  let st = null;
  try { st = fs.statSync(abs); } catch { /* not local */ }
  const base = { maxMemoryMB: memoryMB, chunkMB: settings.chunkMB, timeout: DEFAULTS.networkTimeoutSec };
  const results = [];
  const notes = []; // what was left out: a partial scan must not read as a clean one
  let peakMB = 0;
  const one = async (job, label, timeoutMs, size) => {
    onProgress(label, size);
    const r = await runJob({ ...base, ...job }, { python: py.exe, timeoutMs, signal });
    peakMB = Math.max(peakMB, r.out?.peakMB || 0);
    if (r.stopped) return { label, verdict: "ERROR", files: [], error: r.stopped === "cancelled" ? "stopped (Esc)" : `stopped after ${Math.round(timeoutMs / 1000)} s`, stopped: r.stopped };
    if (!r.out) return { label, verdict: "ERROR", files: [], error: clip(r.stderr || `the scanner exited with code ${r.code}`, 400) };
    if (r.out.ok === false) return { label, verdict: "ERROR", files: [], error: r.out.error, kind: r.out.kind };
    return { label, verdict: r.out.verdict, files: r.out.files || [], error: r.out.error || null, repo: r.out.repo, notScanned: r.out.notScanned, identity: r.out.identity };
  };
  if (st?.isDirectory()) {
    const list = await runJob({ ...base, mode: "list", target: abs }, { python: py.exe, timeoutMs: 120000, signal });
    if (!list.out?.ok) return { results: [{ label: abs, verdict: "ERROR", files: [], error: list.stopped ? "stopped" : (list.out?.error || list.stderr || "could not list the folder") }], peakMB };
    if (list.out.templatesLeftOut) notes.push(`${list.out.templatesLeftOut} chat template file(s) in this folder were NOT scanned (too many in one additional_chat_templates folder)`);
    if (!list.out.files.length) return { results: [{ label: abs, verdict: "CLEAN", files: [], error: "no .gguf or chat template files in this folder" }], peakMB, empty: true };
    for (const f of list.out.files) {
      if (signal?.aborted) break;
      let size = 0;
      try { size = fs.statSync(f).size; } catch { /* gone */ }
      const r = await one({ mode: "scan", target: f }, f, fileTimeoutMs(size), size);
      r.path = f;
      results.push(r);
      if (r.stopped === "cancelled") break;
    }
    const left = list.out.files.length - results.length;
    if (left) notes.push(`${left} of the ${list.out.files.length} files were NOT scanned (stopped)`);
  } else if (st?.isFile()) {
    const r = await one({ mode: "scan", target: abs }, abs, fileTimeoutMs(st.size), st.size);
    r.path = abs;
    results.push(r);
  } else if (looksLikeHfRepo(t)) {
    results.push(await one({ mode: "scan", target: t }, t, 600000, 0));
  } else {
    throw new Error(`${t} is not a file or folder here, nor a Hugging Face repo (owner/name)`);
  }
  for (const r of results) if (r.notScanned?.length) notes.push(`${r.notScanned.length} file(s) of ${r.label} were NOT scanned: ${clip(r.notScanned.join(", "), 300)}`);
  for (const r of results) if (r.verdict !== "CLEAN" && !r.stopped) r.report = saveReport(r);
  return { results, notes, peakMB, python: py.exe };
}

// Sanitize writes a full copy of the model. Before anything is written: the
// input must exist, the output must be new, and its drive must have the
// model's size + 10% free. Throws with the reason; returns the plan.
export function sanitizePlan(input, output) {
  const inAbs = path.resolve(String(input || "").replace(/^["']|["']$/g, ""));
  let st;
  try { st = fs.statSync(inAbs); } catch { throw new Error(`${inAbs} doesn't exist`); }
  if (!st.isFile()) throw new Error(`${inAbs} is not a file`);
  const outAbs = path.resolve(output ? String(output).replace(/^["']|["']$/g, "") : inAbs.replace(/(\.gguf)?$/i, ".sanitized.gguf"));
  if (outAbs.toLowerCase() === inAbs.toLowerCase()) throw new Error("the output must be a new file, not the input");
  if (fs.existsSync(outAbs)) throw new Error(`${outAbs} already exists: pick another name with -o`);
  const need = Math.ceil(st.size * 1.1);
  let free = null;
  try { const s = fs.statfsSync(path.dirname(outAbs)); free = Number(s.bavail) * Number(s.bsize); } catch { /* unknown */ }
  if (free === null) throw new Error(`can't check the free space on ${path.parse(outAbs).root || "that drive"}: not writing a ${fmtBytes(st.size)} copy blind`);
  const text = `writes a full ${fmtBytes(st.size)} copy to ${outAbs} · needs ${fmtBytes(need)}, ${fmtBytes(free)} free on ${path.parse(outAbs).root || "that drive"}`;
  if (free < need) throw new Error(`not enough free space for the cleaned copy: ${text}`);
  return { inAbs, outAbs, size: st.size, need, free, text };
}

export async function sanitize(input, output, { settings, memoryMB, signal, pythonOverride = null } = {}) {
  const { inAbs, outAbs, size } = sanitizePlan(input, output);
  const st = { size };
  const py = pythonOverride || _test.python ? { exe: pythonOverride || _test.python } : findPython(settings.python);
  if (!py.exe) return { envError: py };
  const partial = outAbs + ".partial";
  writeLedger([...readLedger().filter((e) => e.path !== partial), { path: partial, pid: process.pid, time: Date.now() }]);
  let r;
  try {
    r = await runJob({ mode: "sanitize", input: inAbs, output: partial, maxMemoryMB: memoryMB, chunkMB: settings.chunkMB }, { python: py.exe, timeoutMs: fileTimeoutMs(st.size) * 2, signal });
  } finally {
    const ok = r && !r.stopped && r.out?.ok;
    if (ok) { try { fs.renameSync(partial, outAbs); } catch (e) { r.out = { ok: false, error: `could not rename the cleaned file: ${e.message}` }; } }
    if (!ok || !fs.existsSync(outAbs)) { try { fs.rmSync(partial, { force: true }); } catch { /* sweep gets it */ } }
    writeLedger(readLedger().filter((e) => e.path !== partial));
  }
  const left = fs.existsSync(partial) ? 1 : 0;
  if (r.stopped) return { error: r.stopped === "cancelled" ? "stopped (Esc)" : "took too long and was stopped", left, peakMB: r.out?.peakMB };
  if (!r.out?.ok) return { error: r.out?.error || r.stderr || `exit ${r.code}`, left, peakMB: r.out?.peakMB };
  return { output: outAbs, result: r.out.result, left, peakMB: r.out.peakMB };
}

// The prompt that asks the AI to explain a result that isn't CLEAN.
export function advicePrompt(scanOut) {
  // File names only: the AI needs no local paths (and must not search them).
  const bad = scanOut.results.filter((r) => r.verdict !== "CLEAN").map((r) => ({
    ...r, label: path.basename(String(r.label)), files: (r.files || []).map((f) => ({ ...f, target: path.basename(String(f.target)) })),
  }));
  const parts = bad.map((r) => {
    const id = r.identity ? Object.entries(r.identity).map(([k, v]) => `${k}: ${v}`).join("; ") : (r.repo ? `repo: ${r.repo}` : `name: ${path.basename(String(r.label))}`);
    return `${summarize(r)}\n  model: ${id}`;
  });
  return [
    "GGUF Radar (/gguf-scan) scanned model files. These results are not CLEAN:",
    "",
    parts.join("\n\n"),
    "",
    "Explain to the user, in plain words, what this means and what to do. Steps:",
    "1. Use web_search on the specific model: its name, basename or source repo above, and the key finding terms (for example a trigger word the template tests). Search by model name or repo only, never by a local path.",
    `2. Say whether this looks like a known, normal feature of this model or its chat template (a likely false positive), or like tampering. Name the sources you found. Keep in mind: ${FALSE_POSITIVE_NOTE}`,
    "   In your answer, tell the user plainly that template findings like this are often false positives, and why that does or doesn't apply here.",
    "3. Give clear next steps: keep using it; re-download it from the official source (name it); `/gguf-scan compare <file> --base <owner/repo>` to compare its chat template with the original; `/gguf-scan sanitize <file>` to write a cleaned copy (removes appended data and hidden bytes, leaves the weights unchanged; it writes a full copy, so say how much disk space it needs); or delete it.",
    "Do not load or run the model, and do not change or delete any file yourself. Sanitize only if the user asks for it (gguf_scan action sanitize, which asks the user first).",
  ].join("\n");
}

function tokenize(arg) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(arg || "")))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

export function parseArgs(arg) {
  const words = tokenize(arg);
  const o = { sub: "scan", target: null, out: null, base: null, mem: null };
  if (["sanitize", "compare", "scan"].includes((words[0] || "").toLowerCase())) o.sub = words.shift().toLowerCase();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "--mem" || w === "--memory") o.mem = words[++i];
    else if (w === "-o" || w === "--out" || w === "--output") o.out = words[++i];
    else if (w === "--base") o.base = words[++i];
    else if (!o.target) o.target = w;
  }
  return o;
}

// Esc while a /gguf-scan runs stops it (slash commands get no turn signal).
function escSignal() {
  const ac = new AbortController();
  const onData = (d) => { const s = String(d); if (s === "\x1b" || s === "\x1b\x1b") ac.abort(); };
  try { process.stdin.on("data", onData); } catch { /* no stdin */ }
  return { signal: ac.signal, done: () => { try { process.stdin.off("data", onData); } catch { /* gone */ } } };
}

function cleanupLine(peakMB, extra = "") {
  return `temp cleaned · 0 files left · memory released${peakMB ? ` (peak ${peakMB} MB)` : ""}${extra}`;
}

function envErrorLines(py) {
  errorLine(`GGUF scan can't run: ${py.error}`);
  infoLine(`install: ${installHelp(py)}`);
  infoLine(`or point Omni at a Python: settings.ggufScan.python = "<path to python>"`);
}

async function command(ctx, arg) {
  const o = parseArgs(arg);
  const settings = settingsFrom(ctx?.settings);
  if (!o.target) {
    infoLine("/gguf-scan <file | folder | owner/repo> [--mem MB]   scan for hidden malware and poisoned chat templates");
    infoLine("/gguf-scan sanitize <file> [-o out.gguf]   write a cleaned copy · /gguf-scan compare <file|repo> [--base owner/repo]");
    return;
  }
  const mem = resolveMemory({ requested: o.mem, settings, by: "user" });
  if (mem.note) infoLine(mem.note);
  const esc = escSignal();
  try {
    if (o.sub === "sanitize") {
      const plan = sanitizePlan(o.target, o.out);
      infoLine(`space check OK: ${plan.text}`);
      infoLine(`writing a cleaned copy of ${path.basename(o.target)} · Esc to stop`);
      const r = await sanitize(o.target, o.out, { settings, memoryMB: mem.mb, signal: esc.signal });
      if (r.envError) return envErrorLines(r.envError);
      if (r.error) { errorLine(`sanitize failed: ${r.error}`); infoLine(cleanupLine(r.peakMB).replace("0 files left", `${r.left} file(s) left`)); return; }
      const x = r.result || {};
      infoLine(`cleaned copy: ${r.output}`);
      infoLine(`removed ${fmtBytes(x.eof_overlay_bytes_removed || 0)} appended data · ${x.slack_nonzero_bytes_wiped || 0} hidden bytes · ${x.duplicate_keys_removed || 0} duplicate keys · template: ${x.template_action || "kept"} · weights unchanged`);
      infoLine(cleanupLine(r.peakMB));
      return;
    }
    if (o.sub === "compare") {
      const py = findPython(settings.python);
      if (!py.exe) return envErrorLines(py);
      const target = fs.existsSync(path.resolve(o.target)) ? path.resolve(o.target) : o.target;
      infoLine(`comparing the chat template of ${path.basename(o.target)} with ${o.base || "its original model"} (Hugging Face) · Esc to stop`);
      const r = await runJob({ mode: "compare", target, base: o.base || null, maxMemoryMB: mem.mb, chunkMB: settings.chunkMB, timeout: DEFAULTS.networkTimeoutSec }, { python: py.exe, timeoutMs: 300000, signal: esc.signal });
      if (r.stopped || !r.out?.ok) { errorLine(`compare failed: ${r.stopped || r.out?.error || r.stderr}`); return; }
      const text = clip(JSON.stringify(r.out.result, null, 1), 1500);
      infoLine(cleanupLine(r.out.peakMB));
      return `/gguf-scan compare finished. Explain this result to the user in a few plain sentences (does the chat template match the original model, and what differs):\n${text}`;
    }
    infoLine(`scanning ${o.target} · reads in place, no copy · cap ${mem.mb} MB · Esc to stop`);
    const out = await scan(o.target, {
      settings, memoryMB: mem.mb, signal: esc.signal,
      onProgress: (label, size) => infoLine(`  … ${path.basename(String(label))}${size ? ` (${fmtBytes(size)})` : ""}`),
    });
    if (out.envError) return envErrorLines(out.envError);
    for (const r of out.results) {
      const text = summarize(r);
      if (r.verdict === "CLEAN") infoLine(r.files?.length > 1 || out.results.length > 1 ? `CLEAN  ${path.basename(String(r.label))}` : `OK — ${text.replace(/^CLEAN\s+/, "")} is CLEAN: no hidden data or poisoned template found`);
      else for (const l of text.split("\n")) (r.verdict === "ERROR" ? errorLine : warnLine)(l);
    }
    for (const n of out.notes || []) warnLine(n);
    if (out.empty) infoLine("nothing to scan in that folder");
    if (out.results.some((r) => r.verdict !== "CLEAN" && templateOnly(r))) infoLine(`note: ${FALSE_POSITIVE_NOTE}`);
    if (out.results.some((r) => r.verdict !== "CLEAN" && !r.stopped && r.kind !== "memory")) infoLine("the AI will now look up this model online and explain what to do");
    infoLine(cleanupLine(out.peakMB));
    const bad = out.results.filter((r) => r.verdict !== "CLEAN" && !r.stopped && r.kind !== "memory");
    for (const r of out.results.filter((x) => x.kind === "memory")) infoLine(`raise the cap for this file: /gguf-scan "${r.label}" --mem ${Math.min(mem.mb * 2, DEFAULTS.userMaxMemoryMB)}`);
    if (!bad.length) { if (out.results.length > 1 && !out.notes?.length) infoLine(`all ${out.results.length} file(s) OK`); return; }
    return advicePrompt({ results: bad });
  } finally {
    esc.done();
  }
}

// The AI may sanitize only when the user asked for it, and only after the
// user says yes to the exact copy (size, place, free space). No way to ask:
// refused.
async function toolSanitize(args, ctx, settings) {
  if (typeof ctx?.confirmTool !== "function") return "sanitize refused: it writes a full copy of the model and needs the user's yes, and there is no one to ask. Tell the user to run /gguf-scan sanitize <file> themselves.";
  if (ctx?.sessionKind && ctx.sessionKind !== "main") return "sanitize refused: only the main conversation may ask the user to write a model copy.";
  let plan;
  try { plan = sanitizePlan(args.target, args.output); } catch (e) { return `sanitize not started: ${e.message}`; }
  const answer = String((await ctx.confirmTool("gguf sanitize", `${path.basename(plan.inAbs)}: ${plan.text}`)) || "").trim().toLowerCase();
  if (!["y", "yes"].includes(answer)) return "sanitize not started: the user did not approve writing the copy.";
  const mem = resolveMemory({ requested: args.maxMemoryMB, settings, by: "ai", reason: args.memoryReason });
  const r = await sanitize(plan.inAbs, plan.outAbs, { settings, memoryMB: mem.mb, signal: ctx?.signal });
  if (r.envError) return `GGUF scan can't run: ${r.envError.error}. Ask the user to install: ${installHelp(r.envError)}`;
  if (r.error) return `sanitize failed: ${r.error} · ${r.left} partial file(s) left`;
  const x = r.result || {};
  return `cleaned copy written: ${r.output} · removed ${fmtBytes(x.eof_overlay_bytes_removed || 0)} appended data, ${x.slack_nonzero_bytes_wiped || 0} hidden bytes, ${x.duplicate_keys_removed || 0} duplicate keys · template: ${x.template_action || "kept"} · weights unchanged · ${cleanupLine(r.peakMB)}`;
}

async function toolScan(args = {}, ctx = {}) {
  const settings = settingsFrom(null);
  if (args.action === "sanitize") return toolSanitize(args, ctx, settings);
  const mem = resolveMemory({ requested: args.maxMemoryMB, settings, by: "ai", reason: args.memoryReason });
  const out = await scan(args.target, { settings, memoryMB: mem.mb, signal: ctx?.signal });
  if (out.envError) return `GGUF scan can't run: ${out.envError.error}. Ask the user to install: ${installHelp(out.envError)}`;
  const lines = [];
  if (mem.note) lines.push(mem.note);
  for (const r of out.results) lines.push(r.verdict === "CLEAN" ? `CLEAN  ${path.basename(String(r.label))}` : summarize(r));
  lines.push(...(out.notes || []));
  lines.push(cleanupLine(out.peakMB));
  const bad = out.results.filter((r) => r.verdict !== "CLEAN" && !r.stopped);
  if (bad.some(templateOnly)) lines.push(`note: ${FALSE_POSITIVE_NOTE}`);
  if (bad.length) lines.push("", advicePrompt({ results: bad }).split("\n").slice(-5).join("\n"), ...bad.filter((r) => r.identity).map((r) => `model ${path.basename(String(r.label))}: ${JSON.stringify(r.identity)}`));
  return lines.join("\n");
}

// Startup: delete sanitize leftovers and old reports (cheap, sync).
try { sweepPartials(); pruneReports(); } catch { /* advisory */ }

export default {
  name: "gguf-scan",
  tools: [{
    type: "function",
    function: {
      name: "gguf_scan",
      description: "Scan GGUF model files for hidden malware and poisoned chat templates (GGUF Radar). Scan is read-only: no copy, nothing written. Target: a .gguf file, a folder, or a Hugging Face repo (owner/name). Returns CLEAN/SUSPICIOUS/MALICIOUS/ERROR with findings. For a result that isn't CLEAN, web_search the model by name to explain it. action sanitize writes a full cleaned copy: use it only when the user asked for one; it checks disk space and asks the user first.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["scan", "sanitize"], description: "scan (default). sanitize: only when the user asked for a cleaned copy." },
          target: { type: "string", description: "Path to a .gguf file or folder, or owner/repo on Hugging Face. For sanitize: the .gguf file." },
          output: { type: "string", description: "sanitize only: where to write the cleaned copy (default <name>.sanitized.gguf next to it)." },
          maxMemoryMB: { type: "number", description: `Memory cap for this scan. Default ${DEFAULTS.maxMemoryMB}; at most ${DEFAULTS.aiMaxMemoryMB}. Raise only when you know this scan needs more (not for file size: the scan streams).` },
          memoryReason: { type: "string", description: "Required when raising maxMemoryMB: why, shown to the user." },
        },
        required: ["target"],
      },
    },
  }],
  impl: { gguf_scan: toolScan },
  commands: [{
    name: "gguf-scan",
    usage: "/gguf-scan <file|folder|owner/repo> [--mem MB] · sanitize <file> [-o out] · compare <file|repo> [--base owner/repo]",
    summary: "Scan GGUF models for hidden malware and poisoned chat templates (GGUF Radar)",
    handler: command,
  }],
};
