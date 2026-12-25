// The temp folder of one test run (run-all.mjs). Every suite gets a folder of
// its own as TEMP, erased when it ends; at the end of the run, programs still
// running out of the run's folder are stopped and the folder goes too. Before
// this, one evening of runs left 12,500 folders (1.4 GB) and a few servers.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const NAME = /^omni-t-(\d+)-[0-9a-f]{6}$/;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; } };
const erase = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* in use */ } return !fs.existsSync(dir); };

// Programs whose command line names this folder: [{ pid, line }]. The name is
// random, so nothing but this run's own programs can match.
export function programsIn(dir) {
  const win = process.platform === "win32";
  const r = win
    ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"], { encoding: "utf8", windowsHide: true, maxBuffer: 32 << 20, timeout: 60_000 })
    : spawnSync("ps", ["-A", "-ww", "-o", "pid=,args="], { encoding: "utf8", maxBuffer: 32 << 20 });
  const want = path.basename(dir).toLowerCase();
  return String(r.stdout || "").split(/\r?\n/).map((l) => /^\s*(\d+)\s+(.*)$/.exec(l)).filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), line: m[2] }))
    .filter((p) => p.pid !== process.pid && p.pid !== r.pid && p.line.toLowerCase().includes(want));
}

export function startRunTemp(base = os.tmpdir()) {
  // Runs that were stopped half way (Ctrl-C) could not clean up: do it now.
  for (const n of fs.readdirSync(base)) {
    const pid = Number(NAME.exec(n)?.[1]);
    if (pid && !alive(pid)) finish(path.join(base, n));
  }
  const dir = path.join(base, `omni-t-${process.pid}-${crypto.randomBytes(3).toString("hex")}`);
  fs.mkdirSync(dir);
  let n = 0;
  return {
    dir,
    // A suite's own folder, and the environment that points at it.
    suite() {
      const own = path.join(dir, String(++n));
      fs.mkdirSync(own);
      // A run started by an Omni command must not use that session's folder.
      return { env: { TEMP: own, TMP: own, TMPDIR: own, OMNI_SESSION_TEMP: "", OMNI_SYSTEM_TEMP: "" }, done: () => erase(own) };
    },
    end: () => finish(dir),
  };
}

// { gone, stopped }: was the folder erased, and which programs had to be stopped.
function finish(dir) {
  const stopped = [];
  for (const p of programsIn(dir)) {
    try { process.kill(p.pid, "SIGKILL"); stopped.push(p); } catch { /* it just ended */ }
  }
  let gone = erase(dir);
  for (let i = 0; i < 10 && !gone; i++) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); gone = erase(dir); }
  return { gone, stopped };
}
