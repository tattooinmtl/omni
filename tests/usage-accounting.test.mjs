// What a session's token totals count.
//
// Only the conversation's own steps were counted: a sub-agent and
// self_review run on sessions of their own, a worktree sub-agent in another
// process, and a compaction summary calls the model directly, so /cost left
// all of that out. Cached prompt tokens were never read either, so how much
// of the prompt a provider served from its cache (MiniMax, DeepSeek, OpenAI)
// could not be seen. Both are counted now: side spend in the totals and
// apart as sideTokens, without changing how full the conversation looks.
//
// Run: node tests/usage-accounting.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.OMNI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "omni-usage-home-"));
const { Session, cachedPromptTokens } = await import("../src/core/config.mjs");
const { forgeCompact } = await import("../src/core/compaction.mjs");
const { buildResult } = await import("../src/cli/headless.mjs");

let pass = 0, fail = 0;
async function test(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.message}`); fail++; }
}

console.log("\ncached prompt tokens:");

await test("read from each provider's field", () => {
  assert.equal(cachedPromptTokens({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 80 } }), 80);
  assert.equal(cachedPromptTokens({ prompt_tokens: 100, prompt_cache_hit_tokens: 64 }), 64);
  assert.equal(cachedPromptTokens({ prompt_tokens: 100, cached_tokens: 10 }), 10);
  assert.equal(cachedPromptTokens({ prompt_tokens: 100 }), 0);
  assert.equal(cachedPromptTokens(null), 0);
});

await test("counted in the session's cost", () => {
  const s = new Session();
  s.addCost({ prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, prompt_tokens_details: { cached_tokens: 900 } });
  s.addCost({ prompt_tokens: 1100, completion_tokens: 40, total_tokens: 1140, prompt_cache_hit_tokens: 1000 });
  assert.equal(s.cost.cachedTokens, 1900);
  assert.equal(s.cost.promptTokens, 2100);
  assert.equal(s.cost.sideTokens, 0);
});

console.log("\nspend outside the conversation's own steps:");

await test("a child session's spend counts in its parent, not in the parent's context size", () => {
  const main = new Session();
  main.addCost({ prompt_tokens: 500, completion_tokens: 20, total_tokens: 520 });
  const ctxBefore = main.contextTokens;
  const child = new Session({ kind: "subagent", parent: () => main });
  child.addCost({ prompt_tokens: 300, completion_tokens: 30, total_tokens: 330, cached_tokens: 100 });
  assert.equal(child.cost.totalTokens, 330, "the child keeps its own count");
  assert.equal(main.cost.totalTokens, 850);
  assert.equal(main.cost.sideTokens, 330);
  assert.equal(main.cost.cachedTokens, 100);
  assert.equal(main.contextTokens, ctxBefore, "the conversation is no fuller");
});

await test("the parent is looked up when usage arrives (a /clear in between)", () => {
  let current = new Session();
  const child = new Session({ kind: "review", parent: () => current });
  const later = new Session();
  current = later;
  child.addCost({ prompt_tokens: 10, completion_tokens: 5 });
  assert.equal(later.cost.totalTokens, 15, "total from prompt + completion when the provider omits it");
});

await test("a compaction summary's spend counts", async () => {
  const s = new Session();
  const messages = [{ role: "system", content: "sys" }];
  for (let i = 0; i < 12; i++) messages.push({ role: "user", content: `q${i} ${"x".repeat(100)}` }, { role: "assistant", content: `a${i}` });
  const realFetch = globalThis.fetch;
  const body = [
    { choices: [{ index: 0, delta: { content: "A summary of what happened earlier, long enough to keep." } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 700, completion_tokens: 30, total_tokens: 730 } },
  ].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  globalThis.fetch = async () => new Response(body, { status: 200 });
  try {
    const model = { key: "t/m", id: "m", maxTokens: 512, contextWindow: 32768, provider: { baseUrl: "https://example.test/v1", apiKey: "k" } };
    const r = await forgeCompact(messages, { model, settings: { models: {}, providers: {} }, session: s });
    assert.equal(r.done, true);
    assert.equal(r.mode, "forge");
    assert.equal(s.cost.sideTokens, 730);
  } finally { globalThis.fetch = realFetch; }
});

await test("a headless run's result carries cached tokens (for a worktree sub-agent's parent)", () => {
  const s = new Session();
  s.addCost({ prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cached_tokens: 60 });
  assert.deepEqual(buildResult({ session: s }).usage, { promptTokens: 100, completionTokens: 10, totalTokens: 110, cachedTokens: 60 });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
