// Hand a task to the installed OpenCode, mostly for OpenCode Zen's free models.
//
// Zen's free models only answer the OpenCode client: a direct API call from
// anything else gets "FreeUsageLimitError ... Free models work in OpenCode".
// So Omni doesn't call them over HTTP. It runs OpenCode itself,
//   opencode run --format json -m opencode/<model> --dir <cwd> -- <task>
// and OpenCode does the task with its own agent and tools in that folder, then
// Omni reads back the JSON event stream (text, tool calls, session id, errors).
// The paid Zen models are also a plain provider ("opencode" in config.mjs).
//
// The binary is started directly, never through a shell, so a task the model
// wrote can't be read as shell syntax. On Windows the npm install is a .cmd
// shim around node_modules/opencode-ai/bin/opencode.exe, so that .exe is used.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

export const ZEN_MODELS_URL = "https://opencode.ai/zen/v1/models";
export const DEFAULT_FREE_MODEL = "opencode/big-pickle";
export const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const MAX_TEXT = 30_000;

// Where the opencode binary is, or null. settings.opencode.bin wins.
export function findOpencode({ settings = null, env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  const own = String(settings?.opencode?.bin || "").trim();
  if (own) return exists(own) ? own : null;
  const dirs = String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    if (platform === "win32") {
      const exe = path.join(dir, "opencode.exe");
      if (exists(exe)) return exe;
      if (exists(path.join(dir, "opencode.cmd"))) {
        const inner = path.join(dir, "node_modules", "opencode-ai", "bin", "opencode.exe");
        if (exists(inner)) return inner;
      }
    } else {
      const bin = path.join(dir, "opencode");
      if (exists(bin)) return bin;
    }
  }
  return null;
}

// "big-pickle" and "opencode/big-pickle" both mean Zen's big-pickle; anything
// with a slash is passed through, so OpenCode's other providers work too.
export function normalizeModel(model, settings = null) {
  const m = String(model || settings?.opencode?.model || DEFAULT_FREE_MODEL).trim();
  return m.includes("/") ? m : `opencode/${m}`;
}

let freeCache = { at: 0, ids: null };

