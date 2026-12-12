// Native provider APIs: Anthropic Messages and OpenAI Responses
// (src/core/provider-anthropic.mjs, src/core/provider-responses.mjs, the
// dispatch in src/core/provider.mjs).
//
// Each API is a local mock that speaks its real wire format and keeps every
// request, so the test sees what Omni sent; a whole agent turn (a tool call,
// then an answer) runs against each. No network, no keys.
//
// Run: node tests/provider-apis.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

for (const k of Object.keys(process.env)) if (/^OMNI_.*_KEY\d*$/.test(k)) delete process.env[k];
const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-apis-"));
process.env.OMNI_HOME = home;
const work = path.join(home, "work");
fs.mkdirSync(work);
fs.writeFileSync(path.join(work, "notes.txt"), "hello from the notes\n");
process.chdir(work);
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const provider = await imp("src/core/provider.mjs");
const anth = await imp("src/core/provider-anthropic.mjs");
const resp = await imp("src/core/provider-responses.mjs");
const { runTurn } = await imp("src/core/agent.mjs");
const { resolveModel } = await imp("src/core/config.mjs");

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}

// ── mock Anthropic ───────────────────────────────────────────────────────────
const aSeen = [];
let aMode = "ok";
const anthServer = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => { raw += d; });
  req.on("end", () => {
    aSeen.push({ url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
    if (req.method === "GET" && req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "claude-test-1", display_name: "Claude Test" }], has_more: false }));
      return;
    }
    if (aMode === "overloaded") {
      res.writeHead(529, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }));
      return;
    }
    const body = JSON.parse(raw);
    if (!body.stream) {   // the one-request check
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 1 } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const last = body.messages.at(-1);
    const answering = last.role === "user" && last.content.some((b) => b.type === "tool_result");
    ev("message_start", { message: { id: "msg_2", usage: { input_tokens: 40, output_tokens: 1 } } });
    if (!answering) {
      ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Let me look." } });
      ev("content_block_stop", { index: 0 });
      ev("content_block_start", { index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "read_file", input: {} } });
      ev("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: "{\"path\":" } });
      ev("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: "\"notes.txt\"}" } });
      ev("content_block_stop", { index: 1 });
      ev("message_delta", { delta: { stop_reason: "tool_use" }, usage: { output_tokens: 20 } });
    } else {
      ev("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
      ev("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "the file says hello" } });
      ev("content_block_stop", { index: 0 });
      ev("content_block_start", { index: 1, content_block: { type: "text", text: "" } });
      for (const t of ["The notes ", "say hello."]) ev("content_block_delta", { index: 1, delta: { type: "text_delta", text: t } });
      ev("content_block_stop", { index: 1 });
      ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } });
    }
    ev("message_stop", {});
    res.end();
  });
});

// ── mock OpenAI Responses ────────────────────────────────────────────────────
const rSeen = [];
const respServer = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => { raw += d; });
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : null;
    rSeen.push({ url: req.url, headers: req.headers, body });
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "resp_0", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }] }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const answering = body.input.some((i) => i.type === "function_call_output");
    if (!answering) {
      ev("response.output_item.added", { output_index: 0, item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "read_file", arguments: "" } });
      ev("response.function_call_arguments.delta", { item_id: "fc_1", delta: "{\"path\":\"notes" });
      ev("response.function_call_arguments.delta", { item_id: "fc_1", delta: ".txt\"}" });
      ev("response.output_item.done", { output_index: 0, item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "read_file", arguments: "{\"path\":\"notes.txt\"}" } });
    } else {
      ev("response.reasoning_summary_text.delta", { delta: "checking" });
      for (const t of ["The notes ", "say hello."]) ev("response.output_text.delta", { delta: t });
    }
    ev("response.completed", { response: { status: "completed", usage: { input_tokens: 30, output_tokens: 8, total_tokens: 38 } } });
    res.end();
  });
});

await new Promise((r) => anthServer.listen(0, "127.0.0.1", r));
await new Promise((r) => respServer.listen(0, "127.0.0.1", r));
const settings = {
  reasoning: "off",
  providers: {
    claude: { baseUrl: `http://127.0.0.1:${anthServer.address().port}/v1`, apiKey: "sk-ant-test", api: "anthropic", label: "Claude" },
    oai: { baseUrl: `http://127.0.0.1:${respServer.address().port}/v1`, apiKey: "sk-test", api: "openai-responses", label: "OpenAI" },
  },
  models: {
    "claude/test": { provider: "claude", id: "claude-test-1", maxTokens: 512 },
    "oai/test": { provider: "oai", id: "gpt-test", maxTokens: 512 },
  },
  fallback: { enabled: false },
};
class MockSession { constructor() { this.records = []; this.usage = []; } async append(r) { this.records.push(r); } setContextTokens() {} addCost(u) { this.usage.push(u); } }
async function turn(key) {
  const messages = [{ role: "system", content: "You are a test agent." }, { role: "user", content: "read notes.txt" }];
  const session = new MockSession();
  await runTurn({ model: resolveModel(settings, key), settings, messages, session, maxIterations: 4, diffPreview: false });
  return { messages, session, error: session.records.find((r) => r.type === "error")?.message || null };
}

