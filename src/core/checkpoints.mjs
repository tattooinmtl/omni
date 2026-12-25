// Checkpoints for /rewind.
//
// Before the first call in a turn that changes anything, the workspace is
// snapshotted into a shadow git repository under
// <HOME>/checkpoints/<store>/shadow.git. It is separate from the project's
// own .git (which it never touches), works in folders that aren't repos, and
// catches changes made by shell commands, not only by the edit tools. The
// project's .gitignore files are honoured, plus a default exclude list.
//
// /rewind restores the files to a checkpoint (and, optionally, cuts the
// conversation back to the prompt that started that turn). It snapshots the
// current state first, so a rewind can itself be rewound.
//
// 3.6.60 rebuilt this after it filled disks and froze Omni:
//  - git runs async with the real binary and a tree-kill on timeout
//    (core/git-run.mjs); on Windows the old timeout left git running for
//    minutes, writing gigabytes nobody recorded.
//  - A folder is checked before git touches it: drive roots, the home folder
//    and Omni's own data folder are refused; model/media/archive files and
//    files over maxFileMB are skipped; a folder over maxWorkspaceMB or
//    maxFiles is turned off, and that decision is saved (disabled.json) so
//    the next session doesn't try again.
//  - A failed snapshot leaves nothing behind.
//  - Each checkpoint has its own ref (refs/omni/cp/<id>) and no parent, so
//    old ones can be pruned; stores are capped per folder, by age and in
//    total (sweepCheckpoints, run in the background at startup).
//  - A store lock keeps two sessions in one folder from colliding.
//  - /rewind never overwrites a file it has no backup of.

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { HOME } from "./config.mjs";
import { atomicWriteFileSync } from "./atomic-write.mjs";
import { runGit, GitError } from "./git-run.mjs";

export const DEFAULT_EXCLUDES = [
  ".git/", "node_modules/", "vendor/", "dist/", "build/", "out/", "target/", ".next/", ".nuxt/",
  "__pycache__/", ".venv/", "venv/", ".cache/", "coverage/", "*.log", "*.tmp",
  // Model weights, disk images, archives and media: huge, binary, and not
  // what an agent edits. Snapshotting a models folder is what filled disks.
  "*.gguf", "*.safetensors", "*.bin", "*.pt", "*.pth", "*.ckpt", "*.onnx", "*.h5", "*.npz", "*.pkl",
  "*.iso", "*.img", "*.vhd", "*.vhdx", "*.vmdk", "*.qcow2",
  "*.zip", "*.7z", "*.rar", "*.tar", "*.gz", "*.tgz", "*.xz", "*.bz2",
  "*.mp4", "*.mkv", "*.mov", "*.avi", "*.webm", "*.wav", "*.flac", "*.blend1",
  ".ollama/", ".lmstudio/", ".godot/", ".import/", ".gradle/", "Library/", "Temp/",
  // Half-written downloads and model rewrites (model.gguf.partial doesn't
  // match *.gguf), other weight formats, and Ollama blobs in a custom folder.
  "*.part", "*.partial", "*.incomplete", "*.download", "*.crdownload", "*.llamafile", "*.ggml",
  "**/blobs/sha256-*",
];

// The binary kinds above are left out even when the project's own .gitignore
// takes them back in ("!/models/ggml-vocab-*.gguf" in every llama.cpp), which
// beats an exclude list: 213 MB of .gguf got in that way.
const NEVER = new Set(DEFAULT_EXCLUDES.filter((p) => /^\*\.\w+$/.test(p) && p !== "*.log" && p !== "*.tmp").map((p) => p.slice(1)));
const neverTaken = (rel) => NEVER.has(path.posix.extname(rel).toLowerCase()) || /(?:^|\/)blobs\/sha256-[^/]*$/.test(rel);

export const DEFAULT_LIMITS = {
  maxFileMB: 50,          // a single file bigger than this isn't snapshotted
  maxWorkspaceMB: 1024,   // a folder bigger than this (after excludes) isn't checkpointed
  maxFiles: 30000,        // nor one with more files than this
  snapshotSeconds: 20,    // budget for one whole snapshot
  maxPerProject: 30,      // checkpoints kept per folder
  keepDays: 14,           // checkpoints (and unused stores) older than this go
  maxTotalMB: 3072,       // all stores together
  disabledDays: 7,        // an automatic "off" is retried after this long
  slowRetryDays: 1,       // the same when it was only slow (a busy disk, a cold cache)
};

const MB = 1024 * 1024;
const DAY = 24 * 3600 * 1000;
const LOCK_STALE_MS = 10 * 60 * 1000;
const SWEEP_EVERY_MS = 6 * 3600 * 1000;
const LOOSE_REPACK_AT = 2000;

