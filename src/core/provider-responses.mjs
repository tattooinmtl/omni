// OpenAI's Responses API (POST /v1/responses), for providers with
// api: "openai-responses" — OpenAI's newer endpoint, which some models are
// only served on, and hosts that copy it.
//
// A leaf, like provider-anthropic.mjs: provider.mjs does the HTTP and calls
//   buildResponsesBody   Omni's chat-shaped messages and tools → a Responses request
//   readResponsesStream  the SSE reply → { message, finishReason, usage }
//
// On the way: system messages become `instructions`; an assistant's
// tool_calls become function_call items and tool results
// function_call_output items; image parts become input_image. Nothing is
// stored on OpenAI's side (store: false). Reasoning summaries stream as
// <think>…</think>.

import { sseEvents } from "./provider-anthropic.mjs";
import { effortFor } from "./effort.mjs";

const stripThinkText = (s) => String(s || "").replace(/<think>[\s\S]*?<\/think>\s*/g, "").replace(/<think>[\s\S]*$/, "");

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((p) => (typeof p === "string" ? p : p?.type === "text" ? p.text || "" : "")).filter(Boolean).join("\n");
}

function userParts(content) {
  if (typeof content === "string") return [{ type: "input_text", text: content }];
  const out = [];
  for (const p of Array.isArray(content) ? content : []) {
    if (typeof p === "string") out.push({ type: "input_text", text: p });
    else if (p?.type === "text") out.push({ type: "input_text", text: p.text || "" });
    else if (p?.type === "image_url") out.push({ type: "input_image", image_url: String(p.image_url?.url || p.image_url || "") });
  }
  return out;
}

export function toResponsesInput(messages = []) {
  const instructions = [];
  const input = [];
  for (const m of messages) {
    if (!m) continue;
    if (m.role === "system") { const t = textOf(m.content); if (t) instructions.push(t); continue; }
    if (m.role === "tool") {
      input.push({ type: "function_call_output", call_id: m.tool_call_id, output: textOf(m.content) || "(no output)" });
      continue;
    }
    if (m.role === "assistant") {
      const text = stripThinkText(textOf(m.content)).trim();
      if (text) input.push({ role: "assistant", content: [{ type: "output_text", text }] });
      for (const c of m.tool_calls || []) {
        input.push({ type: "function_call", call_id: c.id, name: c.function?.name || "", arguments: c.function?.arguments || "{}" });
      }
      continue;
    }
    const parts = userParts(m.content).filter((p) => p.type !== "input_text" || p.text);
    if (parts.length) input.push({ role: "user", content: parts });
  }
  return { instructions: instructions.join("\n\n"), input };
}

export function buildResponsesBody({ model, messages, tools, nativeTools = true }) {
  const { instructions, input } = toResponsesInput(messages);
  const body = {
    model: model.id,
    input,
    max_output_tokens: Math.max(16, model.maxTokens || 8192),
    stream: true,
    store: false,
  };
  if (instructions) body.instructions = instructions;
  const tier = String(model.reasoning || "").toLowerCase();
  const param = model.provider?.reasoningParam;
  if (tier && tier !== "off" && param && param !== "none") {
    body.reasoning = { effort: effortFor(tier, model.reasoningLevels ?? model.provider?.reasoningLevels) || "medium", summary: "auto" };
  } else {
    body.temperature = 0.2;
  }
  if (nativeTools && tools?.length) {
    body.tools = tools.filter((t) => t?.function?.name).map((t) => ({
      type: "function",
      name: t.function.name,
      description: t.function.description || "",
      parameters: t.function.parameters && typeof t.function.parameters === "object" ? t.function.parameters : { type: "object", properties: {} },
    }));
    body.tool_choice = "auto";
  }
  return body;
}

export async function readResponsesStream(res, onToken) {
  let content = "";
  let reasoning = "";
  let inThink = false;
  const emit = (t) => { content += t; onToken?.(t); };
  const closeThink = () => { if (inThink) { emit("</think>"); inThink = false; } };
  const calls = new Map();    // item id → { call_id, name, arguments, order }
  let finishReason = null;
  let usage = null;

  for await (const { data } of sseEvents(res.body)) {
    const type = data.type || "";
    if (type === "response.output_text.delta") {
      closeThink();
      emit(String(data.delta || ""));
    } else if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
      reasoning += String(data.delta || "");
      emit((inThink ? "" : "<think>") + String(data.delta || ""));
      inThink = true;
    } else if (type === "response.output_item.added" && data.item?.type === "function_call") {
      closeThink();
      calls.set(data.item.id, { call_id: data.item.call_id, name: data.item.name || "", arguments: data.item.arguments || "", order: calls.size });
    } else if (type === "response.function_call_arguments.delta") {
      const c = calls.get(data.item_id);
      if (c) c.arguments += String(data.delta || "");
    } else if (type === "response.output_item.done" && data.item?.type === "function_call") {
      const c = calls.get(data.item.id) || { order: calls.size };
      calls.set(data.item.id, { ...c, call_id: data.item.call_id, name: data.item.name || c.name, arguments: data.item.arguments ?? c.arguments });
    } else if (type === "response.completed" || type === "response.incomplete") {
      const r = data.response || {};
      if (r.usage) usage = { prompt_tokens: r.usage.input_tokens || 0, completion_tokens: r.usage.output_tokens || 0, total_tokens: r.usage.total_tokens || 0, cached_tokens: r.usage.input_tokens_details?.cached_tokens || 0 };
      finishReason = type === "response.incomplete" ? "length" : null;
    } else if (type === "response.failed" || type === "error") {
      const e = data.response?.error || data.error || data;
      const code = String(e.code || "");
      const status = /rate_limit/.test(code) ? 429 : /server_error|overloaded/.test(code) ? 500 : 400;
      throw new Error(`Provider ${status} ${code || "error"}: ${e.message || "the response failed"}`);
    }
  }
  closeThink();
  const message = { role: "assistant", content };
  const list = [...calls.values()].sort((a, b) => a.order - b.order);
  if (list.length) {
    message.tool_calls = list.map((c) => ({ id: c.call_id, type: "function", function: { name: c.name, arguments: c.arguments || "{}" } }));
    finishReason = finishReason || "tool_calls";
  }
  if (reasoning) message.reasoning_content = reasoning;
  return { message, finishReason: finishReason || "stop", usage };
}
