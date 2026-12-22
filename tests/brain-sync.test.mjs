// Optional sync of Omni's brain into omni.brains (src/core/brain/sync.mjs),
// against a fake omni.brains speaking HTTP MCP with the reply shapes the real
// one gives (put_pages: state/terminal/pages[].state; add_link: {status:"ok"},
// page_not_found for a missing page). Pins:
//   - off by default; nothing is sent while off, not connected or down
//   - each node becomes omni/<category>/<id> with its label, text and tags
//   - only new or changed nodes are sent; links only between sent pages
//   - a failed or uncommitted page is sent again next run
//   - a brain write starts a sync by itself when sync is on
//   - /brain sync on|off|now|status and the /brain status line
// Run: node tests/brain-sync.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-brain-sync-"));
process.env.OMNI_HOME = home;
process.env.OMNI_BRAIN_SYNC_MS = "150";

const store = await import("../src/core/brain/store.mjs");
const sync = await import("../src/core/brain/sync.mjs");
const bridge = await import("../src/integrations/omnibrains.mjs");
const { brainCommand } = await import("../src/cli/brain.mjs");

let pass = 0, fail = 0;
async function test(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

// ---- the fake omni.brains ----------------------------------------------------
const fake = { calls: [], pages: new Map(), links: [], failPut: false, uncommitted: new Set(), pendingOnce: false, batches: new Map() };
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => r(b)); });
const reply = (res, status, obj) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(obj));
const text = (v) => ({ content: [{ type: "text", text: JSON.stringify(v) }] });
const err = (code, message) => ({ isError: true, ...text({ error: code, code, message }) });
function call(name, a) {
  fake.calls.push({ name, args: a });
  if (name === "get_brain_identity") return text({ version: "0.0.0-fake", engine: "pglite", page_count: fake.pages.size, chunk_count: 0 });
  if (name === "put_pages") {
    if (fake.failPut) return err("internal", "disk full");
    if (!a.pages) return text(fake.batches.get(a.request_id));          // read back a batch
    const rows = a.pages.map((p, index) => {
      if (fake.uncommitted.has(p.slug)) return { index, slug: p.slug, state: "failed" };
      fake.pages.set(p.slug, p.content);
      return { index, slug: p.slug, state: "committed", status: "created_or_updated" };
    });
    const done = { batch_request_id: a.request_id, state: "committed", terminal: true, next: { action: "done" }, pages: rows };
    fake.batches.set(a.request_id, done);
    if (fake.pendingOnce) { fake.pendingOnce = false; return text({ batch_request_id: a.request_id, state: "pending", terminal: false, retry_after_ms: 10, pages: [] }); }
    return text(done);
  }
  if (name === "add_link") {
    if (!fake.pages.has(a.from) || !fake.pages.has(a.to)) return err("page_not_found", `add_link to page "${a.to}" was not found`);
    fake.links.push(a);
    return text({ status: "ok" });
  }
  return err("unknown", "unknown tool " + name);
}
let base = "";
let up = true;
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, base);
  if (u.pathname === "/health") return up ? reply(res, 200, { status: "ok" }) : reply(res, 503, {});
  if (req.method === "DELETE") return res.writeHead(200).end();
  const msg = JSON.parse((await readBody(req)) || "{}");
  if (msg.id == null) return res.writeHead(202).end();
  let result = {};
  if (msg.method === "initialize") result = { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "omni.brains" } };
  else if (msg.method === "tools/list") result = { tools: ["get_brain_identity", "put_pages", "add_link"].map((n) => ({ name: n, inputSchema: { type: "object" } })) };
  else if (msg.method === "tools/call") result = call(msg.params.name, msg.params.arguments || {});
  reply(res, 200, { jsonrpc: "2.0", id: msg.id, result });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
base = `http://localhost:${server.address().port}`;

async function captured(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(" ").replace(/\x1b\[[0-9;]*m/g, ""));
  try { await fn(); } finally { console.log = orig; }
  return lines.join("\n");
}
const callsOf = (name) => fake.calls.filter((c) => c.name === name);
const reset = () => { fake.calls.length = 0; fake.failPut = false; fake.uncommitted.clear(); fake.pendingOnce = false; };

