// Errors reported inside a chat-completions stream, and "data:" lines
// without the space.
//
// A gateway (OpenRouter and others) that loses the upstream after sending
// the 200 reports it as an SSE chunk {"error": {...}} with no choices. The
// reader skipped every chunk without choices, so the turn ended on an empty
// reply and was never retried. It now throws "Provider <status> ...", the
// form failover classifies. The SSE spec also makes the space after "data:"
// optional; lines without it were dropped.
//
// Run: node tests/stream-errors.test.mjs

import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function test(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const u = (p) => pathToFileURL(path.join(here, "..", "src", p)).href;
const { chatStream, completionStream, sseChunk, streamError } = await import(u("core/provider.mjs"));
const { classifyFailure } = await import(u("core/failover.mjs"));

const model = { key: "t/m", id: "m", maxTokens: 64, provider: { baseUrl: "https://example.test/v1", apiKey: "k" } };

async function withBody(body, fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(body, { status: 200 });
  try { return await fn(); } finally { globalThis.fetch = realFetch; }
}
const chat = (body) => withBody(body, () => chatStream({ model, messages: [{ role: "user", content: "hi" }] }));
const completion = (body) => withBody(body, () => completionStream({ model, prompt: "hi" }));

console.log("\nSSE lines:");

await test("data: with and without the space both parse", () => {
  assert.deepEqual(sseChunk('data: {"a":1}'), { a: 1 });
  assert.deepEqual(sseChunk('data:{"a":1}'), { a: 1 });
  assert.equal(sseChunk("data: [DONE]"), null);
  assert.equal(sseChunk("data:[DONE]"), null);
  assert.equal(sseChunk(": keep-alive"), null);
  assert.equal(sseChunk("event: x"), null);
  assert.equal(sseChunk("data: {broken"), null);
});

await test("a stream sent as data:{...} (no space) is read", async () => {
  const out = await chat(
    `data:${JSON.stringify({ choices: [{ index: 0, delta: { content: "hello" } }] })}\n\n` +
    `data:${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
    "data:[DONE]\n\n",
  );
  assert.equal(out.message.content, "hello");
  assert.equal(out.finishReason, "stop");
});

await test("the last line counts even without a newline after it", async () => {
  const last = await chat(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "hel" } }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "lo" }, finish_reason: "stop" }], usage: { total_tokens: 7 } })}`,
  );
  assert.equal(last.message.content, "hello");
  assert.equal(last.finishReason, "stop");
  assert.equal(last.usage.total_tokens, 7);
  assert.equal((await completion(`data: ${JSON.stringify({ choices: [{ text: "end", finish_reason: "stop" }] })}`)).message.content, "end");
  const { sseEvents } = await import(u("core/provider-anthropic.mjs"));
  const got = [];
  for await (const e of sseEvents(new Response('event: a\r\ndata: {"n":1}\r\n\r\nevent: b\r\ndata: {"n":2}').body)) got.push([e.event, e.data.n]);
  assert.deepEqual(got, [["a", 1], ["b", 2]]);
});

await test("a refused max_output_tokens (Responses API) is lowered and sent again", async () => {
  const sent = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, o) => {
    sent.push(JSON.parse(o.body).max_output_tokens);
    if (sent.length === 1) return new Response(JSON.stringify({ error: { message: "Invalid 'max_output_tokens': integer above maximum value. Expected a value <= 4096, but got 9000 instead." } }), { status: 400 });
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }], usage: {} } })}\n\n`, { status: 200 });
  };
  try {
    let saved = null;
    await chatStream({ model: { key: "o/m", id: "m", maxTokens: 9000, provider: { baseUrl: "https://example.test/v1", apiKey: "k", api: "openai-responses" } }, messages: [{ role: "user", content: "hi" }], onTokenCap: (n) => { saved = n; } });
    assert.deepEqual(sent, [9000, 4096]);
    assert.equal(saved, 4096);
  } finally { globalThis.fetch = realFetch; }
});

console.log("\nerrors inside the stream:");

await test("an error chunk after some content throws, not an empty reply", async () => {
  await assert.rejects(
    chat(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "par" } }] })}\n\n` +
      `data: ${JSON.stringify({ error: { message: "upstream SSE stream failed", code: 502 } })}\n\n`,
    ),
    (e) => {
      assert.match(e.message, /^Provider 502 stream error: upstream SSE stream failed/);
      assert.equal(classifyFailure(e), "server");
      return true;
    },
  );
});

await test("the completions stream throws on an error chunk too", async () => {
  await assert.rejects(
    completion(`data: ${JSON.stringify({ error: { message: "boom" } })}\n\n`),
    /^Error: Provider 500 stream error: boom|Provider 500 stream error: boom/,
  );
});

await test("status: the error's own code, else rate limit 429, overloaded 529, else 500", () => {
  assert.match(streamError({ error: { message: "x", code: 503 } }).message, /^Provider 503 /);
  assert.match(streamError({ error: { message: "x", status: "429" } }).message, /^Provider 429 /);
  assert.match(streamError({ error: { message: "Rate limit exceeded" } }).message, /^Provider 429 /);
  assert.match(streamError({ error: { message: "Model is overloaded" } }).message, /^Provider 529 /);
  assert.match(streamError({ error: { message: "x", code: "server_error" } }).message, /^Provider 500 /);
  assert.match(streamError({ error: "plain string" }).message, /^Provider 500 stream error: plain string/);
  assert.equal(streamError({ choices: [] }), null);
});

await test("a rate-limit error chunk classifies as rate-limit", () => {
  assert.equal(classifyFailure(streamError({ error: { message: "slow down", code: 429 } })), "rate-limit");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
