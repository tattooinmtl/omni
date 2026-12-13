// A reply with no answer and no tool call doesn't end the turn silently, and
// a reply stream that stalls doesn't hang Omni forever.
//
// The bug (2026-12-13): models replied with only their thinking ("Let me
// inspect the project…") and nothing else. runTurn took that as the final
// answer and stopped: the user saw "▸ Thinking (~25 words)" and nothing more.
//
// Run: node tests/empty-reply.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-empty-"));
process.env.OMNI_HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.OMNI_HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.OMNI_HOME, "settings.json"), JSON.stringify({ memory: { provider: "legacy-jsonl" } }));

const { runTurn, EMPTY_REPLY_NUDGE } = await import(u("src/core/agent.mjs"));
const { resolveModel } = await import(u("src/core/config.mjs"));
const { startMockProvider, mockSettings, MockSession } = await import(u("tests/_mock-provider.mjs"));

const startCwd = process.cwd();
const project = path.join(tmp, "project");
fs.mkdirSync(project, { recursive: true });
fs.writeFileSync(path.join(project, "a.txt"), "hello from a.txt\n");
process.chdir(project);

const run = (mock, extra = {}) => {
  const settings = mockSettings(mock.baseUrl, extra);
  const msgs = [{ role: "system", content: "S" }, { role: "user", content: "read a.txt" }];
  return runTurn({ model: resolveModel(settings, "mock/main"), settings, messages: msgs, session: new MockSession(), maxIterations: 6, diffPreview: false });
};

await ok("a thinking-only reply is nudged, and the model then acts", async () => {
  const mock = await startMockProvider([{ reasoning: "Let me read the file." }, { tool: "read_file", args: { path: "a.txt" } }, "done"]);
  try {
    const out = await run(mock);
    assert.equal(out.stop, "done");
    assert.equal(mock.requests.length, 3, "nudge, then the tool step, then the answer");
    const second = mock.requests[1].messages;
    assert.ok(second.some((m) => m.role === "user" && String(m.content).includes(EMPTY_REPLY_NUDGE)), "the nudge was sent");
    assert.ok(mock.requests[2].messages.some((m) => m.role === "tool" && /hello from a\.txt/.test(String(m.content))), "the tool really ran");
  } finally { await mock.close(); }
});

await ok("the nudge is capped: a model that keeps replying empty ends the turn", async () => {
  const mock = await startMockProvider([{ reasoning: "a" }, { reasoning: "b" }, { reasoning: "c" }, "never reached"]);
  try {
    const out = await run(mock);
    assert.equal(out.stop, "done");
    assert.equal(mock.requests.length, 3, "two nudges, then it stops");
  } finally { await mock.close(); }
});

await ok("a real text answer still ends the turn at once", async () => {
  const mock = await startMockProvider(["Here is the answer."]);
  try {
    const out = await run(mock);
    assert.equal(out.stop, "done");
    assert.equal(mock.requests.length, 1);
  } finally { await mock.close(); }
});

await ok("a reply that stalls mid-stream ends with a timeout instead of hanging", async () => {
  const mock = await startMockProvider([{ stallAfterFirstChunk: true }]);
  try {
    const settings = mockSettings(mock.baseUrl, { fallback: { enabled: false } });
    settings.providers.mock.idleTimeoutMs = 400;
    const msgs = [{ role: "system", content: "S" }, { role: "user", content: "hi" }];
    const t0 = Date.now();
    const out = await runTurn({ model: resolveModel(settings, "mock/main"), settings, messages: msgs, session: new MockSession(), maxIterations: 3, diffPreview: false });
    assert.equal(out.stop, "error");
    assert.match(out.error, /stopped sending/);
    assert.ok(Date.now() - t0 < 10000, "gave up quickly, not never");
  } finally { await mock.close(); }
});

await ok("local servers get no idle timeout unless they set one", async () => {
  const { streamIdleMs, DEFAULT_STREAM_IDLE_MS } = await import(u("src/core/provider.mjs"));
  assert.equal(streamIdleMs({ provider: { baseUrl: "http://127.0.0.1:8080/v1" } }), 0);
  assert.equal(streamIdleMs({ provider: { baseUrl: "https://api.example.com/v1" } }), DEFAULT_STREAM_IDLE_MS);
  assert.equal(streamIdleMs({ provider: { baseUrl: "https://api.example.com/v1", idleTimeoutMs: 0 } }), 0);
});

process.chdir(startCwd);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
