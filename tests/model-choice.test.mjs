// Automatic model choice for sub-agents (core/model-choice.mjs, spawn_agent
// without a model). A local mock provider answers for the working models
// and refuses for a broken one, so nothing reaches a real provider.
// Run: node tests/model-choice.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-modelchoice-"));
process.env.OMNI_HOME = home;
const u = (p) => pathToFileURL(path.join(root, "src", p)).href;

const mc = await import(u("core/model-choice.mjs"));
const { coolDown, clearCooldowns } = await import(u("core/failover.mjs"));
const { runTool } = await import(u("tools/index.mjs"));
const { saveSettings, loadSettings } = await import(u("core/config.mjs"));

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}

const P = (baseUrl, key = "k") => ({ baseUrl, apiKey: key });
const settingsFor = (extra = {}) => ({
  defaultModel: "home/balanced-chat",
  providers: { home: P("https://home.example/v1"), other: P("https://other.example/v1"), nokey: P("https://nokey.example/v1", ""), local: { baseUrl: "http://127.0.0.1:8080/v1" } },
  models: {
    "home/balanced-chat": { provider: "home", id: "balanced-chat", contextWindow: 128000 },
    "other/big-coder-pro": { provider: "other", id: "big-coder-pro", contextWindow: 256000 },
    "other/eye-flash": { provider: "other", id: "eye-flash", contextWindow: 1000000, vision: true, free: true },
    "other/tiny-8k": { provider: "other", id: "tiny", contextWindow: 8192 },
    "nokey/claude-opus-9": { provider: "nokey", id: "claude-opus-9", contextWindow: 1000000 },
    "local/coder": { provider: "local", id: "coder" },
    ...extra,
  },
});
const session = { key: "home/balanced-chat", providerName: "home" };

await ok("tasks are read by what they need", () => {
  assert.equal(mc.classifyTask("Fix the failing test in src/cli/serve.mjs and run npm test").kind, "code");
  assert.equal(mc.classifyTask("Look at the screenshot shot.png and say what is off").kind, "vision");
  assert.equal(mc.classifyTask("Describe what is in these images of the header").kind, "vision");
  assert.equal(mc.classifyTask("Research how custom domains work on GitHub Pages and cite sources").kind, "research");
  assert.equal(mc.classifyTask("Draft the landing page copy: a tagline and an about section").kind, "writing");
  assert.equal(mc.classifyTask("Design the architecture and weigh the trade-offs").kind, "reasoning");
  assert.equal(mc.classifyTask("List the folders in docs").kind, "quick");
  assert.equal(mc.classifyTask("Write a function that parses dates").kind, "code", "write + function is code");
  assert.equal(mc.classifyTask("Read the whole codebase and find every disk write").longContext, true);
});

await ok("model names give a tier without mistaking MiniMax for mini", () => {
  assert.equal(mc.modelProfile("minimax.io/m3", { id: "MiniMax-M3" }).tier, "strong");
  assert.equal(mc.modelProfile("minimax.io/m4", { id: "MiniMax-M4" }).tier, "strong");
  assert.equal(mc.modelProfile("minimax.io/m3.1-flash", { id: "MiniMax-M3.1-Flash" }).tier, "fast");
  assert.equal(mc.modelProfile("openai/gpt-4.1-mini", { id: "gpt-4.1-mini" }).tier, "fast");
  assert.equal(mc.modelProfile("x/claude-opus-5-5", { id: "claude-opus-5-5" }).tier, "strong");
  assert.equal(mc.modelProfile("x/devstral-medium", { id: "devstral-medium" }).coder, true);
  assert.equal(mc.modelProfile("x/whatever", { id: "w", tier: "fast", strengths: ["code"] }).tier, "fast");
  assert.equal(mc.modelProfile("x/whatever", { id: "w", strengths: ["code"] }).coder, true);
});

