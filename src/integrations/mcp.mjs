// MCP (Model Context Protocol) client — proxy-tool architecture.
//
// Instead of registering every MCP tool into the model's context (10k+ tokens
// per server), we register ONE `mcp` proxy tool (~200 tokens). The model uses it
// to search/describe/call tools on demand. Servers connect LAZILY on first call,
// tool metadata is cached to <HOME>/mcp-cache.json so search/describe work with
// no live connection, and idle servers disconnect after a timeout.
//
// Optional `directTools` promotes selected tools to first-class Omni Agent tools
// (named mcp__<server>__<tool>) registered from the cache.
//
// Transports: stdio (command/args/env), StreamableHTTP (url/headers), and the
// older HTTP+SSE one (a GET event stream plus a POST endpoint it names;
// "transport": "sse", or a url ending in /sse).
//
// Requests a server sends us: ping, roots/list (this folder),
// sampling/createMessage (the server asks Omni's model; the user OKs each
// one) and elicitation/create (the server asks the user to fill in a form).
// The last two are only offered when a front end with a person at it set
// handlers (setMcpClientHandlers); a headless run doesn't advertise them.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { HOME } from "../core/config.mjs";
import { tools, impl } from "../tools/index.mjs";
import { INSTALL_ROOT } from "../paths.mjs";
import { atomicWriteFileSync } from "../core/atomic-write.mjs";
import { killTree } from "../core/kill-tree.mjs";
import { authHeaderFor, authHeaderSync, refreshSignIn } from "./mcp-auth.mjs";

const CACHE_PATH = path.join(HOME, "mcp-cache.json");
const TRUST_PATH = path.join(HOME, "mcp-trust.json");
// The MCP revision Omni asks for. A server that speaks an older one answers
// with that (2024-11-05, 2025-03-26, 2025-06-18), and Omni goes on in it:
// nothing Omni sends depends on the newer revisions. Asking for 2024-11-05,
// as Omni did, told servers it couldn't take elicitation (a 2025-06-18
// feature) even though it offers it.
export const MCP_PROTOCOL_VERSION = "2025-11-25";
const OMNI_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(INSTALL_ROOT, "package.json"), "utf8")).version || "0.0.0"; } catch { return "0.0.0"; }
})();
// How long one call may take. OMNI_MCP_RPC_TIMEOUT_MS changes it (tests use a
// short one). Time the server spends waiting for the user isn't counted.
const RPC_TIMEOUT = Number(process.env.OMNI_MCP_RPC_TIMEOUT_MS) > 0 ? Number(process.env.OMNI_MCP_RPC_TIMEOUT_MS) : 30000;

let servers = {}; // { name: def }
let settings = { idleTimeout: 10, directTools: false };
let untrustedNames = new Set(); // names sourced from a project-local .mcp.json
// Names defined by a file in <HOME>/mcp/ (services.mjs, /connect). Only these
// get a saved sign-in attached, and only when the URL matches the one the
// sign-in was made for (mcp-auth.mjs).
let serviceNames = new Set();
let sources = {}; // name -> "config" | "service" | "project"
let confirmServer = null; // (name, target) => Promise<boolean> — set by the REPL
const connections = new Map(); // name -> conn

// Lets the REPL supply a human-confirm callback once it has one (see
// repl.mjs). One-shot/non-interactive runs never call this, so untrusted
// servers there hit the "no one to ask" branch in ensureConnected and refuse
// to connect rather than silently proceeding.
export function setMcpConfirm(fn) {
  confirmServer = fn;
}

// ---- requests from the server ------------------------------------------------
// handlers.sample(serverName, params) → { role, content, model, stopReason }
// handlers.elicit(serverName, params) → { action: "accept"|"decline"|"cancel", content? }
// Either may throw to refuse (the server gets a JSON-RPC error).
let clientHandlers = { sample: null, elicit: null };
export function setMcpClientHandlers(handlers = {}) {
  clientHandlers = { sample: handlers.sample || null, elicit: handlers.elicit || null };
}

export function clientCapabilities() {
  return {
    roots: { listChanged: false },
    ...(clientHandlers.sample ? { sampling: {} } : {}),
    ...(clientHandlers.elicit ? { elicitation: {} } : {}),
  };
}

// → { result } or { error: { code, message } }
export async function answerServerRequest(serverName, msg) {
  const fail = (code, message) => ({ error: { code, message } });
  try {
    switch (msg.method) {
      case "ping":
        return { result: {} };
      case "roots/list": {
        const cwd = process.cwd();
        return { result: { roots: [{ uri: pathToFileURL(cwd).href, name: path.basename(cwd) || cwd }] } };
      }
      case "sampling/createMessage":
        if (!clientHandlers.sample) return fail(-32601, "this Omni session can't sample (no one is there to approve it)");
        return { result: await clientHandlers.sample(serverName, msg.params || {}) };
      case "elicitation/create":
        if (!clientHandlers.elicit) return fail(-32601, "this Omni session can't ask the user (no one is there)");
        return { result: await clientHandlers.elicit(serverName, msg.params || {}) };
      default:
        return fail(-32601, `method not supported: ${msg.method}`);
    }
  } catch (e) {
    return fail(-1, e?.message || String(e));
  }
}

const isRequest = (m) => m && typeof m.method === "string" && m.id != null;
const isNotification = (m) => m && typeof m.method === "string" && m.id == null;

