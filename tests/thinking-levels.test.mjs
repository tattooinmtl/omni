// Thinking levels a model actually takes.
//
// Every effort went out as low/medium/high, with xhigh always cut to high,
// whatever the model takes: a model that has xhigh never got it, and one
// without "medium" or "low" could be sent a level it refuses. A model (or
// provider) can now list its `reasoningLevels`, and the nearest listed level
// is sent.
//
// A local llama.cpp model's thinking was fixed when the server started, so
// /effort did nothing for it. When the server's chat template reports its
// levels (GET /props → chat_template_caps.reasoning_effort_levels), the
// level now goes with each request, in the template's own switches
// (chat_template_kwargs.enable_thinking / reasoning_effort), and off turns
// thinking off. A server Omni started with a profile's fixed level (Spark)
// keeps it.
//
// Run: node tests/thinking-levels.test.mjs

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
const { effortFor, buildChatBody, chatStream } = await import(u("core/provider.mjs"));
const { buildResponsesBody } = await import(u("core/provider-responses.mjs"));
const extras = await import(u("local/request-extras.mjs"));

console.log("\nthe effort sent for a tier:");

await test("without a list: as before (xhigh goes out as high, off sends none)", () => {
  assert.equal(effortFor("low"), "low");
  assert.equal(effortFor("medium"), "medium");
  assert.equal(effortFor("xhigh"), "high");
  assert.equal(effortFor("extra"), "high");
  assert.equal(effortFor("off"), null);
  assert.equal(effortFor(""), null);
});

await test("with a list: the tier if listed, else the nearest (a tie goes up)", () => {
  assert.equal(effortFor("xhigh", ["low", "medium", "high", "xhigh"]), "xhigh");
  assert.equal(effortFor("medium", ["low", "high"]), "high");
  assert.equal(effortFor("high", ["low", "medium", "xhigh"]), "xhigh");
  assert.equal(effortFor("low", ["medium", "high"]), "medium");
  assert.equal(effortFor("medium", ["low", "xhigh"]), "low");
  assert.equal(effortFor("off", ["low", "high"]), null);
});

const provider = { baseUrl: "https://example.test/v1", apiKey: "k" };

await test("a model's reasoningLevels shape the chat request", () => {
  const body = buildChatBody({ model: { id: "m", maxTokens: 64, reasoning: "xhigh", reasoningLevels: ["low", "medium", "high", "xhigh"], provider }, messages: [] });
  assert.equal(body.reasoning_effort, "xhigh");
  const plain = buildChatBody({ model: { id: "m", maxTokens: 64, reasoning: "xhigh", provider }, messages: [] });
  assert.equal(plain.reasoning_effort, "high");
});

await test("and the Responses request", () => {
  const prov = { ...provider, api: "responses", reasoningParam: "reasoning" };
  const body = buildResponsesBody({ model: { id: "m", maxTokens: 64, reasoning: "xhigh", reasoningLevels: ["medium", "xhigh"], provider: prov }, messages: [{ role: "user", content: "hi" }] });
  assert.equal(body.reasoning.effort, "xhigh");
  const plain = buildResponsesBody({ model: { id: "m", maxTokens: 64, reasoning: "xhigh", provider: prov }, messages: [{ role: "user", content: "hi" }] });
  assert.equal(plain.reasoning.effort, "high");
});

console.log("\nllama.cpp template levels:");

const LOCAL = { baseUrl: "http://127.0.0.1:18080/v1", apiKey: "not-needed", reasoningParam: "none" };
const local = (reasoning, id = "qwen3.8") => ({ key: `local/${id}`, id, maxTokens: 64, reasoning, providerName: "local", provider: LOCAL });

// One fake llama-server: /props reports the template's levels, chat answers.
async function withServer(levels, fn) {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    if (String(url).includes("/props")) {
      return new Response(JSON.stringify({ chat_template_caps: levels ? { reasoning_effort_levels: levels } : {} }), { status: 200 });
    }
    return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
  };
  try { return await fn(seen); } finally { globalThis.fetch = realFetch; extras.clearRequestExtras(); }
}
const chat = (model) => chatStream({ model, messages: [{ role: "user", content: "hi" }] });

await test("the template's levels go with each request; /props is asked once per model", async () => {
  await withServer(["low", "medium", "xhigh"], async (seen) => {
    await chat(local("xhigh"));
    await chat(local("high"));
    const props = seen.filter((s) => s.url.includes("/props"));
    assert.equal(props.length, 1);
    assert.equal(props[0].url, "http://127.0.0.1:18080/props?model=qwen3.8");
    const bodies = seen.filter((s) => s.url.endsWith("/chat/completions")).map((s) => s.body);
    assert.equal(bodies[0].reasoning_effort, "xhigh");
    assert.deepEqual(bodies[0].chat_template_kwargs, { enable_thinking: true, reasoning_effort: "xhigh" });
    assert.equal(bodies[1].reasoning_effort, "xhigh", "high is not offered: the nearest one, xhigh");
  });
});

await test("off turns thinking off through the template", async () => {
  await withServer(["low", "medium", "xhigh"], async (seen) => {
    await chat(local("off"));
    const body = seen.find((s) => s.url.endsWith("/chat/completions")).body;
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    assert.equal(body.reasoning_effort, undefined);
  });
});

await test("a template that reports no levels: nothing is sent, as before", async () => {
  await withServer(null, async (seen) => {
    await chat(local("high"));
    const body = seen.find((s) => s.url.endsWith("/chat/completions")).body;
    assert.equal(body.chat_template_kwargs, undefined);
    assert.equal(body.reasoning_effort, undefined);
  });
});

await test("a server started with a fixed level (Spark's profile) keeps it", async () => {
  await withServer(["low", "high"], async (seen) => {
    extras.setThinkingFixed(LOCAL.baseUrl);
    await chat(local("off", "spark"));
    assert.equal(seen.filter((s) => s.url.includes("/props")).length, 0, "not even asked");
    const body = seen.find((s) => s.url.endsWith("/chat/completions")).body;
    assert.equal(body.chat_template_kwargs, undefined);
  });
});

await test("a remote provider is never asked for /props", async () => {
  await withServer(["low"], async (seen) => {
    await chat({ key: "x/m", id: "m", maxTokens: 64, reasoning: "high", providerName: "x", provider });
    assert.equal(seen.filter((s) => s.url.includes("/props")).length, 0);
  });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
