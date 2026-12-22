// /commands and /skills while Omi works, and what /yolo still asks about.
//
// The bugs this pins (2026-12-01): a /command or /skill typed while a turn ran
// waited behind it (or, typed at an "allow run_shell? [y/N/a]" question, was
// taken as the answer: "/yolo" there meant no). There was no /yolo command at
// all, only /mode auto, which couldn't run mid-turn and still asked about
// registry edits, scheduled tasks, writes into Omni's folder and create_tool.
// Now mode switches and read-only commands run mid-turn, skills go into the
// running turn, and auto mode (/yolo) asks only before deleting or removing
// something.
// Since 3.6.84 auto mode also asks before every high-risk command again
// (registry, services, scheduled tasks, execution policy, Defender, firewall,
// boot config, shutdown, force-push, writes into Omni's folder). "ask" tools
// still run without asking. Since 3.6.86 create_tool asks too, and git switch
// -f/--discard-changes/-C and git checkout -B count as high risk.
//
// Run: node tests/busy-slash-yolo.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.OMNI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "omni-busy-yolo-"));

const { planSendNow, isSlashInput, instantWhileBusy, INSTANT_WHILE_BUSY } = await import("../src/cli/repl.mjs");
const { dispatchCommand } = await import("../src/cli/commands.mjs");
const { checkCommandRisk, gateToolCall } = await import("../src/core/agent.mjs");
const { isDeleteCommand, commandRisk } = await import("../src/tools/index.mjs");
const { getPermissionMode, setPermissionMode } = await import("../src/core/permission-mode.mjs");

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); pass++; }
  catch (e) { console.log(`  ✗ ${name}\n    ${e.message}`); fail++; }
  finally { setPermissionMode("default"); }
}

const skill = (command) => ({ name: command.slice(1), command, description: `${command} skill`, body: `BODY ${command}` });
const skills = [skill("/python"), skill("/game-designer")];
const ctx = { skills, slashSkills: skills, skillByCommand: new Map(skills.map((s) => [s.command, s])), templates: new Map() };

console.log("\n[busy-slash-yolo] /commands while Omi works");

await test("/yolo, /mode and a bare /plan run right away mid-turn", () => {
  assert.deepEqual(planSendNow(ctx, "/yolo"), { kind: "instant", cmdName: "yolo" });
  assert.deepEqual(planSendNow(ctx, "/mode auto"), { kind: "instant", cmdName: "mode" });
  assert.deepEqual(planSendNow(ctx, "/plan"), { kind: "instant", cmdName: "plan" });
  assert.ok(INSTANT_WHILE_BUSY.has("yolo") && INSTANT_WHILE_BUSY.has("mode"));
  assert.ok(instantWhileBusy("plan", "") && !instantWhileBusy("plan", "redo the hud"));
});

