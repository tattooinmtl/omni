// Prompt-cache accounting: how much of each request the provider served from
// its cache, and, when it couldn't, what changed in the request.
//
// Providers cache a request by its prefix: tools, then the system prompt,
// then the messages in order. Any byte that changes invalidates everything
// after it. So for every step we fingerprint what is sent (one hash per
// message, one for the tool list), compare with the previous step, and the
// first message that differs is where the cache broke. What kind of message
// that is says why: the system prompt was rewritten, an old tool output was
// trimmed, a compaction digest replaced history, a skill note was added, the
// tool list changed. A long pause between steps lets the provider's cache
// expire (about 5 minutes on most).

import { createHash } from "node:crypto";

// Cached prompt tokens the provider reported, across the usage shapes:
//   OpenAI and most compatible APIs: prompt_tokens_details.cached_tokens
//   DeepSeek: prompt_cache_hit_tokens
//   Anthropic (and our normalized copy): cache_read_input_tokens, plus
//   cache_creation_input_tokens for what this request wrote to the cache.
export function cacheTokens(usage) {
  if (!usage || typeof usage !== "object") return { cached: 0, written: 0, reported: false };
  const read = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cache_read_input_tokens;
  const written = Number(usage.cache_creation_input_tokens) || 0;
  return { cached: Number(read) || 0, written, reported: read !== undefined || written > 0 };
}

const IDLE_GAP_MS = 5 * 60 * 1000;

function hash(value) {
  return createHash("sha1").update(typeof value === "string" ? value : JSON.stringify(value ?? null)).digest("base64").slice(0, 16);
}

function messageKind(m, i) {
  if (!m) return "message";
  if (m.role === "system") {
    if (i === 0) return "system";
    return /^#\s*Skill:/.test(String(m.content || "")) ? "skill" : "note";
  }
  if (m.role === "tool") return "tool";
  if (m.role === "user") {
    const head = (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")).slice(0, 400);
    if (/\[compacted\]|forge digest|Earlier conversation was summarized/i.test(head)) return "digest";
  }
  return m.role || "message";
}

// What one request looks like to the provider's cache.
export function fingerprint(messages = [], tools = null, now = Date.now()) {
  return {
    tools: hash((tools || []).map((t) => hash(t))),
    messages: messages.map((m, i) => ({ h: hash(m), kind: messageKind(m, i) })),
    time: now,
  };
}

const REASONS = {
  tools: "the tool list changed (a tool was loaded)",
  system: "the system prompt changed (mode, backend or guidance note)",
  skill: "a skill was added (it is moved into the system prompt)",
  note: "a system note was added or changed",
  tool: "an old tool output was trimmed",
  digest: "compaction replaced older history",
  message: "an earlier message was changed",
};

// Compare this request with the previous one. Returns null when the previous
// request is a prefix of this one (its cache can be reused), otherwise
// { at, kind, reason, gapMs } for the first difference. A long pause is
// reported too, since the provider's cache may have expired.
export function cacheBreak(prev, next) {
  if (!prev || !next) return null;
  const gapMs = next.time - prev.time;
  if (prev.tools !== next.tools) return { at: -1, kind: "tools", reason: REASONS.tools, gapMs };
  const n = Math.min(prev.messages.length, next.messages.length);
  for (let i = 0; i < n; i++) {
    if (prev.messages[i].h !== next.messages[i].h) {
      const kind = REASONS[next.messages[i].kind] ? next.messages[i].kind : "message";
      return { at: i, kind, reason: REASONS[kind], gapMs };
    }
  }
  if (next.messages.length < prev.messages.length) return { at: n, kind: "digest", reason: REASONS.digest, gapMs };
  if (gapMs > IDLE_GAP_MS) return { at: n, kind: "idle", reason: `a ${Math.round(gapMs / 60000)}-minute pause (the provider's cache may have expired)`, gapMs };
  return null;
}

export function cachePercent(cached, prompt) {
  if (!prompt) return null;
  return Math.round((100 * cached) / prompt);
}

// The cache fields of one metrics.jsonl line.
export function cacheMetrics(usage, brk) {
  const { cached, written, reported } = cacheTokens(usage);
  const out = {};
  if (reported) { out.cachedTokens = cached; out.cacheWriteTokens = written; }
  if (brk) out.cacheBreak = brk.kind;
  return out;
}

// /cost and /context: "cache: 95% of prompt tokens read from the cache ...".
export function cacheSummaryLines(stats) {
  if (!stats || !stats.calls) return [];
  const fmt = (n) => Number(n || 0).toLocaleString("en-US");
  const lines = [];
  if (!stats.reportedCalls) {
    lines.push("cache: this provider doesn't report cache hits");
  } else {
    const pct = cachePercent(stats.cachedTokens, stats.promptTokens);
    const last = stats.last ? cachePercent(stats.last.cached, stats.last.prompt) : null;
    lines.push(`cache: ${pct}% of prompt tokens read from the cache (${fmt(stats.cachedTokens)} of ${fmt(stats.promptTokens)})${last !== null ? ` · last call ${last}%` : ""}${stats.writtenTokens ? ` · ${fmt(stats.writtenTokens)} written` : ""}`);
  }
  const breaks = Object.entries(stats.breaks || {}).sort((a, b) => b[1] - a[1]);
  if (breaks.length) {
    const label = { tools: "tool loaded", system: "system prompt changed", skill: "skill added", note: "note changed", tool: "old output trimmed", digest: "compaction", message: "history edited", idle: "pause" };
    lines.push(`cache breaks: ${breaks.reduce((n, [, v]) => n + v, 0)} (${breaks.map(([k, v]) => `${label[k] || k} ${v}`).join(", ")})`);
  }
  return lines;
}
