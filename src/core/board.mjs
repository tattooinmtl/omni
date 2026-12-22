// A Kanban board per project, for the agent's work and the sub-agents it
// hands cards to (extensions/board.js, /board).
//
// Columns: todo → doing → review → done, and blocked. A card can be run:
// a sub-agent (spawn_agent's machinery, optionally a named agent, in its
// own worktree) gets the card as its task, the card moves to doing, and
// when the agent ends the card moves on by itself — to review with the
// agent's result, or to blocked with what went wrong. A worktree card in
// review says how to merge its branch.
//
// The board lives in <HOME>/boards/<project>.json, not in the repo. The
// project is the git root of the folder Omni works in (or the folder).

import fs from "node:fs";
import path from "node:path";
import { HOME } from "./config.mjs";
import { findProjectRoot } from "./instructions.mjs";
import { atomicWriteFileSync } from "./atomic-write.mjs";

export const COLUMNS = ["todo", "doing", "review", "done", "blocked"];
const MAX_CARDS = 300;

const clip = (s, n) => { const t = String(s ?? "").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

export function boardPath({ cwd = process.cwd(), home = HOME } = {}) {
  const root = findProjectRoot(cwd) || path.resolve(cwd);
  const slug = path.resolve(root).replace(/[:\\/]+/g, "-").replace(/^-+|-+$/g, "").slice(-120) || "project";
  return path.join(home, "boards", `${slug}.json`);
}

export function loadBoard(opts = {}) {
  const file = boardPath(opts);
  try {
    const b = JSON.parse(fs.readFileSync(file, "utf8"));
    return { file, next: b.next || 1, cards: Array.isArray(b.cards) ? b.cards : [] };
  } catch {
    return { file, next: 1, cards: [] };
  }
}

export function saveBoard(board) {
  fs.mkdirSync(path.dirname(board.file), { recursive: true });
  atomicWriteFileSync(board.file, JSON.stringify({ next: board.next, cards: board.cards }, null, 2) + "\n");
}

export function normColumn(c) {
  const s = String(c || "").toLowerCase().trim();
  const alias = { "to do": "todo", backlog: "todo", "in progress": "doing", progress: "doing", wip: "doing", done: "done", finished: "done", blocked: "blocked", stuck: "blocked", review: "review" };
  const v = COLUMNS.includes(s) ? s : alias[s];
  if (!v) throw new Error(`a column is one of ${COLUMNS.join(", ")} (not "${c}")`);
  return v;
}

export function findCard(board, id) {
  const want = String(id || "").trim().toUpperCase().replace(/^#/, "");
  const card = board.cards.find((c) => c.id.toUpperCase() === want || c.id.toUpperCase() === `K${want}`);
  if (!card) throw new Error(`no card ${id} on this board`);
  return card;
}

const now = () => new Date().toISOString();

export function addCard(board, { title, detail = "", column = "todo", by = "agent" }) {
  const t = String(title || "").trim();
  if (!t) throw new Error("a card needs a title");
  if (board.cards.length >= MAX_CARDS) throw new Error(`the board holds ${MAX_CARDS} cards; clear the done ones first`);
  const card = { id: `K${board.next++}`, title: clip(t, 200), detail: clip(detail, 4000), column: normColumn(column), by, created: now(), updated: now(), notes: [] };
  board.cards.push(card);
  return card;
}

export function moveCard(board, id, to) {
  const card = findCard(board, id);
  card.column = normColumn(to);
  card.updated = now();
  return card;
}

export function noteCard(board, id, text, by = "agent") {
  const card = findCard(board, id);
  const t = String(text || "").trim();
  if (!t) throw new Error("the note is empty");
  card.notes.push({ at: now(), by, text: clip(t, 1500) });
  if (card.notes.length > 30) card.notes = card.notes.slice(-30);
  card.updated = now();
  return card;
}

export function removeCard(board, id) {
  const card = findCard(board, id);
  board.cards = board.cards.filter((c) => c !== card);
  return card;
}

export function clearDone(board) {
  const n = board.cards.filter((c) => c.column === "done").length;
  board.cards = board.cards.filter((c) => c.column !== "done");
  return n;
}

// The task a sub-agent gets for a card.
export function cardPrompt(card) {
  return [
    `You are working one card of the project's task board: ${card.id} "${card.title}".`,
    card.detail ? `\nWhat it asks:\n${card.detail}` : "",
    card.notes.length ? `\nNotes on it so far:\n${card.notes.map((n) => `- (${n.by}) ${n.text}`).join("\n")}` : "",
    "\nDo the work, check it (run the tests or whatever proves it), then end with a short report: what you changed, how you checked it, and anything left open.",
  ].filter(Boolean).join("\n");
}

// Whether the Omni that started the card's sub-agent is another one, still open.
function runsElsewhere(run) {
  const pid = Number(run.pid);
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

// Cards whose sub-agent ended move on. getRecord(agentId) → the sub-agent's
// record ({ status, result, error, worktree, changes }) or null when this
// Omni doesn't know it (it ran in an earlier session). Returns the cards that moved.
export function syncAgents(board, getRecord) {
  const moved = [];
  for (const card of board.cards) {
    if (card.column !== "doing" || !card.run?.agentId || card.run.ended) continue;
    const rec = getRecord(card.run.agentId);
    if (rec && rec.status === "running") continue;
    if (rec && rec.status === "stopping") continue;
    if (!rec && runsElsewhere(card.run)) continue; // another open Omni moves it
    card.run.ended = now();
    card.updated = now();
    if (!rec) {
      card.column = "blocked";
      card.notes.push({ at: now(), by: "omni", text: `${card.run.agentId} was running in an earlier Omni session that has ended; run the card again` });
    } else if (rec.status === "done") {
      card.column = "review";
      card.result = clip(rec.result, 3000);
      const branch = rec.worktree?.branch;
      card.notes.push({ at: now(), by: card.run.agentId, text: `finished${rec.error ? ` (note: ${clip(rec.error, 200)})` : ""}${branch ? `; changes are on branch ${branch}: merge_agent({id:"${card.run.agentId}"}) reviews and merges them` : ""}` });
    } else {
      card.column = "blocked";
      card.notes.push({ at: now(), by: card.run.agentId, text: `${rec.status}: ${clip(rec.error || "no reason given", 400)}` });
    }
    moved.push(card);
  }
  return moved;
}

const MARK = { todo: "○", doing: "◐", review: "◑", done: "●", blocked: "✕" };

export function formatBoard(board, { full = false } = {}) {
  if (!board.cards.length) return "The board is empty. Add a card with board action add (or /board add <title>).";
  const lines = [];
  for (const col of COLUMNS) {
    const cards = board.cards.filter((c) => c.column === col);
    if (!cards.length) continue;
    lines.push(`${col.toUpperCase()} (${cards.length})`);
    for (const c of cards) {
      const run = c.run?.agentId ? ` · ${c.run.agentId}${c.run.agent ? ` (${c.run.agent})` : ""}${c.run.isolation === "worktree" ? ", worktree" : ""}` : "";
      lines.push(`  ${MARK[col]} ${c.id.padEnd(4)} ${c.title}${run}`);
      if (full && c.detail) lines.push(`        ${clip(c.detail, 300).replace(/\n/g, "\n        ")}`);
      const last = c.notes.at(-1);
      if (last && (full || col === "review" || col === "blocked")) lines.push(`        └ ${last.by}: ${clip(last.text, full ? 600 : 160)}`);
      if (full && c.result) lines.push(`        result: ${clip(c.result, 600).replace(/\n/g, "\n        ")}`);
    }
  }
  return lines.join("\n");
}