export function checkpointLimits(setting) {
  const out = { ...DEFAULT_LIMITS };
  if (setting && typeof setting === "object") {
    for (const k of Object.keys(DEFAULT_LIMITS)) {
      const v = Number(setting[k]);
      if (Number.isFinite(v) && v > 0) out[k] = v;
    }
  }
  return out;
}

const caseKey = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
const samePath = (a, b) => caseKey(a) === caseKey(b);
const isInside = (child, parent) => {
  const c = caseKey(child), p = caseKey(parent).replace(/[\\/]+$/, "");
  return c === p || c.startsWith(p + path.sep);
};

// The store's folder name: readable, unique, and never starting with "-" (the
// old "--C-models--" names were read as options by ls, du, rm...).
export function storeName(cwd) {
  const abs = path.resolve(cwd);
  let base = abs.replace(/[:\\/]+/g, "-").replace(/[^A-Za-z0-9._-]/g, "_").slice(-60).replace(/^[-.]+|[-.]+$/g, "");
  if (!base) base = "root";
  const hash = crypto.createHash("sha1").update(caseKey(abs)).digest("hex").slice(0, 6);
  return `${base}-${hash}`;
}

// The name stores had before 3.6.60, so they can be found and renamed.
export function legacyStoreName(cwd) {
  return "--" + path.resolve(cwd).replace(/[:\\/]+/g, "-").replace(/^-+|-+$/g, "") + "--";
}

// A path as an exact, anchored gitignore pattern.
function ignoreLiteral(rel) {
  return "/" + rel.replace(/\\/g, "/").replace(/[\\*?[\]!#]/g, "\\$&").replace(/ $/, "\\ ");
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 3 }); return true; } catch { return false; }
}

export async function dirSize(dir) {
  let total = 0;
  const walk = async (d) => {
    let ents;
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else { try { total += (await fsp.lstat(p)).size; } catch { /* gone */ } }
    }
  };
  await walk(dir);
  return total;
}

export function formatBytes(n) {
  if (n >= 1024 * MB) return `${(n / (1024 * MB)).toFixed(1)} GB`;
  if (n >= MB) return `${Math.round(n / MB)} MB`;
  return `${Math.max(0, Math.round(n / 1024))} KB`;
}

function errorCode(code, message, extra) {
  return new GitError(message, code, extra);
}

// ---- store lock ---------------------------------------------------------

// Held around anything that writes the store: snapshot, restore, cleanup.
// A lock from a dead process, or older than LOCK_STALE_MS, is taken over.
export function acquireStoreLock(dir) {
  const file = path.join(dir, "omni.lock");
  try { fs.mkdirSync(dir, { recursive: true }); } catch { return null; }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, time: Date.now() }));
      fs.closeSync(fd);
      const token = { released: false };
      return {
        release() {
          if (token.released) return;
          token.released = true;
          const held = readJson(file);
          if (!held || held.pid === process.pid) { try { fs.unlinkSync(file); } catch { /* gone with the store */ } }
        },
      };
    } catch (e) {
      if (e.code !== "EEXIST") return null;
      const held = readJson(file);
      const stale = !held || !pidAlive(held.pid) || Date.now() - Number(held.time || 0) > LOCK_STALE_MS;
      if (!stale) return null;
      try { fs.unlinkSync(file); } catch { return null; }
    }
  }
  return null;
}

// Wait a little for the lock: background maintenance (prune) holds it briefly
// and shouldn't make a turn skip its checkpoint.
async function waitForStoreLock(dir, ms = 5000) {
  const until = Date.now() + ms;
  for (;;) {
    const lock = acquireStoreLock(dir);
    if (lock || Date.now() >= until) return lock;
    await new Promise((r) => setTimeout(r, 100));
  }
}

function storeLocked(dir) {
  const held = readJson(path.join(dir, "omni.lock"));
  return Boolean(held && pidAlive(held.pid) && Date.now() - Number(held.time || 0) <= LOCK_STALE_MS);
}

// ---- manifest -----------------------------------------------------------

function readManifest(file) {
  let lines = [];
  try { lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean); } catch { return []; }
  const out = [];
  for (const l of lines) { try { out.push(JSON.parse(l)); } catch { /* torn line */ } }
  return out; // oldest first
}

function writeManifest(file, entries) {
  atomicWriteFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length ? "\n" : ""));
}

// ---- store maintenance (no work tree needed) ----------------------------

async function storeGit(gitDir, args, { timeoutMs = 120000, input } = {}) {
  const r = await runGit(["-c", "gc.auto=0", "-c", "user.name=Omni", "-c", "user.email=omni@localhost", `--git-dir=${gitDir}`, ...args], { cwd: path.dirname(gitDir), timeoutMs, input });
  if (r.status !== 0) throw errorCode("EGIT", `git ${args[0]} failed: ${(r.stderr || r.stdout || "").trim().split(/\r?\n/)[0]}`);
  return r.stdout;
}

