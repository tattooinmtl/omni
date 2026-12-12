// Anthropic's Messages API (POST /v1/messages), for providers with
// api: "anthropic" — Anthropic itself, and hosts that speak the same wire
// (Atria's /v1/messages, LiteLLM proxies, …).
//
// A leaf: no imports. provider.mjs does the HTTP (with its timeout, token-cap
// retry and error handling) and calls these to translate:
//   buildAnthropicBody   Omni's OpenAI-shaped messages and tools → a Messages request
//   readAnthropicStream  the SSE reply → { message, finishReason, usage }, the
//                        same shape the chat-completions path returns
//
// What changes on the way:
//   - system messages become the top-level `system`
//   - an assistant's tool_calls become tool_use blocks; tool results become
//     tool_result blocks in the next user message (several merge into one)
//   - consecutive messages of one role merge, since roles must alternate
//   - an image part (data: URL) becomes a base64 image block
//   - <think> blocks in earlier replies are left out
//   - thinking deltas in the reply stream as <think>…</think>, like other
//     providers' reasoning

export const ANTHROPIC_VERSION = "2023-06-01";

const stripThinkText = (s) => String(s || "").replace(/<think>[\s\S]*?<\/think>\s*/g, "").replace(/<think>[\s\S]*$/, "");

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((p) => (typeof p === "string" ? p : p?.type === "text" ? p.text || "" : "")).filter(Boolean).join("\n");
}

// One OpenAI-style content value → Anthropic content blocks.
function blocksOf(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  const out = [];
  for (const p of Array.isArray(content) ? content : []) {
    if (typeof p === "string") { if (p) out.push({ type: "text", text: p }); continue; }
    if (p?.type === "text" && p.text) out.push({ type: "text", text: p.text });
    else if (p?.type === "image_url") {
      const url = String(p.image_url?.url || p.image_url || "");
      const m = /^data:([^;]+);base64,(.*)$/s.exec(url);
      if (m) out.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } });
      else if (/^https?:/i.test(url)) out.push({ type: "image", source: { type: "url", url } });
    }
  }
  return out;
}

