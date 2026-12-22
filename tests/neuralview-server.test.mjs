// The /brain view server (src/local/neuralview-server.mjs): it answers only
// localhost with this run's key, serves Omni's brain as a graph, and streams
// the activity the page animates (and nothing else from the bus).
//
// Run: node tests/neuralview-server.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function test(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const u = (p) => pathToFileURL(path.join(here, "..", "src", p)).href;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-nv-"));
process.env.OMNI_HOME = home;
const brain = await import(u("core/brain/store.mjs"));
const { publishActivity } = await import(u("local/activity-bus.mjs"));
const nv = await import(u("local/neuralview-server.mjs"));
const { PAGE } = await import(u("local/neuralview-page.mjs"));

function get(port, p, { host = "localhost" } = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: p, headers: { host: `${host}:${port}` } }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on("error", reject);
  });
}

// Reads the event stream until `until(events)` is true.
function stream(port, key, until, trigger) {
  return new Promise((resolve, reject) => {
    const events = [];
    const req = http.get({ host: "127.0.0.1", port, path: `/api/events?k=${key}`, headers: { host: "localhost" } }, (res) => {
      let buf = "";
      res.on("data", (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = chunk.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          const ev = JSON.parse(line.slice(6));
          events.push(ev);
          if (ev.kind === "_replay_end") trigger?.();
          if (until(events)) { req.destroy(); resolve(events); }
        }
      });
    });
    req.on("error", (e) => { if (e.code !== "ECONNRESET") reject(e); });
    setTimeout(() => { req.destroy(); reject(new Error("stream timed out; got " + JSON.stringify(events.map((e) => e.kind)))); }, 3000);
  });
}

console.log("\nserver guards:");

brain.putNode({ id: "memory-tabs", category: "memory", label: "prefers tabs", body: "The user prefers tabs over spaces." });
brain.putNode({ id: "plan-x", category: "plan", label: "ship it", body: "1. build\n2. ship", links: [{ target: "memory-tabs", kind: "uses" }] });

const st = await nv.startNeuralView({ port: 0 });
const port = st.port;
const key = new URL(st.url).searchParams.get("k");

await test("starts on 127.0.0.1 with a per-run key in its URL", () => {
  assert.equal(st.running, true);
  assert.match(st.url, /^http:\/\/localhost:\d+\/\?k=[0-9a-f]{32}$/);
});

// new URL("//") throws. It ran before the key check and outside any try, so
// any page or program on this PC could end the Omni session with one request.
await test("an address that isn't one gets a 400, and the server lives on", async () => {
  for (const p of ["//", "//?k=" + key, "http://[", "/\\\\"]) {
    const r = await get(port, p);
    assert.ok(r.status === 400 || r.status === 403, `${p}: ${r.status}`);
  }
  assert.equal((await get(port, "//")).status, 400);
  assert.equal((await get(port, `/?k=${key}`)).status, 200, "still serving");
});

await test("a second start shares the running server", async () => {
  const again = await nv.startNeuralView({ port: 0 });
  assert.equal(again.url, st.url);
});

await test("requests without the key, or with a wrong one, are refused", async () => {
  assert.equal((await get(port, "/")).status, 403);
  assert.equal((await get(port, "/api/graph")).status, 403);
  assert.equal((await get(port, "/api/graph?k=nope")).status, 403);
  assert.equal((await get(port, "/api/events")).status, 403);
});

await test("a Host that isn't localhost is refused even with the key (DNS rebinding)", async () => {
  const r = await get(port, `/api/graph?k=${key}`, { host: "evil.example" });
  assert.equal(r.status, 403);
  assert.equal((await get(port, `/api/graph?k=${key}`, { host: "127.0.0.1" })).status, 200);
});