// A server's notification. Only one changes anything here: the tool list
// changed (a server that loads tools late, a plugin enabled), so it is read
// again and the cache updated. Before this, Omni kept the tools of the
// moment it connected until the next reconnect.
function handleNotification(conn, msg) {
  if (msg.method !== "notifications/tools/list_changed" || !conn.ready || conn.dead) return;
  listTools(conn)
    .then((list) => {
      if (conn.dead || !list) return;
      conn.tools = list;
      cacheTools(conn.name, conn.tools);
    })
    .catch(() => { /* keep the list we had */ });
}

// Every page of a server's tool list, or null when it gave none. A server
// that keeps handing out the same cursor doesn't loop forever.
async function listTools(conn) {
  const out = [];
  const seen = new Set();
  let cursor;
  for (;;) {
    const page = await rpc(conn, "tools/list", cursor ? { cursor } : {});
    if (!Array.isArray(page?.tools)) return cursor ? out : null;
    out.push(...page.tools);
    cursor = page.nextCursor;
    if (!cursor || seen.has(cursor)) return out;
    seen.add(cursor);
  }
}

// A call's time limit. It stands still while the server waits for a form or
// an approval from the user (replyToServer), who may take longer than that.
function callTimer(conn, onTimeout) {
  let left = RPC_TIMEOUT, since = 0, t = null;
  const timer = {
    pause() { if (t) { clearTimeout(t); t = null; left -= Date.now() - since; } },
    resume() { if (!t) { since = Date.now(); t = setTimeout(() => { timer.clear(); onTimeout(); }, Math.max(1, left)); t.unref?.(); } },
    clear() { clearTimeout(t); t = null; conn.timers.delete(timer); },
  };
  (conn.timers ??= new Set()).add(timer);
  if (!conn.asking) timer.resume();
  return timer;
}

// Answer a server's request on whichever way back the transport has.
async function replyToServer(conn, msg) {
  conn.asking = (conn.asking || 0) + 1;
  for (const t of conn.timers || []) t.pause();
  let answer;
  try { answer = await answerServerRequest(conn.name, msg); }
  finally { if (!--conn.asking) for (const t of conn.timers || []) t.resume(); }
  const body = JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...answer });
  if (conn.transport === "stdio") {
    if (!conn.dead) conn.proc.stdin.write(body + "\n");
    return;
  }
  const url = conn.transport === "sse" ? conn.endpoint : conn.url;
  if (!url) return;
  const headers = await httpHeaders(conn, { "Content-Type": "application/json", Accept: "application/json, text/event-stream" });
  await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(RPC_TIMEOUT) }).then((r) => r.body?.cancel?.()).catch(() => {});
}

