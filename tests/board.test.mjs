// The task board: cards, columns, and cards handed to sub-agents
// (src/core/board.mjs, extensions/board.js, /board).
//
// Everything under a temporary home. The run check starts a real in-process
// sub-agent whose model is a local mock, and waits for its card to move.
//
// Run: node tests/board.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

for (const k of Object.keys(process.env)) if (/^OMNI_.*_KEY\d*$/.test(k)) delete process.env[k];
const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-board-"));
process.env.OMNI_HOME = home;
const work = path.join(home, "proj");
fs.mkdirSync(work);
process.chdir(work);

// The sub-agent's model: answers at once with a report.
let replies = 0;
const model = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    replies++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Done: added the parser tests; npm test passes." }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({
  defaultProvider: "mock", defaultModel: "mock/m",
  providers: { mock: { baseUrl: `http://127.0.0.1:${model.address().port}/v1`, apiKey: "k", label: "Mock" } },
  models: { "mock/m": { provider: "mock", id: "m", maxTokens: 256 } },
  fallback: { enabled: false },
}));

const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const B = await imp("src/core/board.mjs");
const { runTool, registerExtensions } = await imp("src/tools/index.mjs");
const { planModeAllows } = await imp("src/core/permission-mode.mjs");
const { runBoardCommand } = await imp("src/cli/board-cmd.mjs");
await registerExtensions(root, ["extensions/board.js"]);

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}
const board = (args, ctx = { sessionKind: "main" }) => runTool("board", args, ctx);

await ok("cards are added, moved (with column aliases), noted, found by number, removed and cleared", () => {
  const b = { file: path.join(home, "scratch.json"), next: 1, cards: [] };
  const k1 = B.addCard(b, { title: "Write the parser" });
  const k2 = B.addCard(b, { title: "Docs", column: "backlog" });
  assert.deepEqual([k1.id, k1.column, k2.column], ["K1", "todo", "todo"]);
  assert.equal(B.moveCard(b, "2", "in progress").column, "doing");
  assert.equal(B.moveCard(b, "#K1", "finished").column, "done");
  assert.throws(() => B.moveCard(b, "K1", "later"), /a column is one of/);
  assert.throws(() => B.addCard(b, { title: "  " }), /needs a title/);
  B.noteCard(b, "K2", "half way");
  assert.equal(b.cards[1].notes[0].text, "half way");
  assert.equal(B.clearDone(b), 1);
  assert.deepEqual(b.cards.map((c) => c.id), ["K2"]);
  assert.throws(() => B.findCard(b, "K9"), /no card K9/);
});

await ok("each project folder has its own board, outside the repo", () => {
  const a = B.boardPath({ cwd: work, home });
  const other = path.join(home, "other");
  fs.mkdirSync(other, { recursive: true });
  assert.notEqual(a, B.boardPath({ cwd: other, home }));
  assert.ok(a.startsWith(path.join(home, "boards")));
  assert.ok(!a.startsWith(work));
});

await ok("a card whose sub-agent ended moves on: done → review with its report, a failure → blocked", () => {
  const b = { file: "x", next: 4, cards: [
    { id: "K1", title: "a", column: "doing", notes: [], run: { agentId: "A001" } },
    { id: "K2", title: "b", column: "doing", notes: [], run: { agentId: "A002" } },
    { id: "K3", title: "c", column: "doing", notes: [], run: { agentId: "A003" } },
    { id: "K4", title: "d", column: "doing", notes: [], run: { agentId: "A004" } },
  ] };
  const recs = {
    A001: { status: "done", result: "All good.", worktree: { branch: "omni/agent-a001-x" } },
    A002: { status: "error", error: "the model refused" },
    A003: { status: "running" },
  };
  const moved = B.syncAgents(b, (id) => recs[id] || null);
  assert.deepEqual(moved.map((c) => c.id), ["K1", "K2", "K4"]);
  assert.deepEqual(b.cards.map((c) => c.column), ["review", "blocked", "doing", "blocked"]);
  assert.equal(b.cards[0].result, "All good.");
  assert.match(b.cards[0].notes[0].text, /branch omni\/agent-a001-x: merge_agent\(\{id:"A001"\}\)/);
  assert.match(b.cards[1].notes[0].text, /^error: the model refused/);
  assert.match(b.cards[3].notes[0].text, /earlier Omni session/);
  assert.equal(B.syncAgents(b, (id) => recs[id] || null).length, 0, "only once");
});

await ok("the board tool: add, list by column, get one in full", async () => {
  assert.match(await board({}), /The board is empty/);
  assert.match(await board({ action: "add", title: "Add parser tests", detail: "Cover the error paths in src/parse.js" }), /^Added K1 to todo/);
  assert.match(await board({ action: "add", title: "Update the README", column: "blocked" }), /^Added K2 to blocked/);
  const list = await board({ action: "list" });
  assert.match(list, /^TODO \(1\)\n  ○ K1\s+Add parser tests\nBLOCKED \(1\)\n  ✕ K2\s+Update the README$/);
  assert.match(await board({ action: "get", id: "K1" }), /Cover the error paths/);
  assert.match(await board({ action: "move", id: "K9", to: "done" }), /^board error: no card K9/);
});

await ok("plan mode allows everything on the board but run; a sub-agent can't run cards", async () => {
  assert.equal(planModeAllows("board", { action: "add" }), true);
  assert.equal(planModeAllows("board", { action: "list" }), true);
  assert.equal(planModeAllows("board", { action: "run", id: "K1" }), false);
  assert.match(await board({ action: "run", id: "K1" }, { sessionKind: "subagent" }), /only the main conversation can run a card/);
});

await ok("run hands a card to a sub-agent: doing at once, then review with the agent's report", async () => {
  const out = await board({ action: "run", id: "K1", model: "mock/m" });
  assert.match(out, /^K1 is running: spawned A\d{3}/);
  assert.match(await board({ action: "list" }), /DOING \(1\)\n  ◐ K1\s+Add parser tests · A\d{3}/);
  assert.match(await board({ action: "run", id: "K1" }), /already running/);
  let list = "";
  for (let i = 0; i < 100; i++) {
    list = await board({ action: "list", full: true });
    if (/REVIEW/.test(list)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(list, /REVIEW \(1\)\n  ◑ K1/);
  assert.match(list, /result: Done: added the parser tests; npm test passes\./);
  assert.ok(replies >= 1, "the sub-agent asked its model");
  const card = B.loadBoard().cards.find((c) => c.id === "K1");
  assert.ok(card.run.ended);
  assert.deepEqual(card.notes.map((n) => n.by), ["agent", card.run.agentId]);
});

await ok("/board shows the same board and changes it", async () => {
  const out = [];
  const orig = console.log;
  console.log = (...a) => out.push(a.join(" "));
  try {
    const ctx = { settings: { permissions: {} }, confirmToolUse: null };
    await runBoardCommand(ctx, "add Fix the /api route -- it 500s on empty bodies");
    await runBoardCommand(ctx, "move K1 done");
    await runBoardCommand(ctx, "");
    await runBoardCommand(ctx, "clear");
    await runBoardCommand(ctx, "move nope");
  } finally { console.log = orig; }
  const text = out.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  assert.match(text, /Added K3 to todo: Fix the \/api route/);
  assert.match(text, /K1 is now in done/);
  assert.match(text, /DONE \(1\)/);
  assert.match(text, /Cleared 1 done card/);
  assert.match(text, /board: /);
  assert.equal(B.loadBoard().cards.find((c) => c.id === "K3").detail, "it 500s on empty bodies");
});

model.close();
process.chdir(root);
try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