await test("the page comes with a strict content policy and no outside resources", async () => {
  const r = await get(port, `/?k=${key}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers["content-security-policy"], nv.PAGE_CSP);
  assert.match(nv.PAGE_CSP, /connect-src 'self'/);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.body, PAGE);
  assert.doesNotMatch(PAGE, /(src|href)=["']https?:/i, "no remote scripts, styles or images");
  assert.doesNotMatch(PAGE, /innerHTML/, "brain text is never parsed as HTML");
});

await test("the page script parses", () => {
  new Function(PAGE.split("<script>")[1].split("</script>")[0]);
});

console.log("\nthe graph:");

await test("the graph has the brain, its hubs, Omni's brain nodes and their links", async () => {
  const g = JSON.parse((await get(port, `/api/graph?k=${key}`)).body);
  const ids = new Set(g.nodes.map((n) => n.id));
  assert.equal(g.coordinator, "sys-coordinator");
  for (const id of ["sys-coordinator", "cat-memory", "cat-plan", "sys-tools", "memory-tabs", "plan-x"]) assert.ok(ids.has(id), id);
  const has = (s, t) => g.edges.some((e) => e.source === s && e.target === t);
  assert.ok(has("sys-coordinator", "cat-memory"));
  assert.ok(has("cat-memory", "memory-tabs"));
  assert.ok(has("plan-x", "memory-tabs"), "the brain's own link");
  assert.equal(g.counts.memory, 1);
  assert.equal(g.counts.plan, 1);
  assert.ok(g.nodes.every((n) => !("body" in n)), "bodies stay out of the graph");
  assert.ok(g.edges.every((e) => ids.has(e.source) && ids.has(e.target)), "no dangling edges");
});

await test("live tool-call nodes join the graph under their route", async () => {
  publishActivity({ kind: "live_node", op: "add", nodeId: "tc-abc", parent: "sys-tools", label: "run_command ls", nodeKind: "tool-call" });
  const g = JSON.parse((await get(port, `/api/graph?k=${key}`)).body);
  const n = g.nodes.find((x) => x.id === "tc-abc");
  assert.equal(n?.category, "tool");
  assert.ok(g.edges.some((e) => e.source === "sys-tools" && e.target === "tc-abc"));
});

await test("a node's detail carries its text; an unknown id is a 404", async () => {
  const d = JSON.parse((await get(port, `/api/node?k=${key}&id=memory-tabs`)).body);
  assert.match(d.body, /prefers tabs/);
  assert.equal((await get(port, `/api/node?k=${key}&id=nope`)).status, 404);
});

console.log("\nthe event stream:");

await test("brain writes, reads, links, thinking and tool calls stream live; memory text does not", async () => {
  const events = await stream(port, key, (evs) => evs.some((e) => e.kind === "tool_call" && !e.replay), () => {
    publishActivity({ kind: "memory_atom", action: "created", id: "a1", text: "secret-ish memory text" });
    publishActivity({ kind: "thinking", phase: "start" });
    brain.putNode({ id: "memory-new", category: "memory", label: "new one" });
    brain.searchBrain("tabs");
    brain.link("plan-x", "memory-new", "uses");
    publishActivity({ kind: "tool_call", tool: "read_file", phase: "start", route: "sys-files" });
  });
  const live = events.filter((e) => !e.replay).map((e) => e.kind);
  for (const k of ["thinking", "brain_write", "brain_read", "brain_link", "tool_call"]) assert.ok(live.includes(k), k + " in " + live);
  assert.ok(!events.some((e) => e.kind === "memory_atom"), "memory_atom is not streamed");
  assert.ok(events.some((e) => e.kind === "_replay_end"));
});

await test("a new page catches up from the replay, marked replay", async () => {
  const events = await stream(port, key, (evs) => evs.some((e) => e.kind === "_replay_end"));
  const replayed = events.filter((e) => e.replay);
  assert.ok(replayed.some((e) => e.kind === "brain_write"));
  assert.ok(!replayed.some((e) => e.kind === "memory_atom"));
});

await test("stop closes it and drops the key", async () => {
  assert.equal(nv.stopNeuralView(), true);
  assert.equal(nv.neuralViewStatus().running, false);
  assert.equal(nv.stopNeuralView(), false);
  const again = await nv.startNeuralView({ port: 0 });
  assert.notEqual(new URL(again.url).searchParams.get("k"), key, "a fresh key each start");
  nv.stopNeuralView();
});

console.log("\n/brain view:");

await test("/brain view starts the local view and prints its link; /brain view stop closes it", async () => {
  process.env.OMNI_NO_BROWSER = "1";
  const { brainCommand } = await import(u("cli/brain.mjs"));
  const out = [];
  const orig = console.log;
  console.log = (...a) => out.push(a.join(" "));
  try {
    await brainCommand({}, "view");
    const st2 = nv.neuralViewStatus();
    assert.equal(st2.running, true);
    assert.ok(out.join("\n").includes(st2.url), "the link with its key is printed");
    out.length = 0;
    await brainCommand({}, "view stop");
    assert.equal(nv.neuralViewStatus().running, false);
    assert.match(out.join("\n"), /closed the neural view/);
  } finally {
    console.log = orig;
    nv.stopNeuralView();
  }
});

fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
