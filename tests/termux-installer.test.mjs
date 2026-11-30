// install/install.sh on Termux (Android), run for real with bash (Git's bash
// on Windows) against stand-ins: OMNI_TERMUX=1 with $PREFIX pointing at a
// temp folder, a fake `pkg` that logs and drops stub commands on PATH, a
// `node` that reports v18, and a leftover glibc Node in OMNI_NODE_DIR that
// won't run. TMPDIR is unset, as in the report that led here: Android has no
// writable /tmp, so the installer must pick $PREFIX/tmp itself.
//
// Run: node tests/termux-installer.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}

function findBash() {
  if (process.platform !== "win32") return "bash";
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout?.trim();
  if (!exec) return null;
  const bash = path.join(exec, "..", "..", "..", "bin", "bash.exe");
  return fs.existsSync(bash) ? bash : null;
}
const bash = findBash();
if (!bash) {
  console.log("  SKIP install.sh needs bash");
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(0);
}

const fwd = (p) => p.replace(/\\/g, "/");
const posix = (p) => fwd(p).replace(/^([a-zA-Z]):/, (_, d) => `/${d.toLowerCase()}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-termux-"));
const prefix = path.join(tmp, "usr");               // $PREFIX
const fake = path.join(tmp, "fakebin");             // uname, id, pkg, sudo
const installed = path.join(tmp, "installed");      // what the fake pkg "installs"
const oldNode = path.join(tmp, "old-node");         // a node that says v18
const staleNode = path.join(tmp, "stale-node");     // OMNI_NODE_DIR: a glibc node that can't run
const home = path.join(tmp, "home");
const log = path.join(tmp, "calls.log");
for (const d of [path.join(prefix, "bin"), fake, installed, oldNode, path.join(staleNode, "bin"), home]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(log, "");

const sh = (file, body) => { fs.writeFileSync(file, `#!/bin/sh\n${body}\n`); fs.chmodSync(file, 0o755); };
const realNode = posix(process.execPath);
sh(path.join(fake, "uname"), 'case "$1" in -m) echo aarch64 ;; -o) echo Android ;; *) echo Linux ;; esac');
sh(path.join(fake, "id"), "echo 10234");
sh(path.join(fake, "sudo"), `echo "sudo $*" >> "${posix(log)}"\nexec "$@"`);
sh(path.join(fake, "pkg"), [
  `echo "pkg $*" >> "${posix(log)}"`,
  '[ "$1" = install ] || exit 0',
  "for p in \"$@\"; do",
  "  case \"$p\" in",
  `    nodejs-lts) printf '#!/bin/sh\\nexec "${realNode}" "$@"\\n' > "${posix(installed)}/node"; chmod +x "${posix(installed)}/node" ;;`,
  `    ripgrep) printf '#!/bin/sh\\necho stub\\n' > "${posix(installed)}/rg"; chmod +x "${posix(installed)}/rg" ;;`,
  `    fd|jq|ffmpeg) printf '#!/bin/sh\\necho stub\\n' > "${posix(installed)}/$p"; chmod +x "${posix(installed)}/$p" ;;`,
  "  esac",
  "done",
].join("\n"));
sh(path.join(oldNode, "node"), [
  'case "$*" in *process.versions.node*) echo 18; exit 0 ;; -v) echo v18.0.0; exit 0 ;; esac',
  `exec "${realNode}" "$@"`,
].join("\n"));
sh(path.join(staleNode, "bin", "node"), 'echo "cannot execute: required file not found" >&2; exit 126');

const front = (dirs) => dirs.map(posix).join(":");
function run(args, { extraEnv = {}, path: dirs = [fake, installed, oldNode] } = {}) {
  const env = {
    ...process.env, OMNI_TEST_PATH: front(dirs), HOME: fwd(home),
    OMNI_TERMUX: "1", PREFIX: posix(prefix),
    OMNI_NODE_DIR: posix(staleNode), OMNI_NODE_DIST_URL: "file:///nowhere",
    OMNI_INSTALL_DIR: posix(path.join(home, ".omni")),
    ...extraEnv,
  };
  delete env.TMPDIR;
  delete env.OMNI_PKG_MANAGER;
  delete env.OMNI_BIN_DIR;
  const r = spawnSync(bash, ["-c", 'unset TMPDIR; PATH="$OMNI_TEST_PATH:$PATH" exec bash "$0" "$@"', fwd(path.join(root, "install", "install.sh")), ...args], {
    encoding: "utf8", timeout: 300_000, env,
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

await ok("temp files go in $PREFIX/tmp when TMPDIR is unset (Android has no writable /tmp)", () => {
  const r = run(["--deps-only", "--no-deps"]);
  assert.match(r.out, new RegExp(`Temp folder: ${posix(prefix).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/tmp`));
  assert.ok(fs.existsSync(path.join(prefix, "tmp")));
});

await ok("a leftover Node that can't run here is ignored, not put first on PATH", () => {
  const r = run(["--deps-only", "--no-deps"]);
  assert.match(r.out, /stale-node\/bin\/node can't run on this system - ignoring it/);
  assert.doesNotMatch(r.out, /cannot execute/);
});

await ok("Node and the tools come from pkg, without sudo, never from nodejs.org", () => {
  fs.writeFileSync(log, "");
  const r = run(["--deps-only"]);
  assert.equal(r.code, 0, r.out);
  const calls = fs.readFileSync(log, "utf8");
  assert.match(calls, /^pkg install -y nodejs-lts$/m, calls);
  assert.doesNotMatch(calls, /^sudo /m, "no sudo on Termux");
  assert.doesNotMatch(r.out, /sudo may ask/);
  assert.doesNotMatch(r.out, /Downloading node-/);
  assert.match(r.out, /Node v\d+\.\d+\.\d+ installed with pkg/);
  assert.match(r.out, /Dependencies ready: Node v\d+/);
  assert.doesNotMatch(r.out, /Dependencies ready: Node v18/);
});

await ok("no Node at all: the message says pkg install nodejs-lts", () => {
  const r = run(["--deps-only", "--no-deps"], { path: [fake] });
  if (/Dependencies ready/.test(r.out)) return; // this host's own node leaked onto PATH
  assert.notEqual(r.code, 0);
  assert.match(r.out, /pkg install nodejs-lts/);
});

await ok("a full install puts the launcher in $PREFIX/bin with a #! inside $PREFIX", () => {
  if (spawnSync("git", ["--version"]).status !== 0) return;
  const branch = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  // The Node the fake pkg "installed" in the test above, not the v18 one.
  const r = run(["--no-deps"], {
    path: [fake, installed, path.join(prefix, "bin")],
    extraEnv: { OMNI_REPO_URL: fwd(root), OMNI_BRANCH: branch },
  });
  assert.equal(r.code, 0, r.out);
  const launcher = fs.readFileSync(path.join(prefix, "bin", "omni"), "utf8");
  assert.equal(launcher.split("\n")[0], `#!${posix(prefix)}/bin/sh`);
  assert.match(launcher, /Omni launcher/);
  assert.match(launcher, /exec node ".*\.omni\/bin\/omni\.mjs" "\$@"/);
  assert.doesNotMatch(r.out, /is not on your PATH/, "$PREFIX/bin is already on Termux's PATH");
  assert.ok(fs.existsSync(path.join(home, "models")), "~/models is created by default");
  assert.match(r.out, /Created .*\/models\. Drop \.gguf files here/);
});

const branchName = () => spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
const fullRun = (args) => run(["--no-deps", ...args], {
  path: [fake, installed, path.join(prefix, "bin")],
  extraEnv: { OMNI_REPO_URL: fwd(root), OMNI_BRANCH: branchName() },
});

await ok("--llama on Termux installs llama-cpp with pkg; --with-runtime says pkg has the tools; --models-dir is made", () => {
  if (spawnSync("git", ["--version"]).status !== 0) return;
  fs.writeFileSync(log, "");
  const models = path.join(tmp, "my-models");
  const r = fullRun(["--llama", "cuda", "--with-runtime", "--models-dir", posix(models)]);
  assert.equal(r.code, 0, r.out);
  assert.match(fs.readFileSync(log, "utf8"), /^pkg install -y llama-cpp$/m);
  assert.match(r.out, /no CUDA on Android - installing the CPU build/);
  assert.match(r.out, /Runtime pack: on Termux rg, fd, jq and ffmpeg come from pkg/);
  assert.ok(fs.existsSync(models));
  assert.match(r.out, /set OMNI_MODELS_DIR=/, "a non-default folder is pointed out");
});

await ok("an unknown --llama choice is skipped with a warning; --models-dir '' skips the folder; none downloads nothing", () => {
  if (spawnSync("git", ["--version"]).status !== 0) return;
  fs.writeFileSync(log, "");
  let r = fullRun(["--llama", "gpu", "--models-dir", ""]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /--llama gpu is not one of none, cpu, cuda, auto - skipping local AI/);
  assert.match(r.out, /Skipping the local models folder/);
  r = fullRun(["--llama", "none"]);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(fs.readFileSync(log, "utf8"), /llama/);
  assert.doesNotMatch(r.out, /Installing llama\.cpp/);
});

try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