// ── Anthropic ────────────────────────────────────────────────────────────────
await ok("Anthropic: a whole turn — tool_use streamed in pieces, the result sent back as tool_result, the answer streamed", async () => {
  aSeen.length = 0;
  const { messages, session, error } = await turn("claude/test");
  assert.equal(error, null, error);
  assert.equal(messages.at(-1).content, "The notes say hello.");
  const [first, second] = aSeen.map((s) => s.body);
  assert.equal(aSeen[0].url, "/v1/messages");
  assert.equal(aSeen[0].headers["x-api-key"], "sk-ant-test");
  assert.equal(aSeen[0].headers["anthropic-version"], anth.ANTHROPIC_VERSION);
  assert.equal(aSeen[0].headers.authorization, undefined, "no Bearer for Anthropic");
  assert.equal(first.model, "claude-test-1");
  assert.equal(first.max_tokens, 512);
  assert.equal(first.stream, true);
  assert.match(first.system[0].text, /^You are a test agent\./);
  // Prompt caching: a marker on the system prompt and on the conversation's last block.
  assert.deepEqual(first.system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(second.messages.at(-1).content.at(-1).cache_control, { type: "ephemeral" });
  assert.equal(second.messages.flatMap((m) => m.content).filter((b) => b.cache_control).length, 1, "only the last block of the conversation is marked");
  assert.ok(first.messages.every((m) => m.role !== "system"));
  assert.ok(first.tools.some((t) => t.name === "read_file" && t.input_schema?.type === "object"));
  // The second request carries the call and its result, in Anthropic's shape.
  const asst = second.messages.find((m) => m.role === "assistant");
  assert.deepEqual(asst.content.map((b) => b.type), ["text", "tool_use"]);
  assert.deepEqual(asst.content[1], { type: "tool_use", id: "toolu_1", name: "read_file", input: { path: "notes.txt" } });
  const result = second.messages.at(-1);
  assert.equal(result.role, "user");
  assert.equal(result.content[0].type, "tool_result");
  assert.equal(result.content[0].tool_use_id, "toolu_1");
  assert.match(result.content[0].content, /hello from the notes/);
  assert.ok(session.usage.some((u) => u.prompt_tokens === 40 && u.completion_tokens === 20));
});

await ok("Anthropic: think text from earlier replies isn't sent back, and roles alternate", () => {
  const { system, messages } = anth.toAnthropicMessages([
    { role: "system", content: "A" }, { role: "system", content: "B" },
    { role: "user", content: "hi" }, { role: "user", content: [{ type: "text", text: "and" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
    { role: "assistant", content: "<think>secret</think>Sure.", tool_calls: [{ id: "t1", function: { name: "x", arguments: "{bad json" } }, { id: "t2", function: { name: "y", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t1", content: "ERROR: nope" }, { role: "tool", tool_call_id: "t2", content: "fine" },
  ]);
  assert.equal(system, "A\n\nB");
  assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "user"]);
  assert.deepEqual(messages[0].content.map((b) => b.type), ["text", "text", "image"]);
  assert.deepEqual(messages[0].content[2].source, { type: "base64", media_type: "image/png", data: "AAAA" });
  assert.equal(messages[1].content[0].text, "Sure.");
  assert.deepEqual(messages[1].content[1].input, {}, "bad JSON arguments become {}");
  assert.equal(messages[2].content.length, 2, "two tool results, one user message");
  assert.equal(messages[2].content[0].is_error, true);
  assert.equal(anth.toAnthropicMessages([{ role: "assistant", content: "x" }]).messages[0].role, "user", "it opens with the user");
});

await ok("Anthropic: a 529 Overloaded is a server error the fallback chain acts on", async () => {
  aMode = "overloaded";
  try {
    const { error } = await turn("claude/test");
    assert.match(error || "", /^Provider 529/);
    const { classifyFailure } = await imp("src/core/failover.mjs");
    assert.equal(classifyFailure(new Error(error)), "server");
  } finally { aMode = "ok"; }
});

await ok("Anthropic: model listing and the one-request check use its headers and endpoints", async () => {
  aSeen.length = 0;
  const list = await provider.listProviderModels(settings.providers.claude);
  assert.deepEqual(list, ["claude-test-1"]);
  assert.equal(aSeen[0].headers["x-api-key"], "sk-ant-test");
  const probe = await provider.probeModel(resolveModel(settings, "claude/test"));
  assert.equal(probe.ok, true, probe.message);
  assert.equal(aSeen[1].url, "/v1/messages");
  assert.equal(aSeen[1].body.max_tokens, 8);
});

await ok("a provider on api.anthropic.com is treated as Anthropic even without api set (older settings)", () => {
  assert.equal(provider.apiKind({ baseUrl: "https://api.anthropic.com/v1" }), "anthropic");
  assert.equal(provider.apiKind({ baseUrl: "https://openrouter.ai/api/v1" }), "chat");
  assert.equal(provider.apiKind({ baseUrl: "https://x/v1", api: "openai-responses" }), "responses");
  assert.equal(provider.apiKind({ baseUrl: "https://x/v1", api: "anthropic-messages" }), "anthropic");
  const h = provider.authHeaders({ baseUrl: "https://api.anthropic.com/v1", apiKey: "k" });
  assert.equal(h["x-api-key"], "k");
  assert.equal(h.Authorization, undefined);
});

await ok("an older settings.json's claude provider (\"needs proxy\") is moved to the native API", async () => {
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({
    providers: {
      claude: { baseUrl: "https://api.anthropic.com/v1", apiKey: "", label: "Claude (Anthropic — needs proxy)", reasoningParam: "none" },
      myproxy: { baseUrl: "https://my-proxy.example/v1", apiKey: "", label: "Mine" },
    },
  }));
  const { loadSettings } = await imp("src/core/config.mjs");
  const s = await loadSettings();
  assert.equal(s.providers.claude.api, "anthropic");
  assert.equal(s.providers.claude.label, "Claude (Anthropic)");
  assert.equal(s.providers.myproxy.api, undefined, "a provider elsewhere is left alone");
});

// ── OpenAI Responses ─────────────────────────────────────────────────────────
await ok("Responses: a whole turn — function_call streamed in pieces, the output sent back, the answer streamed", async () => {
  rSeen.length = 0;
  const { messages, session, error } = await turn("oai/test");
  assert.equal(error, null, error);
  assert.equal(messages.at(-1).content, "The notes say hello.");
  assert.equal(rSeen[0].url, "/v1/responses");
  assert.equal(rSeen[0].headers.authorization, "Bearer sk-test");
  const [first, second] = rSeen.map((s) => s.body);
  assert.match(first.instructions, /^You are a test agent\./);
  assert.equal(first.store, false);
  assert.equal(first.max_output_tokens, 512);
  assert.deepEqual(first.input, [{ role: "user", content: [{ type: "input_text", text: "read notes.txt" }] }]);
  assert.ok(first.tools.some((t) => t.type === "function" && t.name === "read_file" && t.parameters));
  const call = second.input.find((i) => i.type === "function_call");
  assert.deepEqual(call, { type: "function_call", call_id: "call_1", name: "read_file", arguments: "{\"path\":\"notes.txt\"}" });
  const out = second.input.find((i) => i.type === "function_call_output");
  assert.equal(out.call_id, "call_1");
  assert.match(out.output, /hello from the notes/);
  assert.ok(session.usage.some((u) => u.prompt_tokens === 30 && u.total_tokens === 38));
});

await ok("Responses: reasoning is asked for only when the provider takes it", () => {
  const m = { id: "o", maxTokens: 100, reasoning: "high", provider: { reasoningParam: "reasoning_effort" } };
  assert.deepEqual(resp.buildResponsesBody({ model: m, messages: [{ role: "user", content: "x" }] }).reasoning, { effort: "high", summary: "auto" });
  const plain = resp.buildResponsesBody({ model: { ...m, provider: { reasoningParam: "none" } }, messages: [{ role: "user", content: "x" }] });
  assert.equal(plain.reasoning, undefined);
  assert.equal(plain.temperature, 0.2);
});

await ok("Responses: the one-request check posts to /responses", async () => {
  rSeen.length = 0;
  const probe = await provider.probeModel(resolveModel(settings, "oai/test"));
  assert.equal(probe.ok, true, probe.message);
  assert.equal(rSeen[0].url, "/v1/responses");
  assert.equal(rSeen[0].body.max_output_tokens, 16);
});

anthServer.close();
respServer.close();
process.chdir(root);
try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
