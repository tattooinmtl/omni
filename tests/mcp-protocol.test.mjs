// MCP protocol revision, tool-list changes and structured results.
//
// Omni asked every server for MCP 2024-11-05 while offering elicitation, a
// 2025-06-18 feature, so a server going by the revision would never send it a
// form. It now asks for the newest revision, goes on in the one the server
// answers with, and names it on every later HTTP request
// (MCP-Protocol-Version). A server's notifications/tools/list_changed was
// ignored, so tools it added later stayed invisible until a reconnect; the
// list is now read again. A result sent only as structuredContent came back
// as raw JSON with its envelope; it is now shown as the structured result.
//
// Run: node tests/mcp-protocol.test.mjs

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
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-mcp-protocol-"));
process.env.OMNI_HOME = home;
const mcp = await import(pathToFileURL(path.join(root, "src/integrations/mcp.mjs")).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A stdio server that answers initialize with 2025-06-18, adds a tool when
// "grow" is called (announcing it with list_changed), and has a tool that
// answers with structuredContent only.
const serverPath = path.join(home, "fake-server.mjs");
fs.writeFileSync(serverPath, `
import readline from "node:readline";
let grown = false;
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id == null) return;
  let result = {};
  if (msg.method === "initialize") result = { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: true } }, asked: msg.params.protocolVersion };
  else if (msg.method === "tools/list") {
    const tools = [{ name: "grow", inputSchema: { type: "object" } }, { name: "structured", inputSchema: { type: "object" } }, { name: "asked", inputSchema: { type: "object" } }];
    if (grown) tools.push({ name: "late", inputSchema: { type: "object" } });
    result = { tools };
  } else if (msg.method === "tools/call") {
    if (msg.params.name === "grow") {
      grown = true;
      result = { content: [{ type: "text", text: "grown" }] };
      send({ id: msg.id, result });
      send({ method: "notifications/tools/list_changed" });
      return;
    }
    if (msg.params.name === "structured") result = { content: [], structuredContent: { temperature: 21.5, unit: "C" } };
    if (msg.params.name === "asked") result = { content: [{ type: "resource_link", uri: "file:///a.txt", name: "a.txt" }] };
  }
  send({ id: msg.id, result });
});
setInterval(() => {}, 1 << 30);
`);

// An HTTP server that records each request's MCP-Protocol-Version header.
const seen = [];
let askedVersion = null;
const httpServer = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => { raw += d; });
  req.on("end", () => {
    const msg = JSON.parse(raw || "{}");
    seen.push({ method: msg.method, version: req.headers["mcp-protocol-version"] || null });
    if (msg.id == null) { res.writeHead(202); res.end(); return; }
    if (msg.method === "initialize") askedVersion = msg.params.protocolVersion;
    const result = msg.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {} }
      : msg.method === "tools/list" ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: "echoed" }] };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
});
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));

mcp.registerMcpProxy({
  servers: {
    fake: { command: process.execPath, args: [serverPath] },
    web: { url: `http://127.0.0.1:${httpServer.address().port}/mcp` },
  },
  settings: { idleTimeout: 10, directTools: false },
  untrusted: new Set(),
});

const toolCount = (name) => mcp.serverStatuses().find((s) => s.name === name).toolCount;

await ok("asks for the newest revision and names the agreed one on later HTTP requests", async () => {
  assert.equal(mcp.MCP_PROTOCOL_VERSION, "2025-11-25");
  assert.equal(mcp.toolResultText(await mcp.callServerTool("web", "echo", {})), "echoed");
  assert.equal(askedVersion, "2025-11-25");
  const init = seen.find((s) => s.method === "initialize");
  assert.equal(init.version, null, "initialize itself carries no version header");
  for (const s of seen.filter((x) => x.method !== "initialize")) assert.equal(s.version, "2025-06-18", s.method);
});

await ok("a tools/list_changed notification reads the tool list again", async () => {
  await mcp.callServerTool("fake", "asked", {});
  assert.equal(toolCount("fake"), 3);
  assert.equal(mcp.toolResultText(await mcp.callServerTool("fake", "grow", {})), "grown");
  for (let i = 0; i < 40 && toolCount("fake") !== 4; i++) await sleep(50);
  assert.equal(toolCount("fake"), 4, "the late tool is listed");
});

await ok("a structuredContent-only result is shown as its JSON", async () => {
  const text = mcp.toolResultText(await mcp.callServerTool("fake", "structured", {}));
  assert.deepEqual(JSON.parse(text), { temperature: 21.5, unit: "C" });
});

await ok("a resource_link names what it links to", async () => {
  assert.equal(mcp.toolResultText(await mcp.callServerTool("fake", "asked", {})), "[resource_link: a.txt file:///a.txt]");
});

mcp.disconnectAll();
await new Promise((r) => { httpServer.close(r); httpServer.closeAllConnections(); });
await sleep(300);
try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* a server may still hold it on Windows */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
