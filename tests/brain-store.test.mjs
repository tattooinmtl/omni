// Omni's own brain (src/core/brain/store.mjs): nodes, links, the session they
// belong to, the live events the neural view will draw, and append-only files
// another process can write to at the same time.
//
// Run: node tests/brain-store.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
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

const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-brain-"));
process.env.OMNI_HOME = home;
const brain = await import(u("core/brain/store.mjs"));
const { activityBus } = await import(u("local/activity-bus.mjs"));

const events = [];
activityBus.on("activity", (e) => events.push(e));
const fresh = () => {
  fs.rmSync(path.join(home, "brain"), { recursive: true, force: true });
  brain.resetBrainForTests();
  events.length = 0;
};

console.log("\nnodes and links:");

await test("a node is stored, read back and counted", () => {
  fresh();
  const n = brain.putNode({ category: "memory", body: "The user prefers tabs.\nMore detail.", tags: ["Style", "style"] });
  assert.match(n.id, /^memory-/);
  assert.equal(n.label, "The user prefers tabs.");
  assert.deepEqual(n.tags, ["style"]);
  assert.equal(brain.getNode(n.id).body, "The user prefers tabs.\nMore detail.");
  assert.equal(brain.stats().byCategory.memory, 1);
  assert.ok(fs.existsSync(path.join(home, "brain", "nodes.jsonl")));
});

await test("putting the same id updates it and keeps when it was created", async () => {
  fresh();
  const a = brain.putNode({ id: "plan-x", category: "plan", label: "first" });
  await new Promise((r) => setTimeout(r, 5));
  const b = brain.putNode({ id: "plan-x", category: "plan", label: "second", meta: { k: 1 } });
  assert.equal(b.created, a.created);
  assert.notEqual(b.updated, a.updated);
  assert.equal(brain.getNode("plan-x").label, "second");
  assert.equal(brain.stats().nodes, 1);
});

await test("an unknown category is refused", () => {
  fresh();
  assert.throws(() => brain.putNode({ category: "galaxy", label: "x" }), /category must be one of/);
});

await test("a link is stored once and found from both ends", () => {
  fresh();
  brain.putNode({ id: "session-a", category: "session", label: "a" });
  brain.putNode({ id: "memory-b", category: "memory", label: "b", links: [{ target: "session-a", kind: "learned in" }] });
  assert.equal(brain.link("memory-b", "session-a", "learned in"), false, "duplicate link is not added");
  assert.equal(brain.edgesOf("session-a").length, 1);
  assert.deepEqual(brain.edgesOf("memory-b")[0], { source: "memory-b", target: "session-a", kind: "learned in" });
});

console.log("\nappend-only files:");

await test("what another process appends is read, and only the new bytes", () => {
  fresh();
  brain.putNode({ id: "memory-1", category: "memory", label: "mine" });
  assert.equal(brain.stats().nodes, 1);
  // Another Omni process (a sub-agent) appends while this one is running.
  const other = { op: "put", node: { id: "memory-2", category: "memory", label: "theirs", body: "", tags: [], meta: {}, created: "x", updated: "y" } };
  fs.appendFileSync(path.join(home, "brain", "nodes.jsonl"), JSON.stringify(other) + "\n");
  assert.equal(brain.getNode("memory-2")?.label, "theirs");
  assert.equal(brain.stats().nodes, 2);
});

await test("a write lands between two of this process's writes and is not lost", () => {
  fresh();
  brain.putNode({ id: "memory-1", category: "memory", label: "one" });
  const other = { op: "put", node: { id: "memory-x", category: "memory", label: "theirs", body: "", tags: [], meta: {}, created: "x", updated: "y" } };
  fs.appendFileSync(path.join(home, "brain", "nodes.jsonl"), JSON.stringify(other) + "\n");
  brain.putNode({ id: "memory-3", category: "memory", label: "three" });
  assert.ok(brain.getNode("memory-x"), "the other process's node survived this process's next write");
  assert.equal(brain.stats().nodes, 3);
});