// Read an SSE body as it arrives, calling onEvent({ event, data }) per event.
// Resolves when the stream ends or onEvent returns true (stop reading).
async function readSse(body, onEvent, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let cr = "";   // a \r that ended a chunk: its \n may start the next one
  try {
    for (;;) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      let text = cr + decoder.decode(value, { stream: true });
      cr = text.endsWith("\r") ? "\r" : "";
      if (cr) text = text.slice(0, -1);
      buf += text.replace(/\r\n/g, "\n");
      let cut;
      while ((cut = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        let event = "message";
        const data = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (!data.length) continue;
        if (await onEvent({ event, data: data.join("\n") })) return;
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
}

// ---- per-project trust cache ------------------------------------------------
// A server from .mcp.json is trusted once its exact definition (command/args/
// env or url/headers) has been confirmed for this cwd. Any change to the
// definition changes the fingerprint and re-triggers confirmation — a repo
// can't get one host approved and later swap in a different command.

function readTrust() {
  try {
    return JSON.parse(fs.readFileSync(TRUST_PATH, "utf8"));
  } catch {
    return {};
  }
}

function trustKey(name) {
  return `${process.cwd()}::${name}`;
}

function defFingerprint(def) {
  return createHash("sha256").update(JSON.stringify(def)).digest("hex").slice(0, 16);
}

function isTrusted(name, def) {
  return readTrust()[trustKey(name)] === defFingerprint(def);
}

function markTrusted(name, def) {
  const trust = readTrust();
  trust[trustKey(name)] = defFingerprint(def);
  try {
    fs.mkdirSync(path.dirname(TRUST_PATH), { recursive: true });
    // Atomic: a truncated trust file parses as "nothing trusted", which
    // would re-prompt for every project MCP server the user approved.
    atomicWriteFileSync(TRUST_PATH, JSON.stringify(trust, null, 2));
  } catch {
    /* best effort */
  }
}

// Minimal environment for stdio MCP servers. Full `process.env` inheritance
// would hand every configured provider's API key and any other shell secret
// to whatever command the server config names — set `inheritEnv: true` on a
// server definition to opt back into full inheritance when a server genuinely
// needs it (e.g. reading a cloud CLI's own env-based config).
const SAFE_ENV_KEYS = [
  "PATH", "Path", "PATHEXT", "SystemRoot", "windir", "TEMP", "TMP", "TMPDIR",
  "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH",
  "COMSPEC", "LANG", "LC_ALL", "NODE_ENV", "SHELL",
];

function baseEnv() {
  const out = {};
  for (const k of SAFE_ENV_KEYS) if (process.env[k] !== undefined) out[k] = process.env[k];
  return out;
}

// ---- metadata cache --------------------------------------------------------

function readCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
  } catch {
    return {};
  }
}

function cacheTools(name, toolList) {
  const cache = readCache();
  cache[name] = { tools: toolList, cachedAt: new Date().toISOString() };
  try {
    fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
    atomicWriteFileSync(CACHE_PATH, JSON.stringify(cache, null, 2));
  } catch {
    /* cache is best-effort */
  }
}

function cachedTools(name) {
  return readCache()[name]?.tools || null;
}

function dropCachedTools(name) {
  const cache = readCache();
  if (!(name in cache)) return;
  delete cache[name];
  try {
    atomicWriteFileSync(CACHE_PATH, JSON.stringify(cache, null, 2));
  } catch {
    /* cache is best-effort */
  }
}

// ---- transports ------------------------------------------------------------

// A package/config-supplied command or arg can't know where Omni itself is
// installed on this machine — {{INSTALL_ROOT}} lets a manifest reference it
// portably instead of baking in a machine-specific absolute path.
function substituteInstallRoot(s) {
  return typeof s === "string" ? s.split("{{INSTALL_ROOT}}").join(INSTALL_ROOT) : s;
}

// cmd.exe argument quoting. Inside double quotes `& | < > ; ^` are plain
// characters, so every argument is wrapped in them and none of those is
// escaped: a `^` there is not an escape, the server would get it. A quote in
// the argument is doubled, which leaves cmd.exe inside the quotes, so a
// malicious MCP config can't get `& calc.exe` out of them. Only `%` still
// acts inside quotes (`%PATH%`): it is put outside them, where `^%` works.
// Backslashes before any quote are doubled: the program reads \" as a quote.
function quoteForCmdExe(arg) {
  const s = String(arg).replace(/(\\*)"/g, '$1$1""').replace(/\\+$/, "$&$&");
  return `"${s.replace(/(\\*)%/g, '$1$1"^%"')}"`;
}

// Exported for testing — call `quoteForCmdExe("foo & calc.exe")` directly.
export { quoteForCmdExe };

// True when `command` is a path with a space that must be quoted before it is
// concatenated into the cmd.exe command string. A space-free command never
// needs it, and a string that doesn't name an existing file is left alone so
// configs that put a whole command line in `command` aren't broken by quoting.
export function needsCommandQuoting(command) {
  const s = String(command ?? "");
  if (!s.includes(" ")) return false;
  try {
    return fs.statSync(s).isFile();
  } catch {
    return false;
  }
}

function connectStdio(name, def) {
  const env = { ...(def.inheritEnv ? process.env : baseEnv()), ...(def.env || {}) };
  const opts = { env, cwd: def.cwd || process.cwd(), stdio: ["pipe", "pipe", "pipe"] };

  // On Windows, npx/uvx/etc. are .cmd shims that bare spawn() can't resolve
  // (ENOENT). We run through the shell so PATHEXT finds them — but as a single
  // quoted command STRING (no args array) to avoid the DEP0190 warning that
  // fires when args are passed under shell:true. The string itself must be
  // properly escaped for cmd.exe, otherwise an arg like `foo & calc.exe` is
  // parsed as a second command (TODO #6 — the old code only quoted args with
  // whitespace, leaving `& | < > ;` as command separators).
  let command = substituteInstallRoot(def.command);
  let args = (def.args || []).map(substituteInstallRoot);
  if (process.platform === "win32") {
    const escapedArgs = args.map(quoteForCmdExe);
    // The command itself needs quoting too when it's a real path containing a
    // space (`C:\Program Files\...\server.exe`, or an {{INSTALL_ROOT}} that
    // expanded into one) — otherwise cmd.exe splits it at the space and the
    // server never starts. We only quote when the string actually resolves to
    // a file on disk, so a bare shim name (`npx`, still resolved via PATHEXT)
    // and the "whole command line in `command`" style both keep working.
    command = needsCommandQuoting(command) ? quoteForCmdExe(command) : command;
    command = escapedArgs.length ? `${command} ${escapedArgs.join(" ")}` : command;
    args = [];
    opts.shell = true;
  }

  const proc = spawn(command, args, opts);
  const conn = { name, transport: "stdio", proc, pending: new Map(), nextId: 1, tools: [] };

  const failAll = (msg) => {
    conn.dead = true;
    for (const { reject } of conn.pending.values()) reject(new Error(msg));
    conn.pending.clear();
  };

  // A failed spawn emits 'error' asynchronously — handle it so it never crashes
  // the agent; the server is simply marked dead and pending calls reject.
  proc.on("error", (err) => failAll(`MCP server "${name}" failed to start: ${err.message}`));
  proc.stdin.on("error", () => {}); // ignore EPIPE if the child died mid-write
  proc.on("exit", () => failAll(`MCP server "${name}" exited`));

  const rl = createInterface({ input: proc.stdout });
  rl.on("line", (line) => handleStdioMessage(conn, line));
  proc.stderr.on("data", (d) => {
    if (def.debug) process.stderr.write(`[mcp:${name}] ${d}`);
  });
  conn.rl = rl;
  return conn;
}

function handleStdioMessage(conn, line) {
  line = line.trim();
  if (!line) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return; // ignore non-JSON (some servers log to stdout)
  }
  handleIncoming(conn, msg);
}

// One JSON-RPC message from a server: a reply to one of ours, or a request
// of its own (answered on the way back). Notifications are ignored.
function handleIncoming(conn, msg) {
  if (isRequest(msg)) {
    replyToServer(conn, msg).catch(() => {});
    return;
  }
  if (isNotification(msg)) {
    handleNotification(conn, msg);
    return;
  }
  if (msg.id != null && conn.pending?.has(msg.id)) {
    const { resolve, reject } = conn.pending.get(msg.id);
    conn.pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
}

// The older HTTP+SSE transport (MCP 2024-11-05): a GET opens an event
// stream whose first "endpoint" event names where to POST; replies and the
// server's own requests come back as "message" events on the stream.
export function usesSseTransport(def) {
  if (!def?.url) return false;
  if (def.transport) return String(def.transport).toLowerCase() === "sse";
  try { return /\/sse\/?$/i.test(new URL(def.url).pathname); } catch { return false; }
}

function connectSse(name, def) {
  const conn = {
    name, transport: "sse", url: def.url, headers: def.headers || {}, service: serviceNames.has(name),
    pending: new Map(), nextId: 1, tools: [], endpoint: null, controller: new AbortController(),
  };
  let gotEndpoint, failEndpoint;
  conn.endpointReady = new Promise((res, rej) => { gotEndpoint = res; failEndpoint = rej; });
  conn.endpointReady.catch(() => {});
  const failAll = (err) => {
    conn.dead = true;
    failEndpoint(err);
    for (const { reject } of conn.pending.values()) reject(err);
    conn.pending.clear();
  };
  (async () => {
    const headers = await httpHeaders(conn, { Accept: "text/event-stream" });
    const res = await fetch(conn.url, { headers, signal: conn.controller.signal });
    if (res.status === 401) throw signInError(conn, res);
    if (!res.ok || !res.body) throw new Error(`MCP SSE ${res.status}: ${conn.url}`);
    await readSse(res.body, ({ event, data }) => {
      if (event === "endpoint") {
        const endpoint = new URL(data.trim(), conn.url);
        // Every request there carries this server's headers and sign-in.
        if (endpoint.origin !== new URL(conn.url).origin) throw new Error(`MCP server "${name}" asked for its messages on another site (${endpoint.origin}): refused`);
        conn.endpoint = endpoint.href;
        gotEndpoint(conn.endpoint);
        return false;
      }
      let msg;
      try { msg = JSON.parse(data); } catch { return false; }
      handleIncoming(conn, msg);
      return false;
    }, conn.controller.signal);
    failAll(new Error(`MCP server "${name}" closed its event stream`));
  })().catch((e) => { if (!conn.controller.signal.aborted) failAll(e instanceof Error ? e : new Error(String(e))); });
  return conn;
}

// A 401: what /connect needs to offer the sign-in.
function signInError(conn, res) {
  const err = new Error(conn.service
    ? `MCP HTTP 401: "${conn.name}" needs you to sign in. Run /connect ${conn.name}`
    : `MCP HTTP 401: "${conn.name}" needs a sign-in`);
  err.authRequired = true;
  err.wwwAuthenticate = res.headers.get("www-authenticate") || "";
  return err;
}

async function rpcSse(conn, method, params, call = {}) {
  if (conn.dead) throw new Error("MCP server not running");
  let wait;
  const endpoint = await Promise.race([
    conn.endpointReady,
    new Promise((_, rej) => { wait = setTimeout(() => rej(new Error(`MCP "${conn.name}" sent no endpoint event within ${RPC_TIMEOUT / 1000}s`)), RPC_TIMEOUT); }),
  ]).finally(() => clearTimeout(wait));
  const id = call.id = conn.nextId++;
  let timer;
  const answer = new Promise((resolve, reject) => {
    timer = callTimer(conn, () => {
      if (conn.pending.has(id)) { conn.pending.delete(id); reject(new Error(`MCP "${method}" timed out`)); }
    });
    const settle = (fn) => (v) => { timer.clear(); fn(v); };
    conn.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
  });
  answer.catch(() => {});   // the POST below may fail first
  const headers = await httpHeaders(conn, { "Content-Type": "application/json" });
  const res = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }), signal: AbortSignal.timeout(RPC_TIMEOUT) })
    .catch((e) => { conn.pending.delete(id); timer.clear(); throw e?.name === "TimeoutError" ? new Error(`MCP "${method}" timed out`) : e; });
  res.body?.cancel?.().catch?.(() => {});
  if (!res.ok && res.status !== 202) {
    conn.pending.delete(id);
    timer.clear();
    if (res.status === 401) throw signInError(conn, res);
    throw new Error(`MCP SSE POST ${res.status}`);
  }
  return answer;
}

