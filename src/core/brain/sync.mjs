// Optional sync: mirror Omni's brain (store.mjs) into omni.brains, one way.
//
// Omni's brain stays the source of truth and works with no server. With sync
// on (/brain sync on), each node becomes an omni.brains page
// "omni/<category>/<id>" and each link an omni.brains link, so other apps on
// the shared brain see what Omni learned. Only what changed since the last
// sync is sent: <brain>/sync.json remembers each node's `updated` and each
// link already made.
//
// When: about 30 s after Omni writes to its brain, in the background, and on
// /brain sync now. Never while the omni.brains server isn't answering (it is
// never started from here), never more than one run at a time, and a failure
// never reaches the turn: it is kept for /brain sync status and retried on
// the next write.

import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { brainDir, listNodes, allEdges } from "./store.mjs";
import { atomicWriteFileSync } from "../atomic-write.mjs";
import { activityBus } from "../../local/activity-bus.mjs";
import { brainTool, brainConfigured, brainBaseUrl, brainHealthy } from "../../integrations/omnibrains.mjs";

export const SYNC_DELAY_MS = Number(process.env.OMNI_BRAIN_SYNC_MS) || 30_000;
const BATCH = 50;            // put_pages takes at most 50 pages a call
const MAX_BATCHES = 10;      // 500 pages a run; the rest go next run
const MAX_LINKS = 500;       // links a run
const POLLS = 5;             // a batch still committing is read back this often

const stateFile = () => path.join(brainDir(), "sync.json");

export function loadSyncState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    return { enabled: !!s.enabled, pages: s.pages || {}, links: s.links || {}, last: s.last || null };
  } catch {
    return { enabled: false, pages: {}, links: {}, last: null };
  }
}

function saveSyncState(s) {
  fs.mkdirSync(brainDir(), { recursive: true });
  atomicWriteFileSync(stateFile(), JSON.stringify(s, null, 1) + "\n");
}

export function setSyncEnabled(on) {
  const s = loadSyncState();
  s.enabled = !!on;
  saveSyncState(s);
  if (on) scheduleSync(1000);
  else clearTimeout(timer);
  return s;
}

// ---- pages ------------------------------------------------------------------

// Slugs are lowercase words joined by "-" under "omni/<category>/". An id
// longer than 120 keeps its first 107 characters plus a hash of the whole id,
// so two long ids that start the same way get their own pages.
export function slugFor(node) {
  const clean = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
  let id = clean(node.id);
  if (id.length > 120) id = `${id.slice(0, 107).replace(/-+$/, "")}-${createHash("sha1").update(String(node.id)).digest("hex").slice(0, 12)}`;
  return `omni/${clean(node.category)}/${id}`;
}

const yamlStr = (s) => JSON.stringify(String(s ?? ""));   // a JSON string is a valid YAML scalar

export function pageFor(node) {
  const tags = ["omni", `omni-${node.category}`, ...(node.tags || [])].map((t) => String(t).toLowerCase().replace(/[^a-z0-9-]+/g, "-")).filter(Boolean);
  const lines = [
    "---",
    `title: ${yamlStr(node.label)}`,
    "type: note",
    `tags: [${[...new Set(tags)].join(", ")}]`,
    `omni_id: ${yamlStr(node.id)}`,
    `omni_category: ${node.category}`,
    `created: ${yamlStr(node.created)}`,
    `updated: ${yamlStr(node.updated)}`,
    "---",
    "",
    `# ${String(node.label || node.id).replace(/\r?\n/g, " ")}`,
    "",
    String(node.body || "").trim() || `_${node.category} from Omni_`,
    "",
  ];
  return { slug: slugFor(node), content: lines.join("\n") };
}

// ---- one run ----------------------------------------------------------------

const linkKey = (e) => `${e.source}\u0000${e.target}\u0000${e.kind}`;

// What a run would send: nodes new or changed since they were last synced,
// and links between synced pages that weren't made yet.
export function pendingWork(state = loadSyncState()) {
  const nodes = listNodes({ limit: 0 }).filter((n) => state.pages[n.id] !== n.updated);
  nodes.reverse(); // oldest first, so links find their targets already there
  return { nodes, edges: allEdges().filter((e) => !state.links[linkKey(e)]) };
}

