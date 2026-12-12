// What writes to Omni's brain, through the real code paths: a new session,
// memory_save under both memory providers, compaction (mechanical and the
// forge path's fallback), an approved plan, and project_todo.
//
// Run: node tests/brain-hooks.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function test(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const u = (p) => pathToFileURL(path.join(here, "..", "src", p)).href;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-brain-hooks-home-"));
process.env.OMNI_HOME = home;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "omni-brain-hooks-work-"));
process.chdir(work);

const { Session, saveSettings, loadSettings } = await import(u("core/config.mjs"));
const brain = await import(u("core/brain/store.mjs"));
const { runTool, setSessionCtx } = await import(u("tools/index.mjs"));
const { compactMessages } = await import(u("core/agent.mjs"));
const { forgeCompact } = await import(u("core/compaction.mjs"));
const pm = await import(u("core/permission-mode.mjs"));

const linksTo = (id, kind) => brain.allEdges().filter((e) => e.target === id && e.kind === kind).map((e) => e.source);
const conversation = (n, topic = "the brain store") => {
  const m = [{ role: "system", content: "SYSTEM" }];
  for (let i = 0; i < n; i++) {
    m.push({ role: "user", content: `question ${i} about ${topic}` });
    m.push({ role: "assistant", content: `answer ${i}` });
  }
  return m;
};

console.log("\nwrites from the real code paths:");

const session = new Session();
const sessionId = "session-" + path.basename(session.file, ".jsonl");

await test("a new session is in the brain, under its project, and current", () => {
  const node = brain.getNode(sessionId);
  assert.ok(node, "session node missing");
  assert.equal(node.meta.code, session.code);
  assert.equal(node.meta.kind, "main");
  const project = brain.edgesOf(sessionId).find((e) => e.kind === "in");
  assert.equal(brain.getNode(project.target).category, "project");
  assert.equal(brain.currentSession().sessionId, sessionId);
});

await test("a sub-agent's session hangs under the main one", () => {
  const sub = new Session({ kind: "subagent" });
  const subId = "session-" + path.basename(sub.file, ".jsonl");
  assert.deepEqual(linksTo(subId, "spawned"), [sessionId]);
  assert.equal(brain.currentSession().sessionId, sessionId, "the sub-agent didn't take over");
});

await test("memory_save (legacy provider) writes a memory linked to the session", async () => {
  const out = await runTool("memory_save", { text: "Deploys go to fastcomet by scp", tags: ["deploy"] });
  const id = /Saved memory (\S+):/.exec(out)[1];
  const node = brain.getNode(`memory-${id}`);
  assert.ok(node, out);
  assert.equal(node.meta.provider, "legacy-jsonl");
  assert.deepEqual(linksTo(sessionId, "learned in"), [node.id]);
});

await test("memory_save (layered provider) writes the atom too", async () => {
  const s = await loadSettings();
  s.memory = { ...(s.memory || {}), provider: "layered-okf" };
  await saveSettings(s);
  const out = await runTool("memory_save", { text: "The user wants the neural view like Darius" });
  const id = /Saved memory (\S+):/.exec(out)[1];
  const node = brain.getNode(`memory-${id}`);
  assert.ok(node, out);
  assert.equal(node.meta.provider, "layered-okf");
  assert.equal(node.meta.type, "fact");
  assert.ok(linksTo(sessionId, "learned in").includes(node.id));
});

await test("mechanical compaction writes a summary linked to the session", () => {
  const before = brain.stats().byCategory.summary;
  assert.equal(compactMessages(conversation(12), { keepTail: 4 }), true);
  assert.equal(brain.stats().byCategory.summary, before + 1);
  const summary = brain.listNodes({ category: "summary", limit: 1 })[0];
  assert.equal(summary.meta.mode, "mechanical");
  assert.ok(linksTo(sessionId, "summarizes").includes(summary.id));
});