function parseInput(raw) {
  if (raw && typeof raw === "object") return raw;
  try { const v = JSON.parse(raw || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

export function toAnthropicMessages(messages = []) {
  const system = [];
  const out = [];
  const push = (role, blocks) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  for (const m of messages) {
    if (!m) continue;
    if (m.role === "system") { const t = textOf(m.content); if (t) system.push(t); continue; }
    if (m.role === "tool") {
      const text = textOf(m.content) || "(no output)";
      push("user", [{ type: "tool_result", tool_use_id: m.tool_call_id, content: text, ...(/^(ERROR|DENIED|BLOCKED)\b/.test(text) ? { is_error: true } : {}) }]);
      continue;
    }
    if (m.role === "assistant") {
      const blocks = [];
      const text = stripThinkText(textOf(m.content)).trim();
      if (text) blocks.push({ type: "text", text });
      for (const c of m.tool_calls || []) {
        blocks.push({ type: "tool_use", id: c.id, name: c.function?.name || "", input: parseInput(c.function?.arguments) });
      }
      push("assistant", blocks);
      continue;
    }
    push("user", blocksOf(m.content));
  }
  // The conversation must open with the user.
  if (out[0]?.role === "assistant") out.unshift({ role: "user", content: [{ type: "text", text: "(continue)" }] });
  return { system: system.join("\n\n"), messages: out };
}

export function toAnthropicTools(tools = []) {
  return (tools || []).filter((t) => t?.function?.name).map((t) => ({
    name: t.function.name,
    description: t.function.description || "",
    input_schema: t.function.parameters && typeof t.function.parameters === "object" ? t.function.parameters : { type: "object", properties: {} },
  }));
}

export function buildAnthropicBody({ model, messages, tools, nativeTools = true }) {
  const { system, messages: wire } = toAnthropicMessages(messages);
  const body = {
    model: model.id,
    max_tokens: model.maxTokens || 8192,
    messages: wire,
    stream: true,
    temperature: 0.2,
  };
  // Prompt caching, with explicit markers (the top-level field is refused by
  // hosts without automatic caching). The one on the system prompt caches the
  // tools and system, which come first; the one on the last block caches the
  // conversation so far, which the next step reads back. Two of the 4 allowed.
  const CACHE = { type: "ephemeral" };
  if (system) body.system = [{ type: "text", text: system, cache_control: CACHE }];
  const lastBlock = wire.at(-1)?.content?.at(-1);
  if (lastBlock) lastBlock.cache_control = CACHE;
  if (nativeTools && tools?.length) {
    body.tools = toAnthropicTools(tools);
    body.tool_choice = { type: "auto" };
  }
  return body;
}

// SSE events ("event: x\ndata: {…}") as they arrive.
export async function* sseEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let cut;
    while ((cut = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      let event = "message";
      const data = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (!data.length) continue;
      let json;
      try { json = JSON.parse(data.join("\n")); } catch { continue; }
      yield { event, data: json };
    }
  }
}

const STOP = { end_turn: "stop", stop_sequence: "stop", tool_use: "tool_calls", max_tokens: "length", refusal: "stop", pause_turn: "stop" };

export async function readAnthropicStream(res, onToken) {
  let content = "";
  let reasoning = "";
  let inThink = false;
  const emit = (t) => { content += t; onToken?.(t); };
  const blocks = new Map();   // index → { type, id, name, json }
  let finishReason = null;
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

  for await (const { data } of sseEvents(res.body)) {
    const type = data.type;
    if (type === "message_start") {
      const u = data.message?.usage || {};
      usage.prompt_tokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      usage.completion_tokens = u.output_tokens || 0;
      // prompt_tokens stays the whole input (as with OpenAI-format APIs); the
      // cache split is kept for /cost (core/cache-stats.mjs).
      usage.cache_read_input_tokens = u.cache_read_input_tokens || 0;
      usage.cache_creation_input_tokens = u.cache_creation_input_tokens || 0;
    } else if (type === "content_block_start") {
      const b = data.content_block || {};
      blocks.set(data.index, { type: b.type, id: b.id, name: b.name, json: "" });
      if (b.type === "text" && b.text) { if (inThink) { emit("</think>"); inThink = false; } emit(b.text); }
    } else if (type === "content_block_delta") {
      const d = data.delta || {};
      const b = blocks.get(data.index);
      if (d.type === "text_delta" && d.text) {
        if (inThink) { emit("</think>"); inThink = false; }
        emit(d.text);
      } else if (d.type === "thinking_delta" && d.thinking) {
        reasoning += d.thinking;
        emit((inThink ? "" : "<think>") + d.thinking);
        inThink = true;
      } else if (d.type === "input_json_delta" && b) {
        b.json += d.partial_json || "";
      }
    } else if (type === "message_delta") {
      if (data.delta?.stop_reason) finishReason = STOP[data.delta.stop_reason] || data.delta.stop_reason;
      if (data.usage?.output_tokens != null) usage.completion_tokens = data.usage.output_tokens;
    } else if (type === "error") {
      const e = data.error || {};
      const err = new Error(`Provider ${e.type === "overloaded_error" ? 529 : e.type === "rate_limit_error" ? 429 : 500} ${e.type || "error"}: ${e.message || "the stream reported an error"}`);
      throw err;
    }
  }
  if (inThink) emit("</think>");
  usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;

  const message = { role: "assistant", content };
  const calls = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b).filter((b) => b.type === "tool_use");
  if (calls.length) {
    message.tool_calls = calls.map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: b.json || "{}" } }));
  }
  if (reasoning) message.reasoning_content = reasoning;
  return { message, finishReason, usage };
}
