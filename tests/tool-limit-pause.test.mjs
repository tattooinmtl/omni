// When a turn reaches its tool-iteration cap (30 on agnes and reflection, 40
// on nvidia, vs 500 on minimax.io), Omni used to stop with "Stopped after 30
// tool iterations." Now a top-level turn waits (60s by default), gives the
// model a fresh budget and carries on from its last action. If the provider
// still refuses after the wait, the failover chain moves the request to the
// next provider.
//
// Run: node tests/tool-limit-pause.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const u = (p) => pathToFileURL(path.join(root, p)).href;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-toollimit-"));
process.env.OMNI_HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.OMNI_HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.OMNI_HOME, "settings.json"), JSON.stringify({ memory: { provider: "legacy-jsonl" } }));

const { runTurn, toolLimitPauseConfig, TOOL_LIMIT_PAUSE_MS, TOOL_LIMIT_MAX_PAUSES } = await import(u("src/core/agent.mjs"));
const { resolveModel } = await import(u("src/core/config.mjs"));
const { clearCooldowns } = await import(u("src/core/failover.mjs"));
const { startMockProvider, mockSettings, MockSession } = await import(u("tests/_mock-provider.mjs"));

const startCwd = process.cwd();
const project = path.join(tmp, "project");
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, "a.txt"), "hello\n");
process.chdir(project);

const read = { tool: "read_file", args: { path: "a.txt" } };
const isPauseNote = (m) => m.role === "user" && /tool limit for this turn was reached/.test(String(m.content));

async function turn(script, { maxIterations = 2, pause = { waitMs: 20, maxPauses: 1 }, pauseOnToolLimit = true, turnLimit = null } = {}) {
  const mock = await startMockProvider(script);
  try {
    const settings = mockSettings(mock.baseUrl, { toolLimitPause: pause });
    const messages = [{ role: "system", content: "S" }, { role: "user", content: "do the task" }];
    const out = await runTurn({
      model: resolveModel(settings, "mock/main"), settings, messages, session: new MockSession(),
      maxIterations, diffPreview: false, pauseOnToolLimit, turnLimit,
    });
    return { out, requests: mock.requests, messages };
  } finally {
    await mock.close();
  }
}

await ok("defaults: wait 60s, at most 10 pauses per turn; enabled:false turns it off", async () => {
  assert.equal(TOOL_LIMIT_PAUSE_MS, 60_000);
  assert.deepEqual(toolLimitPauseConfig({}), { waitMs: 60_000, maxPauses: TOOL_LIMIT_MAX_PAUSES });
  assert.deepEqual(toolLimitPauseConfig(null), { waitMs: 60_000, maxPauses: 10 });
  assert.deepEqual(toolLimitPauseConfig({ toolLimitPause: { waitMs: 5000, maxPauses: 2 } }), { waitMs: 5000, maxPauses: 2 });
  assert.equal(toolLimitPauseConfig({ toolLimitPause: { enabled: false } }), null);
  assert.deepEqual(toolLimitPauseConfig({ toolLimitPause: { waitMs: "x", maxPauses: -1 } }), { waitMs: 60_000, maxPauses: 10 });
});

await ok("hitting the cap waits, then the turn carries on with a fresh budget", async () => {
  const t0 = Date.now();
  const { out, requests, messages } = await turn([read, read, read, "done"], { pause: { waitMs: 150, maxPauses: 1 } });
  assert.notEqual(out.stop, "max_turns", "the turn did not stop at the cap");
  assert.notEqual(out.stop, "error", out.error);
  assert.equal(requests.length, 4, "2 steps, pause, then 2 more");
  assert.ok(Date.now() - t0 >= 150, "it actually waited");
  assert.ok(messages.some(isPauseNote), "the model is told to retry its last action");
  const resumed = requests[2].messages || [];
  assert.ok(resumed.some(isPauseNote), "the note reaches the model on the resumed step");
  assert.ok(resumed.some((m) => m.role === "tool"), "the last step's tool results are kept for the retry");
});

await ok("no wrap-up nudge while a pause is still available", async () => {
  const nudge = (r) => (r.messages || []).some((m) => /Only 3 tool iterations remain/.test(String(m.content)));
  const { requests } = await turn([read, read, read, read, read, "done"], { maxIterations: 4 });
  assert.ok(!requests.slice(0, 4).some(nudge), "the first budget is not told to wrap up");
  assert.ok(requests.slice(4).some(nudge), "the last budget still is");
});

await ok("after maxPauses the turn stops as before", async () => {
  const { out, requests } = await turn([read, read, read, read, read, read, "done"], { pause: { waitMs: 0, maxPauses: 2 } });
  assert.equal(out.stop, "max_turns");
  assert.equal(requests.length, 6, "3 budgets of 2 steps");
});

await ok("sub-agents (no pauseOnToolLimit) and a hard --max-turns limit never pause", async () => {
  const sub = await turn([read, read, read, "done"], { pauseOnToolLimit: false });
  assert.equal(sub.out.stop, "max_turns");
  assert.equal(sub.requests.length, 2);
  const capped = await turn([read, read, read, "done"], { turnLimit: 2 });
  assert.equal(capped.out.stop, "max_turns");
  assert.equal(capped.requests.length, 2);
});

await ok("enabled:false keeps the old stop at the cap", async () => {
  const { out, requests } = await turn([read, read, read, "done"], { pause: { enabled: false } });
  assert.equal(out.stop, "max_turns");
  assert.equal(requests.length, 2);
});

await ok("still refused after the wait: the request moves to the next provider", async () => {
  clearCooldowns();
  // "limited" answers two tool steps, then returns 429 (its window is spent).
  let limitedHits = 0;
  const limited = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      limitedHits++;
      if (limitedHits > 2) {
        res.writeHead(429, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Too many requests (test 429)" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${limitedHits}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "a.txt" }) } }] }, finish_reason: null }] });
      send({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((r) => limited.listen(0, "127.0.0.1", r));
  const backup = await startMockProvider(["done on backup"]);
  try {
    const settings = {
      providers: {
        limited: { baseUrl: `http://127.0.0.1:${limited.address().port}/v1`, apiKey: "k-limited" },
        backup: { baseUrl: backup.baseUrl, apiKey: "k-backup" },
      },
      models: {
        "limited/m": { provider: "limited", id: "m", maxTokens: 512, contextWindow: 32768 },
        "backup/m": { provider: "backup", id: "m", maxTokens: 512, contextWindow: 32768 },
      },
      fallback: { chain: ["limited/m", "backup/m"] },
      toolLimitPause: { waitMs: 20, maxPauses: 1 },
    };
    const model = resolveModel(settings, "limited/m");
    const messages = [{ role: "system", content: "S" }, { role: "user", content: "do the task" }];
    const out = await runTurn({ model, settings, messages, session: new MockSession(), maxIterations: 2, diffPreview: false, pauseOnToolLimit: true });
    assert.notEqual(out.stop, "error", out.error);
    assert.equal(limitedHits, 3, "two steps, then the retry after the pause was refused");
    assert.equal(backup.requests.length, 1, "the retry went to the backup provider");
    assert.equal(model.providerName, "backup");
    assert.ok((backup.requests[0].messages || []).some(isPauseNote), "the backup gets the resume note and the history");
  } finally {
    await new Promise((r) => { limited.close(r); limited.closeAllConnections(); });
    await backup.close();
    clearCooldowns();
  }
});

process.chdir(startCwd);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