await test("/compact (forge path, no summarizer) writes its digest too", async () => {
  const before = brain.stats().byCategory.summary;
  // A different conversation: the same digest twice in one session is one node.
  const r = await forgeCompact(conversation(14, "the neural view"), { keepTail: 4 });
  assert.equal(r.done, true);
  assert.equal(brain.stats().byCategory.summary, before + 1);
  assert.match(brain.listNodes({ category: "summary", limit: 1 })[0].body, /the neural view/);
});

await test("an approved plan is kept whole, and its steps become linked todos", async () => {
  const PLAN = "# Brain revamp\n1. Write the store\n2. Hook the writers\n3. Run the tests";
  setSessionCtx({ askUser: async (q) => q.options[0] });
  pm.setPermissionMode("plan");
  try {
    const out = await runTool("exit_plan_mode", { plan: PLAN });
    assert.match(out, /approved/);
  } finally { setSessionCtx(null); pm.setPermissionMode("default"); }
  const plan = brain.listNodes({ category: "plan", limit: 1 })[0];
  assert.equal(plan.body, PLAN);
  assert.equal(plan.label, "Brain revamp");
  assert.ok(linksTo(sessionId, "planned in").includes(plan.id));
  const steps = linksTo(plan.id, "step of").map((id) => brain.getNode(id).label).sort();
  assert.deepEqual(steps, ["Hook the writers", "Run the tests", "Write the store"]);
});

await test("project_todo updates the todo's status in the brain", async () => {
  const todos = JSON.parse(fs.readFileSync(path.join(work, "omni", "todos.json"), "utf8")).todos;
  const first = todos.find((t) => t.title === "Write the store");
  await runTool("project_todo", { action: "update", id: first.id, status: "done" });
  const node = brain.listNodes({ category: "todo" }).find((n) => n.meta.todoId === first.id);
  assert.equal(node.meta.status, "done");
  assert.equal(linksTo(node.id, "step of").length, 0, "sanity: links point from the todo");
  assert.equal(brain.edgesOf(node.id).filter((e) => e.kind === "step of").length, 1, "still one plan link");
});

await test("a todo added on its own links to the session", async () => {
  await runTool("project_todo", { action: "add", title: "loose end" });
  const node = brain.listNodes({ category: "todo" }).find((n) => n.label === "loose end");
  assert.ok(node);
  assert.ok(linksTo(sessionId, "added in").includes(node.id));
});

console.log("\n/brain shows Omni's brain:");

const { brainCommand } = await import(u("cli/brain.mjs"));
async function captured(fn) {
  const lines = [];
  const real = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try { await fn(); } finally { console.log = real; }
  return lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
}

await test("/brain leads with Omni's brain counts, then omni.brains as optional", async () => {
  const out = await captured(() => brainCommand({}, ""));
  assert.match(out, /Omni brain: \d+ nodes, \d+ links — 1 project · 2 sessions · \d+ memories · 2 summaries · 1 plan · 4 todos/);
  assert.match(out, /isn't connected/, "the omni.brains status still follows");
});

await test("/brain search finds Omni's nodes without omni.brains connected", async () => {
  const out = await captured(() => brainCommand({}, "search fastcomet"));
  assert.match(out, /Omni brain: 1 match/);
  assert.match(out, /memory-\S+\s+Deploys go to fastcomet by scp/);
  assert.doesNotMatch(out, /omni\.brains:/, "not searched when it isn't connected");
});

await test("/brain nodes lists a category, newest first, with a todo's status", async () => {
  const out = await captured(() => brainCommand({}, "nodes todo"));
  assert.match(out, /Write the store \[done\]/);
  assert.match(await captured(() => brainCommand({}, "nodes galaxy")), /usage: \/brain nodes/);
});

await test("/brain show prints a node's text and its links both ways", async () => {
  const plan = brain.listNodes({ category: "plan", limit: 1 })[0];
  const out = await captured(() => brainCommand({}, `show ${plan.id}`));
  assert.match(out, /1\. Write the store/);
  assert.match(out, new RegExp(`→ planned in ${sessionId}`));
  assert.match(out, /← step of todo-/);
  assert.match(await captured(() => brainCommand({}, "show nope")), /no node "nope"/);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