function connectHttp(name, def) {
  return {
    name,
    transport: "http",
    url: def.url,
    headers: def.headers || {},
    service: serviceNames.has(name),
    nextId: 1,
    tools: [],
  };
}

// The connection's headers plus its saved sign-in, if it has one. A header
// the definition sets itself wins, so a hand-written Authorization isn't
// overridden.
async function httpHeaders(conn, extra) {
  const headers = { ...extra, ...conn.headers };
  if (conn.service && !hasHeader(headers, "authorization")) {
    const auth = await authHeaderFor(conn.name, conn.url);
    if (auth) headers.Authorization = auth;
  }
  if (conn.sessionId) headers["Mcp-Session-Id"] = conn.sessionId;
  if (conn.protocolVersion) headers["MCP-Protocol-Version"] = conn.protocolVersion;
  return headers;
}

function httpHeadersSync(conn, extra) {
  const headers = { ...extra, ...conn.headers };
  if (conn.service && !hasHeader(headers, "authorization")) {
    const auth = authHeaderSync(conn.name, conn.url);
    if (auth) headers.Authorization = auth;
  }
  if (conn.sessionId) headers["Mcp-Session-Id"] = conn.sessionId;
  if (conn.protocolVersion) headers["MCP-Protocol-Version"] = conn.protocolVersion;
  return headers;
}

function hasHeader(headers, name) {
  return Object.keys(headers).some((k) => k.toLowerCase() === name);
}

// ---- JSON-RPC --------------------------------------------------------------

