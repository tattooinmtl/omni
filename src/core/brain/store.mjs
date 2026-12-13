// Omni's own brain: a graph of what Omni knows and has done, modeled on
// DariusAI's brain (nodes with a category, linked to each other).
//
//   project ─in─ session ─learned in─ memory
//                   │  ├─summarizes─ summary
//                   │  └─planned in─ plan ─step of─ todo
//                   └─spawned─ sub-agent / review session
//
// Memory saves, compaction summaries, approved plans and their todos, and
// every session write here, each linked to the session it came from. Every
// write and search is announced on the activity bus (brain_write,
// brain_link, brain_read), which the neural view turns into pulses.
//
// Storage: two append-only files under <HOME>/brain/ — nodes.jsonl (each
// line a whole node, the last line for an id wins) and edges.jsonl. Nothing
// is rewritten in place, so another Omni process (a sub-agent) can append at
// the same time, and a reader only parses the bytes added since it last
// looked. No server, no login, no native module: it runs wherever Omni does,
// Termux included.
//
// The brain is a record, never a dependency: every helper below swallows its
// own errors, so a full disk or a bad line can't break a turn.

import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { HOME } from "../config.mjs";
import { publishActivity } from "../../local/activity-bus.mjs";

export const CATEGORIES = ["project", "session", "memory", "summary", "plan", "todo"];
const MAX_BODY = 20_000;   // a forge digest or a long plan fits; a runaway can't bloat every read
const MAX_LABEL = 80;

export function brainDir() { return path.join(HOME, "brain"); }
const nodesFile = () => path.join(brainDir(), "nodes.jsonl");
const edgesFile = () => path.join(brainDir(), "edges.jsonl");

// ---- the in-memory index, refreshed from what was appended -----------------

let cache = null;   // { dir, nodes: Map, edges: Map, offsets: { nodes, edges } }

function freshCache(dir) {
  return { dir, nodes: new Map(), edges: new Map(), offsets: { nodes: 0, edges: 0 } };
}

// Read the complete lines appended to `file` since `offset`. A line still
// being written (no newline yet) is left for the next read.
function readAppended(file, offset) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return { lines: [], offset: 0, reset: offset > 0 }; }
  try {
    const size = fs.fstatSync(fd).size;
    const reset = size < offset; // the file was replaced or cut: start over
    if (reset) offset = 0;
    if (size === offset) return { lines: [], offset, reset };
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    const text = buf.toString("utf8");
    const end = text.lastIndexOf("\n");
    if (end < 0) return { lines: [], offset, reset };
    const lines = text.slice(0, end).split("\n");
    return { lines, offset: offset + Buffer.byteLength(text.slice(0, end + 1)), reset };
  } finally {
    fs.closeSync(fd);
  }
}

const edgeKey = (s, t, k) => `${s}\u0000${t}\u0000${k}`;

function load() {
  const dir = brainDir();
  if (!cache || cache.dir !== dir) cache = freshCache(dir);
  const n = readAppended(nodesFile(), cache.offsets.nodes);
  if (n.reset) cache.nodes.clear();
  for (const line of n.lines) {
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (r?.op === "put" && r.node?.id) cache.nodes.set(r.node.id, r.node);
    else if (r?.op === "del" && r.id) cache.nodes.delete(r.id);
  }
  cache.offsets.nodes = n.offset;
  const e = readAppended(edgesFile(), cache.offsets.edges);
  if (e.reset) cache.edges.clear();
  for (const line of e.lines) {
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (!r?.s || !r?.t) continue;
    const key = edgeKey(r.s, r.t, r.k || "related");
    if (r.op === "del") cache.edges.delete(key);
    else cache.edges.set(key, { source: r.s, target: r.t, kind: r.k || "related" });
  }
  cache.offsets.edges = e.offset;
  return cache;
}

function append(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(record) + "\n");
}

function safePublish(event) {
  try { publishActivity(event); } catch { /* the view is decorative */ }
}

// ---- nodes and links ---------------------------------------------------------

