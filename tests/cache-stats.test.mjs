// Prompt-cache accounting (core/cache-stats.mjs): reading cache hits from
// every provider's usage shape, finding where a request stopped extending the
// previous one, and what /cost shows. Measurement only: nothing sent changes.

import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0;
let fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const u = (p) => pathToFileURL(path.join(root, p)).href;
process.env.OMNI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "omni-cache-home-"));

const cs = await import(u("src/core/cache-stats.mjs"));
const { readAnthropicStream } = await import(u("src/core/provider-anthropic.mjs"));
const { Session } = await import(u("src/core/config.mjs"));

const sys = { role: "system", content: "You are Omni." };
const user = { role: "user", content: "build a game" };
const call = { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: "{\"path\":\"a.js\"}" } }] };
const result = { role: "tool", tool_call_id: "c1", content: "x".repeat(3000) };
const tools = [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }];

await ok("cache hits are read from OpenAI, DeepSeek and Anthropic usage shapes", () => {
  assert.deepEqual(cs.cacheTokens({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 80 } }), { cached: 80, written: 0, reported: true });
  assert.deepEqual(cs.cacheTokens({ prompt_tokens: 100, prompt_cache_hit_tokens: 60 }), { cached: 60, written: 0, reported: true });
  assert.deepEqual(cs.cacheTokens({ prompt_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 90 }), { cached: 0, written: 90, reported: true });
  assert.equal(cs.cacheTokens({ prompt_tokens: 100 }).reported, false, "no cache figure: not counted as a miss");
});

await ok("a request that only adds messages at the end keeps the cache (no break)", () => {
  const a = cs.fingerprint([sys, user], tools, 0);
  const b = cs.fingerprint([sys, user, call, result], tools, 1000);
  assert.equal(cs.cacheBreak(a, b), null);
});

await ok("each kind of change is named where the cache breaks", () => {
  const base = cs.fingerprint([sys, user, call, result], tools, 0);
  const t = 1000;
  assert.equal(cs.cacheBreak(base, cs.fingerprint([{ ...sys, content: "You are Omni.\nMode: plan" }, user, call, result], tools, t)).kind, "system");
  assert.equal(cs.cacheBreak(base, cs.fingerprint([sys, user, call, { ...result, content: "x".repeat(100) + "…" }], tools, t)).kind, "tool");
  assert.equal(cs.cacheBreak(base, cs.fingerprint([sys, user, { role: "system", content: "# Skill: game-ui\n…" }, call, result], tools, t)).kind, "skill");
  assert.equal(cs.cacheBreak(base, cs.fingerprint([sys, user, call, result], [...tools, { type: "function", function: { name: "git_log" } }], t)).kind, "tools");
  assert.equal(cs.cacheBreak(base, cs.fingerprint([sys, { role: "user", content: "[compacted] Earlier conversation was summarized" }], tools, t)).kind, "digest");
  const idle = cs.cacheBreak(base, cs.fingerprint([sys, user, call, result, user], tools, 6 * 60 * 1000));
  assert.equal(idle.kind, "idle");
  assert.match(idle.reason, /6-minute pause/);
});

await ok("the session adds up cache hits and breaks, and /cost shows them", () => {
  const s = new Session({ kind: "test" });
  s.addCost({ prompt_tokens: 10000, completion_tokens: 100, total_tokens: 10100, prompt_tokens_details: { cached_tokens: 0 } });
  s.addCost({ prompt_tokens: 12000, completion_tokens: 100, total_tokens: 12100, prompt_tokens_details: { cached_tokens: 11000 } });
  s.noteCacheBreak("tool");
  s.noteCacheBreak("tool");
  s.noteCacheBreak("skill");
  const st = s.cacheStats;
  assert.equal(st.cachedTokens, 11000);
  assert.equal(st.promptTokens, 22000);
  const lines = cs.cacheSummaryLines(st);
  assert.match(lines[0], /^cache: 50% of prompt tokens read from the cache \(11,000 of 22,000\) · last call 92%/);
  assert.match(lines[1], /cache breaks: 3 \(old output trimmed 2, skill added 1\)/);
  s.resetCost();
  assert.equal(s.cacheStats.calls, 0);
});

await ok("a provider that reports no cache figure says so instead of showing 0%", () => {
  const s = new Session({ kind: "test" });
  s.addCost({ prompt_tokens: 5000, completion_tokens: 50, total_tokens: 5050 });
  assert.deepEqual(cs.cacheSummaryLines(s.cacheStats), ["cache: this provider doesn't report cache hits"]);
});

await ok("the Anthropic reader keeps the cache split; prompt_tokens stays the whole input", async () => {
  const events = [
    { type: "message_start", message: { usage: { input_tokens: 200, cache_read_input_tokens: 9000, cache_creation_input_tokens: 800, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "hi" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
  ];
  const body = new ReadableStream({ start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)); c.close(); } });
  const { usage } = await readAnthropicStream({ body });
  assert.equal(usage.prompt_tokens, 10000);
  assert.equal(usage.cache_read_input_tokens, 9000);
  assert.equal(usage.cache_creation_input_tokens, 800);
  assert.deepEqual(cs.cacheTokens(usage), { cached: 9000, written: 800, reported: true });
});

await ok("metrics lines carry the cache fields only when there is something to say", () => {
  assert.deepEqual(cs.cacheMetrics({ prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 4 } }, null), { cachedTokens: 4, cacheWriteTokens: 0 });
  assert.deepEqual(cs.cacheMetrics({ prompt_tokens: 10 }, { kind: "tool" }), { cacheBreak: "tool" });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