await test("a line still being written is not read until it ends", () => {
  fresh();
  brain.putNode({ id: "memory-1", category: "memory", label: "one" });
  const file = path.join(home, "brain", "nodes.jsonl");
  const line = JSON.stringify({ op: "put", node: { id: "memory-half", category: "memory", label: "half", body: "", tags: [], meta: {} } });
  fs.appendFileSync(file, line.slice(0, 20));
  assert.equal(brain.getNode("memory-half"), null);
  fs.appendFileSync(file, line.slice(20) + "\n");
  assert.equal(brain.getNode("memory-half")?.label, "half");
});

await test("a broken line is skipped, the rest still loads", () => {
  fresh();
  fs.mkdirSync(path.join(home, "brain"), { recursive: true });
  fs.appendFileSync(path.join(home, "brain", "nodes.jsonl"), "{not json\n");
  brain.putNode({ id: "memory-ok", category: "memory", label: "ok" });
  brain.resetBrainForTests();
  assert.equal(brain.getNode("memory-ok")?.label, "ok");
});

console.log("\nwhat writes to the brain, and where it belongs:");

await test("a session joins its project and becomes the current one", () => {
  fresh();
  const s = brain.recordSession({ id: "session-1", code: "abc", kind: "main", cwd: "C:/p", projectId: "project-p", projectLabel: "p" });
  assert.equal(s.category, "session");
  assert.equal(brain.getNode("project-p").category, "project");
  assert.deepEqual(brain.edgesOf("session-1"), [{ source: "session-1", target: "project-p", kind: "in" }]);
  assert.equal(brain.currentSession().sessionId, "session-1");
});

await test("a sub-agent or review session hangs under the current one and doesn't take over", () => {
  fresh();
  brain.recordSession({ id: "session-main", kind: "main", projectId: "project-p" });
  brain.recordSession({ id: "session-sub", kind: "subagent", projectId: "project-p" });
  brain.recordSession({ id: "session-rev", kind: "review", projectId: "project-p" });
  assert.equal(brain.currentSession().sessionId, "session-main");
  const spawned = brain.edgesOf("session-main").filter((e) => e.kind === "spawned").map((e) => e.target).sort();
  assert.deepEqual(spawned, ["session-rev", "session-sub"]);
});

await test("a sub-agent in its own process links to the parent named in OMNI_PARENT_SESSION", () => {
  fresh();
  process.env.OMNI_PARENT_SESSION = "session-parent";
  try {
    brain.recordSession({ id: "session-child", kind: "subagent", projectId: "project-p" });
  } finally { delete process.env.OMNI_PARENT_SESSION; }
  assert.equal(brain.currentSession().sessionId, "session-child");
  const spawned = brain.edgesOf("session-parent").filter((e) => e.kind === "spawned").map((e) => e.target);
  assert.deepEqual(spawned, ["session-child"]);
  fresh();
  brain.recordSession({ id: "session-solo", kind: "subagent" });
  assert.equal(brain.edgesOf("session-solo").filter((e) => e.kind === "spawned").length, 0);
});

await test("a memory from either provider is linked to the session it was learned in", () => {
  fresh();
  brain.recordSession({ id: "session-1", kind: "main" });
  const a = brain.recordMemory({ id: "a1", type: "fact", text: "Deploys go through fastcomet", tags: ["deploy"], confidence: 0.85 }, { provider: "layered-okf" });
  const m = brain.recordMemory({ id: "m1", text: "Legacy line" }, { provider: "legacy-jsonl" });
  assert.equal(a.id, "memory-a1");
  assert.equal(a.meta.type, "fact");
  assert.equal(a.meta.confidence, 0.85);
  assert.equal(m.meta.provider, "legacy-jsonl");
  assert.ok(brain.edgesOf("session-1").some((e) => e.source === "memory-a1" && e.kind === "learned in"));
});

await test("a summary is linked to its session, and the same digest twice is one node", () => {
  fresh();
  brain.recordSession({ id: "session-1", kind: "main" });
  const s1 = brain.recordSummary({ text: "[compacted] did X then Y", mode: "forge", summarizer: "m", dropped: 12 });
  const s2 = brain.recordSummary({ text: "[compacted] did X then Y", mode: "forge", dropped: 12 });
  assert.equal(s1.id, s2.id);
  assert.equal(brain.stats().byCategory.summary, 1);
  assert.match(s1.label, /forge, 12 messages/);
  assert.ok(brain.edgesOf("session-1").some((e) => e.source === s1.id && e.kind === "summarizes"));
});

