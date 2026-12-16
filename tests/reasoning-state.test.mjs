// Reasoning state that has to survive to the next request: Gemini's thought
// signature on a tool call (extra_content), OpenRouter's `reasoning` text
// field and its `reasoning_details` entries.
//
// The chat stream reader rebuilt each tool call from id, name and arguments
// only, so Gemini 3's thought signature was lost and its next request could be
// refused. It read reasoning only from `reasoning_content`, so OpenRouter's
// `reasoning` never showed and `reasoning_details` (signed thinking) never
// went back. These are now kept, and sent back only to the endpoint that
// produced them.
//
// Run: node tests/reasoning-state.test.mjs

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
const { chatStream, buildChatBody, mergeReasoningDetails, applyReasoningOrigin } = await import(u("core/provider.mjs"));

const GEMINI = { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", apiKey: "k" };
const OPENROUTER = { baseUrl: "https://openrouter.ai/api/v1", apiKey: "k" };
const OTHER = { baseUrl: "https://example.test/v1", apiKey: "k" };

async function stream(chunks, provider) {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(body, { status: 200 });
  const tokens = [];
  try {
    const out = await chatStream({
      model: { key: "t/m", id: "m", maxTokens: 64, provider },
      messages: [{ role: "user", content: "hi" }],
      onToken: (t) => tokens.push(t),
    });
    return { ...out, streamed: tokens.join("") };
  } finally {
    globalThis.fetch = realFetch;
  }
}
const delta = (d, finish = null) => ({ choices: [{ index: 0, delta: d, finish_reason: finish }] });

console.log("\nGemini thought signatures:");

await test("extra_content on a streamed tool call is kept, with its origin", async () => {
  const out = await stream([
    delta({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "read_file", arguments: "" }, extra_content: { google: { thought_signature: "SIG==" } } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: "{\"path\":\"a\"}" } }] }),
    delta({}, "tool_calls"),
  ], GEMINI);
  const tc = out.message.tool_calls[0];
  assert.equal(tc.function.arguments, "{\"path\":\"a\"}");
  assert.deepEqual(tc.extra_content, { google: { thought_signature: "SIG==" } });
  assert.equal(out.message.reasoning_origin, "https://generativelanguage.googleapis.com/v1beta/openai");
});

await test("a reply with no reasoning state gets no origin", async () => {
  const out = await stream([delta({ content: "ok" }), delta({}, "stop")], OTHER);
  assert.equal(out.message.reasoning_origin, undefined);
});

const history = [
  { role: "user", content: "hi" },
  {
    role: "assistant", content: "", reasoning_origin: "https://generativelanguage.googleapis.com/v1beta/openai",
    reasoning_details: [{ type: "reasoning.text", text: "t" }],
    tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" }, extra_content: { google: { thought_signature: "SIG==" } } }],
  },
  { role: "tool", tool_call_id: "c1", content: "done" },
];

await test("the signature goes back to the endpoint it came from (origin field stripped)", () => {
  const body = buildChatBody({ model: { id: "m", maxTokens: 64, provider: GEMINI }, messages: history });
  const a = body.messages.find((m) => m.role === "assistant");
  assert.equal(a.reasoning_origin, undefined);
  assert.deepEqual(a.tool_calls[0].extra_content, { google: { thought_signature: "SIG==" } });
  assert.deepEqual(a.reasoning_details, [{ type: "reasoning.text", text: "t" }]);
});

await test("another provider gets neither field", () => {
  const body = buildChatBody({ model: { id: "m", maxTokens: 64, provider: OTHER }, messages: history });
  const a = body.messages.find((m) => m.role === "assistant");
  assert.equal(a.reasoning_origin, undefined);
  assert.equal(a.reasoning_details, undefined);
  assert.equal(a.tool_calls[0].extra_content, undefined);
  assert.equal(a.tool_calls[0].function.name, "f");
});

await test("history itself is not changed", () => {
  applyReasoningOrigin(history, OTHER);
  assert.ok(history[1].reasoning_origin);
  assert.ok(history[1].tool_calls[0].extra_content);
});

console.log("\nOpenRouter reasoning:");

await test("delta.reasoning is shown and stored like reasoning_content", async () => {
  const out = await stream([delta({ reasoning: "think " }), delta({ reasoning: "more" }), delta({ content: "answer" }), delta({}, "stop")], OPENROUTER);
  assert.equal(out.streamed, "<think>think more</think>answer");
  assert.equal(out.message.reasoning_content, "think more");
});

await test("a provider sending both fields is read once", async () => {
  const out = await stream([delta({ reasoning_content: "x", reasoning: "x" }), delta({ content: "y" })], OPENROUTER);
  assert.equal(out.message.reasoning_content, "x");
});

await test("reasoning_details pieces merge by index and keep the signature", async () => {
  const out = await stream([
    delta({ reasoning: "a", reasoning_details: [{ type: "reasoning.text", text: "a", index: 0, format: "anthropic-claude-v1" }] }),
    delta({ reasoning: "b", reasoning_details: [{ type: "reasoning.text", text: "b", index: 0 }] }),
    delta({ reasoning_details: [{ type: "reasoning.text", signature: "S1", index: 0 }] }),
    delta({ reasoning_details: [{ type: "reasoning.encrypted", data: "ENC", index: 1 }] }),
    delta({ content: "done" }),
    delta({}, "stop"),
  ], OPENROUTER);
  assert.deepEqual(out.message.reasoning_details, [
    { type: "reasoning.text", text: "ab", index: 0, format: "anthropic-claude-v1", signature: "S1" },
    { type: "reasoning.encrypted", data: "ENC", index: 1 },
  ]);
  assert.equal(out.message.reasoning_origin, "https://openrouter.ai/api/v1");
});

await test("pieces without an index merge only into the same type and id", () => {
  const d = mergeReasoningDetails([], [
    { type: "reasoning.text", text: "a", id: "r1" },
    { type: "reasoning.text", text: "b" },
    { type: "reasoning.summary", summary: "s" },
    { type: "reasoning.text", text: "c", id: "r2" },
  ]);
  assert.deepEqual(d, [
    { type: "reasoning.text", text: "ab", id: "r1" },
    { type: "reasoning.summary", summary: "s" },
    { type: "reasoning.text", text: "c", id: "r2" },
  ]);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
