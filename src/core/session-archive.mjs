// Session logs nobody has touched for 30 days: each gets its slim summary, its
// pictures become files and the rest is compressed (core/session-log.mjs).
// Nothing is deleted: /resume, /history and /tree read them as before.
//
// A big log takes seconds to read, so this runs in a program of its own, at
// low priority, and only when there is something to do.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SESSIONS_DIR, readSessionRecords, describeSession, sessionCode, sessionSummaryPath, redactForModel } from "./config.mjs";
import { oldSessionLogs, compressSessionLog } from "./session-log.mjs";
import { summaryOf } from "./session-summary.mjs";
import { atomicWriteFileSync } from "./atomic-write.mjs";
import { pidAlive } from "./session-temp.mjs";

// One at a time on this PC. Returns the release, or null when another has it.
function lock(file) {
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(file, String(process.pid), { flag: "wx" }); return () => { try { fs.unlinkSync(file); } catch { /* gone */ } }; } catch (e) { if (e.code !== "EEXIST") return null; }
    let pid = 0;
    try { pid = Number(fs.readFileSync(file, "utf8")); } catch { continue; }
    if (pid ? pidAlive(pid) : lockAge(file) < 60_000) return null; // no number yet: just being made
    try { fs.unlinkSync(file); } catch { return null; }
  }
  return null;
}

function lockAge(file) {
  try { return Date.now() - fs.statSync(file).mtimeMs; } catch { return Infinity; }
}

export function archiveOldSessions({ sessionsDir = SESSIONS_DIR, days, now } = {}) {
  const result = { logs: 0, left: 0, bytes: 0 };
  const files = oldSessionLogs(sessionsDir, { days, now });
  if (!files.length) return result;
  const release = lock(path.join(sessionsDir, ".archive.lock"));
  if (!release) return { ...result, left: files.length };
  try {
    for (const file of files) {
      try {
        const summary = sessionSummaryPath(file);
        if (!fs.existsSync(summary)) {
          const records = readSessionRecords(file);
          const text = describeSession(file, records).kind === "main" && summaryOf(records, { code: sessionCode(file) }).render();
          if (text) atomicWriteFileSync(summary, redactForModel(text));
        }
        const saved = compressSessionLog(file);
        if (saved == null) { result.left++; continue; }
        result.logs++;
        result.bytes += saved;
      } catch { result.left++; } // in use, or a full disk: it stays as it was
    }
  } finally { release(); }
  return result;
}

// Called shortly after start.
export function startArchive({ sessionsDir = SESSIONS_DIR } = {}) {
  if (!oldSessionLogs(sessionsDir).length) return null;
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--run"], { stdio: "ignore", windowsHide: true, detached: process.platform !== "win32", cwd: os.homedir() });
    child.on("error", () => { /* next start */ });
    child.unref();
    return child;
  } catch { return null; }
}

if (process.argv[2] === "--run" && process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === pathToFileURL(fs.realpathSync(fileURLToPath(import.meta.url))).href) {
  try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch { /* not allowed here */ }
  const r = archiveOldSessions();
  console.log(JSON.stringify(r));
}