// A tool call that Esc can end: the server is told, and nobody waits for the
// answer any more.
async function callTool(conn, name, args, signal) {
  const call = {};
  const answer = rpc(conn, "tools/call", { name, arguments: args }, call);
  if (!signal) return answer;
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      if (call.id != null) notify(conn, "notifications/cancelled", { requestId: call.id, reason: "the user stopped it" }).catch(() => {});
      reject(new Error(`MCP "${name}" stopped by the user`));
    };
    if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
  });
  answer.catch(() => {});
  return Promise.race([answer, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}

// call.id is set to the request's id once it has one.
function rpc(conn, method, params, call = {}) {
  if (conn.transport === "http") return rpcHttp(conn, method, params, call);
  if (conn.transport === "sse") return rpcSse(conn, method, params, call);
  const id = call.id = conn.nextId++;
  return new Promise((resolve, reject) => {
    if (conn.dead) return reject(new Error("MCP server not running"));
    // The timer is cleared by whichever of the two settles first, so a busy
    // session doesn't accumulate a 30s timer per RPC.
    const timer = callTimer(conn, () => {
      if (conn.pending.has(id)) {
        conn.pending.delete(id);
        reject(new Error(`MCP "${method}" timed out`));
      }
    });
    const settle = (fn) => (v) => {
      timer.clear();
      fn(v);
    };
    conn.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
    conn.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

// The server forgot our session (it restarted): start a new one. Calls that
// find out at the same time share it.
function renewHttpSession(conn) {
  conn.renewing ||= (async () => {
    conn.sessionId = null;
    conn.protocolVersion = null;
    await initialize(conn);
  })().finally(() => { conn.renewing = null; });
  return conn.renewing;
}

async function rpcHttp(conn, method, params, call = {}, retried = false) {
  // The same limit as a stdio call; it also covers reading an SSE answer.
  // Without it a slow HTTP server hung the turn with no end (2026-12-13).
  const limit = new AbortController();
  const timer = callTimer(conn, () => limit.abort());
  try {
    return await rpcHttpOnce(conn, method, params, call, retried, limit.signal);
  } catch (e) {
    throw limit.signal.aborted ? new Error(`MCP "${method}" timed out`) : e;
  } finally {
    timer.clear();
  }
}

async function rpcHttpOnce(conn, method, params, call, retried, signal) {
  const id = call.id = conn.nextId++;
  const session = conn.sessionId;
  const headers = await httpHeaders(conn, {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  });
  const res = await fetch(conn.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    signal,
  });
  const sid = res.headers.get("mcp-session-id");
  if (sid) conn.sessionId = sid;
  if (res.status === 401) {
    // An access token can be revoked or expire early: one refresh, one retry.
    if (conn.service && !retried && (await refreshSignIn(conn.name))) return rpcHttp(conn, method, params, call, true);
    throw signInError(conn, res);
  }
  if (res.status === 404 && session && !retried && method !== "initialize") {
    res.body?.cancel?.().catch?.(() => {});
    if (conn.sessionId === session || conn.renewing) await renewHttpSession(conn);
    return rpcHttp(conn, method, params, call, true);
  }
  if (!res.ok) throw new Error(`MCP HTTP ${res.status}`);
  const ct = res.headers.get("content-type") || "";
  let data;
  if (ct.includes("text/event-stream") && res.body) {
    // Read as it comes: the server may ask us something (sampling, a form)
    // before it answers, and waits for our reply to go on.
    let last = null;
    await readSse(res.body, async ({ data: raw }) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return false; }
      if (isRequest(msg)) { await replyToServer(conn, msg); return false; }
      if (isNotification(msg)) { handleNotification(conn, msg); return false; }
      if (msg.id === id) { data = msg; return true; }
      if (msg.id != null) last = msg;
      return false;
    });
    data ||= last;
  } else {
    data = await res.json();
  }
  if (!data) return undefined;
  if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
  return data.result;
}

async function notify(conn, method, params) {
  const body = JSON.stringify({ jsonrpc: "2.0", method, params });
  if (conn.transport === "http" || conn.transport === "sse") {
    const url = conn.transport === "sse" ? await conn.endpointReady.catch(() => null) : conn.url;
    if (!url) return;
    const headers = await httpHeaders(conn, { "Content-Type": "application/json" });
    await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(RPC_TIMEOUT) }).then((r) => r.body?.cancel?.()).catch(() => {});
  } else if (!conn.dead) {
    conn.proc.stdin.write(body + "\n");
  }
}

// ---- lifecycle -------------------------------------------------------------

function touch(conn) {
  conn.lastUsed = Date.now();
  if (conn.idleTimer) clearTimeout(conn.idleTimer);
  const mins = settings.idleTimeout;
  if (mins && mins > 0) {
    conn.idleTimer = setTimeout(() => disconnect(conn.name), mins * 60 * 1000);
    conn.idleTimer.unref?.();
  }
}

// In-flight connects, keyed by server name. The agent runs a batch of tool
// calls through Promise.all, so two calls to the same server land here
// concurrently: without this, the second caller saw the connection the first
// had already put in `connections` but whose initialize/tools-list were still
// in flight, and came back with an empty `conn.tools` — surfacing as a bogus
// `tool "x" not found`. Everyone now awaits the same fully-initialized conn.
const connecting = new Map(); // name -> Promise<conn>

function ensureConnected(name) {
  const conn = connections.get(name);
  if (conn && !conn.dead && conn.ready) {
    touch(conn);
    return Promise.resolve(conn);
  }
  const inflight = connecting.get(name);
  if (inflight) return inflight;

  const p = openConnection(name).finally(() => {
    if (connecting.get(name) === p) connecting.delete(name);
  });
  connecting.set(name, p);
  return p;
}