// Delete what an interrupted git leaves: its lock and half-written objects.
function removeGitDebris(gitDir) {
  try { fs.unlinkSync(path.join(gitDir, "index.lock")); } catch { /* none */ }
  const objects = path.join(gitDir, "objects");
  let ents = [];
  try { ents = fs.readdirSync(objects, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const sub = path.join(objects, e.name);
    let files = [];
    try { files = fs.readdirSync(sub); } catch { continue; }
    for (const f of files) if (f.startsWith("tmp_") || f.startsWith(".tmp")) { try { fs.rmSync(path.join(sub, f), { force: true }); } catch { /* busy */ } }
  }
}

// Bring a store to its limits: convert the pre-3.6.60 layout (one chained
// ref, so nothing could ever be freed), drop checkpoints past maxPerProject or
// keepDays, prune what they held, and pack loose objects when there are many.
export async function maintainStore(dir, limits = DEFAULT_LIMITS, { now = Date.now() } = {}) {
  const gitDir = path.join(dir, "shadow.git");
  const manifestFile = path.join(dir, "checkpoints.jsonl");
  if (!fs.existsSync(path.join(gitDir, "HEAD"))) return { changed: false };
  const lock = acquireStoreLock(dir);
  if (!lock) return { changed: false, busy: true };
  try {
    removeGitDebris(gitDir);
    let entries = readManifest(manifestFile);
    let changed = false;

    // Old layout: refs/omni/last at the head of a parent chain.
    const legacy = (await runGit([`--git-dir=${gitDir}`, "rev-parse", "--verify", "-q", "refs/omni/last"], { cwd: dir, timeoutMs: 30000 })).status === 0;
    if (legacy) {
      const byTree = new Map();
      const kept = [];
      for (const e of entries) {
        if (!e.tree) continue;
        let commit = byTree.get(e.tree);
        if (!commit) {
          try { commit = (await storeGit(gitDir, ["commit-tree", e.tree, "-m", String(e.label || e.kind || "checkpoint").slice(0, 200)], { timeoutMs: 30000 })).trim(); }
          catch { continue; } // its tree is gone: drop the entry
          byTree.set(e.tree, commit);
        }
        kept.push({ ...e, commit });
      }
      entries = kept;
      changed = true;
    }

    // Retention: newest maxPerProject, none older than keepDays.
    const cutoff = now - limits.keepDays * DAY;
    const newestFirst = [...entries].reverse();
    const keep = newestFirst.filter((e) => !(Date.parse(e.time) < cutoff)).slice(0, limits.maxPerProject).reverse();
    if (keep.length !== entries.length) changed = true;

    if (changed) {
      const lines = keep.map((e) => `update refs/omni/cp/${e.id} ${e.commit}`);
      const keepIds = new Set(keep.map((e) => String(e.id)));
      const existing = (await storeGit(gitDir, ["for-each-ref", "--format=%(refname)", "refs/omni/"], { timeoutMs: 30000 })).split(/\r?\n/).filter(Boolean);
      for (const ref of existing) {
        const m = /^refs\/omni\/cp\/(\d+)$/.exec(ref);
        if (!m || !keepIds.has(m[1])) lines.push(`delete ${ref}`);
      }
      if (lines.length) await storeGit(gitDir, ["update-ref", "--stdin"], { input: lines.join("\n") + "\n", timeoutMs: 60000 });
      writeManifest(manifestFile, keep);
      // The index holds the last staged state; objects only it reaches are
      // kept by prune, which is what we want for the next snapshot's speed.
      await freeUnreached(gitDir);
    }

    const counts = await storeGit(gitDir, ["count-objects", "-v"], { timeoutMs: 60000 });
    const loose = Number(/^count:\s*(\d+)/m.exec(counts)?.[1] || 0);
    if (loose > LOOSE_REPACK_AT) {
      await storeGit(gitDir, ["repack", "-a", "-d", "-q"], { timeoutMs: 600000 });
      await storeGit(gitDir, ["prune-packed"], { timeoutMs: 120000 });
      changed = true;
    }
    return { changed, kept: keep.length, dropped: entries.length - keep.length };
  } finally {
    lock.release();
  }
}

// Drop what no checkpoint reaches. prune only deletes loose objects, and a
// first snapshot is one pack (addChecked), so packs are rewritten first.
async function freeUnreached(gitDir) {
  if (hasPacks(gitDir)) await storeGit(gitDir, ["repack", "-a", "-d", "-q"], { timeoutMs: 600000 });
  await storeGit(gitDir, ["prune", "--expire=now"], { timeoutMs: 300000 });
}
function hasPacks(gitDir) {
  try { return fs.readdirSync(path.join(gitDir, "objects", "pack")).some((f) => f.endsWith(".pack")); } catch { return false; }
}

// Free objects no checkpoint reaches (after a failed snapshot).
export async function pruneStore(dir) {
  const lock = acquireStoreLock(dir);
  if (!lock) return false;
  try {
    await freeUnreached(path.join(dir, "shadow.git"));
    return true;
  } finally {
    lock.release();
  }
}

const BUSY = "the checkpoint store is busy (another Omni session, or cleanup running)";

// ---- the per-folder checkpointer -----------------------------------------

export class Checkpointer {
  constructor({ cwd = process.cwd(), home = HOME, limits = null } = {}) {
    this.cwd = path.resolve(cwd);
    this.home = path.resolve(home);
    this.limits = checkpointLimits(limits);
    this.root = path.join(this.home, "checkpoints");
    this.dir = path.join(this.root, storeName(this.cwd));
    // A store from before 3.6.60 ("--C-models--"): take it over under the new
    // name (sweepCheckpoints converts its contents).
    const legacy = path.join(this.root, legacyStoreName(this.cwd));
    if (!fs.existsSync(this.dir) && fs.existsSync(legacy)) {
      try { fs.renameSync(legacy, this.dir); } catch { this.dir = legacy; }
    }
    this.gitDir = path.join(this.dir, "shadow.git");
    this.manifest = path.join(this.dir, "checkpoints.jsonl");
    this.disabledFile = path.join(this.dir, "disabled.json");
    this.forceFile = path.join(this.dir, "force.json");
    this.sessionDisabled = null; // off for this session only (no git, ...)
  }

  // Why checkpoints are off here, or null. Combines this session's state with
  // the saved decision (disabled.json) so a new session doesn't retry a folder
  // that already failed.
  get disabled() {
    if (this.sessionDisabled) return this.sessionDisabled;
    const why = this.ineligible();
    if (why) return `checkpoints off here: ${why}`;
    const d = readJson(this.disabledFile);
    if (!d) return null;
    const days = /^snapshotting took over/.test(d.reason || "") ? Math.min(this.limits.slowRetryDays, this.limits.disabledDays) : this.limits.disabledDays;
    if (!d.manual && Date.now() - Number(d.time || 0) > days * DAY) {
      try { fs.unlinkSync(this.disabledFile); } catch { /* gone */ }
      return null;
    }
    return `checkpoints off here: ${d.reason} · /rewind on turns them back on`;
  }

  set disabled(v) { this.sessionDisabled = v || null; }

  // Folders never checkpointed, whatever the settings.
  ineligible() {
    const abs = this.cwd;
    if (samePath(abs, path.parse(abs).root)) return "this is a drive root";
    if (samePath(abs, os.homedir())) return "this is your home folder";
    if (isInside(abs, this.home)) return "this is inside Omni's own data folder";
    return null;
  }

  forced() { return fs.existsSync(this.forceFile); }

  persistDisabled(reason, { manual = false } = {}) {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      atomicWriteFileSync(this.disabledFile, JSON.stringify({ reason, time: Date.now(), manual }) + "\n");
    } catch { /* still off for this session */ }
  }

  // /rewind on: clear a saved "off" and allow folders over the size limits.
  enable() {
    this.sessionDisabled = null;
    try { fs.unlinkSync(this.disabledFile); } catch { /* wasn't off */ }
    fs.mkdirSync(this.dir, { recursive: true });
    atomicWriteFileSync(this.forceFile, JSON.stringify({ time: Date.now() }) + "\n");
  }

  // /rewind off: off for this folder until /rewind on.
  disable() {
    try { fs.unlinkSync(this.forceFile); } catch { /* wasn't forced */ }
    this.persistDisabled("turned off with /rewind off", { manual: true });
  }

  async git(args, { input, deadline, signal, allow = [0] } = {}) {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) throw errorCode("ETIMEDOUT", "out of time");
    const r = await runGit([
      "-c", "core.autocrlf=false", "-c", "core.quotepath=false", "-c", "core.safecrlf=false", "-c", "gc.auto=0",
      "-c", "user.name=Omni", "-c", "user.email=omni@localhost",
      `--git-dir=${this.gitDir}`, `--work-tree=${this.cwd}`, ...args,
    ], { cwd: this.cwd, input, timeoutMs, signal });
    if (!allow.includes(r.status)) {
      const verb = args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "-c") || args[0];
      throw errorCode("EGIT", `git ${verb} failed: ${(r.stderr || r.stdout || "").trim().split(/\r?\n/)[0]}`);
    }
    return r.stdout;
  }

  async ensureRepo(deadline, signal) {
    if (!fs.existsSync(this.cwd)) throw errorCode("ENOWORK", `the folder ${this.cwd} doesn't exist`);
    if (fs.existsSync(path.join(this.gitDir, "HEAD"))) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const r = await runGit(["init", "--bare", "--quiet", this.gitDir], { cwd: this.dir, timeoutMs: Math.max(1000, deadline - Date.now()), signal });
    if (r.status !== 0) throw errorCode("EGIT", `could not create the checkpoint store: ${(r.stderr || "").trim()}`);
    atomicWriteFileSync(path.join(this.dir, "meta.json"), JSON.stringify({ cwd: this.cwd, created: new Date().toISOString() }) + "\n");
  }

  writeExcludes(skipped = []) {
    const lines = [...DEFAULT_EXCLUDES];
    // Omni's own data folder inside the work tree (cwd is a parent of HOME):
    // never snapshot the store into itself.
    if (isInside(this.home, this.cwd) && !samePath(this.home, this.cwd)) lines.push(ignoreLiteral(path.relative(this.cwd, this.home)) + "/");
    for (const p of skipped) lines.push(ignoreLiteral(p));
    fs.mkdirSync(path.join(this.gitDir, "info"), { recursive: true });
    atomicWriteFileSync(path.join(this.gitDir, "info", "exclude"), lines.join("\n") + "\n");
  }

  // What would be snapshotted: count, total size, and files too big to take.
  async scan({ deadline, signal }) {
    let raw;
    try { raw = await this.git(["ls-files", "-z", "-c", "-o", "--exclude-standard"], { deadline, signal }); }
    catch (e) {
      if (e.code === "EMAXBUFFER") return { files: Infinity, bytes: 0, big: [] };
      throw e;
    }
    const gone = [];
    const paths = [...new Set(raw.split("\0").filter(Boolean))].filter((p) => !neverTaken(p) || (gone.push(p), false));
    if (paths.length > this.limits.maxFiles && !this.forced()) return { files: paths.length, bytes: 0, big: [] };
    const maxFile = this.limits.maxFileMB * MB;
    let bytes = 0;
    const big = [];
    // keep: what may be staged (exactly these paths, nothing found later);
    // gone: what must not be in the index: tracked paths no longer on disk,
    // and files that are never taken.
    const keep = [];
    let i = 0;
    const worker = async () => {
      while (i < paths.length) {
        const rel = paths[i++];
        let st;
        try { st = await fsp.lstat(path.join(this.cwd, rel)); } catch { gone.push(rel); continue; }
        if (st.isFile() && st.size > maxFile) { big.push({ path: rel, size: st.size }); continue; }
        if (st.isFile()) bytes += st.size;
        keep.push(rel);
      }
    };
    await Promise.all(Array.from({ length: 32 }, worker));
    if (Date.now() > deadline) throw errorCode("ETIMEDOUT", "out of time");
    return { files: paths.length, bytes, big, keep, gone };
  }

  // Stage exactly the paths the size check passed. A file created after the
  // check (a download starting) isn't in the list, so it isn't hashed; a path
  // deleted since is dropped from the index instead of failing the add.
  async addChecked(keep, gone, { deadline, signal }) {
    let list = keep;
    const drop = [...gone];
    // The first snapshot of a folder stores every file. As one new file each,
    // thousands take minutes on Windows; a threshold of 1 byte makes git
    // stream them into a single pack instead. Later ones store only what
    // changed, as loose objects, which are cheap to prune.
    const pack = fs.existsSync(path.join(this.gitDir, "index")) ? [] : ["-c", "core.bigFileThreshold=1"];
    for (let attempt = 0; ; attempt++) {
      const present = [];
      for (const rel of list) (fs.existsSync(path.join(this.cwd, rel)) ? present : drop).push(rel);
      if (drop.length) {
        await this.git(["update-index", "--force-remove", "-z", "--stdin"], { input: drop.join("\0") + "\0", deadline, signal });
        drop.length = 0;
      }
      if (!present.length) return [];
      // Exit 1 = some files couldn't be read (open in another program): the
      // rest is staged, which beats no checkpoint.
      try {
        await this.git([...pack, "--literal-pathspecs", "add", "-A", "--ignore-errors", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: present.join("\0") + "\0", deadline, signal, allow: [0, 1] });
        return present;
      } catch (e) {
        // A path vanished between the check above and git reading it: retry once.
        if (attempt || e.code !== "EGIT" || !/did not match/.test(e.message)) throw e;
        list = present;
      }
    }
  }

  // Files that grew past maxFileMB while being staged: take them back out of
  // the index so the checkpoint never holds them.
  async dropGrown(staged, { deadline, signal }) {
    const maxFile = this.limits.maxFileMB * MB;
    const grown = [];
    let i = 0;
    const worker = async () => {
      while (i < staged.length) {
        const rel = staged[i++];
        try { const st = await fsp.lstat(path.join(this.cwd, rel)); if (st.isFile() && st.size > maxFile) grown.push(rel); } catch { /* gone: staged as it was */ }
      }
    };
    await Promise.all(Array.from({ length: 32 }, worker));
    if (grown.length) await this.git(["update-index", "--force-remove", "-z", "--stdin"], { input: grown.join("\0") + "\0", deadline, signal });
    return grown;
  }

  // Stage the work tree into the shadow index and return its tree id.
  async stage({ deadline, signal }) {
    await this.ensureRepo(deadline, signal);
    this.writeExcludes();
    const s = await this.scan({ deadline, signal });
    if (!this.forced() || !s.keep) { // no list at all: too many paths even to read
      if (s.files > this.limits.maxFiles) {
        throw errorCode("ETOOBIG", `${Number.isFinite(s.files) ? s.files.toLocaleString("en-US") : "too many"} files (limit ${this.limits.maxFiles.toLocaleString("en-US")})`);
      }
      if (s.bytes > this.limits.maxWorkspaceMB * MB) {
        throw errorCode("ETOOBIG", `folder is ${formatBytes(s.bytes)} (limit ${formatBytes(this.limits.maxWorkspaceMB * MB)})`);
      }
    }
    const skipped = s.big.map((b) => b.path);
    this.writeExcludes(skipped);
    // Files the index still tracks but that are excluded now (grew too big, a
    // new exclude): take them out, or add -A would hash them anyway.
    const stale = (await this.git(["ls-files", "-z", "-c", "-i", "--exclude-standard"], { deadline, signal })).split("\0").filter(Boolean);
    if (stale.length) {
      await this.git(["update-index", "--force-remove", "-z", "--stdin"], { input: stale.join("\0") + "\0", deadline, signal });
    }
    const staged = await this.addChecked(s.keep, s.gone, { deadline, signal });
    for (const rel of await this.dropGrown(staged, { deadline, signal })) skipped.push(rel);
    const tree = (await this.git(["write-tree"], { deadline, signal })).trim();
    return { tree, skipped, files: s.files, bytes: s.bytes };
  }

  // After a failed or cancelled snapshot: nothing it wrote may stay.
  cleanupAfterFailure() {
    removeGitDebris(this.gitDir);
    if (!readManifest(this.manifest).length) {
      // No checkpoint was ever recorded: everything here is debris.
      rmrf(path.join(this.dir, "shadow.git"));
      for (const f of ["checkpoints.jsonl", "meta.json"]) { try { fs.rmSync(path.join(this.dir, f), { force: true }); } catch { /* gone */ } }
      return;
    }
    // The index may reference half the folder's new blobs; drop it so prune
    // can free them, and prune in the background.
    try { fs.rmSync(path.join(this.gitDir, "index"), { force: true }); } catch { /* gone */ }
    // After the caller has released the store lock.
    const dir = this.dir;
    setImmediate(() => { pruneStore(dir).catch(() => {}); });
  }

  // Record a checkpoint. Returns the manifest entry. messageIndex is where the
  // turn's prompt sits in the live messages, recordCount how many
  // conversation records the log held before it (what a rewind keeps).
  async snapshot({ label = "", messageIndex = null, recordCount = null, session = null, kind = "turn", signal = null } = {}) {
    const off = this.disabled;
    if (off) throw new Error(off);
    const lock = await waitForStoreLock(this.dir);
    if (!lock) throw errorCode("EBUSY", BUSY);
    const deadline = Date.now() + this.limits.snapshotSeconds * 1000;
    try {
      const st = await this.stage({ deadline, signal });
      const last = this.list({ limit: 1 })[0];
      let commit;
      if (last && last.tree === st.tree) commit = last.commit; // nothing changed since: reuse it
      else commit = (await this.git(["commit-tree", st.tree, "-m", String(label || kind).slice(0, 200)], { deadline, signal })).trim();
      const id = (last?.id || 0) + 1;
      await this.git(["update-ref", `refs/omni/cp/${id}`, commit], { deadline, signal });
      const entry = {
        id, commit, tree: st.tree, time: new Date().toISOString(),
        label: String(label || "").split(/\r?\n/)[0].slice(0, 120), messageIndex, recordCount, session, kind,
      };
      if (st.skipped.length) entry.skipped = st.skipped.slice(0, 50);
      fs.appendFileSync(this.manifest, JSON.stringify(entry) + "\n");
      lock.release();
      if (id % 10 === 0 || this.list().length > this.limits.maxPerProject) maintainStore(this.dir, this.limits).catch(() => {});
      return entry;
    } catch (e) {
      // Debris goes first, while we still hold the lock (git is already dead:
      // runGit only settles once the process tree has exited).
      this.cleanupAfterFailure();
      if (e.code === "ABORT_ERR") throw new Error("checkpoint cancelled");
      let msg;
      if (e.code === "ETOOBIG") msg = e.message;
      else if (e.code === "ETIMEDOUT") msg = `snapshotting took over ${this.limits.snapshotSeconds}s (folder too big or too slow)`;
      else if (e.code === "EMAXBUFFER") msg = "too many files";
      if (msg) {
        this.persistDisabled(msg);
        this.sessionDisabled = `checkpoints off here: ${msg} · /rewind won't cover this folder · /rewind on to force`;
      } else {
        // No git, a missing folder, an odd git error: off for this session.
        this.sessionDisabled = e.code === "ENOENT" ? "git is not installed, so checkpoints are off" : `checkpoints off for this session: ${e.message}`;
      }
      throw new Error(this.sessionDisabled);
    } finally {
      lock.release();
    }
  }

  // Checkpoints, newest first. `session` limits them to one session's.
  list({ session = null, limit = Infinity } = {}) {
    const all = readManifest(this.manifest);
    const out = [];
    for (let i = all.length - 1; i >= 0 && out.length < limit; i--) {
      const e = all[i];
      if (session && e.session && caseKey(e.session) !== caseKey(session)) continue;
      out.push(e);
    }
    return out;
  }

  // Files that differ between a checkpoint and the work tree right now:
  // [{ status: "A"|"M"|"D", path }] where A = created since the checkpoint.
  async changesSince(entry, { signal = null } = {}) {
    const off = this.disabled;
    if (off) throw new Error(off);
    const lock = await waitForStoreLock(this.dir);
    if (!lock) throw new Error(`${BUSY}; try again in a moment`);
    try {
      const deadline = Date.now() + Math.max(60, this.limits.snapshotSeconds * 3) * 1000;
      const { tree } = await this.stage({ deadline, signal });
      return await this.diffTrees(entry.tree, tree, { deadline, signal });
    } finally {
      lock.release();
    }
  }

  async diffTrees(from, to, { deadline = Date.now() + 60000, signal = null } = {}) {
    if (from === to) return [];
    const raw = await this.git(["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to], { deadline, signal });
    const parts = raw.split("\0").filter(Boolean);
    const out = [];
    for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i][0], path: parts[i + 1] });
    return out;
  }

  // Put the files back the way they were at `entry`. Returns
  // { undo, restored, removed, leftAlone } where undo is the checkpoint taken
  // just before. A file that exists now but isn't in that undo checkpoint
  // (too big, excluded, ignored) is never overwritten: there'd be no way back.
  async restore(entry, { session = null, messageIndex = null, signal = null } = {}) {
    const undo = await this.snapshot({ label: `before /rewind to #${entry.id}`, session, messageIndex, kind: "undo", signal });
    const lock = await waitForStoreLock(this.dir);
    if (!lock) throw new Error(`${BUSY}; try again in a moment`);
    try {
      const deadline = Date.now() + 120000;
      const changes = await this.diffTrees(entry.tree, undo.tree, { deadline, signal });
      const removed = [], toCheckout = [], leftAlone = [];
      for (const c of changes) {
        const abs = path.join(this.cwd, c.path);
        if (c.status === "A") {
          // In the undo checkpoint, so /rewind <undo> brings it back.
          try { fs.rmSync(abs, { force: true }); removed.push(c.path); } catch { /* already gone */ }
        } else if (c.status === "D" && fs.existsSync(abs)) {
          leftAlone.push(c.path);
        } else {
          toCheckout.push(c.path);
        }
      }
      if (toCheckout.length) {
        await this.git(["--literal-pathspecs", "checkout", entry.commit, "--pathspec-from-file=-", "--pathspec-file-nul"], { input: toCheckout.join("\0"), deadline, signal });
      }
      return { undo, restored: toCheckout, removed, leftAlone };
    } finally {
      lock.release();
    }
  }

  // /rewind status
  async status() {
    const entries = this.list();
    const [bytes, totalBytes] = await Promise.all([dirSize(this.dir), dirSize(this.root)]);
    return { off: this.disabled, forced: this.forced(), dir: this.dir, count: entries.length, bytes, totalBytes, limits: this.limits };
  }

  // /rewind clear: delete this folder's store (refused while another session holds it).
  async clear() {
    if (storeLocked(this.dir)) throw new Error(BUSY);
    const bytes = await dirSize(this.dir);
    rmrf(this.dir);
    this.sessionDisabled = null;
    return bytes;
  }
}

