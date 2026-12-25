// Copying a whole repository onto the user's disk always asks, and waits.
//
// The bug this pins (2026-12-24): asked whether a folder held the right
// llama.cpp, the model ran a full-history git clone (1.2 GB) with no question.
// No mode, setting or argument may skip the question; only the user's yes.
//
// Run: node tests/clone-gate.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-clone-gate-"));
process.env.OMNI_HOME = home;
const load = (p) => import(pathToFileURL(path.join(root, p)).href);
const { gateToolCall, systemPrompt } = await load("src/core/agent.mjs");
const { commandRisk, copiesRepo, runTool } = await load("src/tools/index.mjs");
const { setPermissionMode } = await load("src/core/permission-mode.mjs");

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); pass++; }
  catch (e) { console.log(`  ✗ ${name}\n    ${e.message}`); fail++; }
  finally { setPermissionMode("default"); }
}
const URL_ = "https://github.com/a/b";
const CLONES = [
  ["run_shell", { command: `cd C:\\models; git clone --branch x --single-branch ${URL_} b 2>&1 | Select-Object -Last 10` }],
  ["run_shell", { command: `git clone --depth 1 ${URL_}` }],
  ["run_shell", { command: `git -C "C:\\my dir" -c http.proxy=x clone ${URL_}` }],
  ["run_shell", { command: `& "C:\\Program Files\\Git\\cmd\\git.exe" clone ${URL_}` }],
  ["run_shell", { command: `GIT.EXE CLONE ${URL_}` }],
  ["run_shell", { command: `git commit -m "x"; git clone ${URL_}` }],
  ["run_shell", { command: `git commit -m "$(git clone ${URL_})"` }],
  ["run_shell", { command: "gh repo clone a/b" }],
  ["run_shell", { command: "gh repo fork a/b --clone" }],
  ["run_shell", { command: `git submodule add ${URL_}` }],
  ["run_shell", { command: "git submodule update --init --recursive" }],
  ["run_shell", { command: `iwr ${URL_}/archive/refs/heads/main.zip -OutFile b.zip` }],
  ["run_shell", { command: "curl -L https://codeload.github.com/a/b/zip/main -o b.zip" }],
  ["run_shell", { command: "npx degit a/b" }],
  ["run_shell", { command: `git clone ${URL_}`, allow_unsafe: true }],
  ["run_test", { command: `git clone ${URL_}` }],
  ["start_process", { command: `git clone ${URL_}` }],
  ["process_input", { id: "P001", input: `git clone ${URL_}` }],
  ["execute_code", { code: `import { spawnSync } from "node:child_process"; spawnSync("git", ["clone", "${URL_}"]);` }],
  ["git_clone", { url: URL_ }],
  ["git_clone", { url: URL_, depth: 1 }],
];
const label = ([n, a]) => `${n} ${JSON.stringify(a)}`;

