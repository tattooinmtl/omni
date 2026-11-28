// execute_code: a program that calls Omni's tools (extensions/execute-code.js),
// and the gates every one of its calls goes through (gateToolCall in
// src/core/agent.mjs).
//
// Programs run for real (a Node child process) in a temporary folder. No
// destructive command ever runs: the risk-gate check is refused before it
// would.
//
// Run: node tests/execute-code.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-code-"));
process.env.OMNI_HOME = home;
const work = path.join(home, "work");
fs.mkdirSync(work);
fs.writeFileSync(path.join(work, "a.txt"), "alpha\n");
fs.writeFileSync(path.join(work, "b.txt"), "beta\n");
process.chdir(work);
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const { runTool, registerExtensions } = await imp("src/tools/index.mjs");
const { permissionState } = await imp("src/core/agent.mjs");
const { setPermissionMode, planModeAllows } = await imp("src/core/permission-mode.mjs");
const hooks = await imp("src/core/hooks.mjs");
const backend = await imp("src/core/shell-backend.mjs");
await registerExtensions(root, ["extensions/file-tools.js", "extensions/execute-code.js"]);

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}
const run = (code, ctx = {}, extra = {}) => runTool("execute_code", { code, ...extra }, { permissions: null, confirmTool: null, sessionKind: "main", ...ctx });

await ok("a program calls tools in a loop and prints what it found; the call count is reported", async () => {
  const out = await run(`
    const names = ["a.txt", "b.txt"];
    for (const n of names) {
      const text = await omni.call("read_file", { path: n });
      console.log(n, "→", text.trim().split("\\n").pop().trim());
    }
    return { tools: omni.tools.includes("read_file"), canAsk: omni.tools.includes("ask_user") };
  `);
  assert.match(out, /a\.txt → 1\s+alpha/);
  assert.match(out, /b\.txt → 1\s+beta/);
  assert.match(out, /"tools": true/);
  assert.match(out, /"canAsk": false/);
  assert.match(out, /\[2 tool call\(s\): read_file×2; exit code 0\]$/);
});

await ok("a denied tool comes back as the DENIED text, the same as for the model", async () => {
  const out = await run(`console.log(await omni.call("read_file", { path: "a.txt" }))`, { permissions: { read_file: "deny" } });
  assert.match(out, /DENIED: the user's permission settings block the "read_file" tool/);
  assert.match(out, /read_file: refused/);
});

await ok("a tool set to ask asks the user; no is a refusal, yes runs it", async () => {
  const asked = [];
  const confirm = (answer) => async (name, summary) => { asked.push(`${name} ${summary}`); return answer; };
  let out = await run(`console.log(await omni.call("read_file", { path: "a.txt" }))`, { permissions: { read_file: "ask" }, confirmTool: confirm("n") });
  assert.match(out, /DENIED: the user declined the "read_file" tool call/);
  out = await run(`console.log(await omni.call("read_file", { path: "a.txt" }))`, { permissions: { read_file: "ask" }, confirmTool: confirm("y") });
  assert.match(out, /alpha/);
  assert.equal(asked.length, 2);
  assert.match(asked[0], /^read_file /);
});

await ok("plan mode lets a program read but not write", async () => {
  setPermissionMode("plan");
  try {
    const out = await run(`
      console.log((await omni.call("read_file", { path: "a.txt" })).includes("alpha") ? "read ok" : "read failed");
      console.log(await omni.call("write_file", { path: "c.txt", content: "x" }));
    `);
    assert.match(out, /read ok/);
    assert.match(out, /plan mode/i);
    assert.equal(fs.existsSync(path.join(work, "c.txt")), false);
  } finally { setPermissionMode("default"); }
  assert.equal(planModeAllows("execute_code", { code: "1" }), false, "and plan mode refuses execute_code itself");
});

await ok("a high-risk command from a program needs the user's OK like any other (refused with no one to ask)", async () => {
  const out = await run(`console.log(await omni.call("run_shell", { command: "rm -rf /" }))`);
  assert.match(out, /DENIED: this command recursively deletes files/);
});

await ok("a PreToolUse hook can block a program's call", async () => {
  hooks.registerHook({ event: "PreToolUse", matcher: "write_file", name: "no-writes", source: "test", fn: () => ({ decision: "deny", reason: "read-only today" }) });
  try {
    const out = await run(`console.log(await omni.call("write_file", { path: "d.txt", content: "x" }))`);
    assert.match(out, /DENIED by hook "no-writes": read-only today/);
    assert.equal(fs.existsSync(path.join(work, "d.txt")), false);
  } finally { hooks.clearHooks("test"); }
});

await ok("tools that talk to the user, start agents or change Omni can't be called; unknown ones neither", async () => {
  const out = await run(`
    for (const t of ["ask_user", "spawn_agent", "execute_code", "settings_set_apikey", "computer_click", "no_such_tool"]) {
      try { await omni.call(t, {}); console.log(t, "ran?!"); } catch (e) { console.log(t, "→", e.message); }
    }
  `);
  for (const t of ["ask_user", "spawn_agent", "execute_code", "settings_set_apikey", "computer_click"]) assert.match(out, new RegExp(`${t} → ${t} can't be called from a program`));
  assert.match(out, /no_such_tool → no_such_tool can't be called from a program \(no such tool\)/);
  assert.doesNotMatch(out, /ran\?!/);
});

await ok("an error in the program is shown, a long program is stopped at its timeout", async () => {
  let out = await run(`throw new Error("boom")`);
  assert.match(out, /Error: boom/);
  assert.match(out, /exit code 1\]$/);
  out = await run(`await new Promise((r) => setTimeout(r, 10_000));`, {}, { timeout_ms: 1000 });
  assert.match(out, /\[stopped after 1s/);
  assert.match(await run(""), /code is required/);
});

await ok("it follows run_shell's permission unless it has its own, and won't run around a Docker/SSH backend", async () => {
  assert.equal(permissionState("execute_code", { run_shell: "ask" }), "ask");
  assert.equal(permissionState("execute_code", { run_shell: "ask", execute_code: "allow" }), "allow");
  backend._setShellSettings({ backend: "docker" });
  try {
    assert.match(await run(`console.log(1)`), /would run on this PC instead/);
  } finally { backend._setShellSettings(null); }
});

process.chdir(root);
try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