await test("an approved plan keeps its whole text and its steps link to it", () => {
  fresh();
  brain.recordSession({ id: "session-1", kind: "main", projectId: "project-p" });
  const planText = "# Build the view\n1. store\n2. page";
  const planId = brain.recordPlan(planText);
  assert.equal(brain.getNode(planId).body, planText);
  assert.equal(brain.getNode(planId).label, "Build the view");
  brain.withPlan(planId, () => brain.syncTodos([{ id: "T001", title: "store", status: "pending" }, { id: "T002", title: "page", status: "pending" }]));
  const steps = brain.edgesOf(planId).filter((e) => e.kind === "step of").map((e) => e.source).sort();
  assert.deepEqual(steps, ["todo-project-p-T001", "todo-project-p-T002"]);
  assert.ok(brain.edgesOf("session-1").some((e) => e.source === planId && e.kind === "planned in"));
});

await test("a todo is rewritten only when it changes, and keeps its plan link", () => {
  fresh();
  brain.recordSession({ id: "session-1", kind: "main", projectId: "project-p" });
  const planId = brain.recordPlan("plan");
  brain.withPlan(planId, () => brain.syncTodos([{ id: "T001", title: "store", status: "pending" }]));
  assert.equal(brain.syncTodos([{ id: "T001", title: "store", status: "pending" }]), 0, "unchanged: nothing written");
  assert.equal(brain.syncTodos([{ id: "T001", title: "store", status: "done" }]), 1);
  assert.equal(brain.getNode("todo-project-p-T001").meta.status, "done");
  assert.equal(brain.edgesOf("todo-project-p-T001").filter((e) => e.kind === "step of").length, 1);
});

await test("a todo added outside a plan links to the session", () => {
  fresh();
  brain.recordSession({ id: "session-1", kind: "main", projectId: "project-p" });
  brain.syncTodos([{ id: "T009", title: "loose", status: "pending" }]);
  assert.ok(brain.edgesOf("session-1").some((e) => e.source === "todo-project-p-T009" && e.kind === "added in"));
});

await test("the record helpers never throw", () => {
  fresh();
  assert.equal(brain.recordMemory(null), null);
  assert.equal(brain.recordSummary({ text: "  " }), null);
  assert.equal(brain.recordPlan(""), null);
  // An unwritable brain folder: a file sits where the folder should be.
  fs.writeFileSync(path.join(home, "brain"), "x");
  brain.resetBrainForTests();
  assert.equal(brain.recordMemory({ id: "z", text: "t" }), null);
  fs.rmSync(path.join(home, "brain"), { force: true });
});

console.log("\nsearch and live events:");

await test("search ranks a label match first", () => {
  fresh();
  brain.putNode({ id: "memory-1", category: "memory", label: "unrelated", body: "mentions neural once" });
  brain.putNode({ id: "memory-2", category: "memory", label: "neural view plan", body: "" });
  const hits = brain.searchBrain("neural");
  assert.deepEqual(hits.map((n) => n.id), ["memory-2", "memory-1"]);
  assert.deepEqual(brain.searchBrain("neural", { category: "plan" }), []);
});

await test("writes, links and reads are announced for the neural view", () => {
  fresh();
  brain.recordSession({ id: "session-1", kind: "main" });
  brain.recordMemory({ id: "a1", text: "remember this" });
  brain.searchBrain("remember");
  const kinds = events.map((e) => e.kind);
  assert.ok(kinds.includes("brain_write"));
  assert.ok(kinds.includes("brain_link"));
  const w = events.find((e) => e.kind === "brain_write" && e.id === "memory-a1");
  assert.deepEqual(w.links, ["session-1"]);
  const r = events.find((e) => e.kind === "brain_read");
  assert.deepEqual(r.ids, ["memory-a1"]);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
