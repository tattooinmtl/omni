// install/install.sh, the Linux and macOS installer, run for real with bash
// (Git's bash on Windows) against a local git repo standing in for GitHub.
//
// Fresh install, a run with nothing to do, an update by fast-forward, and
// the two cases it must refuse: uncommitted edits to a file the update
// changes, and local commits that aren't on the remote. Everything is in a
// temporary folder; the real ~/.omni and ~/.local/bin are never touched.
//
// Run: node tests/unix-installer.test.mjs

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

// bash: Git's own on Windows (System32's bash.exe would be WSL's).
function findBash() {
  if (process.platform !== "win32") return "bash";
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout?.trim();
  if (!exec) return null;
  const bash = path.join(exec, "..", "..", "..", "bin", "bash.exe");
  return fs.existsSync(bash) ? bash : null;
}
const bash = findBash();
const hasGit = spawnSync("git", ["--version"]).status === 0;
if (!bash || !hasGit) {
  console.log("  SKIP install.sh needs bash and git");
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-sh-install-"));
const fwd = (p) => p.replace(/\\/g, "/");
const remote = path.join(tmp, "remote.git");
const dir = path.join(tmp, "home", ".omni");
const bin = path.join(tmp, "home", ".local", "bin");
const git = (args, cwd) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

// The stand-in for GitHub: this checkout's HEAD as "main".
const head = git(["rev-parse", "HEAD"], root);
git(["clone", "--quiet", "--bare", root, remote], tmp);
git(["--git-dir", remote, "update-ref", "refs/heads/main", head], tmp);
git(["--git-dir", remote, "symbolic-ref", "HEAD", "refs/heads/main"], tmp);

function install(...args) {
  const r = spawnSync(bash, [fwd(path.join(root, "install", "install.sh")), ...args], {
    encoding: "utf8", timeout: 300_000,
    env: { ...process.env, OMNI_NO_DEPS: "1", HOME: fwd(path.join(tmp, "home")), OMNI_REPO_URL: fwd(remote), OMNI_INSTALL_DIR: fwd(dir), OMNI_BIN_DIR: fwd(bin), OMNI_BRANCH: "main" },
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

// A new commit on the "remote" that changes README.md.
function pushUpdate(text) {
  const work = path.join(tmp, `work-${Date.now()}`);
  git(["clone", "--quiet", remote, work], tmp);
  fs.appendFileSync(path.join(work, "README.md"), `\n${text}\n`);
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-am", text], work);
  git(["push", "--quiet", "origin", "main"], work);
  return git(["rev-parse", "HEAD"], work);
}

await ok("a fresh install clones, runs setup, writes the launcher and records the version", () => {
  const r = install();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /mode: clone/);
  assert.match(r.out, /Install complete - Omni v\d+\.\d+\.\d+ is ready/);
  assert.ok(fs.existsSync(path.join(dir, "bin", "omni.mjs")));
  const launcher = fs.readFileSync(path.join(bin, "omni"), "utf8");
  assert.match(launcher, /Omni launcher/);
  assert.match(launcher, /exec node ".*\.omni\/bin\/omni\.mjs" "\$@"/);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  assert.equal(fs.readFileSync(path.join(dir, ".setup-version"), "utf8"), pkg.version);
  assert.match(r.out, /is not on your PATH/);
});

await ok("the launcher runs Omni", () => {
  const r = spawnSync(bash, [fwd(path.join(bin, "omni")), "--version"], { encoding: "utf8", timeout: 60_000, env: { ...process.env, OMNI_HOME: fwd(path.join(tmp, "omni-home")) } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^omni \d+\.\d+\.\d+/);
  assert.match(r.stdout, /install: .*\.omni/, "it runs the installed copy");
});

await ok("run again with nothing new: already up to date", () => {
  const r = install();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /mode: git/);
  assert.match(r.out, /Already up to date with origin\/main/);
});

await ok("--no-update only reports; a plain run fast-forwards", () => {
  const sha = pushUpdate("update one");
  let r = install("--no-update");
  assert.match(r.out, /Update available/);
  assert.notEqual(git(["rev-parse", "HEAD"], dir), sha);
  r = install();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Updating working tree to latest origin\/main/);
  assert.equal(git(["rev-parse", "HEAD"], dir), sha);
});

await ok("an uncommitted edit to a file the update changes stops it; one elsewhere is kept", () => {
  fs.appendFileSync(path.join(dir, "README.md"), "\nmy local note\n");
  const sha = pushUpdate("update two");
  let r = install();
  assert.match(r.out, /uncommitted change\(s\) to file\(s\) this update also changes - NOT updating/);
  assert.match(r.out, /README\.md/);
  assert.notEqual(git(["rev-parse", "HEAD"], dir), sha);
  assert.match(fs.readFileSync(path.join(dir, "README.md"), "utf8"), /my local note/, "the edit is still there");
  git(["checkout", "--", "README.md"], dir);
  fs.appendFileSync(path.join(dir, "omni.config.json"), " ");
  r = install();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Keeping your uncommitted change\(s\)/);
  assert.equal(git(["rev-parse", "HEAD"], dir), sha);
  git(["checkout", "--", "omni.config.json"], dir);
});

await ok("local commits that aren't on the remote stop the update", () => {
  fs.writeFileSync(path.join(dir, "mine.txt"), "x");
  git(["add", "mine.txt"], dir);
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "my own work"], dir);
  const mine = git(["rev-parse", "HEAD"], dir);
  pushUpdate("update three");
  const r = install();
  assert.match(r.out, /commit\(s\) not on origin\/main/);
  assert.match(r.out, /my own work/);
  assert.match(r.out, /NOT updating/);
  assert.equal(git(["rev-parse", "HEAD"], dir), mine, "the commit is where it was");
  assert.match(r.out, /is installed, but v.* is what main has|Install complete/);
});

