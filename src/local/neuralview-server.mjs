// Local server for /brain view — Omni's brain drawn as a live 3D neural view
// (page: neuralview-page.mjs, ported from DariusAI's view). It serves the
// brain graph (Omni's own brain store, src/core/brain/store.mjs, plus the
// live session/tool/file nodes the agent loop announces) and streams the
// activity bus so the page can pulse as Omni thinks, runs tools and reads or
// writes its brain.
//
// Started on demand by /brain view, never at boot. Tied to this Omni's
// lifetime: unref'd so it never keeps Omni alive, and stopped on exit; open
// pages are told Omni closed.
//
// Self-contained on purpose: node:http, one inline page, no CDN assets, no
// external services, nothing leaves 127.0.0.1. Brought back from the server
// 3.6.9 removed, with its guards (loopback Host only, strict CSP) and one
// more: a random key per run that every request must carry, so another
// local program or a page in the browser can't read the brain by guessing
// the port.

import http from "node:http";
import { randomBytes } from "node:crypto";
import { activityBus, recentActivity, liveGraph } from "./activity-bus.mjs";
import {
  COORDINATOR_ID, SESSIONS_HUB_ID, TOOLS_HUB_ID, FILES_HUB_ID, CHAT_MEMORY_ID, CODEGRAPH_ID, OKF_ROOT_ID,
} from "./graph-ids.mjs";
import { listNodes, allEdges, getNode, edgesOf, stats, CATEGORIES } from "../core/brain/store.mjs";
import { PAGE } from "./neuralview-page.mjs";

export const PAGE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// The events the page draws. Anything else on the bus (memory text, L0
// records) stays in the process.
export const STREAMED_KINDS = new Set(["thinking", "tool_call", "brain_write", "brain_read", "brain_link", "live_node", "live_edge"]);

const MAX_BRAIN_NODES = 800;   // newest first; the view is for seeing activity, not an archive
const MAX_TOOL_CALLS = 300;    // newest live tool-call nodes kept on the map

const HUBS = [
  ...CATEGORIES.map((k) => ({ id: "cat-" + k, label: { memory: "Memories", summary: "Summaries", plan: "Plans", todo: "Todos", session: "Sessions", project: "Projects" }[k] || k, category: "hub" })),
  { id: TOOLS_HUB_ID, label: "Tools", category: "hub" },
  { id: FILES_HUB_ID, label: "Files", category: "hub" },
  { id: CHAT_MEMORY_ID, label: "Chat memory", category: "hub" },
  { id: CODEGRAPH_ID, label: "Code graph", category: "hub" },
  { id: OKF_ROOT_ID, label: "Knowledge", category: "hub" },
];

// The graph the page draws: the brain at the centre, a hub per category and
// per tool route, Omni's brain nodes, and the live nodes of this run.
export function buildBrainGraph() {
  const nodes = new Map();
  const edges = [];
  const add = (n) => { if (!nodes.has(n.id)) nodes.set(n.id, n); };
  add({ id: COORDINATOR_ID, label: "Omni brain", category: "brain" });
  for (const h of HUBS) { add(h); edges.push({ source: COORDINATOR_ID, target: h.id, kind: "hub" }); }
  // Live sessions hang off the Sessions hub too.
  const sessionsHub = "cat-session";

  for (const n of listNodes({ limit: MAX_BRAIN_NODES })) {
    add({ id: n.id, label: n.label, category: n.category, updated: n.updated });
    edges.push({ source: "cat-" + n.category, target: n.id, kind: "in" });
  }
  for (const e of allEdges()) edges.push({ source: e.source, target: e.target, kind: e.kind });

  const live = liveGraph();
  const calls = live.nodes.filter((n) => n.nodeKind === "tool-call");
  const keepCalls = new Set(calls.slice(-MAX_TOOL_CALLS).map((n) => n.id));
  for (const n of live.nodes) {
    if (n.nodeKind === "tool-call" && !keepCalls.has(n.id)) continue;
    const category = n.nodeKind === "tool-call" ? "tool" : (n.nodeKind || "live");
    add({ id: n.id, label: n.label, category, live: true });
    const parent = n.parent === SESSIONS_HUB_ID ? sessionsHub : n.parent;
    if (parent) edges.push({ source: parent, target: n.id, kind: "live" });
  }
  for (const e of live.edges) edges.push({ source: e.source, target: e.target, kind: e.kind });

  const seen = new Set();
  const kept = [];
  for (const e of edges) {
    if (!nodes.has(e.source) || !nodes.has(e.target) || e.source === e.target) continue;
    const key = e.source + "\u0000" + e.target;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(e);
  }
  return { coordinator: COORDINATOR_ID, nodes: [...nodes.values()], edges: kept, counts: stats().byCategory };
}