// The MCP handshake.
async function initialize(conn) {
  const init = await rpc(conn, "initialize", {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: clientCapabilities(),
    clientInfo: { name: "Omni Agent", version: OMNI_VERSION },
  });
  // The server answers with the revision it speaks (the one asked for, or
  // an older one): every later HTTP request names it (MCP-Protocol-Version).
  conn.protocolVersion = typeof init?.protocolVersion === "string" ? init.protocolVersion : "2024-11-05";
  await notify(conn, "notifications/initialized", {});
}

async function openConnection(name) {
  const def = servers[name];
  if (!def) throw new Error(`unknown MCP server: ${name}`);

  if (untrustedNames.has(name) && !isTrusted(name, def)) {
    if (!confirmServer) {
      throw new Error(
        `MCP server "${name}" comes from this project's .mcp.json and hasn't been trusted yet. ` +
        `This session is non-interactive, so there is no one to confirm it with — refusing to connect.`
      );
    }
    const target = def.url || `${def.command} ${(def.args || []).join(" ")}`.trim();
    const approved = await confirmServer(name, target);
    if (!approved) throw new Error(`MCP server "${name}" was not trusted — connection refused.`);
    markTrusted(name, def);
  }

  const conn = !def.url ? connectStdio(name, def) : usesSseTransport(def) ? connectSse(name, def) : connectHttp(name, def);
  connections.set(name, conn);
  try {
    await initialize(conn);
    conn.tools = (await listTools(conn)) || [];
  } catch (e) {
    // A handshake that fails partway leaves a live child process behind and a
    // connection object that would be reused by the next caller. Tear both
    // down so the next attempt starts clean.
    disconnect(name);
    lastConnectError.set(name, e.message);
    throw e;
  }
  lastConnectError.delete(name);
  listed.add(name);
  conn.ready = true;
  cacheTools(name, conn.tools);
  touch(conn);
  return conn;
}

// `proc.kill()` on Windows only kills the cmd.exe we spawn through (shell:true
// is required for .cmd shims like npx) — the actual server process is its
// child and survives, so every idle timeout, /mcp reconnect and exit leaked a
// running server. taskkill /T walks the tree.
function killProc(proc) {
  killTree(proc, { signal: "SIGTERM" });
}

// StreamableHTTP servers keep per-session state keyed by Mcp-Session-Id and
// only release it when the client says it's done. We never said, so every
// idle timeout and every exit left a session allocated on the far side.
function endHttpSession(conn) {
  if (conn.transport !== "http" || !conn.sessionId) return;
  fetch(conn.url, {
    method: "DELETE",
    headers: httpHeadersSync(conn, {}),
  }).catch(() => { /* best effort — we're tearing down either way */ });
}

function disconnect(name) {
  const conn = connections.get(name);
  if (!conn) return;
  if (conn.idleTimer) clearTimeout(conn.idleTimer);
  conn.dead = true;
  conn.ready = false;
  endHttpSession(conn);
  try { conn.controller?.abort(); } catch { /* already closed */ }
  try {
    conn.rl?.close();
  } catch {
    /* already closed */
  }
  killProc(conn.proc);
  connections.delete(name);
}

export function disconnectAll() {
  for (const name of [...connections.keys()]) disconnect(name);
}

export async function reconnectServer(name) {
  disconnect(name);
  return ensureConnected(name);
}

// ---- tool discovery helpers ------------------------------------------------

// Set whenever ensureConnected refuses a server (untrusted, non-interactive,
// declined, etc.) — toolsForServer swallows the error so one bad server
// doesn't break discovery of the others, but the reason is kept here so
// mcpProxy can surface WHY a tool wasn't found instead of a bare "not found"
// that reads the same whether it's a typo or a security refusal.
const lastConnectError = new Map(); // name -> message

// A connection that has completed its handshake. A conn that exists but isn't
// `ready` is mid-handshake (its `tools` is still empty), so callers must await
// ensureConnected instead of reading it.
function liveConn(name) {
  const conn = connections.get(name);
  return conn && !conn.dead && conn.ready ? conn : null;
}

// Servers whose tool list was read from them in this run: for those the disk
// cache is as good as asking again.
const listed = new Set();

// Tools for a server, preferring a live connection, then the disk cache, then a
// one-time connect to populate the cache. fresh: ask a server that was only
// read from the cache so far.
async function toolsForServer(name, { fresh = false } = {}) {
  if (!servers[name]) return null;
  const conn = liveConn(name);
  if (conn) return conn.tools;
  const cached = cachedTools(name);
  if (cached && !(fresh && !listed.has(name) && !lastConnectError.has(name))) return cached;
  try {
    const tools = (await ensureConnected(name)).tools;
    lastConnectError.delete(name);
    return tools;
  } catch (e) {
    lastConnectError.set(name, e.message);
    return [];
  }
}

const norm = (s) => String(s).toLowerCase().replace(/[-_:]/g, "");

// Find which server owns a tool name (bare or server::tool). An exact name
// wins over one that only matches without its hyphens and underscores,
// whichever server is first. Loads each server's tools (cache or connect) as
// needed; a name no cached list knows may be newer than the cache, so the
// servers not asked in this run are asked before giving up.
async function findToolOwner(toolName) {
  const names = String(toolName).includes("::") && servers[String(toolName).split("::")[0]]
    ? [String(toolName).split("::")[0]] : Object.keys(servers);
  for (const fresh of [false, true]) {
    let close = null;
    for (const name of names) {
      for (const t of (await toolsForServer(name, { fresh })) || []) {
        if (t.name === toolName || `${name}::${t.name}` === toolName) return { server: name, tool: t };
        if (!close && (norm(t.name) === norm(toolName) || norm(`${name}${t.name}`) === norm(toolName))) close = { server: name, tool: t };
      }
    }
    if (close) return close;
  }
  return null;
}

