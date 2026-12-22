// git_commit's two nets, against real throwaway repositories: files that look
// like secrets and files in build folders are not committed unless asked for.
//
// The nets used to look at the names passed in, so a folder hid its .env, and
// at a file list cut to 30,000 characters, so a big first commit carried
// everything past the cut (.env and node_modules included).
//
// Run: node tests/git-commit-safety.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-gitcommit-"));
process.env.OMNI_HOME = path.join(tmp, "home");
const { impl } = await import(pathToFileURL(path.join(root, "src/tools/index.mjs")).href);
const start = process.cwd();

const git = (...a) => {
  const r = spawnSync("git", a, { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const committed = () => git("ls-tree", "--full-tree", "-r", "--name-only", "-z", "HEAD").split("\0").filter(Boolean).sort();
const put = (rel, text = "x") => { fs.mkdirSync(path.dirname(path.resolve(rel)), { recursive: true }); fs.writeFileSync(rel, text); };
let n = 0;
function repo() {
  const dir = path.join(tmp, `r${n++}`);
  fs.mkdirSync(dir);
  process.chdir(dir);
  git("init", "-q");
  git("config", "user.name", "t"); git("config", "user.email", "t@example.com"); git("config", "core.autocrlf", "false");
}

await ok("a folder's .env and node_modules stay out, and the answer says so", () => {
  repo();
  put("app/index.js"); put("app/.env", "KEY=1"); put("app/node_modules/a/b.js"); put("app/é [1].js");
  const out = impl.git_commit({ message: "m", paths: ["app"] });
  assert.deepEqual(committed(), ["app/index.js", "app/é [1].js"].sort());
  assert.match(out, /secret-looking file.*app\/\.env/s);
  assert.match(out, /build folder.*app\/node_modules\/a\/b\.js/s);
  assert.ok(fs.existsSync("app/.env") && fs.existsSync("app/node_modules/a/b.js"), "the files themselves are untouched");
});

await ok("a very long file list is checked to its end", () => {
  repo();
  const pad = "a-rather-long-file-name-to-fill-the-list-".repeat(3);
  for (let i = 0; i < 300; i++) put(`src/${pad}${i}.txt`);
  for (let i = 0; i < 300; i++) put(`node_modules/${pad}${i}.js`);
  put("zzz/.env", "KEY=1");
  impl.git_commit({ message: "m", all: true });
  const files = committed();
  assert.equal(files.length, 300);
  assert.ok(files.every((f) => f.startsWith("src/")), files.filter((f) => !f.startsWith("src/")).slice(0, 3).join());
});

await ok("it works from a subfolder of the repository", () => {
  repo();
  put("web/a.js"); put("web/lib/.env", "KEY=1"); put("web/lib/b.js"); put("other.js");
  process.chdir("web");
  impl.git_commit({ message: "m", paths: ["lib", "a.js"] });
  assert.deepEqual(committed(), ["web/a.js", "web/lib/b.js"]);
});

await ok("a tracked file in a folder named like a build folder is still committed with its parent", () => {
  repo();
  put("lib/dist/a.js", "1"); git("add", "-f", "."); git("commit", "-qm", "0");
  put("lib/dist/a.js", "2");
  impl.git_commit({ message: "m", paths: ["lib"] });
  assert.equal(git("show", "HEAD:lib/dist/a.js"), "2");
});

await ok("git_rebase --continue finishes without an editor", async () => {
  const ops = (await import(pathToFileURL(path.join(root, "extensions/git-ops.js")).href)).default.impl;
  repo();
  put("a.txt", "one\n"); git("add", "."); git("commit", "-qm", "base"); git("branch", "-M", "main");
  git("checkout", "-qb", "side"); put("a.txt", "side\n"); git("commit", "-qam", "side change");
  git("checkout", "-q", "main"); put("a.txt", "main\n"); git("commit", "-qam", "main change");
  git("checkout", "-q", "side");
  assert.throws(() => ops.git_rebase({ onto: "main" }), /CONFLICT/);
  put("a.txt", "both\n"); git("add", "a.txt");
  // Stands for an editor nobody can use (a real one would sit there).
  const saved = process.env.GIT_EDITOR;
  process.env.GIT_EDITOR = "false";
  try { ops.git_rebase({ continue: true }); }
  finally { process.env.GIT_EDITOR = saved ?? "true"; }
  assert.equal(git("log", "-1", "--format=%s").trim(), "side change");
  assert.equal(git("log", "--format=%s").trim().split("\n").length, 3);
});

await ok("deleting a committed .env can be committed", () => {
  repo();
  put("app/.env", "KEY=1"); put("app/a.js"); git("add", "."); git("commit", "-qm", "0");
  fs.unlinkSync("app/.env");
  impl.git_commit({ message: "m", paths: ["app"] });
  assert.deepEqual(committed(), ["app/a.js"]);
});

await ok("allow_unsafe commits a build folder; nothing left to commit is an error", () => {
  repo();
  put("node_modules/a.js");
  assert.throws(() => impl.git_commit({ message: "m", paths: ["node_modules"] }), /nothing to commit/);
  impl.git_commit({ message: "m", paths: ["node_modules"], allow_unsafe: true });
  assert.deepEqual(committed(), ["node_modules/a.js"]);
});

process.chdir(start);
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
