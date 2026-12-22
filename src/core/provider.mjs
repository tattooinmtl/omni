// OpenAI-compatible streaming chat client (uses Node's global fetch / undici).
//
// Imports only leaves (core/env-keys.mjs, local/request-extras.mjs,
// core/rate-limits.mjs) —
// core/context.mjs imports authHeaders from here, so anything with its own
// dependencies would close a cycle back through core/config.mjs.
// Works with NVIDIA NIM, local llama.cpp, Ollama, OpenRouter, etc.
//
// Sends stream:true, parses the SSE response, calls onToken for each text delta,
// and returns { message, finishReason, usage } once the stream ends.
import crypto from "node:crypto";
import { providerKeyEnvVar } from "./env-keys.mjs";
import { applyRequestExtras, normalizeBaseUrl, isThinkingFixed, templateReasoningLevels, loadTemplateReasoningLevels } from "../local/request-extras.mjs";
import { recordRateLimits, noteRefusal } from "./rate-limits.mjs";
import { ANTHROPIC_VERSION, buildAnthropicBody, readAnthropicStream } from "./provider-anthropic.mjs";
import { buildResponsesBody, readResponsesStream } from "./provider-responses.mjs";
import { effortFor } from "./effort.mjs";

export { effortFor };

// Which wire a provider speaks: "chat" (OpenAI chat completions, the
// default), "anthropic" (Anthropic Messages: provider-anthropic.mjs) or
// "responses" (OpenAI Responses: provider-responses.mjs). An older
// settings.json has no `api` on its claude provider: its URL says it.
export function apiKind(provider = {}) {
  const api = String(provider.api || "").toLowerCase();
  if (api === "anthropic" || api === "anthropic-messages") return "anthropic";
  if (api === "openai-responses" || api === "responses") return "responses";
  if (!api && /^https?:\/\/api\.anthropic\.com(\/|$)/i.test(String(provider.baseUrl || ""))) return "anthropic";
  return "chat";
}

export function authHeaders(provider) {
  const headers = { "Content-Type": "application/json" };
  const key = String(provider.apiKey || "").trim();
  if (apiKind(provider) === "anthropic") {
    // Anthropic takes the key as x-api-key, and every request names the API version.
    if (key && key !== "not-needed") headers["x-api-key"] = key;
    headers["anthropic-version"] = ANTHROPIC_VERSION;
  } else if (key && key !== "not-needed") headers.Authorization = `Bearer ${key}`;
  if (provider.extraHeaders) Object.assign(headers, provider.extraHeaders);
  return headers;
}

// A llama.cpp server (the "local" provider, or one marked llamaCpp: true).
function isLlamaCpp(model) {
  return model?.providerName === "local" || model?.provider?.llamaCpp === true;
}

// The levels a llama.cpp template reports for this model, when the effort
// is to be sent per request (not for a server started with a fixed level).
function llamaLevels(model) {
  const base = model?.provider?.baseUrl;
  if (!isLlamaCpp(model) || isThinkingFixed(base)) return null;
  return templateReasoningLevels(base, model.id);
}

// Read the template's levels before the first request (cached after).
async function ensureLlamaLevels(model) {
  const base = model?.provider?.baseUrl;
  if (!isLlamaCpp(model) || isThinkingFixed(base) || !base) return;
  await loadTemplateReasoningLevels(base, model.id);
}

function applyReasoning(body, model) {
  const tier = String(model.reasoning || "").toLowerCase();
  // llama.cpp: the level goes in the template's own switches, so a level
  // turns thinking on even where the server was started with it off, and
  // off turns it off.
  const templ = llamaLevels(model);
  if (templ) {
    const effort = effortFor(tier, templ);
    const kw = { ...(body.chat_template_kwargs || {}) };
    if (!effort) {
      kw.enable_thinking = false;
    } else {
      kw.enable_thinking = true;
      kw.reasoning_effort = effort;
      body.reasoning_effort = effort;
    }
    body.chat_template_kwargs = kw;
    return;
  }
  const effort = effortFor(tier, model.reasoningLevels ?? model.provider?.reasoningLevels);
  if (!effort) return;
  // The model's own field wins (MiniMax-M4 takes reasoning_effort while the
  // rest of minimax.io sends none), then the provider's, then the standard one.
  const own = model.reasoningParam ?? model.provider.reasoningParam;
  const param = own === undefined ? "reasoning_effort" : own;
  if (!param || param === "none") return;
  body[param] = effort;
}

function providerUsesNativeTools(model) {
  return model.nativeTools !== false && model.provider?.nativeTools !== false;
}