await ok("only models that can run right now are considered", () => {
  const s = settingsFor();
  const r = (k, o = {}) => mc.readiness(k, s, { sessionModel: session, outcomes: {}, ...o });
  assert.equal(r("other/big-coder-pro").ready, true);
  assert.match(r("nokey/claude-opus-9").why, /no key/);
  assert.match(r("local/coder").why, /local server/);
  s.providers.local.apiKey = "sk-local";
  assert.match(r("local/coder").why, /local server/, "a key doesn't make a local server known to be up");
  s.subagents = { allowLocal: true };
  assert.equal(r("local/coder").ready, true, "subagents.allowLocal lets it be picked");
  delete s.subagents;
  const gone = { "other/big-coder-pro": { ok: 0, fail: 1, gone: true, lastFail: new Date(Date.now() - 30 * 86400_000).toISOString(), lastError: "Provider 410 Gone: The model has reached its end of life" } };
  assert.match(r("other/big-coder-pro", { outcomes: gone }).why, /the provider says it is gone \(Provider 410 Gone/, "a gone model sits out for good, not just six hours");
  assert.equal(mc.isGoneError("Provider 400 Bad Request: model foo does not exist"), true);
  assert.equal(mc.isGoneError("Provider 410 Gone: end of life"), true);
  assert.equal(mc.isGoneError("Provider 429 Too Many Requests"), false);
  assert.equal(mc.isGoneError("Provider 500 Internal Server Error"), false);
  assert.match(r("other/tiny-8k").why, /too small/);
  coolDown("other", null, "rate-limit", { retryAfter: Date.now() + 60_000 });
  assert.match(r("other/big-coder-pro").why, /cooling down/);
  clearCooldowns();
  const failed = { "other/big-coder-pro": { ok: 0, fail: 1, lastFail: new Date(Date.now() - 60_000).toISOString() } };
  assert.match(r("other/big-coder-pro", { outcomes: failed }).why, /failed a sub-agent 1 min ago/);
  s.providers.home.apiKey = "";
  assert.equal(r("home/balanced-chat").ready, true, "the session's own model is known to work");
});

await ok("each kind of task gets a fitting model", () => {
  const s = settingsFor();
  const pick = (p, o = {}) => mc.chooseSubagentModel(p, s, { sessionModel: session, outcomes: {}, ...o });
  const code = pick("Refactor src/core/agent.mjs and fix the bug in the tests");
  assert.equal(code.key, "other/big-coder-pro");
  assert.match(code.why, /code task; other\/big-coder-pro is strong, coder, separate rate limit/);
  assert.equal(pick("Check the screenshot a.png").key, "other/eye-flash", "only a model that sees images");
  assert.equal(pick("List the files in src").key, "other/eye-flash", "a fast free model for a chore");
  assert.equal(pick("Do the thing", { kind: "code" }).key, "other/big-coder-pro", "task_kind steers it");
  const outcomes = { "other/big-coder-pro": { ok: 0, fail: 1, lastFail: new Date().toISOString() } };
  assert.notEqual(pick("Refactor src/a.mjs", { outcomes }).key, "other/big-coder-pro", "a model that just failed is left out");
});

await ok("settings pin a model per kind, keep models out, or turn it off", () => {
  const s = settingsFor();
  const pick = (p) => mc.chooseSubagentModel(p, s, { sessionModel: session, outcomes: {} });
  s.subagents = { models: { code: "home/balanced-chat" } };
  assert.match(pick("Fix the bug in src/a.mjs").why, /subagents\.models\.code setting/);
  s.subagents = { models: { code: "nokey/claude-opus-9" } };
  assert.equal(pick("Fix the bug in src/a.mjs").key, "other/big-coder-pro", "a pinned model that can't run is skipped");
  s.subagents = { avoid: ["other/big-coder-pro"] };
  assert.notEqual(pick("Fix the bug in src/a.mjs").key, "other/big-coder-pro");
  s.subagents = { auto: false };
  assert.equal(pick("Fix the bug in src/a.mjs"), null);
});

// ── spawn_agent end to end ──────────────────────────────────────────────

const port = 8794;
const baseUrl = `http://127.0.0.1:${port}/v1`;
const seen = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => { body += d; });
  req.on("end", () => {
    let model = "?";
    try { model = JSON.parse(body).model; } catch { /* ignore */ }
    seen.push(model);
    if (model === "broken-coder-pro") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "model broken-coder-pro does not exist" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `done on ${model}` }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  });
});
await new Promise((r) => server.listen(port, r));

