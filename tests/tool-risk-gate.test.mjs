// Tools that do what a high-risk shell command does go through the same gate.
//
// The bug this pins (audit, 2026-12-18): checkCommandRisk only looked at
// run_shell, run_test and start_process. So `rm -r src` asked, while
// delete_path({path:"src"}) deleted the folder with no prompt in any mode,
// and delete_path({path:"."}) wiped the whole workspace.
//
// Run: node tests/tool-risk-gate.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "omni-tool-risk-"));
process.env.OMNI_HOME = tmpHome;

const { checkCommandRisk, gateToolCall } = await import(pathToFileURL(path.join(root, "src", "core", "agent.mjs")).href);
const toolsMod = await import(pathToFileURL(path.join(root, "src", "tools", "index.mjs")).href);
const { toolCallCommand } = toolsMod;
const { setPermissionMode } = await import(pathToFileURL(path.join(root, "src", "core", "permission-mode.mjs")).href);
const fileTools = (await import(pathToFileURL(path.join(root, "extensions", "file-tools.js")).href)).default;

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); pass++; }
  catch (e) { console.log(`  ✗ ${name}\n    ${e.message}`); fail++; }
  finally { setPermissionMode("default"); }
}

// A throwaway workspace: a folder, a file in it, a file at the top.
const ws = fs.mkdtempSync(path.join(os.tmpdir(), "omni-tool-risk-ws-"));
fs.mkdirSync(path.join(ws, "src"));
fs.writeFileSync(path.join(ws, "src", "a.js"), "a");
fs.writeFileSync(path.join(ws, "notes.txt"), "n");
const startCwd = process.cwd();
process.chdir(ws);

const never = async () => { throw new Error("asked, but should not have"); };
const recorder = () => { const asked = []; const fn = async (n, s, i) => { asked.push({ n, s, i }); return "n"; }; fn.asked = asked; return fn; };

// ---- A1: delete_path ------------------------------------------------------

await test("delete_path of the workspace itself is refused and deletes nothing", () => {
  for (const p of [".", "./", "src/..", ws]) {
    assert.throws(() => fileTools.impl.delete_path({ path: p }), /refusing to delete the workspace folder itself/, p);
  }
  assert.ok(fs.existsSync(path.join(ws, "src", "a.js")), "src/a.js must survive");
  assert.ok(fs.existsSync(path.join(ws, "notes.txt")), "notes.txt must survive");
});

await test("toolCallCommand: a folder is rm -r, a file or a missing path is rm, the workspace is nothing", () => {
  assert.equal(toolCallCommand("delete_path", { path: "src" }), "rm -r x");
  assert.equal(toolCallCommand("delete_path", { path: "notes.txt" }), "rm x");
  assert.equal(toolCallCommand("delete_path", { path: "missing.txt" }), "rm x");
  assert.equal(toolCallCommand("delete_path", { path: "." }), null);
  assert.equal(toolCallCommand("delete_path", {}), null);
  assert.equal(toolCallCommand("read_file", { path: "src" }), null);
});

await test("a name that looks like another command is not judged by its text", () => {
  fs.writeFileSync(path.join(ws, "shutdown.txt"), "s");
  assert.equal(toolCallCommand("delete_path", { path: "shutdown.txt" }), "rm x");
});

await test("default mode: deleting a folder asks (like rm -r), with the folder in the question", async () => {
  const ask = recorder();
  const r = await checkCommandRisk("delete_path", { path: "src" }, ask);
  assert.equal(r.allowed, false);
  assert.equal(ask.asked.length, 1);
  assert.match(ask.asked[0].s, /HIGH RISK — src: recursively deletes/);
  assert.equal(ask.asked[0].i.autoOk, false, "/yolo at this question must not answer it");
  assert.deepEqual(await checkCommandRisk("delete_path", { path: "src" }, async () => "y"), { allowed: true, approvedUnsafe: true });
});

await test("default mode: deleting one file doesn't ask (like rm file)", async () => {
  assert.equal(await checkCommandRisk("delete_path", { path: "notes.txt" }, never), null);
});

await test("auto mode: deleting even one file asks (like rm file)", async () => {
  setPermissionMode("auto");
  const ask = recorder();
  const r = await checkCommandRisk("delete_path", { path: "notes.txt" }, ask);
  assert.equal(r.allowed, false);
  assert.match(ask.asked[0].s, /DELETE — notes\.txt: deletes or removes something/);
});

await test("no one to ask: a folder delete is refused, in default and auto mode", async () => {
  assert.match((await checkCommandRisk("delete_path", { path: "src" }, null)).message, /non-interactive/);
  setPermissionMode("auto");
  assert.match((await checkCommandRisk("delete_path", { path: "src" }, null)).message, /this call recursively deletes/);
});

