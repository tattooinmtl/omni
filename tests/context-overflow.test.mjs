// A provider that refuses the request as too long for the model.
//
// Omni compacted only ahead of a request, at a mark computed from the
// configured window. When the window was unknown or wrong, or one step added
// more than the room left, the provider's "maximum context length" 400 was
// not retryable and the turn just ended on it. Now the turn compacts and
// resends the step once; a request that still doesn't fit ends with the
// error. The refusal is not retried or failed over as a server error either.
//
// Run: node tests/context-overflow.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

// Compaction files memory notes from what it drops: keep them out of the
// real Omni home. Set before Omni's modules load.
process.env.OMNI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "omni-overflow-home-"));
const { runTurn } = await import("../src/core/agent.mjs");
const { resolveModel } = await import("../src/core/config.mjs");
const { isContextOverflow, classifyFailure } = await import("../src/core/failover.mjs");
const { COMPACTED_MARKER } = await import("../src/core/compaction.mjs");
const { mockSettings, MockSession } = await import("./_mock-provider.mjs");

let pass = 0, fail = 0;
async function test(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.message}`); fail++; }
}
const err = (m) => new Error(m);

console.log("\nrecognising a too-long refusal:");

await test("the providers' wordings are recognised", () => {
  for (const m of [
    "Provider 400 Bad Request: This model's maximum context length is 128000 tokens. However, you requested 130000 tokens. Please reduce the length of the messages.",
    "Provider 400 Bad Request: context_length_exceeded",
    "Provider 400 Bad Request: prompt is too long: 210000 tokens > 200000 maximum",
    "Provider 400 Bad Request: The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).",
    "Provider 400 Bad Request: the request exceeds the available context size, try increasing it",
    "Provider 400 Bad Request: context window exceeds limit",
    "Provider 413 Payload Too Large: decoded body exceeds 50331648 bytes",
    "Provider 500 stream error: Input is too long for requested model.",
  ]) assert.equal(isContextOverflow(err(m)), true, m);
});

await test("other errors are not", () => {
  for (const m of [
    "Provider 400 Bad Request: invalid params, model[MiniMax-M3] does not support max tokens > 524288",
    "Provider 400 Bad Request: max_tokens is too large: 9000. This model supports at most 4096 completion tokens",
    "Provider 429 Too Many Requests: Request too large for model on tokens per minute (TPM)",
    "Provider 400 Bad Request: Too many tokens, please wait before trying again.",
    "Provider 500 Internal Server Error: upstream failed",
    "fetch failed",
  ]) assert.equal(isContextOverflow(err(m)), false, m);
});

await test("a too-long refusal is not retried as a server error", () => {
  assert.equal(classifyFailure(err("Provider 500 stream error: prompt is too long")), null);
  assert.equal(classifyFailure(err("Provider 500 Internal Server Error: boom")), "server");
});

console.log("\nthe turn compacts and resends:");

// First chat request: 400 too long. Any later one: a short answer.
async function serve(refusals) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      requests.push(parsed);
      if (requests.length <= refusals) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "This model's maximum context length is 32768 tokens. Please reduce the length of the messages.", code: "context_length_exceeded" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "A summary of the earlier work, long enough to be kept as the digest." }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    close: async () => { await new Promise((r) => { server.close(r); server.closeAllConnections(); }); await new Promise((r) => setTimeout(r, 150)); },
  };
}

function longHistory() {
  const m = [];
  for (let i = 0; i < 12; i++) {
    m.push({ role: "user", content: `question ${i} ${"x".repeat(200)}` });
    m.push({ role: "assistant", content: `answer ${i} ${"y".repeat(200)}` });
  }
  m.push({ role: "user", content: "the latest question" });
  return m;
}

await test("one refusal: compacted, resent, and the turn ends normally", async () => {
  const srv = await serve(1);
  try {
    const settings = mockSettings(srv.baseUrl);
    const session = new MockSession();
    const messages = longHistory();
    const before = messages.length;
    await runTurn({ model: resolveModel(settings, "mock/main"), settings, messages, session, maxIterations: 3, diffPreview: false });
    assert.equal(session.records.find((r) => r.type === "error"), undefined, "no error recorded");
    assert.ok(messages.length < before, `history compacted (${before} -> ${messages.length})`);
    const last = srv.requests[srv.requests.length - 1];
    assert.ok(last.messages.some((x) => String(x.content).includes(COMPACTED_MARKER)), "the resent step carries the digest");
    assert.ok(last.messages.length < srv.requests[0].messages.length, "the resent step is shorter");
  } finally { await srv.close(); }
});

await test("still too long after compacting: the turn ends with the error, no loop", async () => {
  const srv = await serve(1000);
  try {
    const settings = mockSettings(srv.baseUrl);
    const session = new MockSession();
    await runTurn({ model: resolveModel(settings, "mock/main"), settings, messages: longHistory(), session, maxIterations: 5, diffPreview: false });
    const e = session.records.find((r) => r.type === "error");
    assert.ok(e && /maximum context length/.test(e.message), "the provider's error is recorded");
    assert.ok(srv.requests.length <= 4, `bounded requests (${srv.requests.length})`);
  } finally { await srv.close(); }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
