// Automatic model choice for sub-agents.
//
// spawn_agent without a `model` (or with model:"auto") reads what the task
// is (code, looking at images, research, writing, careful reasoning, a quick
// chore, or a big read), then picks a model for it from the ones that can
// actually run right now: configured, with a key, not cooling down after a
// rate limit, and not failing lately. It prefers a different provider than
// the session's own, so the two run in parallel instead of sharing one rate
// limit. The main conversation stays on its own model and takes the result.
//
// The user can pin a model per kind and keep models out of the pick:
//   "subagents": {
//     "auto": true,                                   // false: use the session model, as before
//     "models": { "code": "xkiro/devstral-medium", "quick": "agnes/agnes-2.5-flash" },
//     "avoid": ["openrouter/llama-3-8b"]
//   }
// A model entry can also say what it is good at: "strengths": ["code"],
// "tier": "strong" | "balanced" | "fast".
//
// Each sub-agent's outcome is remembered in <HOME>/subagent-models.json, so a
// model that just failed is left out for a while and one that keeps working
// gets a small edge.

import fs from "node:fs";
import path from "node:path";
import { HOME } from "./config.mjs";
import { atomicWriteFileSync } from "./atomic-write.mjs";
import { cooldownOf } from "./failover.mjs";

export const TASK_KINDS = ["code", "vision", "reasoning", "research", "writing", "quick", "general"];

