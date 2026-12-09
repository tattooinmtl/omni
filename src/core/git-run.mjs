// Run git without blocking Omni and without leaving git running behind.
//
// Two problems with spawnSync("git", …, { timeout }) that this fixes:
//  - It freezes the event loop for the whole call: no Esc, no Ctrl+C, no
//    spinner, no streaming, for as long as git takes.
//  - On Windows `git` on PATH is usually Git\cmd\git.exe, a launcher that
//    starts the real mingw64 git.exe as a child. The timeout kills only the
//    launcher; the real git carries on in the background (measured: objects
//    kept landing in the checkpoint store 150 s after a 30 s timeout).
// So: resolve the real binary once (git --exec-path), spawn it async, and on
// timeout or abort kill the whole process tree and wait for it to exit before
// returning, so the caller can clean up files git was writing.

import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { killTree } from "./kill-tree.mjs";

let resolved = null;

// The real git executable (not the Windows launcher), or "git" if that can't
// be found. Cached for the process.
export function gitBinary() {
  if (resolved) return resolved;
  resolved = "git";
  try {
    const r = spawnSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
    const dir = (r.stdout || "").trim();
    if (r.status === 0 && dir) {
      const exe = path.join(dir, process.platform === "win32" ? "git.exe" : "git");
      if (fs.existsSync(exe)) resolved = exe;
    }
  } catch { /* fall back to PATH */ }
  return resolved;
}

// For tests: forget the cached binary (or force one).
export function _setGitBinary(bin = null) { resolved = bin; }

export class GitError extends Error {
  constructor(message, code, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

// runGit(args, { cwd, input, timeoutMs, signal, maxBuffer, bin })
// Resolves { status, stdout, stderr } for any exit status; rejects with a
// GitError: ENOENT (no git), ETIMEDOUT, ABORT_ERR, or EMAXBUFFER. On those the
// process tree is already dead when the promise settles.
export function runGit(args, { cwd = process.cwd(), input, timeoutMs = 30000, signal = null, maxBuffer = 64 * 1024 * 1024, bin = null, env } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new GitError("cancelled", "ABORT_ERR")); return; }
    let child;
    try {
      child = spawn(bin || gitBinary(), args, {
        cwd, windowsHide: true, env: env || process.env,
        stdio: ["pipe", "pipe", "pipe"],
        // Own process group on POSIX so killTree reaches git's children too.
        detached: process.platform !== "win32",
      });
    } catch (e) {
      reject(new GitError(e.code === "ENOENT" ? "git is not installed" : e.message, e.code || "ESPAWN"));
      return;
    }
    const out = [], err = [];
    let outLen = 0, errLen = 0, failure = null, settled = false;
    const stop = (f) => {
      if (failure) return;
      failure = f;
      killTree(child);
      // If the tree never reports exit, don't hang the caller for ever.
      const t = setTimeout(() => finish(), 10000);
      t.unref?.();
    };
    const finish = (status = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      if (failure) { reject(failure); return; }
      resolve({ status, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    };
    const timer = setTimeout(() => stop(new GitError(`git took over ${Math.round(timeoutMs / 1000)}s`, "ETIMEDOUT")), Math.max(1, timeoutMs));
    timer.unref?.();
    const onAbort = () => stop(new GitError("cancelled", "ABORT_ERR"));
    signal?.addEventListener?.("abort", onAbort, { once: true });
    child.stdout.on("data", (d) => {
      outLen += d.length;
      if (outLen > maxBuffer) stop(new GitError("git printed more than expected", "EMAXBUFFER"));
      else out.push(d);
    });
    child.stderr.on("data", (d) => { if (errLen < 1 << 20) { err.push(d); errLen += d.length; } });
    child.on("error", (e) => {
      if (!failure) failure = new GitError(e.code === "ENOENT" ? "git is not installed" : e.message, e.code || "ESPAWN");
      finish();
    });
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => { /* git exited before reading it all */ });
    if (input != null) child.stdin.end(input);
    else child.stdin.end();
  });
}