function flattenToolMessages(messages = []) {
  return messages.map((m) => {
    if (m.role === "tool") {
      const name = m.name ? ` (${m.name})` : "";
      return { role: "user", content: `Tool result${name}:\n${m.content || ""}` };
    }
    if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const calls = m.tool_calls.map((call) => {
        const fn = call.function || {};
        return `Tool call requested: ${fn.name || ""}\nArguments: ${fn.arguments || "{}"}`;
      }).join("\n\n");
      const flat = { role: "assistant", content: [m.content, calls].filter(Boolean).join("\n\n") };
      // Carried through so applyReasoningEcho can echo or strip it.
      if (m.reasoning_content !== undefined) flat.reasoning_content = m.reasoning_content;
      return flat;
    }
    return m;
  });
}

// Some in-memory shape leaks the harness uses internally aren't in the
// OpenAI chat.completions spec. Strip them before the network hop so a
// strict provider validator (some OpenAI-compat proxies do reject unknown
// fields) can't 400 the request. Only `role: "tool"` messages carry a
// `name` field today — the text-tool renderer uses it upstream, but the
// native-tools path ships messages as-is via JSON.stringify.
function sanitizeForNativeTools(messages) {
  return messages.map((m) => {
    if (m.role !== "tool" || m.name === undefined) return m;
    const { name, ...rest } = m;
    return rest;
  });
}

// The OpenAI spec wants every assistant message with tool_calls followed at
// once by one role:"tool" message per call. Strict providers enforce it —
// Reflection's Beam answers "messages[7] has tool calls with no result before
// messages[9]". History can break the rule: an image from a tool used to be
// inserted as a user message between a batch's results, and a turn stopped
// mid-batch leaves calls with no result at all. On the wire, each call's
// result is moved right after its call, anything else that landed between
// them follows the results, a call with no result gets a short error result,
// and a result with no call is dropped. History itself is left as it is.
export const MISSING_TOOL_RESULT = "ERROR: this tool call has no recorded result (the turn ended before it finished).";

export function repairToolPairing(messages = []) {
  const out = [];
  let changed = false;
  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    const ids = m && m.role === "assistant" && Array.isArray(m.tool_calls)
      ? m.tool_calls.map((c) => c?.id).filter(Boolean)
      : [];
    if (!ids.length) {
      if (m && m.role === "tool") { changed = true; i++; continue; } // result with no call
      out.push(m);
      i++;
      continue;
    }
    out.push(m);
    const results = new Map();
    const others = [];
    let j = i + 1;
    let sawOther = false;
    for (; j < messages.length && messages[j]?.role !== "assistant"; j++) {
      const t = messages[j];
      if (t?.role === "tool" && ids.includes(t.tool_call_id) && !results.has(t.tool_call_id)) {
        if (sawOther) changed = true;
        results.set(t.tool_call_id, t);
      } else if (t?.role === "tool") {
        changed = true; // duplicate or stray result
      } else {
        sawOther = true;
        others.push(t);
      }
    }
    for (const id of ids) {
      const r = results.get(id);
      if (!r) changed = true;
      out.push(r || { role: "tool", tool_call_id: id, content: MISSING_TOOL_RESULT });
    }
    // Results came back out of call order: also a change.
    const seen = [...results.keys()];
    if (seen.join("\u0000") !== ids.filter((id) => results.has(id)).join("\u0000")) changed = true;
    out.push(...others);
    i = j;
  }
  return changed ? out : messages;
}

// Some providers require every earlier assistant message to carry back the
// reasoning that produced it. Reflection's Beam rejects the request
// otherwise: "Missing required parameter: 'messages[2].reasoning_content'.
// This model needs the reasoning of every earlier assistant message."
//
// The field is not part of the OpenAI chat spec, and a strict provider
// validator can reject an unknown field, so echoing it back is opt-in per
// provider (`echoReasoning: true` on the provider) and stripped from every
// other provider's request. The strip happens at the wire, not in history —
// switching providers mid-session keeps the reasoning available.
export function applyReasoningEcho(messages = [], provider) {
  if (provider?.echoReasoning === true) {
    // The provider wants the reasoning of every earlier assistant message.
    // An empty string does not satisfy it either (measured against
    // api.reflection.ai), so a message without usable reasoning is a dead
    // end for the request — say so plainly instead of letting the provider
    // answer with a bare "missing required parameter" 400.
    const orphan = messages.find(
      (m) => m && m.role === "assistant" && !String(m.reasoning_content || "").trim(),
    );
    if (orphan) {
      throw new Error(
        `${provider.label || "This provider"} needs the reasoning of every earlier assistant message, `
        + "and this conversation has a reply without any stored reasoning "
        + "(a session started before the reasoning echo was added, or a reply that was cut off). "
        + "Start a fresh conversation with /clear to use this provider.",
      );
    }
    return messages;
  }
  // `echoReasoning: "if-present"`: send the reasoning back where a reply has
  // it, and never refuse a reply that doesn't. MiniMax asks for this ("must
  // be kept in the message history and passed back to the model in the next
  // request", its tool-use guide): without it the model starts every step of
  // a tool loop without the plan it made on the step before.
  const keep = provider?.echoReasoning === "if-present";
  return messages.map((m) => {
    if (!m || m.role !== "assistant" || m.reasoning_content === undefined) return m;
    if (keep && String(m.reasoning_content).trim()) return m;
    const { reasoning_content, ...rest } = m;
    return rest;
  });
}

