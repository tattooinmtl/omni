// An MCP server reached over HTTP that never answers a tool call ends with
// "timed out", like a stdio server, instead of hanging the turn forever
// (2026-12-13).
//
// Run: node tests/mcp-http-timeout.test.mjs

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

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-mcp-timeout-"));
process.env.OMNI_HOME = home;
process.env.OMNI_MCP_RPC_TIMEOUT_MS = "500";
const mcp = await import(pathToFileURL(path.join(root, "src/integrations/mcp.mjs")).href);

const hung = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => { raw += d; });
  req.on("end", () => {
    const msg = JSON.parse(raw || "{}");
    if (msg.id == null) { res.writeHead(202); res.end(); return; }
    if (msg.method === "tools/call") { hung.push(res); return; } // never answers
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: msg.method === "tools/list"
      ? { tools: [{ name: "slow", description: "never answers", inputSchema: { type: "object", properties: {} } }] }
      : { protocolVersion: "2024-11-05", capabilities: {} } }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
mcp.registerMcpProxy({
  servers: { stuck: { url: `http://127.0.0.1:${server.address().port}/mcp` } },
  settings: { idleTimeout: 10, directTools: false },
  untrusted: new Set(),
});

await ok("a tool call the HTTP server never answers times out", async () => {
  const t0 = Date.now();
  await assert.rejects(mcp.callServerTool("stuck", "slow", {}), /timed out/);
  assert.ok(Date.now() - t0 < 5000, "gave up within the limit");
});

mcp.disconnectAll();
for (const res of hung) res.destroy();
await new Promise((r) => { server.close(r); server.closeAllConnections(); });
await new Promise((r) => setTimeout(r, 150));
fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