// Zen's free chat models, from its public model list (prices are in it).
export async function freeZenModels({ fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  if (freeCache.ids && now - freeCache.at < 10 * 60_000) return freeCache.ids;
  const res = await fetchImpl(ZEN_MODELS_URL, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Zen model list: HTTP ${res.status}`);
  const body = await res.json();
  const ids = (body?.data || [])
    .filter((m) => m && (m.type || "chat") === "chat")
    .filter((m) => m.cost?.text?.input?.price === 0 && m.cost?.text?.output?.price === 0)
    .map((m) => m.id)
    .sort();
  freeCache = { at: now, ids };
  return ids;
}

export function _resetFreeCache() { freeCache = { at: 0, ids: null }; }

export function buildRunArgs({ task, model, agent, sessionId, cwd }) {
  const args = ["run", "--format", "json", "-m", model];
  if (agent) args.push("--agent", agent);
  if (sessionId) args.push("--session", sessionId);
  if (cwd) args.push("--dir", cwd);
  args.push("--", task);
  return args;
}

// Read OpenCode's --format json event stream (one JSON object per line).
export function parseEvents(stdout) {
  const out = { text: [], tools: [], sessionId: "", errors: [] };
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    let ev;
    try { ev = JSON.parse(t); } catch { continue; }
    if (ev.sessionID && !out.sessionId) out.sessionId = ev.sessionID;
    const part = ev.part || {};
    if (ev.type === "text" && typeof part.text === "string" && part.text.trim()) out.text.push(part.text.trim());
    else if (ev.type === "tool_use" && part.tool) {
      const title = part.state?.title || part.state?.input?.filePath || part.state?.input?.command || "";
      out.tools.push({ tool: part.tool, status: part.state?.status || "", title: String(title).slice(0, 120) });
    } else if (ev.type === "error") {
      const e = ev.error || {};
      out.errors.push(String(e.data?.message || e.message || e.name || "unknown error"));
    }
  }
  return out;
}

function freeLimitHint(s) {
  return /FreeUsageLimitError|Free usage limit/i.test(s)
    ? " Zen's free usage limit was reached for now; try again later, pick another free model (/opencode models), or use a paid Zen model."
    : "";
}

// Run one task through OpenCode. Resolves { ok, model, sessionId, text, tools, errors }.
export function runOpencode({ task, model, agent = "", sessionId = "", cwd = process.cwd(), timeoutMs = DEFAULT_TIMEOUT_MS, settings = null, bin = null, spawnImpl = spawn } = {}) {
  const exe = bin || findOpencode({ settings });
  const m = normalizeModel(model, settings);
  if (!exe) {
    return Promise.resolve({ ok: false, model: m, sessionId: "", text: "", tools: [], errors: ["OpenCode is not installed (or not on PATH). Install it with: npm i -g opencode-ai — or set settings.opencode.bin to its path."] });
  }
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child;
    try {
      child = spawnImpl(exe, buildRunArgs({ task, model: m, agent, sessionId, cwd }), { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      resolve({ ok: false, model: m, sessionId: "", text: "", tools: [], errors: [`could not start OpenCode: ${e.message}`] });
      return;
    }
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* already gone */ } }, timeoutMs);
    // As text whole characters at a time: one can be split between two chunks.
    child.stdout?.setEncoding?.("utf8");
    child.stderr?.setEncoding?.("utf8");
    child.stdout?.on("data", (d) => { stdout += d; });
    child.stderr?.on("data", (d) => { stderr += d; });
    const finish = (code, spawnErr) => {
      clearTimeout(timer);
      const ev = parseEvents(stdout);
      if (spawnErr) ev.errors.push(`could not start OpenCode: ${spawnErr.message}`);
      if (timedOut) ev.errors.push(`stopped after ${Math.round(timeoutMs / 1000)}s (timeout_ms)`);
      const tail = stderr.trim().split(/\r?\n/).slice(-3).join(" ").trim();
      if (code && !ev.errors.length && !ev.text.length) ev.errors.push(`OpenCode exited with code ${code}${tail ? `: ${tail}` : ""}`);
      const hint = freeLimitHint(stdout + stderr + ev.errors.join(" "));
      if (hint) ev.errors.push(hint.trim());
      resolve({ ok: !ev.errors.length && !timedOut, model: m, sessionId: ev.sessionId, text: ev.text.join("\n\n"), tools: ev.tools, errors: ev.errors });
    };
    child.on("error", (e) => finish(null, e));
    child.on("close", (code) => finish(code));
  });
}

// The result as the model (or the user) reads it.
export function formatRun(r) {
  const lines = [];
  lines.push(`OpenCode ${r.ok ? "finished" : "did not finish"} (${r.model}${r.sessionId ? `, session ${r.sessionId}` : ""}).`);
  if (r.tools.length) {
    const counts = {};
    for (const t of r.tools) counts[t.tool] = (counts[t.tool] || 0) + 1;
    lines.push(`Tools it used: ${Object.entries(counts).map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(", ")}.`);
    const changed = r.tools.filter((t) => /^(edit|write|patch|multiedit)$/i.test(t.tool) && t.title).map((t) => t.title);
    if (changed.length) lines.push(`Files it changed: ${[...new Set(changed)].join(", ")}.`);
  }
  if (r.errors.length) lines.push(`ERROR: ${r.errors.join(" ")}`);
  if (r.text) lines.push("", r.text.length > MAX_TEXT ? r.text.slice(0, MAX_TEXT) + "\n… (truncated)" : r.text);
  if (r.sessionId) lines.push("", `Continue this OpenCode session by passing session_id "${r.sessionId}".`);
  return lines.join("\n");
}