const waitDone = async (id) => {
  for (let i = 0; i < 100; i++) {
    const st = await runTool("agent_status", { id });
    if (!/\[running\]/.test(st)) return st;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${id} did not finish`);
};

try {
  const s = await loadSettings();
  for (const k of Object.keys(s.providers)) { s.providers[k].apiKey = ""; delete s.providers[k].accounts; }
  s.providers.mockhome = { baseUrl, apiKey: "k1", label: "Mock home" };
  s.providers.mockother = { baseUrl, apiKey: "k2", label: "Mock other" };
  s.models = {
    "mockhome/plain-chat": { provider: "mockhome", id: "plain-chat", contextWindow: 128000 },
    "mockother/broken-coder-pro": { provider: "mockother", id: "broken-coder-pro", contextWindow: 256000 },
  };
  s.defaultModel = "mockhome/plain-chat";
  s.fallback = { enabled: false };
  s.subagents = { allowLocal: true }; // the mock providers are on 127.0.0.1
  await saveSettings(s);
  // Loading merges the shipped models back in; only the mocks may be picked.
  s.subagents.avoid = Object.keys((await loadSettings()).models).filter((k) => !k.startsWith("mock"));
  await saveSettings(s);
} catch (e) { console.log("setup failed:", e); fail++; }

await ok("a picked model that fails: the task reruns on the session's model, and the failure is remembered", async () => {
  seen.length = 0;
  const msg = await runTool("spawn_agent", { prompt: "Refactor src/app.mjs and fix the bug in the tests", name: "refactor" });
  assert.match(msg, /on model mockother\/broken-coder-pro \(picked for it: it reads as a code task; mockother\/broken-coder-pro is strong, coder, separate rate limit\)/);
  const id = /spawned (A\d+)/.exec(msg)[1];
  const st = await waitDone(id);
  assert.match(st, /\[done\]/, st);
  assert.match(st, /model: mockhome\/plain-chat .*rerun on the session's model: mockother\/broken-coder-pro failed \(Provider 400 Bad Request: model broken-coder-pro does not exist\)/, st);
  assert.match(st, /done on plain-chat/);
  assert.deepEqual(seen, ["broken-coder-pro", "plain-chat"]);
  const out = mc.readOutcomes(home);
  assert.equal(out["mockother/broken-coder-pro"].fail, 1);
  assert.equal(out["mockother/broken-coder-pro"].gone, true, "'does not exist' marks it gone");
  const again = await runTool("spawn_agent", { prompt: "Refactor src/app.mjs and fix the bug in the tests" });
  assert.match(again, /on model mockhome\/plain-chat/, `the failed model is left out next time: ${again}`);
  await waitDone(/spawned (A\d+)/.exec(again)[1]);
});

await ok("model:'session' and an explicit model are used as given", async () => {
  const a = await runTool("spawn_agent", { prompt: "Refactor src/x.mjs", model: "session" });
  assert.match(a, /on model mockhome\/plain-chat — running/);
  const b = await runTool("spawn_agent", { prompt: "Refactor src/x.mjs", model: "mockother/broken-coder-pro" });
  assert.match(b, /on model mockother\/broken-coder-pro — running/);
  await waitDone(/spawned (A\d+)/.exec(a)[1]);
  const stB = await waitDone(/spawned (A\d+)/.exec(b)[1]);
  assert.match(stB, /\[error\]/, "an explicit model that fails is not silently swapped");
});

await ok("the shell can't write into Omni's install or home from another folder", async () => {
  const { touchesOmniInstall, commandRisk } = await import(u("tools/index.mjs"));
  const install = "C:\\Tools\\omni";
  const opts = { cwd: "C:\\work\\site", installRoot: install, home: "C:\\Users\\me\\.omni-home" };
  // What the agent actually ran when create_tool and write_file refused it.
  assert.equal(touchesOmniInstall(`$root = 'C:\\Tools\\omni'; Copy-Item .staging\\image-generate.js "$root\\extensions\\image-generate.js"`, opts), true);
  assert.equal(touchesOmniInstall(`Set-Content C:/Tools/omni/omni.config.json $json`, opts), true);
  assert.equal(touchesOmniInstall(`echo x > "C:\\Users\\me\\.omni-home\\settings.json"`, opts), true);
  assert.equal(touchesOmniInstall(`node -e "require('fs').writeFileSync('C:\\\\Tools\\\\omni\\\\x.js','')"`, opts), true);
  // The home folder by any of its names is the same place.
  const inHome = { ...opts, home: path.join(os.homedir(), ".omni", "agent") };
  for (const h of ["~", "$HOME", "${HOME}", "$env:USERPROFILE", "${env:USERPROFILE}", "%USERPROFILE%"]) {
    assert.equal(touchesOmniInstall(`echo x > "${h}/.omni/agent/settings.json"`, inHome), true, h);
    assert.equal(touchesOmniInstall(`Set-Content ${h}\\.omni\\agent\\settings.json x`, inHome), true, h);
    assert.equal(touchesOmniInstall(`Set-Content ${h}/notes.txt x`, inHome), false, h);
    assert.equal(touchesOmniInstall(`cat ${h}/.omni/agent/settings.json`, inHome), false, h);
  }
  assert.equal(touchesOmniInstall(`cp C:\\Tools\\omni-backup\\a C:\\Tools\\omni\\a`, opts), true, "a sibling's name first doesn't hide it");
  // Reading it, redirecting streams, a sibling folder, or working on Omni itself are fine.
  assert.equal(touchesOmniInstall(`Get-Content C:\\Tools\\omni\\src\\core\\agent.mjs | Select-String spawn 2>&1`, opts), false);
  assert.equal(touchesOmniInstall(`Copy-Item a C:\\Tools\\omni-backup\\a`, opts), false);
  assert.equal(touchesOmniInstall(`Copy-Item a C:\\Tools\\omni\\extensions\\a.js`, { ...opts, cwd: "C:\\Tools\\omni" }), false);
  assert.equal(touchesOmniInstall(`Copy-Item a b`, opts), false);
  // Through commandRisk with the real install: high risk, so it needs the user.
  const { INSTALL_ROOT } = await import(u("paths.mjs"));
  const prev = process.cwd();
  process.chdir(os.tmpdir());
  try { assert.match(commandRisk(`Copy-Item x.js "${INSTALL_ROOT}\\extensions\\x.js"`).reason, /Omni's own install/); }
  finally { process.chdir(prev); }
});

server.close();
try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