await test("/plan with a prompt, /model, /clear still wait, and say why", () => {
  const plan = planSendNow(ctx, "/plan redo the hud");
  assert.equal(plan.kind, "wait");
  assert.match(plan.why, /\/plan can't run mid-turn/);
  assert.equal(planSendNow(ctx, "/model x").kind, "wait");
  assert.match(planSendNow(ctx, "/nosuch").why, /isn't a command or skill/);
});

await test("a skill typed mid-turn goes into the running turn", () => {
  assert.deepEqual(planSendNow(ctx, "/python fix the parser"), { kind: "message", text: "fix the parser", skills: ["/python"] });
});

await test("instant commands with a skill after them: commands run, the skill is sent", () => {
  const plan = planSendNow(ctx, "/yolo /python fix the parser");
  assert.equal(plan.kind, "message");
  assert.deepEqual(plan.skills, ["/python"]);
  assert.equal(plan.text, "fix the parser");
  assert.deepEqual(plan.commands.map((c) => c.name), ["yolo"]);
  assert.equal(planSendNow(ctx, "/clear /python go").kind, "wait", "a state-changing command still holds the line back");
});

await test("what counts as a /command at a question (and what is just an answer)", () => {
  for (const t of ["/yolo", "/mode auto", "/python do it", "use /python here", "/btw keep it short", "/status"]) assert.ok(isSlashInput(ctx, t), t);
  for (const t of ["y", "n", "a", "", "/home/me/project", "C:/x", "yes please"]) assert.ok(!isSlashInput(ctx, t), t);
});

await test("/yolo toggles auto mode, /yolo off turns it off, no y/N", async () => {
  let asked = false;
  const c = { announceMode() {}, askLine: async () => { asked = true; return "n"; } };
  await dispatchCommand(c, "yolo", "", ["/yolo"]);
  assert.equal(getPermissionMode(), "auto");
  await dispatchCommand(c, "yolo", "", ["/yolo"]);
  assert.equal(getPermissionMode(), "default");
  await dispatchCommand(c, "yolo", "on", ["/yolo", "on"]);
  assert.equal(getPermissionMode(), "auto");
  await dispatchCommand(c, "yolo", "off", ["/yolo", "off"]);
  assert.equal(getPermissionMode(), "default");
  assert.equal(asked, false);
});

console.log("\n[busy-slash-yolo] what /yolo still asks about");

await test("deletes and removals are recognised", () => {
  for (const cmd of [
    "rm file.txt", "rm -rf build", "del notes.txt", "Remove-Item .\\x -Recurse", "rmdir /s /q out", "cd x && rm a",
    "sudo rm /tmp/x", "find . -name '*.log' -delete", "ls | xargs rm", "git rm old.js", "git clean -fdx", "git reset --hard",
    "git branch -D feature", "reg delete HKCU\\Software\\X /f", "npm uninstall left-pad", "pkg uninstall vim",
    "pip uninstall requests", "docker rm web", "node -e \"fs.rmSync('x',{recursive:true})\"", "DROP TABLE users",
  ]) assert.ok(isDeleteCommand(cmd), cmd);
  for (const cmd of [
    "npm test", "git commit -m 'del old file'", "echo remove me", "git status", "npm install", "reg add HKCU\\X",
    "schtasks /create /tn x /tr y", "ls -la", "cat readme.md", "node build.mjs --rm-cache-later", "format-code src",
  ]) assert.ok(!isDeleteCommand(cmd), cmd);
});

await test("commandRisk marks deletes; a single-file rm still isn't blocked in default mode", () => {
  assert.equal(commandRisk("rm -rf x").destructive, true);
  assert.equal(commandRisk("rm -rf x").level, "blocked");
  assert.equal(commandRisk("rm x").destructive, true);
  assert.notEqual(commandRisk("rm x").level, "blocked");
  assert.equal(commandRisk("reg add HKCU\\X").destructive, false);
});

await test("git commands that throw away work or overwrite the remote are high risk", () => {
  for (const cmd of [
    "git checkout -- .", "git checkout -- src/a.js", "git checkout .", "git checkout HEAD -- a.txt", "git checkout -f main",
    "git restore .", "git restore src/a.js", "git restore --staged --worktree a.js", "git restore -s HEAD~1 a.js",
    "git push --force", "git push -f origin main", "git push --force-with-lease", "git push origin +main", "git push -uf origin x",
    "cd repo && git checkout -- .",
    "git switch -f main", "git switch --force main", "git switch --discard-changes main", "git switch -C main",
    "git switch --force-create main origin/main", "git checkout -B main", "git checkout -B main origin/main", "git switch -qC x",
  ]) assert.equal(commandRisk(cmd).level, "blocked", cmd);
  for (const cmd of [
    "git checkout -b feature", "git checkout main", "git restore --staged a.js", "git push", "git push -u origin main",
    "git push --follow-tags", "git status",
    "git switch main", "git switch -c feature", "git switch -c feature-C", "git checkout -b feature-B", "git -C repo switch main",
  ])assert.notEqual(commandRisk(cmd).level, "blocked", cmd);
});

// Each of these ran without a question: only the first command of a line was
// looked at, a nested shell hid its own, and git's options before the verb
// hid the verb.
await test("deletes are seen on later lines, in blocks and in nested shells", () => {
  for (const cmd of [
    "cd build\nrm a.txt", "cd build\r\ndel a.txt", "Get-ChildItem *.log | % { Remove-Item $_ }", "if (Test-Path x) { ri x }",
    "if (Test-Path x) {rm x}", "for f in *.log; do rm $f; done", "if [ -f x ]; then rm x; fi",
    "cmd /c \"del a.txt\"", "cmd /s /c \"del a.txt\"", "bash -c \"rm a.txt\"", "sh -lc 'rm a.txt'", "pwsh -NoProfile -Command \"ri a.txt\"",
    "powershell -ExecutionPolicy Bypass -Command \"Remove-Item a.txt\"", "git -C repo branch -D x", "git -C \"my repo\" clean -fd",
  ]) assert.ok(isDeleteCommand(cmd), cmd);
  for (const cmd of [
    "cd build\nnpm test", "git commit -m \"del x; keep y\"".replace(";", ","), "bash -c \"npm test\"", "cmd /c \"npm run build\"",
    "Get-ChildItem | % { $_.Name }", "git -C repo status", "bash build.sh rm-cache",
  ]) assert.ok(!isDeleteCommand(cmd), cmd);
});

await test("git's own options before the verb don't hide a high-risk one", () => {
  for (const cmd of [
    "git -C repo reset --hard", "git -C \"C:\\my repo\" push --force", "git -c user.name=x push -f", "git --no-pager checkout -- .",
    "git --git-dir=.git --work-tree=. restore .", "git -C repo switch -C main", "git.exe reset --hard",
  ]) assert.equal(commandRisk(cmd).level, "blocked", cmd);
  for (const cmd of ["git -C repo push", "git -c core.pager=cat log", "git -C repo switch -c feature", "git --no-pager diff"])
    assert.equal(commandRisk(cmd).level, "normal", cmd);
});

const never = async () => { throw new Error("asked, but should not have"); };

await test("auto mode: a high-risk command that deletes nothing still asks, and /yolo at that question doesn't answer it", async () => {
  setPermissionMode("auto");
  for (const cmd of [
    "reg add HKCU\\Software\\X /v a /d b", "schtasks /create /tn x /tr y", "sc create svc binPath= x", "Set-ExecutionPolicy Bypass",
    "Set-MpPreference -DisableRealtimeMonitoring $true", "netsh advfirewall set allprofiles state off", "bcdedit /set x", "shutdown /r /t 0",
    "git push --force",
  ]) {
    let info = null;
    const r = await checkCommandRisk("run_shell", { command: cmd }, async (_n, _s, i) => { info = i; return "n"; });
    assert.equal(r.allowed, false, cmd);
    assert.equal(info?.autoOk, false, `${cmd}: switching to /yolo must not approve a high-risk command`);
  }
  assert.deepEqual(await checkCommandRisk("run_shell", { command: "reg add HKCU\\X" }, async () => "y"), { allowed: true, approvedUnsafe: true });
  assert.equal((await checkCommandRisk("run_shell", { command: "reg add HKCU\\X" }, null)).allowed, false, "headless auto still refuses");
  assert.equal(await checkCommandRisk("run_shell", { command: "npm test" }, never), null);
});

await test("auto mode: any delete still asks, even one file, and /yolo at that question doesn't answer it", async () => {
  setPermissionMode("auto");
  for (const cmd of ["rm -rf build", "rm notes.txt", "git reset --hard"]) {
    let info = null;
    const r = await checkCommandRisk("run_shell", { command: cmd }, async (_n, _s, i) => { info = i; return "n"; });
    assert.equal(r.allowed, false, cmd);
    assert.equal(info?.autoOk, false, `${cmd}: switching to /yolo must not approve a delete`);
  }
  const yes = await checkCommandRisk("run_shell", { command: "rm -rf build" }, async () => "y");
  assert.deepEqual(yes, { allowed: true, approvedUnsafe: true });
});

await test("default mode is unchanged: a single-file rm doesn't ask, rm -rf does", async () => {
  assert.equal(await checkCommandRisk("run_shell", { command: "rm notes.txt" }, never), null);
  const r = await checkCommandRisk("run_shell", { command: "rm -rf build" }, async () => "n");
  assert.equal(r.allowed, false);
  assert.equal((await checkCommandRisk("run_shell", { command: "reg add HKCU\\X" }, null)).allowed, false, "headless default still refuses");
});

await test("auto mode: create_tool still asks, and /yolo at that question doesn't answer it", async () => {
  setPermissionMode("auto");
  let info = null;
  const g = await gateToolCall("create_tool", { name: "x" }, { permissions: null, confirmTool: async (_n, _s, i) => { info = i; return "n"; } });
  assert.equal(g.permission.allowed, false);
  assert.deepEqual(info, { gate: "create_tool", autoOk: false });
  assert.equal((await gateToolCall("create_tool", { name: "x" }, { permissions: null, confirmTool: async () => "y" })).permission.allowed, true);
  assert.equal((await gateToolCall("create_tool", { name: "x" }, { permissions: null, confirmTool: null })).permission.allowed, false, "headless auto refuses");
});

await test("auto mode: an \"ask\" tool runs without asking", async () => {
  setPermissionMode("auto");
  const w = await gateToolCall("write_file", { path: "a.txt", content: "x" }, { permissions: { write_file: "ask" }, confirmTool: never });
  assert.equal(w.permission.allowed, true);
});

await test("an \"ask\" question tells the REPL /yolo may answer it", async () => {
  let info = null;
  await gateToolCall("write_file", { path: "a.txt", content: "x" }, { permissions: { write_file: "ask" }, confirmTool: async (_n, _s, i) => { info = i; return "y"; } });
  assert.deepEqual(info, { gate: "ask", autoOk: true });
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