function oneline(s) {
  return String(s || "").split(/\r?\n/)[0].trim();
}

function extractText(result) {
  const parts = [];
  for (const c of result.content || []) {
    if (c.type === "text") parts.push(c.text);
    else if (c.type === "resource" && c.resource?.text) parts.push(c.resource.text);
    else if (c.type === "resource_link") parts.push(`[resource_link: ${c.name || c.title || ""} ${c.uri || ""}]`.replace(/\s+]/, "]"));
    else parts.push(`[${c.type}]`);
  }
  // A tool with an outputSchema returns its result as structuredContent. The
  // spec asks for a text copy too, but a server that sends only the
  // structured form used to come back as "(no result)" or raw JSON with the
  // envelope: show the structured result itself when there is no text.
  const hasText = parts.some((p) => !/^\[[a-z_]+\]$/.test(p));
  if (!hasText && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent, null, 2));
  return parts.join("\n");
}

// Same output-clip convention as tools/index.mjs (MAX_OUTPUT = 30000) — a
// huge MCP response must not land in context unbounded. Local copy because
// clip() there isn't exported.
const MAX_OUTPUT = 30000;
function clip(s) {
  s = String(s);
  return s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + "\n…[truncated]" : s;
}

function formatToolResult(result) {
  if (!result) return "(no result)";
  const text = extractText(result);
  if (result.isError) return clip("ERROR: " + (text || JSON.stringify(result)));
  return clip(text || JSON.stringify(result));
}

// ---- the proxy tool --------------------------------------------------------

const proxyToolDef = {
  type: "function",
  function: {
    name: "mcp",
    description:
      "Proxy to MCP server tools — discover and call them without bloating context. " +
      "Usage: mcp({}) for status; mcp({server:'name'}) lists a server's tools; " +
      "mcp({search:'words'}) finds tools; mcp({describe:'tool'}) shows a tool's schema; " +
      "mcp({connect:'name'}) force-connects; mcp({tool:'name', args:'{...}'}) calls a tool " +
      "(args is a JSON STRING, not an object). Servers connect lazily on first call.",
    parameters: {
      type: "object",
      properties: {
        search: { type: "string", description: "Search tool names/descriptions across all servers (space = OR)" },
        server: { type: "string", description: "List the tools exposed by this server" },
        describe: { type: "string", description: "Show the full input schema for this tool name" },
        connect: { type: "string", description: "Force-connect this server now" },
        tool: { type: "string", description: "Name of the tool to call" },
        args: { type: "string", description: "Arguments for the tool, as a JSON string e.g. '{\"q\":\"x\"}'" },
      },
    },
  },
};

async function mcpProxy(a = {}, ctx = null) {
  const names = Object.keys(servers);
  if (names.length === 0) {
    return "No MCP servers configured. Connect a service with /connect, add one to omni.config.json `mcpServers` or a project .mcp.json, or `omni install` an mcp package.";
  }

  // call a tool
  if (a.tool) {
    const owner = await findToolOwner(a.tool);
    if (!owner) {
      const refusals = names
        .filter((n) => lastConnectError.has(n))
        .map((n) => `${n}: ${lastConnectError.get(n)}`);
      return refusals.length
        ? `tool "${a.tool}" not found. Some servers refused to connect:\n  ${refusals.join("\n  ")}`
        : `tool "${a.tool}" not found. Try mcp({ search: "..." }).`;
    }
    let parsed = {};
    if (a.args) {
      try {
        parsed = typeof a.args === "string" ? JSON.parse(a.args) : a.args;
      } catch (e) {
        return `args must be a JSON string: ${e.message}`;
      }
    }
    const conn = await ensureConnected(owner.server);
    const result = await callTool(conn, owner.tool.name, parsed, ctx?.signal);
    return formatToolResult(result);
  }

  if (a.connect) {
    const conn = await ensureConnected(a.connect);
    return `connected ${a.connect} — ${conn.tools.length} tool(s).`;
  }

  if (a.describe) {
    const owner = await findToolOwner(a.describe);
    if (!owner) return `tool "${a.describe}" not found.`;
    return `${owner.server}::${owner.tool.name}\n` + JSON.stringify(owner.tool, null, 2);
  }

  if (a.server) {
    if (!servers[a.server]) return `unknown server "${a.server}". Configured: ${names.join(", ")}`;
    const list = (await toolsForServer(a.server)) || [];
    const state = liveConn(a.server) ? "connected" : "cached/idle";
    return (
      `${a.server} (${state}):\n` +
      (list.length ? list.map((t) => `  ${t.name} — ${oneline(t.description)}`).join("\n") : "  (no tools)")
    );
  }

  if (a.search != null) {
    const terms = a.search.toLowerCase().replace(/[-_]/g, " ").split(/\s+/).filter(Boolean);
    const hits = [];
    for (const name of names) {
      for (const t of (await toolsForServer(name)) || []) {
        const hay = `${t.name} ${t.description || ""}`.toLowerCase().replace(/[-_]/g, " ");
        if (terms.length === 0 || terms.some((term) => hay.includes(term))) {
          hits.push(`  ${name}::${t.name} — ${oneline(t.description)}`);
        }
      }
    }
    return hits.length ? hits.join("\n") : "(no matching tools)";
  }

  // default: status
  const lines = names.map((n) => {
    const conn = liveConn(n);
    const cached = cachedTools(n);
    const state = conn ? "connected" : cached ? "idle (cached)" : "not connected";
    const count = conn ? conn.tools.length : cached ? cached.length : "?";
    return `  ${n}: ${state}, ${count} tool(s)`;
  });
  return (
    `MCP servers:\n${lines.join("\n")}\n\n` +
    `Discover with mcp({ search: "..." }), then call with mcp({ tool: "name", args: "{...}" }).`
  );
}