await test("gateToolCall: the delete gate runs for delete_path, and allow_unsafe is never added to it", async () => {
  const g = await gateToolCall("delete_path", { path: "src" }, { permissions: null, confirmTool: async () => "y" });
  assert.equal(g.permission.allowed, true);
  assert.equal("allow_unsafe" in g.args, false);
  const no = await gateToolCall("delete_path", { path: "src" }, { permissions: null, confirmTool: async () => "n" });
  assert.equal(no.permission.allowed, false);
  assert.ok(fs.existsSync(path.join(ws, "src", "a.js")), "the gate itself never deletes");
});

// ---- A2: the git_* tools (extensions/git-ops.js) ---------------------------
// Each call must be judged exactly like the git command it runs.

const HIGH = [
  ["git_push", { force: true }, "git push --force-with-lease"],
  ["git_checkout", { path: "src/a.js" }, "git checkout -- src/a.js"],
];
const DELETES = [
  ["git_stash", { action: "drop" }, "git stash drop"],
  ["git_stash", { action: "clear" }, "git stash clear"],
  ["git_branch", { action: "delete", name: "old" }, "git branch -d old"],
  ["git_branch", { action: "delete", name: "old", force: true }, "git branch -D old"],
  ["git_tag", { action: "delete", name: "v1" }, "git tag -d v1"],
  ["git_tag", { action: "create", name: "v1", force: true }, "git tag -f v1"],
  ["git_remote", { action: "remove", name: "upstream" }, "git remote remove upstream"],
];
const SAFE_GIT = [
  ["git_push", {}], ["git_push", { set_upstream: true, tags: true }],
  ["git_checkout", { target: "main" }], ["git_checkout", { target: "feature", create: true }],
  ["git_stash", { action: "push" }], ["git_stash", { action: "pop" }], ["git_stash", { action: "list" }],
  ["git_branch", { action: "create", name: "x" }], ["git_branch", { action: "list" }], ["git_branch", { action: "rename", name: "a", new_name: "b" }],
  ["git_tag", { action: "create", name: "v2" }], ["git_tag", { action: "list" }],
  ["git_remote", { action: "add", name: "up", url: "https://example.com/r.git" }], ["git_log", {}], ["git_pull", {}],
];

await test("the shell forms of these git calls are classified the same way (so the tools can lean on them)", () => {
  const { commandRisk } = toolsMod;
  for (const [, , cmd] of HIGH) assert.equal(commandRisk(cmd).level, "blocked", cmd);
  for (const [, , cmd] of DELETES) assert.equal(commandRisk(cmd).destructive, true, cmd);
  for (const cmd of ["git tag v2", "git tag -a v2 -m note", "git remote add up x", "git remote -v", "git stash list"]) {
    assert.ok(!commandRisk(cmd).destructive, cmd);
    assert.notEqual(commandRisk(cmd).level, "blocked", cmd);
  }
});

await test("default mode: force-push and discarding a file's changes through the git tools ask", async () => {
  for (const [name, args] of HIGH) {
    const ask = recorder();
    const r = await checkCommandRisk(name, args, ask);
    assert.equal(r?.allowed, false, `${name} ${JSON.stringify(args)} ran without asking`);
    assert.equal(ask.asked.length, 1);
    assert.match(ask.asked[0].s, /^⚠ HIGH RISK — /);
    assert.equal(ask.asked[0].i.autoOk, false);
  }
});

await test("auto mode: force-push, discards and every git delete ask", async () => {
  setPermissionMode("auto");
  for (const [name, args] of [...HIGH, ...DELETES]) {
    const ask = recorder();
    const r = await checkCommandRisk(name, args, ask);
    assert.equal(r?.allowed, false, `${name} ${JSON.stringify(args)} ran without asking`);
    assert.equal(ask.asked.length, 1);
  }
});

await test("default mode: git deletes behave like the shell's (no prompt, same as git branch -d)", async () => {
  for (const [name, args] of DELETES) assert.equal(await checkCommandRisk(name, args, never), null, `${name} ${JSON.stringify(args)}`);
});

await test("safe git calls never ask, in default or auto mode", async () => {
  for (const mode of ["default", "auto"]) {
    setPermissionMode(mode);
    for (const [name, args] of SAFE_GIT) assert.equal(await checkCommandRisk(name, args, never), null, `${mode}: ${name} ${JSON.stringify(args)}`);
  }
});

await test("no one to ask: force-push through git_push is refused", async () => {
  const g = await gateToolCall("git_push", { force: true }, { permissions: null, confirmTool: null });
  assert.equal(g.permission.allowed, false);
  assert.match(g.permission.message, /non-interactive/);
});

await test("run_shell is judged as before", async () => {
  assert.equal(await checkCommandRisk("run_shell", { command: "npm test" }, never), null);
  const g = await gateToolCall("run_shell", { command: "rm -rf build" }, { permissions: null, confirmTool: async () => "y" });
  assert.equal(g.args.allow_unsafe, true);
});

process.chdir(startCwd);
fs.rmSync(ws, { recursive: true, force: true });
fs.rmSync(tmpHome, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
