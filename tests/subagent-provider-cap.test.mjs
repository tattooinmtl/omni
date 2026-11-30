// A sub-agent's step budget is its provider's cap, not a flat 40.
// Before 3.6.54 every sub-agent stopped at 40 steps, so a MiniMax sub-agent
// stopped at 40 tool calls even though MiniMax's cap is 200. A local mock
// server stands in for each provider (no real calls) and asks for a tool on
// every request; we count how many requests the sub-agent makes before it
// stops. Also checks a router persona (coding = 30) no longer lowers the cap.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.message}`); fail++; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "omni-subagent-cap-"));
process.env.OMNI_HOME = tmpHome;

const u = (p) => pathToFileURL(path.join(root, "src", p)).href;
const { runTool, tools, impl } = await import(u("tools/index.mjs"));
const { saveSettings, loadSettings, resolveModel, Session } = await import(u("core/config.mjs"));
const { runTurn } = await import(u("core/agent.mjs"));

// Every request answers with one call to cap_probe; requests are counted per model id.
const counts = {};
let seq = 0;
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => { body += d; });
  req.on("end", () => {
    let model = "unknown";
    try { model = JSON.parse(body).model || "unknown"; } catch {}
    counts[model] = (counts[model] || 0) + 1;
    const n = ++seq;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const call = { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${n}`, type: "function", function: { name: "cap_probe", arguments: JSON.stringify({ n }) } }] }, finish_reason: null }] };
    const stop = { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
    res.write(`data: ${JSON.stringify(call)}\n\n`);
    res.write(`data: ${JSON.stringify(stop)}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

tools.push({ type: "function", function: { name: "cap_probe", description: "Test-only probe.", parameters: { type: "object", properties: { n: { type: "number" } } } } });
impl.cap_probe = (args) => `probe ${args?.n}`;

const settings = await loadSettings();
// No maxToolIterations on these entries: the cap comes from the provider name.
settings.providers["minimax-mock"] = { baseUrl, apiKey: "k-test" };
settings.providers["nvidia-mock"] = { baseUrl, apiKey: "k-test" };
settings.models["minimax-mock/m"] = { provider: "minimax-mock", id: "mm-model", maxTokens: 512 };
settings.models["nvidia-mock/m"] = { provider: "nvidia-mock", id: "nv-model", maxTokens: 512 };
settings.defaultModel = "minimax-mock/m";
delete settings.subagents?.maxSteps;
await saveSettings(settings);

async function runSubAgent(model) {
  const msg = await runTool("spawn_agent", { prompt: "keep calling cap_probe", model }, { permissions: { "*": "allow" }, confirmTool: null });
  const id = /spawned (A\d+)/.exec(msg)?.[1];
  assert.ok(id, `spawn failed: ${msg}`);
  let status = "";
  for (let i = 0; i < 1200; i++) {
    status = await runTool("agent_status", { id });
    if (!status.includes("[running]")) break;
    await sleep(50);
  }
  return status;
}

await ok("a MiniMax sub-agent runs 200 steps, not 40", async () => {
  const status = await runSubAgent("minimax-mock/m");
  assert.equal(counts["mm-model"], 200, `requests: ${counts["mm-model"]}\n${status.slice(0, 300)}`);
  assert.match(status, /stopped after 200 steps/);
});

await ok("an nvidia sub-agent keeps nvidia's 40", async () => {
  const status = await runSubAgent("nvidia-mock/m");
  assert.equal(counts["nv-model"], 40, `requests: ${counts["nv-model"]}\n${status.slice(0, 300)}`);
});

await ok("a router persona (coding = 30) does not lower MiniMax's 200", async () => {
  const before = counts["mm-model"];
  const model = resolveModel(settings, "minimax-mock/m");
  const { PERSONAS } = await import(u("integrations/router.mjs"));
  const messages = [{ role: "system", content: "S" }, { role: "user", content: "go" }];
  const session = new Session({ kind: "subagent" });
  await runTurn({ model, settings, messages, session, maxIterations: model.maxToolIterations, persona: PERSONAS.coding, diffPreview: false, permissions: { "*": "allow" } });
  assert.equal(counts["mm-model"] - before, 200, `requests: ${counts["mm-model"] - before}`);
});

await new Promise((resolve) => server.close(resolve));
try { fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
catch (e) { console.log(`  (temp cleanup left ${tmpHome}: ${e.code || e.message})`); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
