// Find an executable on PATH without spawning `which`.
//
// Termux (Android) ships no `which` binary, so spawning it fails with ENOENT
// and every tool reads as "not installed" even when pkg put it in
// $PREFIX/bin. Scanning PATH ourselves works on every Unix. Windows keeps
// where.exe: it knows PATHEXT, App Paths and the Store aliases callers filter.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function isExecutableFile(p) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

// Every match for `name`, in PATH order, without duplicates. A name with a
// slash in it is checked as a path, as a shell would.
export function findAllOnPath(name, { env = process.env, platform = process.platform } = {}) {
  const n = String(name || "");
  if (!n) return [];
  if (platform === "win32") {
    const r = spawnSync("where.exe", [n], { encoding: "utf8", windowsHide: true, timeout: 3000, env });
    if (r.status !== 0 || !r.stdout) return [];
    return r.stdout.replace(/\u0000/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }
  if (n.includes("/")) return isExecutableFile(n) ? [n] : [];
  const out = [];
  for (const dir of String(env.PATH || "").split(":")) {
    const p = path.join(dir || ".", n);
    if (!out.includes(p) && isExecutableFile(p)) out.push(p);
  }
  return out;
}

// The first match, or null.
export function findOnPath(name, opts) {
  return findAllOnPath(name, opts)[0] || null;
}