// Provider-specific reasoning state a reply carries: OpenRouter's
// `reasoning_details` (the signed thinking of Claude, Gemini and others, which
// has to come back on the next request for the model to keep it across a tool
// loop) and Gemini's `extra_content` on a tool call (its thought signature;
// Gemini 3 rejects a follow-up whose function calls lost theirs). Both go back
// only to the endpoint that produced them, which consumeStream's caller
// records as `reasoning_origin`: another provider gets neither field, since a
// strict validator can reject what it doesn't know. `reasoning_origin` itself
// never leaves Omni.
export function applyReasoningOrigin(messages = [], provider) {
  const here = normalizeBaseUrl(provider?.baseUrl);
  return messages.map((m) => {
    if (!m || m.role !== "assistant" || m.reasoning_origin === undefined) return m;
    const { reasoning_origin, ...rest } = m;
    if (reasoning_origin === here) return rest;
    delete rest.reasoning_details;
    if (Array.isArray(rest.tool_calls)) {
      rest.tool_calls = rest.tool_calls.map((tc) => {
        if (!tc || tc.extra_content === undefined) return tc;
        const { extra_content, ...call } = tc;
        return call;
      });
    }
    return rest;
  });
}

// The harness adds system messages mid-conversation: skill bodies (/<skill>,
// invoke_skill, /expand-skill), goal directives, compaction notes. Plenty of
// providers only accept system content at the top — MiniMax 400s with
// "invalid params (2013)", many llama.cpp chat templates raise, and a system
// message landing between a tool_call and its result breaks the OpenAI spec
// everywhere. So on the wire every system message is folded, in order, into
// one leading system message. The in-memory list is left untouched (the
// REPL still evicts ephemeral skill messages by identity).
export function hoistSystemMessages(messages = []) {
  const systemParts = [];
  const rest = [];
  for (const m of messages) {
    if (m && m.role === "system") {
      const text = typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((p) => (typeof p === "string" ? p : p?.text || "")).join("")
          : String(m.content ?? "");
      if (text) systemParts.push(text);
    } else {
      rest.push(m);
    }
  }
  if (systemParts.length <= 1 && (messages[0]?.role === "system" || !systemParts.length)) return messages;
  return [{ role: "system", content: systemParts.join("\n\n") }, ...rest];
}

// OpenAI's reasoning models (o-series, gpt-5 on) refuse max_tokens and any
// temperature but the default. Only on OpenAI's own endpoints: a router that
// serves the same models translates the usual fields itself.
function usesCompletionTokens(model) {
  return /^https:\/\/(?:[\w.-]+\.)?(?:openai\.com|openai\.azure\.com)(?:[:/]|$)/i.test(model.provider?.baseUrl || "")
    && /^(?:o\d|gpt-(?:[5-9]|\d\d))/i.test(model.id || "") && !/-chat/i.test(model.id);
}

export function buildChatBody({ model, messages, tools }) {
  const nativeTools = providerUsesNativeTools(model);
  const wire = hoistSystemMessages(messages);
  const body = {
    model: model.id,
    messages: applyReasoningOrigin(applyReasoningEcho(
      nativeTools ? sanitizeForNativeTools(repairToolPairing(wire)) : flattenToolMessages(wire),
      model.provider,
    ), model.provider),
    ...(usesCompletionTokens(model) ? { max_completion_tokens: model.maxTokens } : { max_tokens: model.maxTokens, temperature: 0.2 }),
    stream: true,
    // Ask the provider to emit a final usage chunk (OpenAI spec). Without this,
    // streaming responses report no token usage, so /cost and the status bar
    // would always show 0. Providers that don't support it simply ignore it.
    stream_options: { include_usage: true },
  };
  applyReasoning(body, model);
  applyRequestExtras(body, model.provider?.baseUrl);
  if (nativeTools && tools && tools.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }
  return body;
}

function ensureValidBaseUrl(provider, context = "provider") {
  const base = provider?.baseUrl || "";
  if (!base || !/^https?:\/\//i.test(base)) {
    throw new Error(`Invalid ${context} baseUrl: "${base}" (must be a valid URL starting with https:// or http:// — reconfigure with /login or /addprovider)`);
  }
  return base.replace(/\/$/, "");
}