// ---- background sweep -----------------------------------------------------

// Temp files from a write that was killed between write and rename
// (atomic-write's "<file>.tmp-<pid>-<time>-<rand>", the old fixed
// "settings.json.tmp"/"settings.tmp"). Live writers' files are left alone.
export function sweepTempFiles(dir, { now = Date.now() } = {}) {
  let removed = 0;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    const file = path.join(dir, name);
    const m = /\.tmp-(\d+)-\d+-[a-z0-9]+$/.exec(name);
    const legacy = name === "settings.tmp" || name === "settings.json.tmp";
    if (!m && !legacy) continue;
    let st;
    try { st = fs.statSync(file); } catch { continue; }
    if (!st.isFile()) continue;
    const old = now - st.mtimeMs > 3600 * 1000;
    if (m ? (!pidAlive(Number(m[1])) || old) : old) {
      try { fs.rmSync(file, { force: true }); removed++; } catch { /* busy */ }
    }
  }
  return removed;
}

// Bring every store under the limits. Runs in the background at startup (at
// most every SWEEP_EVERY_MS unless force) and never throws.
export async function sweepCheckpoints({ home = HOME, limits = null, force = false, now = Date.now() } = {}) {
  const lim = checkpointLimits(limits);
  const result = { freedBytes: 0, removed: [], tempFiles: 0, skipped: false };
  try { result.tempFiles = sweepTempFiles(home, { now }); } catch { /* advisory */ }
  const root = path.join(home, "checkpoints");
  const stamp = path.join(root, "last-sweep.json");
  if (!fs.existsSync(root)) return result;
  if (!force && now - Number(readJson(stamp)?.time || 0) < SWEEP_EVERY_MS) { result.skipped = true; return result; }
  try { atomicWriteFileSync(stamp, JSON.stringify({ time: now, running: true }) + "\n"); } catch { /* advisory */ }

  const stores = [];
  let ents = [];
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return result; }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name);
    if (storeLocked(dir)) continue;
    const before = await dirSize(dir);
    const manifest = path.join(dir, "checkpoints.jsonl");
    const entries = readManifest(manifest);
    const disabled = readJson(path.join(dir, "disabled.json"));
    let lastUsed = 0;
    for (const f of ["checkpoints.jsonl", "disabled.json", "force.json", "meta.json", "shadow.git"]) {
      try { lastUsed = Math.max(lastUsed, fs.statSync(path.join(dir, f)).mtimeMs); } catch { /* absent */ }
    }
    const remove = () => { if (rmrf(dir)) { result.freedBytes += before; result.removed.push(e.name); return true; } return false; };

    if (now - lastUsed > lim.keepDays * DAY && !(disabled?.manual)) { remove(); continue; }
    if (!entries.length) {
      // Only debris from snapshots that failed. Keep a saved "off" decision.
      if (disabled || fs.existsSync(path.join(dir, "force.json"))) {
        rmrf(path.join(dir, "shadow.git"));
        for (const f of ["checkpoints.jsonl", "meta.json", "omni.lock"]) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch { /* gone */ } }
        result.freedBytes += Math.max(0, before - await dirSize(dir));
        stores.push({ dir, name: e.name, lastUsed, size: await dirSize(dir) });
      } else {
        remove();
      }
      continue;
    }
    try { await maintainStore(dir, lim, { now }); } catch { /* try again next sweep */ }
    const after = await dirSize(dir);
    result.freedBytes += Math.max(0, before - after);
    stores.push({ dir, name: e.name, lastUsed, size: after });
  }

  // Total cap: least recently used stores go first.
  let total = stores.reduce((n, s) => n + s.size, 0);
  for (const s of stores.sort((a, b) => a.lastUsed - b.lastUsed)) {
    if (total <= lim.maxTotalMB * MB) break;
    if (storeLocked(s.dir)) continue;
    if (rmrf(s.dir)) { total -= s.size; result.freedBytes += s.size; result.removed.push(s.name); }
  }
  try { atomicWriteFileSync(stamp, JSON.stringify({ time: now, freedBytes: result.freedBytes, removed: result.removed.length }) + "\n"); } catch { /* advisory */ }
  return result;
}

// /rewind clear all: every store not in use by a running session.
export async function clearAllCheckpoints({ home = HOME } = {}) {
  const root = path.join(home, "checkpoints");
  let freed = 0, removed = 0, busy = 0;
  let ents = [];
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return { freed, removed, busy }; }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const dir = path.join(root, e.name);
    if (storeLocked(dir)) { busy++; continue; }
    const size = await dirSize(dir);
    if (rmrf(dir)) { freed += size; removed++; }
  }
  return { freed, removed, busy };
}