// One node's detail, for the page's side panel.
export function brainNodeDetail(id) {
  const n = getNode(id);
  if (!n) return null;
  return { ...n, body: String(n.body || "").slice(0, 4000), edges: edgesOf(id).slice(0, 100) };
}

let activeServer = null;
let activePort = null;
let accessKey = null;
const clients = new Set();
let exitHookInstalled = false;
let startInFlight = null;

function sendEvent(res, event) {
  try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch { /* client already gone */ }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Content-Security-Policy": PAGE_CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  res.end(html);
}

function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

// DNS rebinding points an attacker's hostname at 127.0.0.1; refusing any
// Host that isn't a loopback name breaks it.
export function hostAllowed(req) {
  const host = String(req.headers.host || "");
  if (!host) return false;
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  return name === "localhost" || name === "127.0.0.1" || name === "[::1]";
}

function streamEvents(req, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", "Connection": "keep-alive" });
  res.write("retry: 2000\n\n");
  for (const event of recentActivity()) if (STREAMED_KINDS.has(event.kind)) sendEvent(res, { ...event, replay: true });
  sendEvent(res, { kind: "_replay_end", pid: process.pid });
  const onActivity = (event) => { if (STREAMED_KINDS.has(event.kind)) sendEvent(res, event); };
  activityBus.on("activity", onActivity);
  clients.add(res);
  const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* gone */ } }, 20000);
  ping.unref?.();
  req.on("close", () => {
    clearInterval(ping);
    activityBus.off("activity", onActivity);
    clients.delete(res);
  });
}

function requestHandler(req, res) {
  if (!hostAllowed(req)) return sendText(res, 403, "the neural view only answers requests addressed to localhost\n");
  let url;
  try { url = new URL(req.url, "http://localhost"); } // "//" isn't an address, and a throw here ends Omni
  catch { return sendText(res, 400, "bad address\n"); }
  if (req.method !== "GET") return sendText(res, 405, "GET only\n");
  if (url.pathname === "/api/whoami") return sendJson(res, 200, { app: "omni-neuralview" });
  if (!accessKey || url.searchParams.get("k") !== accessKey) return sendText(res, 403, "open the neural view with /brain view in Omni\n");
  try {
    if (url.pathname === "/") return sendHtml(res, 200, PAGE);
    if (url.pathname === "/api/graph") return sendJson(res, 200, buildBrainGraph());
    if (url.pathname === "/api/node") {
      const d = brainNodeDetail(url.searchParams.get("id") || "");
      return d ? sendJson(res, 200, d) : sendJson(res, 404, { error: "not in the brain" });
    }
    if (url.pathname === "/api/events") return streamEvents(req, res);
    return sendText(res, 404, "not found\n");
  } catch (e) {
    return sendJson(res, 500, { error: String(e?.message || e) });
  }
}

export function neuralViewStatus() {
  if (!activeServer) return { running: false, clients: 0 };
  return { running: true, port: activePort, url: `http://localhost:${activePort}/?k=${accessKey}`, clients: clients.size };
}

export function stopNeuralView({ reason = "closed" } = {}) {
  if (!activeServer) return false;
  for (const res of clients) { sendEvent(res, { kind: "_shutdown", reason }); try { res.end(); } catch { /* gone */ } }
  clients.clear();
  try { activeServer.close(); } catch { /* already closing */ }
  activeServer.closeAllConnections?.();
  activeServer = null;
  activePort = null;
  accessKey = null;
  return true;
}

// Binds the first free port from `port` (20 tries). Two callers share one start.
export function startNeuralView({ port = 5678 } = {}) {
  if (activeServer) return Promise.resolve(neuralViewStatus());
  if (startInFlight) return startInFlight;
  startInFlight = new Promise((resolve, reject) => {
    const tryPort = (p, left) => {
      const server = http.createServer(requestHandler);
      server.on("error", (err) => {
        if (err.code === "EADDRINUSE" && left > 0) tryPort(p + 1, left - 1);
        else reject(err);
      });
      server.listen(p, "127.0.0.1", () => {
        activeServer = server;
        activePort = server.address().port;
        accessKey = randomBytes(16).toString("hex");
        server.unref();
        if (!exitHookInstalled) { exitHookInstalled = true; process.on("exit", () => stopNeuralView()); }
        resolve(neuralViewStatus());
      });
    };
    tryPort(port, 20);
  }).finally(() => { startInFlight = null; });
  return startInFlight;
}