// The output cap a provider names when it refuses max_tokens, or null.
// Seen: TokenLab/Groq "`max_tokens` must be less than or equal to `4096`",
// OpenAI "max_tokens is too large: 9000. This model supports at most 4096
// completion tokens", Anthropic-style "max_tokens: 9000 > 4096".
export function maxTokensCapFrom(text) {
  const s = String(text || "");
  if (!/max_tokens|max_completion_tokens|max_output_tokens|completion tokens|output tokens/i.test(s)) return null;
  const m = s.match(/(?:less than or equal to|<=|at most|maximum(?: value)?(?: for \S+)? is|cannot exceed|must not exceed|up to)\s*`?(\d{2,7})`?/i)
    || s.match(/max_tokens\S*:?\s*\d+\s*>\s*(\d{2,7})/i);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

// POST a request; when the provider refuses max_tokens and names its
// ceiling, lower max_tokens to it and try once more. The new cap is kept on
// `model` for the rest of the session and reported through onTokenCap so the
// caller can save it.
// timeoutMs: no reply headers within this long is a timeout (an Error with
// failoverKind "timeout", which agent.mjs fails over on). Local servers are
// exempt: llama.cpp on a CPU can take minutes over a long prompt before it
// answers at all.
async function postWithTokenCap(url, model, body, { signal, onTokenCap, timeoutMs = 0 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchWithTimeout(url, model, { method: "POST", headers: authHeaders(model.provider), body: JSON.stringify(body) }, signal, timeoutMs);
    recordRateLimits(model.provider, res.headers, res.status);
    if (res.ok) return res;
    const text = await res.text().catch(() => "");
    noteRefusal(model.provider, res.status, extractProviderMessage(text) || text);
    const cap = res.status === 400 && attempt === 0 ? maxTokensCapFrom(extractProviderMessage(text) || text) : null;
    const field = ["max_completion_tokens", "max_output_tokens"].find((f) => body[f]) || "max_tokens"; // max_output_tokens: the Responses API
    if (cap && body[field] && cap < body[field]) {
      body[field] = cap;
      model.maxTokens = cap;
      try { onTokenCap?.(cap); } catch { /* saving is best effort */ }
      continue;
    }
    const err = new Error(formatProviderError(res, text, model));
    err.status = res.status;
    err.retryAfter = res.headers?.get?.("retry-after") ?? null;
    throw err;
  }
}

const LOCAL_URL = /^https?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:\/|$)/i;

// A provider's own `timeoutMs` (settings.providers.<name>.timeoutMs) wins
// over the fallback setting, and applies to a local server too.
async function fetchWithTimeout(url, model, init, signal, timeoutMs) {
  const own = model.provider?.timeoutMs;
  if (own != null && Number.isFinite(Number(own))) timeoutMs = Number(own);
  else if (LOCAL_URL.test(String(model.provider?.baseUrl || ""))) timeoutMs = 0;
  if (!(timeoutMs > 0)) return fetch(url, { ...init, signal });
  const timer = new AbortController();
  let timedOut = false;
  const t = setTimeout(() => { timedOut = true; timer.abort(); }, timeoutMs);
  // The combined signal stays in force for the body too: Esc still stops the stream.
  const combined = !signal ? timer.signal
    : typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timer.signal])
    : (() => { if (signal.aborted) timer.abort(); else signal.addEventListener("abort", () => timer.abort(), { once: true }); return timer.signal; })();
  try {
    return await fetch(url, { ...init, signal: combined });
  } catch (e) {
    if (timedOut && !signal?.aborted) {
      const err = new Error(`Provider timeout: ${model.providerName || "the provider"} sent no reply within ${Math.round(timeoutMs / 1000)}s (${model.key})`);
      err.failoverKind = "timeout";
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(t);
  }
}