// Expose the proxy for the REPL /mcp command.
export function mcpStatus() {
  return mcpProxy({});
}

// ---- direct tools ----------------------------------------------------------

function registerDirectTool(server, t) {
  const fullName = `mcp__${server}__${t.name}`;
  if (tools.find((x) => x.function?.name === fullName)) return;
  tools.push({
    type: "function",
    function: {
      name: fullName,
      description: t.description || `${t.name} (via ${server} MCP server)`,
      parameters: t.inputSchema || { type: "object", properties: {} },
    },
  });
  impl[fullName] = async (args, ctx = null) => {
    const conn = await ensureConnected(server);
    const result = await callTool(conn, t.name, args || {}, ctx?.signal);
    return formatToolResult(result);
  };
}

// ---- entry point -----------------------------------------------------------

// Register the proxy tool (and any cached direct tools). Does NOT connect any
// server — connections are lazy. Returns counts for the startup banner.
function ensureProxyRegistered() {
  if (!tools.find((t) => t.function?.name === "mcp")) {
    tools.push(proxyToolDef);
    impl.mcp = mcpProxy;
  }
}

export function registerMcpProxy(mcpCfg) {
  servers = mcpCfg.servers || {};
  settings = mcpCfg.settings || { idleTimeout: 10, directTools: false };
  untrustedNames = mcpCfg.untrusted || new Set();
  serviceNames = mcpCfg.services || new Set();
  sources = mcpCfg.sources || {};

  const names = Object.keys(servers);
  if (names.length === 0) return { servers: 0, directTools: 0, names: [], untrusted: [] };

  ensureProxyRegistered();

  let direct = 0;
  for (const [name, def] of Object.entries(servers)) {
    const want = def.directTools !== undefined ? def.directTools : settings.directTools;
    if (!want) continue;
    const cached = cachedTools(name);
    if (!cached) continue; // populated on first proxy use; appears next run
    for (const t of cached) {
      if (Array.isArray(want) && !want.includes(t.name)) continue;
      if (Array.isArray(def.excludeTools) && def.excludeTools.includes(t.name)) continue;
      registerDirectTool(name, t);
      direct++;
    }
  }

  return { servers: names.length, directTools: direct, names, untrusted: names.filter((n) => untrustedNames.has(n)) };
}

// ---- services added and removed while running (/connect, /disconnect) ------

// Make a service from <HOME>/mcp/ usable in this session without a restart.
// Replaces any server of the same name (and drops its old connection).
export function addServer(name, def, { service = true } = {}) {
  disconnect(name);
  servers[name] = def;
  untrustedNames.delete(name);
  if (service) serviceNames.add(name);
  else serviceNames.delete(name);
  sources[name] = service ? "service" : sources[name] || "config";
  lastConnectError.delete(name);
  ensureProxyRegistered();
}

// What addServer is about to replace, and putting it back as it was (its
// source and its trust with it) when the new one never worked.
export function serverSnapshot(name) {
  if (!servers[name]) return null;
  return { name, def: servers[name], source: sources[name], service: serviceNames.has(name), untrusted: untrustedNames.has(name) };
}
export function restoreServer(snap) {
  addServer(snap.name, snap.def, { service: snap.service });
  sources[snap.name] = snap.source;
  if (snap.untrusted) untrustedNames.add(snap.name);
}

// Forget a server for this session: close it, drop its cached tool list and
// any direct tools registered from it.
export function removeServer(name) {
  disconnect(name);
  delete servers[name];
  serviceNames.delete(name);
  delete sources[name];
  lastConnectError.delete(name);
  dropCachedTools(name);
  const prefix = `mcp__${name}__`;
  for (let i = tools.length - 1; i >= 0; i--) {
    const n = tools[i].function?.name || "";
    if (n.startsWith(prefix)) {
      tools.splice(i, 1);
      delete impl[n];
    }
  }
}

// Connect (or reconnect) one server and return its live connection.
export function connectServer(name) {
  return reconnectServer(name);
}

export function serverDef(name) {
  return servers[name] || null;
}

// Call one tool on one named server from code (a slash command, not the
// model), through the same connection, trust check and idle timer the `mcp`
// proxy uses. Returns the raw MCP result ({content, isError}); throws when
// the server is unknown, refuses to connect, or the call fails.
export async function callServerTool(name, toolName, args = {}) {
  if (!servers[name]) throw new Error(`unknown MCP server: ${name}`);
  const conn = await ensureConnected(name);
  const result = await rpc(conn, "tools/call", { name: toolName, arguments: args });
  touch(conn);
  return result;
}

// The text parts of an MCP tool result, joined (unclipped: callers that
// print it decide how much to show).
export function toolResultText(result) {
  return result ? extractText(result) : "";
}

// One row per configured server for /connections: where it's defined, and
// whether it's connected, idle with a cached tool list, or failing.
export function serverStatuses() {
  return Object.keys(servers).map((name) => {
    const conn = liveConn(name);
    const cached = cachedTools(name);
    return {
      name,
      def: servers[name],
      source: sources[name] || (serviceNames.has(name) ? "service" : untrustedNames.has(name) ? "project" : "config"),
      service: serviceNames.has(name),
      state: conn ? "connected" : lastConnectError.has(name) ? "error" : cached ? "idle" : "not connected",
      toolCount: conn ? conn.tools.length : cached ? cached.length : null,
      error: lastConnectError.get(name) || null,
    };
  });
}