const KIND_WORDS = {
  code: /\b(code|coding|codebase|source code|function|method|class|module|bug|fix(?:es|ed)?|refactor|implement|compile|build|tests?|unit test|repo|repository|commit|branch|api|endpoint|script|npm|node|git|lint|typescript|javascript|python|rust|golang|html|css|component|stack trace|exception|regex)\b|\b[\w./-]+\.(?:m?js|ts|tsx|jsx|py|rs|go|java|cs|cpp|c|h|rb|php|html|css|json|ya?ml|toml|sh|ps1)\b/gi,
  reasoning: /\b(prove|proof|plan|design|architect(?:ure)?|trade-?offs?|root cause|why does|why is|algorithm|math|optimi[sz]e|complexity|strategy|threat model)\b/gi,
  research: /\b(research|search the web|web search|look up|find out|sources?|cite|documentation|docs|compare|survey|summari[sz]e|read up)\b/gi,
  writing: /\b(write up|draft|copy|blog|article|post|email|readme|changelog|translate|rewrite|proofread|tagline|slogan|story|essay|description)\b/gi,
};
const SEE_WORDS = /\b(look at|see|describe|inspect|analy[sz]e|compare|check|read|review|what(?:'s| is) (?:in|on))\b/i;
const IMAGE_WORDS = /\b(images?|photos?|pictures?|mock-?ups?|diagrams?|charts?|ui)\b/i;
const QUICK_WORDS = /\b(list|count|rename|move|copy|format|convert|grep|find|check whether|is there|look for|delete|tidy)\b/i;
const BIG_READ = /\b(whole|entire|every|all (?:the )?)(?:\s+\w+){0,2}\s+(repo|repository|codebase|project|files?|folder|logs?|transcripts?)\b/i;

const count = (re, s) => (String(s).match(re) || []).length;

// What a task needs: { kind, vision, longContext, why }.
export function classifyTask(prompt) {
  const text = String(prompt || "");
  const vision = /\bscreenshots?\b/i.test(text) || /\.(png|jpe?g|webp|gif|bmp)\b/i.test(text) || (IMAGE_WORDS.test(text) && SEE_WORDS.test(text));
  const longContext = text.length > 60_000 || BIG_READ.test(text);
  const scores = Object.fromEntries(Object.entries(KIND_WORDS).map(([k, re]) => [k, count(re, text)]));
  // "write a function" is code: code words beat writing words on a tie.
  let kind = "general";
  let best = 0;
  for (const k of ["code", "reasoning", "research", "writing"]) if (scores[k] > best) { kind = k; best = scores[k]; }
  if (vision) kind = "vision";
  else if (text.length < 240 && QUICK_WORDS.test(text) && scores.reasoning === 0 && !longContext && best <= 1) kind = "quick";
  const why = kind === "vision" ? "it has to look at images"
    : kind === "quick" ? "it is a short chore"
    : kind === "general" ? "no particular kind of task"
    : `it reads as a ${kind} task`;
  return { kind, vision, longContext, why: longContext ? `${why}, over a lot of material` : why };
}

// Names are split into tokens ("tokenlab/claude-opus-5-5" -> tokenlab,
// claude, opus, 5, 5) so "mini" doesn't match MiniMax.
const tokens = (name) => String(name).toLowerCase().split(/[-_/.\s:@]+/).filter(Boolean);
const STRONG = new Set(["opus", "ultra", "pro", "max", "large", "sonnet", "fable", "405b", "550b", "397b", "501b", "o3", "o4"]);
const FAST = new Set(["flash", "mini", "lite", "small", "haiku", "nano", "turbo", "spark", "ministral", "8k", "32k", "allam", "air"]);
const CODER = new Set(["coder", "codestral", "codex", "code", "devstral", "deepseek", "qwen", "glm", "claude", "opus", "sonnet", "nemotron", "kimi"]);
function nameTier(name) {
  const t = tokens(name);
  if (t.some((x) => FAST.has(x) || /^\d{1,2}b$/.test(x))) return "fast";
  if (t.some((x) => STRONG.has(x)) || /gpt-5(?!\.\d+-codex-spark)|gpt-4\.1(?!-mini|-nano)|glm-5(?![.\d]*-turbo)|minimax-m[3-9]\b|\/m[3-9]$/i.test(name)) return "strong";
  return "balanced";
}
const LOCAL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::|\/|$)/i;

// What a configured model is: its tier, whether it is a strong coder, and
// what it can do. Explicit fields on the model entry win over its name.
export function modelProfile(key, m = {}) {
  const name = `${key} ${m.id || ""}`;
  const strengths = new Set((Array.isArray(m.strengths) ? m.strengths : []).map((s) => String(s).toLowerCase()));
  const tier = ["strong", "balanced", "fast"].includes(m.tier) ? m.tier : nameTier(name);
  return {
    key,
    provider: m.provider,
    tier,
    coder: strengths.has("code") || tokens(name).some((x) => CODER.has(x)) || /gpt-5|gpt-4\.1/i.test(name),
    strengths,
    vision: m.vision === true,
    reasoning: m.reasoning === true,
    contextWindow: Number(m.contextWindow) || 0,
    free: m.free === true,
  };
}

// ── Remembered outcomes ─────────────────────────────────────────────────

const RECENT_FAIL_MS = 6 * 3600_000;
const MIN_CONTEXT = 32_000;
// The provider says the model is gone for good (end of life, removed, never
// existed): it sits out every pick until it works again.
const GONE = /\b410\b|\bgone\b|end of life|end-of-life|no longer available|deprecated and (?:was )?removed|model[^.\n]{0,80}(?:does not exist|not found|is not available)|\b404\b[^.\n]{0,80}model|unknown model|invalid model/i;
export const isGoneError = (error) => GONE.test(String(error || ""));
export function outcomesPath(home = HOME) { return path.join(home, "subagent-models.json"); }
export function readOutcomes(home = HOME) {
  try { return JSON.parse(fs.readFileSync(outcomesPath(home), "utf8")) || {}; } catch { return {}; }
}
export function recordOutcome(modelKey, ok, { error = "", home = HOME, now = Date.now() } = {}) {
  if (!modelKey) return;
  const all = readOutcomes(home);
  const o = all[modelKey] || { ok: 0, fail: 0 };
  if (ok) { o.ok++; o.lastOk = new Date(now).toISOString(); }
  else {
    o.fail++; o.lastFail = new Date(now).toISOString(); o.lastError = String(error).slice(0, 200);
    if (isGoneError(error)) o.gone = true;
  }
  if (ok) delete o.gone;
  all[modelKey] = o;
  try { fs.mkdirSync(home, { recursive: true }); atomicWriteFileSync(outcomesPath(home), JSON.stringify(all, null, 2) + "\n"); } catch { /* best effort */ }
}

// ── Choosing ────────────────────────────────────────────────────────────

export function subagentConfig(settings) {
  const s = settings?.subagents || {};
  return {
    auto: s.auto !== false,
    models: s.models && typeof s.models === "object" ? s.models : {},
    avoid: new Set(Array.isArray(s.avoid) ? s.avoid.map(String) : []),
    allowLocal: s.allowLocal === true,
  };
}

function keyOf(provider) {
  return Boolean(String(provider?.apiKey || "").trim()) || Object.values(provider?.accounts || {}).some((k) => String(k || "").trim());
}

// Whether this model can take a sub-agent right now, or why not.
export function readiness(key, settings, { sessionModel = null, outcomes = {}, now = Date.now() } = {}) {
  const m = settings?.models?.[key];
  if (!m) return { ready: false, why: "not configured" };
  const provider = settings.providers?.[m.provider];
  if (!provider) return { ready: false, why: `provider ${m.provider} is not configured` };
  const isSessionProvider = sessionModel && m.provider === sessionModel.providerName;
  // The session's own model is running this conversation, so it works
  // (its key may come from somewhere this check can't see).
  const isSession = sessionModel && key === sessionModel.key;
  // A local server (llama.cpp, Ollama) may not be running, and is slow on a
  // laptop GPU: only the session's own provider counts as up, unless
  // subagents.allowLocal says to use local models too.
  const local = LOCAL.test(String(provider.baseUrl || ""));
  if (!isSession && !isSessionProvider && local && !subagentConfig(settings).allowLocal) {
    return { ready: false, why: "local server, not known to be running (subagents.allowLocal lets it be picked)" };
  }
  if (!isSession && !isSessionProvider && !local && !keyOf(provider)) return { ready: false, why: "no key" };
  // A sub-agent's system prompt and tools alone fill a small window.
  if (m.contextWindow && Number(m.contextWindow) < MIN_CONTEXT) return { ready: false, why: `context window ${m.contextWindow} is too small for an agent` };
  if (m.health && m.health.ok === false) return { ready: false, why: `last health check failed (${m.health.message || m.health.status})` };
  const account = provider.accounts ? provider.activeAccount || null : null;
  const cd = cooldownOf(m.provider, account, now);
  if (cd) return { ready: false, why: `cooling down (${cd.kind})` };
  const o = outcomes[key];
  if (o?.gone) return { ready: false, why: `the provider says it is gone (${String(o.lastError || "").split(/\r?\n/)[0].slice(0, 100)})` };
  if (o?.lastFail && now - Date.parse(o.lastFail) < RECENT_FAIL_MS && !(o.lastOk && Date.parse(o.lastOk) > Date.parse(o.lastFail))) {
    return { ready: false, why: `failed a sub-agent ${Math.round((now - Date.parse(o.lastFail)) / 60000)} min ago` };
  }
  return { ready: true, why: "ready" };
}

const TIER_SCORE = {
  // How much each kind of task wants a strong, balanced or fast model.
  code: { strong: 4, balanced: 2.5, fast: 1 },
  reasoning: { strong: 4, balanced: 2, fast: 0.5 },
  research: { strong: 2.5, balanced: 3, fast: 2 },
  writing: { strong: 3, balanced: 3, fast: 1.5 },
  vision: { strong: 3, balanced: 3, fast: 2 },
  quick: { strong: 0.5, balanced: 2, fast: 3.5 },
  general: { strong: 3, balanced: 3, fast: 1.5 },
};

function score(p, task, { sessionModel, outcomes }) {
  let s = TIER_SCORE[task.kind][p.tier];
  if (task.kind === "code" && p.coder) s += 2;
  if (p.strengths.has(task.kind)) s += 2;
  if (task.kind === "reasoning" && p.reasoning) s += 1;
  if (task.longContext) s += p.contextWindow >= 1_000_000 ? 1.5 : p.contextWindow >= 200_000 ? 0.75 : 0;
  if (p.free) s += task.kind === "quick" ? 1 : 0.5;
  // A separate provider runs in parallel instead of sharing the session's rate limit.
  if (sessionModel && p.provider !== sessionModel.providerName) s += 0.75;
  // The session's model is known to work.
  if (sessionModel && p.key === sessionModel.key) s += 0.75;
  const o = outcomes[p.key];
  if (o?.ok) s += Math.min(1, o.ok * 0.25);
  return s;
}

// → { key, kind, why, task, considered } or null when auto choice is off or
// nothing is ready (the caller then uses the session model, as before).
export function chooseSubagentModel(prompt, settings, { sessionModel = null, outcomes = readOutcomes(), now = Date.now(), kind = null } = {}) {
  const cfg = subagentConfig(settings);
  if (!cfg.auto || !settings?.models) return null;
  const task = classifyTask(prompt);
  if (kind && TASK_KINDS.includes(kind)) task.kind = kind, task.why = `asked for a ${kind} model`;
  const opts = { sessionModel, outcomes, now };

  const pinned = cfg.models[task.kind] || cfg.models.default;
  if (pinned && readiness(pinned, settings, opts).ready) {
    return { key: pinned, kind: task.kind, task, why: `your subagents.models.${cfg.models[task.kind] ? task.kind : "default"} setting (${task.why})`, considered: 1 };
  }

  const candidates = [];
  for (const [key, m] of Object.entries(settings.models)) {
    if (cfg.avoid.has(key)) continue;
    if (!readiness(key, settings, opts).ready) continue;
    const p = modelProfile(key, m);
    if (task.vision && !p.vision) continue;
    if (task.longContext && p.contextWindow && p.contextWindow < 100_000) continue;
    candidates.push({ p, s: score(p, task, opts) });
  }
  if (!candidates.length) return null;
  // Highest score; ties go to the session's model, then the bigger context, then the name.
  candidates.sort((a, b) => b.s - a.s
    || (b.p.key === sessionModel?.key) - (a.p.key === sessionModel?.key)
    || b.p.contextWindow - a.p.contextWindow
    || a.p.key.localeCompare(b.p.key));
  const top = candidates[0].p;
  const traits = [top.tier, top.coder && task.kind === "code" ? "coder" : "", top.vision && task.vision ? "sees images" : "", top.free ? "free" : "",
    sessionModel && top.provider !== sessionModel.providerName ? "separate rate limit" : ""].filter(Boolean).join(", ");
  return { key: top.key, kind: task.kind, task, why: `${task.why}; ${top.key} is ${traits}`, considered: candidates.length };
}