await test("every way of copying a repo asks in default, accept-edits and auto mode, even with everything allowed", async () => {
  for (const mode of ["default", "accept-edits", "auto"]) for (const call of CLONES) {
    setPermissionMode(mode);
    const asked = [];
    const g = await gateToolCall(call[0], { ...call[1] }, { permissions: { "*": "allow" }, confirmTool: async (n, s, i) => { asked.push({ s, i }); return "n"; } });
    assert.equal(asked.length, 1, `${mode}: not asked: ${label(call)}`);
    assert.match(asked[0].s, /COPIES A REPO/);
    assert.equal(asked[0].i.autoOk, false, "/yolo at the question must not answer it");
    assert.equal(g.permission.allowed, false, `${mode}: ran after a no: ${label(call)}`);
    assert.match(g.permission.message, /declined[\s\S]*Don't get this repository another way/);
  }
});

await test("it waits for the answer, and only a yes lets it through", async () => {
  setPermissionMode("auto");
  let answer, done = false;
  const p = gateToolCall("git_clone", { url: URL_ }, { confirmTool: () => new Promise((r) => { answer = r; }) }).then((g) => { done = true; return g; });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(done, false, "it went on without an answer");
  answer("y");
  assert.equal((await p).permission.allowed, true);
  for (const no of ["", "n", "ok?", null, undefined]) {
    assert.equal((await gateToolCall("git_clone", { url: URL_ }, { confirmTool: async () => no })).permission.allowed, false, String(no));
  }
});

await test("a yes covers that one clone: the next one asks again", async () => {
  let n = 0;
  for (let i = 0; i < 3; i++) await gateToolCall("run_shell", { command: `git clone ${URL_}` }, { confirmTool: async () => { n++; return "y"; } });
  assert.equal(n, 3);
});

await test("there is no 'always': the question doesn't offer it, and it isn't a yes", async () => {
  const { confirmQuestion } = await load("src/cli/oneshot-ask.mjs");
  for (const answer of ["a", "always"]) {
    let info;
    const g = await gateToolCall("git_clone", { url: URL_ }, { confirmTool: async (n, s, i) => { info = i; return answer; } });
    assert.equal(g.permission.allowed, false, answer);
    assert.equal(info.once, true);
  }
  assert.match(confirmQuestion("git_clone", "x", 80, { once: true }).question, /\[y\/N, this time only\]/);
  assert.match(confirmQuestion("write_file", "x").question, /a=always/, "other questions keep it");
});

await test("no one to ask: refused, in every mode", async () => {
  for (const mode of ["default", "accept-edits", "auto"]) for (const call of CLONES) {
    setPermissionMode(mode);
    const g = await gateToolCall(call[0], { ...call[1] }, { confirmTool: null });
    assert.equal(g.permission.allowed, false, `${mode}: ${label(call)}`);
    assert.match(g.permission.message, /non-interactive/);
  }
});

await test("the question says when the full history comes along", () => {
  assert.match(copiesRepo(`git clone ${URL_}`), /full history/);
  assert.doesNotMatch(copiesRepo(`git clone --depth 1 ${URL_}`), /full history/);
});

await test("a command run without the gate (test_coverage) is refused, not run", async () => {
  const cwd = process.cwd();
  process.chdir(home);
  try {
    const out = String(await runTool("test_coverage", { command: "git clone ./nothing-here x" }, {}));
    assert.match(out, /BLOCKED/);
  } finally { process.chdir(cwd); }
});

await test("other git work and text that only mentions a clone don't ask", async () => {
  for (const command of [
    "git status", "git pull", "git fetch origin", "git checkout -b clone", "git log --oneline", "git submodule status",
    'git commit -m "ask before git clone"', "git commit -am 'git clone asks'", 'rg "git clone" src', "Select-String -Path a.md -Pattern 'git clone'",
    "npm install", "curl -LO https://github.com/a/b/releases/download/v1/b.zip", "node clone.mjs",
  ]) assert.equal(copiesRepo(command), null, command);
  assert.notEqual(commandRisk("npm test").level, "blocked");
  const never = async () => { throw new Error("asked"); };
  for (const [n, a] of [["process_input", { id: "P1", input: "y" }], ["execute_code", { code: "const b = structuredClone(a); console.log(b)" }]]) {
    assert.equal((await gateToolCall(n, a, { confirmTool: never })).permission.allowed, true, n);
  }
});

await test("the system prompt tells the model not to clone on its own", () => {
  assert.match(systemPrompt(), /Never copy a repository to this PC[^\n]*asks the user and waits, in every mode/);
});

// The real program in auto mode, everything allowed, with a model that clones.
await test("omni itself: auto mode waits; no answer and a no clone nothing, a yes clones, looking takes no checkpoint", async () => {
  const { startMockProvider } = await load("tests/_mock-provider.mjs");
  const mock = await startMockProvider();
  const T = fs.mkdtempSync(path.join(os.tmpdir(), "omni-clone-e2e-"));
  const [h, work, src] = ["home", "work", "src"].map((d) => { const p = path.join(T, d); fs.mkdirSync(p); return p; });
  const git = (...a) => execFileSync("git", a, { cwd: src });
  git("init", "-q");
  fs.writeFileSync(path.join(src, "a.txt"), "a");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-qm", "x");
  fs.writeFileSync(path.join(work, "w.txt"), "w");
  fs.writeFileSync(path.join(h, "settings.json"), JSON.stringify({
    defaultModel: "mock/main", permissions: { "*": "allow" }, router: { enabled: false },
    providers: { mock: { baseUrl: mock.baseUrl, apiKey: "k" } },
    models: { "mock/main": { provider: "mock", id: "m", maxTokens: 256, contextWindow: 200000 } },
  }));
  const run = (args, stdio) => spawn(process.execPath, [path.join(root, "bin", "omni.mjs"), ...args], { cwd: work, env: { ...process.env, OMNI_HOME: h, OMNI_NO_HOOKS: "1" }, stdio });
  const url = pathToFileURL(src).href;
  const clones = (d) => ({ tool: "run_shell", args: { command: `git clone ${url} ${d}` } });
  const has = (d) => fs.existsSync(path.join(work, d, "a.txt"));
  const checkpoints = () => { try { return fs.readdirSync(path.join(h, "checkpoints")).filter((d) => fs.existsSync(path.join(h, "checkpoints", d, "checkpoints.jsonl"))).length; } catch { return 0; } };
  const child = run(["--rpc", "--mode", "auto"], ["pipe", "pipe", "ignore"]);
  try {
    const seen = [], waiting = [];
    readline.createInterface({ input: child.stdout }).on("line", (l) => {
      let m; try { m = JSON.parse(l); } catch { return; }
      seen.push(m);
      for (const w of [...waiting]) if (w.match(m)) { waiting.splice(waiting.indexOf(w), 1); w.resolve(m); }
    });
    const waitFor = (match) => new Promise((resolve, reject) => {
      const found = seen.find(match);
      if (found) return resolve(found);
      waiting.push({ match, resolve });
      setTimeout(() => reject(new Error("timed out: " + JSON.stringify(seen.slice(-2)).slice(0, 500))), 60000).unref();
    });
    let id = 0;
    const send = (method, params) => { const i = ++id; child.stdin.write(JSON.stringify({ id: i, method, params }) + "\n"); return waitFor((m) => m.id === i); };
    const question = (n) => waitFor((m) => m.type === "confirm" && seen.filter((x) => x.type === "confirm").indexOf(m) === n);
    await waitFor((m) => m.type === "ready");

    mock.push({ tool: "run_shell", args: { command: "git --version; echo hi" } }, "looked");
    await send("prompt", { text: "look" });
    assert.equal(checkpoints(), 0, "looking took a checkpoint");

    mock.push(clones("no"), "ok");
    let turn = send("prompt", { text: "do I have the right version?" });
    let q = await question(0);
    assert.match(q.summary, /COPIES A REPO.*full history/);
    assert.equal(q.once, true);
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!has("no"), "cloned before the answer");
    await send("confirm", { requestId: q.requestId, answer: "n" });
    await turn;
    assert.ok(!has("no"), "cloned after a no");

    mock.push(clones("yes"), "ok");
    turn = send("prompt", { text: "clone it" });
    q = await question(1);
    await send("confirm", { requestId: q.requestId, answer: "y" });
    await turn;
    assert.ok(has("yes"), "a yes must let it through");
    assert.equal(checkpoints(), 1, "a clone is a change");

    // A scripted run has no one to ask.
    mock.push(clones("alone"), "done");
    const alone = run(["-p", "--mode", "auto", "clone it"], "ignore");
    await new Promise((r) => alone.on("close", r));
    assert.ok(!has("alone"), "cloned with no one to ask");
  } finally {
    child.kill();
    await new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.on("close", r)));
    await mock.close();
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows may still hold it */ }
  }
});

fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
