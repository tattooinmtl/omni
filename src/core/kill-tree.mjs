// Kill a child process and everything it started.
//
// On Windows `child.kill()` ends only the process we spawned. When that is a
// launcher (cmd.exe for shell:true, Git's cmd\git.exe, an npx .cmd shim) the
// real work runs in its child, which survives: a timed-out git kept hashing
// gigabytes into the checkpoint store for minutes after Omni gave up, a
// leftover cargo held target/'s lock, an MCP server leaked on every reconnect.
// taskkill /T walks the tree. On POSIX a child spawned with detached:true leads
// its own process group, and a negative pid signals the whole group.

import { spawn } from "node:child_process";

export function killTree(child, { signal = "SIGKILL" } = {}) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const plain = () => { try { child.kill(signal); } catch { /* already gone */ } };
  try {
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      killer.on("error", plain);
      killer.unref?.();
    } else {
      try { process.kill(-child.pid, signal); } catch { plain(); }
    }
  } catch {
    plain();
  }
}