async function putBatch(tool, pages) {
  const requestId = randomUUID();
  let { json } = await tool("put_pages", { request_id: requestId, pages });
  for (let i = 0; i < POLLS && json && json.terminal === false; i++) {
    await new Promise((r) => setTimeout(r, Math.min(5000, Number(json.retry_after_ms) || 1000)));
    ({ json } = await tool("put_pages", { request_id: requestId }));
  }
  const ok = new Set();
  for (const p of json?.pages || []) if (p?.state === "committed" && p.slug) ok.add(p.slug);
  return ok;
}

let running = null;

// A run lasts a while: whether sync is on is the user's to change meanwhile.
function saveProgress(state) {
  state.enabled = loadSyncState().enabled;
  saveSyncState(state);
}

// Sync now. Resolves to { ok, pages, links, left, skipped?, error? } and
// never throws. `tool` and `healthy` are for tests.
export function runSync({ force = false, tool = brainTool, healthy = () => brainHealthy(brainBaseUrl()) } = {}) {
  if (running) return running;
  running = (async () => {
    const state = loadSyncState();
    if (!state.enabled && !force) return { ok: false, skipped: "sync is off (/brain sync on)", pages: 0, links: 0, left: 0 };
    if (!brainConfigured()) return { ok: false, skipped: "omni.brains isn't connected (/brain connect)", pages: 0, links: 0, left: 0 };
    if (!(await healthy())) return { ok: false, skipped: `omni.brains isn't answering at ${brainBaseUrl()} (/brain start)`, pages: 0, links: 0, left: 0 };

    const { nodes, edges } = pendingWork(state);
    let pages = 0, links = 0, error = null;
    const bySlug = new Map();
    try {
      for (let b = 0; b < MAX_BATCHES && b * BATCH < nodes.length; b++) {
        const chunk = nodes.slice(b * BATCH, (b + 1) * BATCH);
        const out = chunk.map(pageFor);
        chunk.forEach((n, i) => bySlug.set(out[i].slug, n));
        const committed = await putBatch(tool, out);
        for (const slug of committed) {
          const n = bySlug.get(slug);
          if (n) { state.pages[n.id] = n.updated; pages++; }
        }
        saveProgress(state); // progress survives a failure later in the run
      }
      const known = new Map(listNodes({ limit: 0 }).map((n) => [n.id, n]));
      for (const e of edges) {
        if (links >= MAX_LINKS) break;
        const s = known.get(e.source), t = known.get(e.target);
        if (!s || !t || !state.pages[s.id] || !state.pages[t.id]) continue; // both pages first
        try {
          await tool("add_link", { from: slugFor(s), to: slugFor(t), context: e.kind, link_source: "omni" });
          state.links[linkKey(e)] = 1;
          links++;
        } catch (err) {
          if (!/page_not_found|not found/i.test(String(err.message))) throw err;
          // A page went missing on the omni.brains side: send both again next run.
          delete state.pages[s.id];
          delete state.pages[t.id];
        }
      }
    } catch (e) {
      error = String(e?.message || e).slice(0, 300);
    }
    const after = pendingWork(state);
    state.last = { time: new Date().toISOString(), ok: !error, pages, links, error, left: after.nodes.length };
    saveProgress(state);
    // More than one run's worth was waiting: carry on shortly. Anything else
    // left (a page omni.brains lost) waits for the next brain write.
    if (!error && nodes.length > MAX_BATCHES * BATCH && state.enabled) scheduleSync(2000);
    return { ok: !error, pages, links, left: after.nodes.length, error };
  })().finally(() => { running = null; });
  return running;
}

// ---- automatic --------------------------------------------------------------

let timer = null;
export function scheduleSync(ms = SYNC_DELAY_MS) {
  clearTimeout(timer);
  timer = setTimeout(() => { runSync().catch(() => {}); }, ms);
  timer.unref?.();
}

function onActivity(e) {
  if (e?.replay || (e?.kind !== "brain_write" && e?.kind !== "brain_link")) return;
  if (!loadSyncState().enabled) return;
  scheduleSync();
}
activityBus.on("activity", onActivity);

export function syncStatus() {
  const s = loadSyncState();
  return { enabled: s.enabled, synced: Object.keys(s.pages).length, links: Object.keys(s.links).length, last: s.last, pending: pendingWork(s).nodes.length };
}

export function resetSyncForTests() {
  clearTimeout(timer);
  running = null;
}