await ok("without git, an install is refreshed from the branch archive, keeping agent/, .env and vendor/", () => {
  const zipDir = path.join(tmp, "home", "zip-omni");
  // An older archive install: no .git, an old version, the user's own files.
  const archive = path.join(tmp, "omni.tgz");
  git(["archive", "--format=tar.gz", "--prefix=omni-main/", "-o", archive, "main"], remote);
  fs.mkdirSync(path.join(zipDir, "agent"), { recursive: true });
  fs.mkdirSync(path.join(zipDir, "vendor"), { recursive: true });
  fs.writeFileSync(path.join(zipDir, "package.json"), JSON.stringify({ name: "omni", version: "0.0.1" }));
  fs.writeFileSync(path.join(zipDir, "agent", "settings.json"), "{\"mine\":true}");
  fs.writeFileSync(path.join(zipDir, ".env"), "OMNI_NVIDIA_KEY=keep-me");
  fs.writeFileSync(path.join(zipDir, "vendor", "tool.txt"), "keep");
  const r = spawnSync(bash, [fwd(path.join(root, "install", "install.sh")), "--dir", fwd(zipDir)], {
    encoding: "utf8", timeout: 300_000,
    env: { ...process.env, OMNI_NO_DEPS: "1", HOME: fwd(path.join(tmp, "home")), OMNI_REPO_URL: fwd(remote), OMNI_BIN_DIR: fwd(path.join(tmp, "bin2")), OMNI_ARCHIVE_URL: `file:///${fwd(archive).replace(/^\//, "")}` },
  });
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 0, out);
  assert.match(out, /mode: archive/);
  assert.match(out, /Synced v\d+\.\d+\.\d+ into/);
  assert.notEqual(JSON.parse(fs.readFileSync(path.join(zipDir, "package.json"), "utf8")).version, "0.0.1");
  assert.ok(fs.existsSync(path.join(zipDir, "bin", "omni.mjs")));
  assert.equal(fs.readFileSync(path.join(zipDir, "agent", "settings.json"), "utf8"), "{\"mine\":true}");
  assert.equal(fs.readFileSync(path.join(zipDir, ".env"), "utf8"), "OMNI_NVIDIA_KEY=keep-me");
  assert.equal(fs.readFileSync(path.join(zipDir, "vendor", "tool.txt"), "utf8"), "keep");
});

await ok("bad input and someone else's folder are refused", () => {
  assert.match(install("--frobnicate").out, /unknown option --frobnicate/);
  const other = path.join(tmp, "taken");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "x.txt"), "x");
  const r = spawnSync(bash, [fwd(path.join(root, "install", "install.sh")), "--dir", fwd(other)], {
    encoding: "utf8", timeout: 60_000, env: { ...process.env, OMNI_NO_DEPS: "1", HOME: fwd(path.join(tmp, "home")), OMNI_REPO_URL: fwd(remote), OMNI_BIN_DIR: fwd(bin) },
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /already exists and isn't an Omni install/);
});

try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