// A small brain: a session, a memory learned in it, a plan.
const session = store.putNode({ id: "session-20261212-abc", category: "session", label: "session abc", body: "cwd C:\\work" });
const memory = store.putNode({ id: "memory-tabs", category: "memory", label: "Prefers tabs", body: "The user prefers tabs over spaces.", tags: ["Style"], links: [{ target: session.id, kind: "learned in" }] });
store.putNode({ id: "plan-ship", category: "plan", label: "Ship: it", body: "1. build\n2. ship", links: [{ target: session.id, kind: "planned in" }] });

console.log("\npages:");

await test("a node becomes omni/<category>/<id> with its title, tags, ids and text", () => {
  const p = sync.pageFor(store.getNode("memory-tabs"));
  assert.equal(p.slug, "omni/memory/memory-tabs");
  assert.match(p.content, /^---\ntitle: "Prefers tabs"\ntype: note\ntags: \[omni, omni-memory, style\]\nomni_id: "memory-tabs"\nomni_category: memory\n/);
  assert.match(p.content, /\n# Prefers tabs\n\nThe user prefers tabs over spaces\.\n$/);
  assert.equal(sync.slugFor({ id: "todo-project-C--Users-x-T001", category: "todo" }), "omni/todo/todo-project-c-users-x-t001");
  const long = "todo-project-" + "a".repeat(130);
  const a = sync.slugFor({ id: long + "-T001", category: "todo" }), b = sync.slugFor({ id: long + "-T002", category: "todo" });
  assert.notEqual(a, b, "two long ids that start the same way get their own pages");
  assert.ok(a.length - "omni/todo/".length <= 120, "a long id's slug stays within 120 characters");
  assert.equal(a, sync.slugFor({ id: long + "-T001", category: "todo" }), "the same id always gets the same page");
  assert.match(sync.pageFor({ id: "plan-x", category: "plan", label: 'say "hi": now', body: "" }).content, /title: "say \\"hi\\": now"/, "titles are quoted safely");
});

console.log("\nwhen nothing is sent:");

await test("sync is off by default and an automatic run sends nothing", async () => {
  reset();
  assert.equal(sync.syncStatus().enabled, false);
  const r = await sync.runSync();
  assert.match(r.skipped, /sync is off/);
  assert.equal(fake.calls.length, 0);
});

await test("not connected to omni.brains: skipped", async () => {
  const r = await sync.runSync({ force: true });
  assert.match(r.skipped, /isn't connected/);
});

await bridge.connectBrain({ url: base, spawnImpl: () => { throw new Error("must not start a server"); } });

await test("omni.brains not answering: skipped, never started", async () => {
  reset();
  up = false;
  try {
    const r = await sync.runSync({ force: true });
    assert.match(r.skipped, /isn't answering/);
    assert.equal(fake.calls.length, 0);
  } finally { up = true; }
});

console.log("\nsyncing:");

await test("/brain sync on, then now: every node as a page, every link after its pages", async () => {
  sync.resetSyncForTests();
  const on = await captured(() => brainCommand({}, "sync on"));
  assert.match(on, /sync on: Omni's brain is copied to omni\.brains at http:\/\/localhost:\d+/);
  await new Promise((r) => setTimeout(r, 1200)); // turning it on starts a first run
  reset();
  const out = await captured(() => brainCommand({}, "sync now"));
  const total = fake.pages.size;
  assert.ok(fake.pages.has("omni/memory/memory-tabs") && fake.pages.has("omni/session/session-20261212-abc") && fake.pages.has("omni/plan/plan-ship"));
  assert.equal(total, 3);
  assert.match(out, /synced 0 pages and 0 links|synced \d+ pages/);
  const learned = fake.links.find((l) => l.from === "omni/memory/memory-tabs" && l.to === "omni/session/session-20261212-abc");
  assert.equal(learned?.context, "learned in");
  assert.equal(learned?.link_source, "omni");
  assert.equal(fake.links.length, 2);
});

await test("the next run sends nothing; a changed node is sent again, alone", async () => {
  reset();
  let r = await sync.runSync();
  assert.deepEqual([r.ok, r.pages, r.links], [true, 0, 0]);
  assert.equal(callsOf("put_pages").length, 0);
  await new Promise((res) => setTimeout(res, 5));
  store.putNode({ id: "memory-tabs", category: "memory", label: "Prefers tabs", body: "Tabs, width 4." });
  sync.resetSyncForTests(); // the write scheduled an automatic run; run by hand instead
  reset();
  r = await sync.runSync();
  assert.equal(r.pages, 1);
  const sent = callsOf("put_pages")[0].args;
  assert.equal(sent.pages.length, 1);
  assert.match(sent.request_id, /^[0-9a-f-]{36}$/);
  assert.match(fake.pages.get("omni/memory/memory-tabs"), /Tabs, width 4\./);
});

await test("a batch still committing is read back until it lands", async () => {
  store.putNode({ id: "memory-late", category: "memory", label: "late", body: "late one" });
  sync.resetSyncForTests();
  reset();
  fake.pendingOnce = true;
  const r = await sync.runSync();
  assert.equal(r.pages, 1);
  const puts = callsOf("put_pages");
  assert.equal(puts.length, 2);
  assert.equal(puts[1].args.request_id, puts[0].args.request_id);
  assert.equal(puts[1].args.pages, undefined, "the read-back resends no content");
});

console.log("\nfailures:");

await test("a failed write is kept for /brain sync status and sent again next run", async () => {
  store.putNode({ id: "memory-retry", category: "memory", label: "retry me", body: "x" });
  sync.resetSyncForTests();
  reset();
  fake.failPut = true;
  const r = await sync.runSync();
  assert.equal(r.ok, false);
  assert.match(r.error, /disk full/);
  const st = await captured(() => brainCommand({}, "sync status"));
  assert.match(st, /sync to omni\.brains: on · .* 1 waiting · last run failed: .*disk full/);
  fake.failPut = false;
  const again = await sync.runSync();
  assert.equal(again.pages, 1);
  assert.equal(sync.syncStatus().pending, 0);
});

await test("turning sync off while a run is going keeps it off", async () => {
  sync.setSyncEnabled(true);
  store.putNode({ id: "memory-midrun", category: "memory", label: "Mid run", body: "x" });
  const r = await sync.runSync({ healthy: async () => true, tool: async (name, a) => {
    sync.setSyncEnabled(false);
    return { json: name === "put_pages" ? { terminal: true, pages: a.pages.map((p) => ({ slug: p.slug, state: "committed" })) } : { status: "ok" } };
  } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(sync.syncStatus().enabled, false);
  assert.equal(sync.syncStatus().pending, 0, "what was sent is still remembered");
  sync.setSyncEnabled(true); // as it was, for the tests below
});

await test("a page omni.brains didn't commit stays waiting", async () => {
  store.putNode({ id: "memory-stuck", category: "memory", label: "stuck", body: "x" });
  sync.resetSyncForTests();
  reset();
  fake.uncommitted.add("omni/memory/memory-stuck");
  const r = await sync.runSync();
  assert.equal(r.pages, 0);
  assert.equal(r.left, 1);
  fake.uncommitted.clear();
  assert.equal((await sync.runSync()).pages, 1);
});

await test("a page lost on the omni.brains side is sent again with its link", async () => {
  store.link("memory-late", "memory-stuck", "related");
  fake.pages.delete("omni/memory/memory-stuck");
  sync.resetSyncForTests();
  reset();
  const r = await sync.runSync();
  assert.equal(r.ok, true);
  assert.equal(sync.syncStatus().pending, 2, "both ends are queued again");
  const r2 = await sync.runSync();
  assert.equal(r2.pages, 2);
  assert.equal(r2.links, 1);
  assert.ok(fake.links.some((l) => l.from === "omni/memory/memory-late" && l.to === "omni/memory/memory-stuck"));
});

console.log("\nautomatic:");

await test("with sync on, a brain write is copied by itself shortly after", async () => {
  sync.resetSyncForTests();
  reset();
  store.putNode({ id: "summary-auto", category: "summary", label: "auto", body: "a digest" });
  for (let i = 0; i < 40 && !fake.pages.has("omni/summary/summary-auto"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(fake.pages.has("omni/summary/summary-auto"));
});

await test("/brain status shows the sync line; /brain sync off stops it", async () => {
  const st = await captured(() => brainCommand({}, "status"));
  assert.match(st, /Omni brain: \d+ nodes/);
  assert.match(st, /sync to omni\.brains: on · \d+ pages, \d+ links copied · 0 waiting/);
  const off = await captured(() => brainCommand({}, "sync off"));
  assert.match(off, /sync off/);
  sync.resetSyncForTests();
  reset();
  store.putNode({ id: "memory-after-off", category: "memory", label: "after", body: "x" });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(callsOf("put_pages").length, 0);
  assert.match(await captured(() => brainCommand({}, "sync")), /sync to omni\.brains: off/);
});

sync.resetSyncForTests();
server.close();
fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