const clip = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const firstLine = (s) => String(s ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";

export function newNodeId(category) {
  return `${category}-${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
}

// Add a node, or update it when the id exists (created stays, the rest is
// merged). `links` are [{ target, kind }] from this node. Returns the node.
export function putNode({ id, category, label, body = "", tags = [], meta = {}, links = [] }) {
  if (!CATEGORIES.includes(category)) throw new Error(`category must be one of: ${CATEGORIES.join(", ")}`);
  const c = load();
  const prev = id ? c.nodes.get(id) : null;
  const now = new Date().toISOString();
  const node = {
    id: id || newNodeId(category),
    category,
    label: clip(label || firstLine(body) || category, MAX_LABEL),
    body: clip(body, MAX_BODY),
    tags: [...new Set((tags || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))],
    meta: { ...(prev?.meta || {}), ...meta },
    created: prev?.created || now,
    updated: now,
  };
  append(nodesFile(), { op: "put", node });
  // The read offset is left alone: the next load() re-reads this line (the
  // same node again) along with anything another process appended meanwhile.
  c.nodes.set(node.id, node);
  const linked = [];
  for (const l of links || []) if (l?.target && link(node.id, l.target, l.kind)) linked.push(l.target);
  safePublish({ kind: "brain_write", op: prev ? "update" : "add", id: node.id, category, label: node.label, links: linked });
  return node;
}

// Link two nodes (once per source/target/kind). True when it was new.
export function link(source, target, kind = "related") {
  if (!source || !target || source === target) return false;
  const c = load();
  const key = edgeKey(source, target, kind);
  if (c.edges.has(key)) return false;
  append(edgesFile(), { op: "put", s: source, t: target, k: kind });
  c.edges.set(key, { source, target, kind });
  safePublish({ kind: "brain_link", source, target, edgeKind: kind });
  return true;
}

export function getNode(id) { return load().nodes.get(id) || null; }

// Newest first, optionally one category.
export function listNodes({ category = null, limit = 50 } = {}) {
  const all = [...load().nodes.values()].filter((n) => !category || n.category === category);
  all.sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0));
  return limit ? all.slice(0, limit) : all;
}

export function edgesOf(id) {
  return [...load().edges.values()].filter((e) => e.source === id || e.target === id);
}

export function allEdges() { return [...load().edges.values()]; }

export function stats() {
  const c = load();
  const byCategory = Object.fromEntries(CATEGORIES.map((k) => [k, 0]));
  for (const n of c.nodes.values()) byCategory[n.category] = (byCategory[n.category] || 0) + 1;
  return { dir: brainDir(), nodes: c.nodes.size, edges: c.edges.size, byCategory };
}

// Word search over label, body and tags. Every hit is announced as a brain
// read, so the view can pulse the nodes that were recalled.
export function searchBrain(query, { limit = 10, category = null } = {}) {
  const words = String(query || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
  if (!words.length) return [];
  const hits = [];
  for (const n of load().nodes.values()) {
    if (category && n.category !== category) continue;
    const label = n.label.toLowerCase();
    const hay = `${label} ${n.body.toLowerCase()} ${n.tags.join(" ")}`;
    let score = 0;
    for (const w of words) {
      if (!hay.includes(w)) continue;
      score += label.includes(w) ? 3 : 1;
    }
    if (score) hits.push({ node: n, score });
  }
  hits.sort((a, b) => b.score - a.score || (a.node.updated < b.node.updated ? 1 : -1));
  const top = hits.slice(0, limit).map((h) => h.node);
  if (top.length) safePublish({ kind: "brain_read", ids: top.map((n) => n.id), query: clip(query, 80) });
  return top;
}

// ---- where a write belongs: the current session and project ----------------

let current = { sessionId: null, projectId: null };
export function currentSession() { return { ...current }; }
export function resetBrainForTests() { cache = null; current = { sessionId: null, projectId: null }; }

const safely = (fn) => { try { return fn(); } catch { return null; } };

// The conversation you type into (and an ACP or API session) becomes the
// current one; a sub-agent or self-review log is linked under it instead.
const SPAWNED_KINDS = new Set(["subagent", "review"]);

export function recordSession({ id, code = "", file = "", kind = "main", cwd = "", projectId = "", projectLabel = "" }) {
  return safely(() => {
    if (projectId) putNode({ id: projectId, category: "project", label: projectLabel || cwd, body: cwd, meta: { cwd } });
    const spawned = SPAWNED_KINDS.has(kind) && current.sessionId;
    // A sub-agent run as its own process (a worktree agent) has no current
    // session here: its parent passes its id in OMNI_PARENT_SESSION.
    const parent = !current.sessionId && SPAWNED_KINDS.has(kind) ? process.env.OMNI_PARENT_SESSION || null : null;
    const links = [];
    if (projectId) links.push({ target: projectId, kind: "in" });
    const node = putNode({
      id, category: "session", label: `${kind === "main" ? "session" : kind} ${code}`.trim(),
      body: file, meta: { code, file, kind, cwd },
      links,
    });
    if (spawned) link(current.sessionId, node.id, "spawned");
    else {
      if (parent) link(parent, node.id, "spawned");
      current = { sessionId: node.id, projectId: projectId || current.projectId };
    }
    return node;
  });
}

const sessionLink = (kind) => (current.sessionId ? [{ target: current.sessionId, kind }] : []);

// A memory record from either memory provider (a layered atom or a legacy line).
export function recordMemory(rec, { provider = "" } = {}) {
  return safely(() => {
    if (!rec?.id || !rec.text) return null;
    const meta = { provider, memoryId: rec.id };
    if (rec.type) meta.type = rec.type;
    if (rec.confidence != null) meta.confidence = rec.confidence;
    if (rec.sources?.[0]?.source) meta.source = rec.sources[0].source;
    return putNode({ id: `memory-${rec.id}`, category: "memory", label: firstLine(rec.text), body: rec.text, tags: rec.tags, meta, links: sessionLink("learned in") });
  });
}

// A compaction digest: what the dropped part of the conversation was.
export function recordSummary({ text, mode = "", summarizer = null, dropped = 0 }) {
  return safely(() => {
    if (!String(text || "").trim()) return null;
    const id = "summary-" + createHash("sha1").update(`${current.sessionId}\u0000${text}`).digest("hex").slice(0, 12);
    if (getNode(id)) return getNode(id); // the same digest again changes nothing
    const label = `summary (${mode || "digest"}${dropped ? `, ${dropped} messages` : ""})`;
    return putNode({ id, category: "summary", label, body: text, meta: { mode, summarizer, dropped }, links: sessionLink("summarizes") });
  });
}

// An approved plan, whole (nothing else keeps its text). Returns its id.
let activePlanId = null;
export function recordPlan(text) {
  return safely(() => {
    if (!String(text || "").trim()) return null;
    const node = putNode({ category: "plan", label: firstLine(text).replace(/^#+\s*/, ""), body: text, links: sessionLink("planned in") });
    return node.id;
  });
}

// Run `fn` with todos it adds linked to `planId` as its steps.
export function withPlan(planId, fn) {
  const before = activePlanId;
  activePlanId = planId;
  try { return fn(); } finally { activePlanId = before; }
}

// Mirror the project's todo list: a node per todo, rewritten only when its
// title, status or notes changed.
export function syncTodos(todos = [], { project = "" } = {}) {
  return safely(() => {
    const scope = project || current.projectId || "project";
    let written = 0;
    for (const t of todos) {
      if (!t?.id || !t.title) continue;
      const id = `todo-${scope}-${t.id}`;
      const prev = getNode(id);
      const meta = { todoId: t.id, status: t.status || "pending", notes: t.notes || "" };
      if (prev && prev.label === clip(t.title, MAX_LABEL) && prev.meta?.status === meta.status && (prev.meta?.notes || "") === meta.notes) continue;
      const links = prev ? [] : activePlanId ? [{ target: activePlanId, kind: "step of" }] : sessionLink("added in");
      putNode({ id, category: "todo", label: t.title, body: t.notes || "", meta, links });
      written++;
    }
    return written;
  });
}