// A reply that started and then went quiet. The header timeout above ends
// once the reply starts, so without this a stalled stream hung Omni until Esc
// (2026-12-13). No bytes for this long = an Error with failoverKind
// "timeout", which agent.mjs moves on from. settings.providers.<name>
// .idleTimeoutMs overrides it (0 = off); local servers are exempt, like the
// header timeout, since a CPU can be quiet for minutes over a long prompt.
export const DEFAULT_STREAM_IDLE_MS = 90_000;
export function streamIdleMs(model) {
  const own = model.provider?.idleTimeoutMs;
  if (own != null && Number.isFinite(Number(own))) return Number(own);
  if (LOCAL_URL.test(String(model.provider?.baseUrl || ""))) return 0;
  return DEFAULT_STREAM_IDLE_MS;
}
export function guardIdle(res, model, idleMs = streamIdleMs(model)) {
  if (!(idleMs > 0) || !res.body) return res;
  const reader = res.body.getReader();
  const body = new ReadableStream({
    async pull(controller) {
      let timer;
      const stalled = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`Provider timeout: ${model.providerName || "the provider"} stopped sending for ${Math.max(1, Math.round(idleMs / 1000))}s mid-reply (${model.key})`);
          err.failoverKind = "timeout";
          // Reject before cancelling: a cancel ends the pending read as
          // "done", which would otherwise look like a normal end.
          reject(err);
          reader.cancel().catch(() => {});
        }, idleMs);
      });
      try {
        const { value, done } = await Promise.race([reader.read(), stalled]);
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (e) {
        controller.error(e);
      } finally {
        clearTimeout(timer);
      }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

export async function chatStream({ model, messages, tools, signal, onToken, onTokenCap, timeoutMs = 0 }) {
  const base = ensureValidBaseUrl(model.provider, `model ${model.key}`);
  const kind = apiKind(model.provider);
  if (kind === "anthropic" || kind === "responses") {
    // The same messages and tools, in the provider's own wire format. Text
    // tool calling (nativeTools: false) flattens them the way chat does.
    const nativeTools = providerUsesNativeTools(model);
    const wire = nativeTools ? repairToolPairing(hoistSystemMessages(messages)) : flattenToolMessages(hoistSystemMessages(messages));
    const build = kind === "anthropic" ? buildAnthropicBody : buildResponsesBody;
    const body = build({ model, messages: wire, tools, nativeTools });
    const res = guardIdle(await postWithTokenCap(base + (kind === "anthropic" ? "/messages" : "/responses"), model, body, { signal, onTokenCap, timeoutMs }), model);
    return kind === "anthropic" ? await readAnthropicStream(res, onToken) : await readResponsesStream(res, onToken);
  }
  const url = base + "/chat/completions";
  await ensureLlamaLevels(model);
  const body = buildChatBody({ model, messages, tools });
  const res = guardIdle(await postWithTokenCap(url, model, body, { signal, onTokenCap, timeoutMs }), model);
  const out = await consumeStream(res, onToken);
  // Where this reply's reasoning state may be sent back to (applyReasoningOrigin).
  const m = out.message;
  if (m.reasoning_details || m.tool_calls?.some((tc) => tc.extra_content !== undefined)) {
    m.reasoning_origin = normalizeBaseUrl(model.provider?.baseUrl);
  }
  return out;
}

// Template-based path: the prompt is already rendered by Jinja2.
// Uses /v1/completions (raw text) instead of /v1/chat/completions.
// Tool definitions are baked into the prompt; the caller parses <tool_call> XML.
export async function completionStream({ model, prompt, signal, onToken, onTokenCap, timeoutMs = 0 }) {
  const url = ensureValidBaseUrl(model.provider, `model ${model.key}`) + "/completions";
  await ensureLlamaLevels(model);
  const body = {
    model: model.id,
    prompt,
    max_tokens: model.maxTokens,
    temperature: 0.2,
    stream: true,
    stream_options: { include_usage: true },
  };
  applyReasoning(body, model);
  applyRequestExtras(body, model.provider?.baseUrl);

  const res = guardIdle(await postWithTokenCap(url, model, body, { signal, onTokenCap, timeoutMs }), model);
  return await consumeCompletionStream(res, onToken);
}

function formatProviderError(res, text, model) {
  const msg = extractProviderMessage(text).slice(0, 500);
  if (res.status === 401 || res.status === 403) {
    const prov = model.providerName || "provider";
    const account = model.provider?.activeAccount;
    const where = account ? `${prov}:${account}` : prov;
    const hasKey = Boolean(String(model.provider?.apiKey || "").trim());
    return [
      `Provider ${res.status} ${res.statusText}: ${msg}`,
      hasKey
        ? `The API key Omni sent for ${where} was rejected — it is wrong, expired, or belongs to a different endpoint (${model.provider?.baseUrl}).`
        : `No API key is configured for ${where}, so the request was sent without an Authorization header.`,
      `Fix: /apikey ${account || prov} <your-key>  (or set ${providerKeyEnvVar(account || prov)} in .env), then check it with /apikey.`,
    ].join("\n");
  }
  if (/DEGRADED function cannot be invoked/i.test(msg)) {
    return [
      `Provider ${res.status} ${res.statusText}: ${msg}`,
      `NVIDIA reports model "${model.id}" is degraded. This happened on a no-tools request too, so it is the hosted NVIDIA function status, not Omni Agent tool calling.`,
    ].join("\n");
  }
  if (/end of life|no longer available/i.test(msg)) {
    return [
      `Provider ${res.status} ${res.statusText}: ${msg}`,
      `Model "${model.id}" is no longer available from this provider. Choose another model with /model.`,
    ].join("\n");
  }
  return `Provider ${res.status} ${res.statusText}: ${msg}`;
}

export async function listProviderModels(provider, opts = {}) {
  return (await listProviderModelDetails(provider, opts)).map((m) => m.id);
}

// What a /models entry says about a model, where the provider reports it:
// vision input, context window, and whether it is a chat model at all.
// Shapes seen: TokenLab (`tokenlab.capabilities`, `max_input_tokens`,
// `category`), OpenRouter (`architecture.input_modalities`, `context_length`),
// and a plain `capabilities` list or object. Absent fields stay undefined.
export function modelMetaFrom(m) {
  if (!m || typeof m !== "object") return {};
  const ext = m.tokenlab && typeof m.tokenlab === "object" ? m.tokenlab : m;
  const caps = ext.capabilities ?? m.capabilities;
  const capList = Array.isArray(caps) ? caps.map((x) => String(x).toLowerCase())
    : caps && typeof caps === "object" ? Object.keys(caps).filter((k) => caps[k]).map((k) => k.toLowerCase())
    : null;
  const inputs = m.architecture?.input_modalities;
  const meta = {};
  if (capList) meta.vision = capList.includes("vision") || capList.includes("image");
  else if (Array.isArray(inputs)) meta.vision = inputs.includes("image");
  const ctx = Number(ext.max_input_tokens ?? m.context_length ?? m.context_window);
  if (Number.isFinite(ctx) && ctx > 0) meta.contextWindow = ctx;
  // The most a reply may be: requests asking for more are refused outright.
  const out = Number(ext.max_output_tokens ?? m.top_provider?.max_completion_tokens ?? m.max_output_tokens ?? m.max_completion_tokens);
  if (Number.isFinite(out) && out > 0) meta.maxOutput = out;
  const category = ext.category ?? m.category;
  if (typeof category === "string") meta.chat = category.toLowerCase() === "chat";
  // Free to run: every listed price is 0 (OpenRouter's prompt/completion,
  // xKiro's input/output; OpenRouter's "-1" means variable, i.e. paid), the
  // provider tags the model's tier free (xKiro access_tier), or the id ends
  // in ":free".
  const pricing = m.pricing && typeof m.pricing === "object" ? m.pricing : null;
  const prices = pricing ? ["prompt", "completion", "input", "output"].filter((k) => pricing[k] != null).map((k) => Number(pricing[k])) : [];
  if (prices.length && prices.every(Number.isFinite)) meta.free = prices.every((n) => n === 0);
  const tier = ext.access_tier ?? m.access_tier;
  if (typeof tier === "string") meta.free = tier.toLowerCase() === "free";
  else if (/:free$/i.test(String(m.id || ""))) meta.free = true;
  return meta;
}

// A provider that never answers /models must not hang /model or /provider.
const MODELS_FETCH_TIMEOUT_MS = 15_000;

export async function listProviderModelDetails(provider, { signal, timeoutMs = MODELS_FETCH_TIMEOUT_MS } = {}) {
  const url = ensureValidBaseUrl(provider) + "/models";
  const limit = AbortSignal.timeout(timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: "GET",
      headers: authHeaders(provider),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  } catch (e) {
    if (limit.aborted && !signal?.aborted) throw new Error(`models fetch timed out: ${url} sent no reply within ${Math.max(1, Math.round(timeoutMs / 1000))}s`);
    throw e;
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`models fetch failed ${res.status} ${res.statusText}: ${text.slice(0, 300)}`);
  }
  const data = await res.json();
  const raw = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
  return raw
    .map((m) => (typeof m === "string" ? { id: m, meta: {} } : { id: m.id || m.name || m.model, meta: modelMetaFrom(m) }))
    .filter((m) => m.id)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function probeModel(model, { signal, timeoutMs = 12000 } = {}) {
  const controller = signal ? null : new AbortController();
  const timeout = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const probeSignal = signal || controller.signal;
  const base = ensureValidBaseUrl(model.provider, `model ${model.key}`);
  const kind = apiKind(model.provider);
  const ask = "Reply with OK only.";
  const url = base + (kind === "anthropic" ? "/messages" : kind === "responses" ? "/responses" : "/chat/completions");
  const body = kind === "anthropic"
    ? { model: model.id, messages: [{ role: "user", content: ask }], max_tokens: 8 }
    : kind === "responses"
      ? { model: model.id, input: ask, max_output_tokens: 16, store: false }
      : { model: model.id, messages: [{ role: "user", content: ask }], ...(usesCompletionTokens(model) ? { max_completion_tokens: 64 } : { max_tokens: 8, temperature: 0 }), stream: false };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: authHeaders(model.provider),
      body: JSON.stringify(body),
      signal: probeSignal,
    });
    const text = await res.text().catch(() => "");
    if (res.ok) {
      return { ok: true, status: res.status, message: "ok", checkedAt: new Date().toISOString() };
    }
    const message = extractProviderMessage(text);
    return {
      ok: false,
      status: res.status,
      message,
      degraded: /DEGRADED function cannot be invoked/i.test(message),
      retired: /end of life|no longer available/i.test(message),
      checkedAt: new Date().toISOString(),
    };
  } catch (e) {
    return {
      ok: false,
      status: e.name === "AbortError" ? "timeout" : "error",
      message: e.name === "AbortError" ? `timed out after ${timeoutMs}ms` : e.message,
      timeout: e.name === "AbortError",
      checkedAt: new Date().toISOString(),
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function extractProviderMessage(text) {
  try {
    const parsed = JSON.parse(text);
    return String(parsed.detail || parsed.error?.message || parsed.message || text);
  } catch {
    return String(text || "");
  }
}

// The JSON payload of one SSE line, or null for anything else (blank lines,
// comments, other fields, [DONE], a malformed chunk). The space after
// "data:" is optional in the SSE spec, and some servers leave it out.
export function sseChunk(line) {
  const t = line.trim();
  if (!t.startsWith("data:")) return null;
  const payload = t.slice(5).trimStart();
  if (!payload || payload === "[DONE]") return null;
  try { return JSON.parse(payload); } catch { return null; }
}

// A chunk that reports an error instead of a delta ({"error": {...}}), which
// gateways such as OpenRouter send when the upstream fails after the 200 has
// gone out. Skipping it left an empty reply that was never retried. It is
// thrown as "Provider <status> ...", the form failover classifies: the
// error's own HTTP code when it has one, else 429 for a rate limit and 500
// (a server failure, retried) for anything else.
export function streamError(chunk) {
  const e = chunk?.error;
  if (!e) return null;
  const msg = typeof e === "string" ? e : String(e.message || e.detail || JSON.stringify(e));
  const code = Number(typeof e === "object" ? (e.status ?? e.code) : NaN);
  const status = Number.isInteger(code) && code >= 400 && code <= 599 ? code
    : /rate.?limit|too many requests/i.test(msg) ? 429
    : /overloaded/i.test(msg) ? 529 : 500;
  return new Error(`Provider ${status} stream error: ${msg.slice(0, 500)}`);
}

// Parse a /v1/completions SSE stream (text field, not delta.content).
async function consumeCompletionStream(res, onToken) {
  let content = "";
  let finishReason = null;
  let usage = null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let chunk;
  while (true) {
    const { done, value } = await reader.read();
    // The last line may come without its newline.
    buffer += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const parsed = sseChunk(line);
      if (!parsed) continue;
      chunk = parsed;
      const failed = streamError(chunk);
      if (failed) throw failed;
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.text) {
        content += choice.text;
        if (onToken) onToken(choice.text);
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }
    if (chunk?.usage) usage = chunk.usage;
    if (done) break;
  }
  return { message: { role: "assistant", content }, finishReason, usage };
}

// Fold streamed reasoning_details pieces into `into`. Pieces of one entry
// share its `index` (or, without one, follow it with the same type and no
// new id): their text, summary and data strings are joined and their other
// fields (signature, format, id) kept.
export function mergeReasoningDetails(into, pieces) {
  for (const piece of pieces) {
    if (!piece || typeof piece !== "object") continue;
    const last = into[into.length - 1];
    const same = Number.isInteger(piece.index)
      ? into.find((d) => d.index === piece.index)
      : last && last.index === undefined && last.type === piece.type && (!piece.id || piece.id === last.id) ? last : null;
    if (!same) { into.push({ ...piece }); continue; }
    for (const [k, v] of Object.entries(piece)) {
      if ((k === "text" || k === "summary" || k === "data") && typeof v === "string" && typeof same[k] === "string") same[k] += v;
      else if (v !== undefined && v !== null) same[k] = v;
    }
  }
  return into;
}

// Parse an OpenAI SSE stream into a single message + usage object.
// Calls onToken(textDelta) for each content chunk as it arrives.
async function consumeStream(res, onToken) {
  // Accumulators for the final message
  let content = "";
  // The raw reasoning, without the <think> tags. The tags are for display and
  // get stripped from the stored content; this copy is what a provider that
  // echoes reasoning back needs (see applyReasoningEcho).
  let reasoning = "";
  const toolCallsMap = new Map(); // index -> { id, name, arguments }
  let lastCall = null; // the call the previous piece belonged to
  // Which call a piece belongs to. Its index says so; a server that sends none
  // is read by id, then by a new name once the call before it is complete.
  const callKey = (tc, fresh) => {
    if (Number.isInteger(tc.index)) return tc.index;
    if (tc.id) {
      for (const [k, e] of toolCallsMap) if (e.id === tc.id) return k;
      return `id:${tc.id}`;
    }
    const last = toolCallsMap.get(lastCall);
    if (!last) return 0;
    const whole = () => { try { JSON.parse(last.function.arguments); return true; } catch { return false; } };
    return tc.function?.name && last.function.name && (!fresh || whole()) ? `n:${toolCallsMap.size}` : lastCall;
  };
  // OpenRouter's reasoning_details, merged by index: a streamed entry arrives
  // in pieces (text deltas, then its signature), and two entries must not be
  // run together.
  const details = [];
  let finishReason = null;
  let usage = null;
  let inReasoning = false;
  const emit = (text) => {
    content += text;
    if (onToken) onToken(text);
  };
  const closeReasoning = () => {
    if (inReasoning) emit("</think>");
    inReasoning = false;
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    // The last line may come without its newline.
    buffer += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    // Keep the last incomplete line in the buffer
    buffer = lines.pop() || "";

    let chunk;
    for (const line of lines) {
      const parsed = sseChunk(line);
      if (!parsed) continue; // blank, comment, [DONE] or malformed
      chunk = parsed;
      const failed = streamError(chunk);
      if (failed) throw failed;

      const choice = chunk.choices && chunk.choices[0];
      if (!choice) continue;

      const delta = choice.delta;

      // Reasoning sent in its own field (MiniMax-M3.1-Flash, DeepSeek) rather
      // than as <think> tags in content. Wrapped in tags here so the think
      // splitter, /thinking last and the history strip treat it like M3's.
      // OpenRouter (and vLLM) name the field `reasoning`; a provider that
      // sends both carries the same text in each, so one is read.
      const thought = delta && (delta.reasoning_content || (typeof delta.reasoning === "string" ? delta.reasoning : ""));
      if (thought) {
        reasoning += thought;
        emit((inReasoning ? "" : "<think>") + thought);
        inReasoning = true;
      }
      if (delta && Array.isArray(delta.reasoning_details)) mergeReasoningDetails(details, delta.reasoning_details);

      // Content delta — stream to terminal immediately
      if (delta && delta.content) {
        closeReasoning();
        emit(delta.content);
      }

      // Tool call deltas — accumulate by index
      if (delta && delta.tool_calls) {
        closeReasoning();
        for (const [n, tc] of delta.tool_calls.entries()) {
          const idx = callKey(tc, n === 0);
          lastCall = idx;
          if (!toolCallsMap.has(idx)) {
            toolCallsMap.set(idx, {
              id: tc.id || "",
              type: "function",
              function: { name: "", arguments: "" },
            });
          }
          const entry = toolCallsMap.get(idx);
          if (tc.id) entry.id = tc.id;
          // Gemini's thought signature (extra_content.google.thought_signature).
          if (tc.extra_content && typeof tc.extra_content === "object") {
            const prev = entry.extra_content || {};
            entry.extra_content = { ...prev, ...tc.extra_content };
            if (prev.google && tc.extra_content.google) entry.extra_content.google = { ...prev.google, ...tc.extra_content.google };
          }
          if (tc.function) {
            if (tc.function.name && !entry.function.name) entry.function.name = tc.function.name;
            if (tc.function.arguments) entry.function.arguments += tc.function.arguments;
          }
        }
      }

      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
      }
    }

    // Capture usage from the final chunk (some providers send it at the end)
    if (chunk && chunk.usage) {
      usage = chunk.usage;
    }
    if (done) break;
  }

  closeReasoning(); // a reply that was all reasoning

  // Assemble the final message (same shape a non-streaming completion returns).
  const message = { role: "assistant", content };
  if (toolCallsMap.size > 0) {
    message.tool_calls = [...toolCallsMap.values()];
    // A result is matched to its call by id: a server that sent none would
    // have the result dropped from the next request (repairToolPairing).
    for (const call of message.tool_calls) if (!call.id) call.id = `call_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  // The reasoning that produced this message, kept raw. Reflection's Beam
  // refuses a request whose earlier assistant messages lost their reasoning
  // ("Missing required parameter: messages[N].reasoning_content"), so the
  // harness has to be able to send it back (see applyReasoningEcho).
  if (reasoning) message.reasoning_content = reasoning;
  if (details.length) message.reasoning_details = details;

  return {
    message,
    finishReason,
    usage,
  };
}
