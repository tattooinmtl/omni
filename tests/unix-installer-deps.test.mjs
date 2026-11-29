// install/install.sh's dependency step, run for real with bash (Git's bash
// on Windows) against stand-ins: a fake `uname` that says Linux, a fake
// `sudo` and `apt-get` that only log what they were asked and drop stub
// commands on PATH, an old `node` that reports v18, and a local folder laid
// out like nodejs.org/dist. Nothing is installed on this machine and nothing
// goes to the network.
//
// Run: node tests/unix-installer-deps.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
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
// A path bash can put on PATH: C:/x has a colon, so Git's bash wants /c/x.
const posix = (p) => fwd(p).replace(/^([a-zA-Z]):/, (_, d) => `/${d.toLowerCase()}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-sh-deps-"));
const fake = path.join(tmp, "fakebin");       // uname, id, sudo, apt-get
const installed = path.join(tmp, "installed"); // what the fake apt-get "installs"
const oldNode = path.join(tmp, "old-node");    // a node that says v18
const log = path.join(tmp, "calls.log");
for (const d of [fake, installed, oldNode]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(log, "");

const sh = (file, body) => { fs.writeFileSync(file, `#!/bin/sh\n${body}\n`); fs.chmodSync(file, 0o755); };
const realNode = posix(process.execPath);
sh(path.join(fake, "uname"), 'case "$1" in -m) echo x86_64 ;; *) echo Linux ;; esac');
sh(path.join(fake, "id"), "echo 1000");
sh(path.join(fake, "sudo"), `echo "sudo $*" >> "${posix(log)}"\nexec "$@"`);
sh(path.join(fake, "apt-get"), [
  `echo "apt-get $*" >> "${posix(log)}"`,
  '[ "$1" = install ] || exit 0',
  "for p in \"$@\"; do",
  "  case \"$p\" in ripgrep) c=rg ;; fd-find) c=fdfind ;; jq|ffmpeg) c=$p ;; *) continue ;; esac",
  `  printf '#!/bin/sh\\necho stub\\n' > "${posix(installed)}/$c"; chmod +x "${posix(installed)}/$c"`,
  "done",
].join("\n"));
sh(path.join(oldNode, "node"), [
  'case "$*" in *process.versions.node*) echo 18; exit 0 ;; -v) echo v18.0.0; exit 0 ;; esac',
  `exec "${realNode}" "$@"`,
].join("\n"));

// A nodejs.org/dist stand-in: latest-v24.x with one linux-x64 tarball whose
// bin/node runs the real node, and its SHASUMS256.txt (right or wrong).
function makeDist(name, { goodSum = true } = {}) {
  const dist = path.join(tmp, name);
  const rel = path.join(dist, "latest-v24.x");
  const stage = path.join(tmp, `${name}-stage`, "node-v24.9.9-linux-x64", "bin");
  fs.mkdirSync(rel, { recursive: true });
  fs.mkdirSync(stage, { recursive: true });
  sh(path.join(stage, "node"), `exec "${realNode}" "$@"`);
  const tgz = path.join(rel, "node-v24.9.9-linux-x64.tar.gz");
  const r = spawnSync(bash, ["-c", `cd "${posix(path.join(tmp, `${name}-stage`))}" && tar -czf "${posix(tgz)}" node-v24.9.9-linux-x64`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`tar: ${r.stderr}`);
  const sum = goodSum ? crypto.createHash("sha256").update(fs.readFileSync(tgz)).digest("hex") : "0".repeat(64);
  fs.writeFileSync(path.join(rel, "SHASUMS256.txt"),
    `${"a".repeat(64)}  node-v24.9.9-linux-arm64.tar.gz\n${sum}  node-v24.9.9-linux-x64.tar.gz\n`);
  return `file:///${fwd(dist).replace(/^\//, "")}`;
}

const bin = path.join(tmp, "home", ".local", "bin");
// The stand-ins go first on PATH from inside bash: Git's bash.exe puts its
// own /usr/bin in front of whatever PATH it is given.
const front = (dirs) => dirs.map(posix).join(":");
function run(args, { nodeDir, dist, withOldNode = true }) {
  const r = spawnSync(bash, ["-c", 'PATH="$OMNI_TEST_PATH:$PATH" exec bash "$0" "$@"', fwd(path.join(root, "install", "install.sh")), ...args], {
    encoding: "utf8", timeout: 120_000,
    env: {
      ...process.env, OMNI_TEST_PATH: front([fake, installed, ...(withOldNode ? [oldNode] : [])]), HOME: fwd(path.join(tmp, "home")),
      OMNI_PKG_MANAGER: "apt", OMNI_NODE_DIR: posix(nodeDir), OMNI_NODE_DIST_URL: dist,
      OMNI_BIN_DIR: posix(bin), OMNI_INSTALL_DIR: posix(path.join(tmp, "home", ".omni")),
    },
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

// Which of the optional tools this machine already has on that PATH.
function present(cmd) {
  return spawnSync(bash, ["-c", `PATH="$OMNI_TEST_PATH:$PATH"; command -v ${cmd}`], { env: { ...process.env, OMNI_TEST_PATH: front([fake, installed]) } }).status === 0;
}
const pkgs = { rg: "ripgrep", fd: "fd-find", jq: "jq", ffmpeg: "ffmpeg" };
const toInstall = Object.keys(pkgs).filter((c) => !present(c) && !(c === "fd" && present("fdfind")));

const nodeDir = path.join(tmp, "private-node");
const goodDist = makeDist("dist-good");

await ok("missing tools come from apt through sudo; an old Node is replaced by a checksum-checked one", () => {
  const r = run(["--deps-only"], { nodeDir, dist: goodDist });
  assert.equal(r.code, 0, r.out);
  const calls = fs.readFileSync(log, "utf8");
  if (toInstall.length) {
    assert.match(r.out, /Installing with apt: .*\(sudo may ask for your password\)/);
    assert.equal(calls.match(/^apt-get update/gm)?.length, 1, `apt-get update once:\n${calls}`);
    for (const c of toInstall) {
      assert.match(calls, new RegExp(`^sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${pkgs[c]}$`, "m"), calls);
    }
  } else {
    assert.doesNotMatch(calls, /apt-get install/);
  }
  assert.doesNotMatch(calls, /install .*\b(git|curl|tar)\b/, "present tools are left alone");
  if (toInstall.includes("fd")) {
    assert.match(r.out, /Linked .*fd -> fdfind/);
    assert.ok(fs.existsSync(path.join(bin, "fd")));
  }
  assert.match(r.out, /Node v18\.0\.0 is too old for Omni \(needs 20\+\) - fetching Node 24 LTS/);
  assert.match(r.out, /Downloading node-v24\.9\.9-linux-x64 from /);
  assert.match(r.out, /installed in .*private-node \(just for Omni/);
  assert.ok(fs.existsSync(path.join(nodeDir, "bin", "node")));
  assert.match(r.out, /Dependencies ready: Node v\d+/);
  assert.doesNotMatch(r.out, /Dependencies ready: Node v18/);
});

await ok("run again with everything in place: nothing is installed", () => {
  const before = fs.readFileSync(log, "utf8");
  const r = run(["--deps-only"], { nodeDir, dist: goodDist });
  assert.equal(r.code, 0, r.out);
  assert.equal(fs.readFileSync(log, "utf8"), before, "no package-manager calls");
  assert.doesNotMatch(r.out, /Installing with|fetching Node/);
});

await ok("a full install with that private Node writes a launcher that runs it", () => {
  const git = (a) => spawnSync("git", a, { cwd: root, encoding: "utf8" }).stdout.trim();
  if (spawnSync("git", ["--version"]).status !== 0) return;
  const r = spawnSync(bash, ["-c", 'PATH="$OMNI_TEST_PATH:$PATH" exec bash "$0" "$@"', fwd(path.join(root, "install", "install.sh")), "--no-deps"], {
    encoding: "utf8", timeout: 300_000,
    env: {
      ...process.env, OMNI_TEST_PATH: front([fake, installed, oldNode]), HOME: fwd(path.join(tmp, "home")),
      OMNI_NODE_DIR: posix(nodeDir), OMNI_BIN_DIR: posix(bin), OMNI_INSTALL_DIR: posix(path.join(tmp, "home", ".omni")),
      OMNI_REPO_URL: fwd(root), OMNI_BRANCH: git(["rev-parse", "--abbrev-ref", "HEAD"]),
    },
  });
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 0, out);
  const launcher = fs.readFileSync(path.join(bin, "omni"), "utf8");
  assert.match(launcher, /Omni launcher/);
  assert.match(launcher, /^PATH=".*private-node\/bin:\$PATH"; export PATH$/m);
  assert.match(launcher, /^exec ".*private-node\/bin\/node" ".*\.omni\/bin\/omni\.mjs" "\$@"$/m);
  const v = spawnSync(bash, [fwd(path.join(bin, "omni")), "--version"], { encoding: "utf8", timeout: 60_000, env: { ...process.env, OMNI_HOME: fwd(path.join(tmp, "omni-home")) } });
  assert.equal(v.status, 0, v.stderr);
  assert.match(v.stdout, /^omni \d+\.\d+\.\d+/);
});

await ok("a Node download that doesn't match its checksum is refused", () => {
  const dir = path.join(tmp, "private-node-bad");
  const r = run(["--deps-only", "--no-tools"], { nodeDir: dir, dist: makeDist("dist-bad", { goodSum: false }) });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /does not match its published checksum - not installing it/);
  assert.match(r.out, /found Node v18\.0\.0, need 20\+/);
  assert.ok(!fs.existsSync(path.join(dir, "bin", "node")));
});

await ok("--no-deps installs nothing", () => {
  const before = fs.readFileSync(log, "utf8");
  fs.rmSync(installed, { recursive: true, force: true });
  fs.mkdirSync(installed);
  const dir = path.join(tmp, "private-node-none");
  let r = run(["--no-deps", "--deps-only"], { nodeDir: dir, dist: goodDist, withOldNode: false });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Installing with|fetching Node/);
  r = run(["--no-deps", "--deps-only"], { nodeDir: dir, dist: goodDist });
  assert.match(r.out, /found Node v18\.0\.0, need 20\+/, "an old Node is reported, not replaced");
  assert.equal(fs.readFileSync(log, "utf8"), before);
  assert.ok(!fs.existsSync(path.join(dir, "bin", "node")));
});

try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
