// Extra request-body fields for a local server, held in memory and keyed by
// its base URL. startServer registers them (the language guard's logit_bias),
// stopServer clears them, and provider.mjs merges them into every chat and
// completion request sent to that URL. They stay out of settings.json: the
// guard's ban list is ~36k token ids.

const extras = new Map();

export function normalizeBaseUrl(url) {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, "$1127.0.0.1")
    .toLowerCase();
}

export function setRequestExtras(baseUrl, fields) {
  const key = normalizeBaseUrl(baseUrl);
  if (!key) return;
  if (fields && Object.keys(fields).length) extras.set(key, fields);
  else extras.delete(key);
}

export function clearRequestExtras(baseUrl) {
  if (baseUrl === undefined) { extras.clear(); thinkFixed.clear(); levelCache.clear(); return; }
  const key = normalizeBaseUrl(baseUrl);
  extras.delete(key);
  thinkFixed.delete(key);
  for (const k of [...levelCache.keys()]) if (k.startsWith(`${key}|`)) levelCache.delete(k);
}

// ── llama.cpp thinking levels ──────────────────────────────────────────────
// A llama-server whose chat template reports the reasoning efforts it takes
// (GET /props → chat_template_caps.reasoning_effort_levels, e.g. Qwen's
// low/medium/xhigh) can be given one per request, so /effort applies to a
// local model without restarting the server. A server Omni started with a
// fixed thinking level (a profiled model such as Spark, whose template
// raises on anything but its own levels, tuned for this CPU) keeps it: it is
// marked here and nothing is sent per request.
const thinkFixed = new Set();
const levelCache = new Map(); // "<base>|<model>" -> levels[] | null

export function setThinkingFixed(baseUrl, fixed = true) {
  const key = normalizeBaseUrl(baseUrl);
  if (!key) return;
  if (fixed) thinkFixed.add(key);
  else thinkFixed.delete(key);
}

export function isThinkingFixed(baseUrl) {
  return thinkFixed.has(normalizeBaseUrl(baseUrl));
}

// The reasoning levels the template reports, from the cache (null: none, or
// not asked yet).
export function templateReasoningLevels(baseUrl, modelId) {
  return levelCache.get(`${normalizeBaseUrl(baseUrl)}|${modelId || ""}`) || null;
}

// Ask the server once per model: /props sits next to /v1 (a router takes
// ?model=, a single-model server ignores it). An answer is cached, levels or
// none; a server that could not be reached is asked again next time.
export async function loadTemplateReasoningLevels(baseUrl, modelId, { fetchImpl = fetch, timeoutMs = 1500 } = {}) {
  const key = `${normalizeBaseUrl(baseUrl)}|${modelId || ""}`;
  if (levelCache.has(key)) return levelCache.get(key);
  let levels = null;
  try {
    const root = String(baseUrl).replace(/\/+$/, "").replace(/\/v1$/i, "");
    const url = `${root}/props${modelId ? `?model=${encodeURIComponent(modelId)}` : ""}`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) { levelCache.set(key, null); return null; }
    {
      const props = await res.json();
      const raw = props?.chat_template_caps?.reasoning_effort_levels;
      if (Array.isArray(raw)) {
        const clean = raw.map((x) => String(x).toLowerCase().trim()).filter(Boolean);
        if (clean.length) levels = clean;
      }
    }
  } catch {
    return null; // unreachable or not JSON: nothing per request, asked again later
  }
  levelCache.set(key, levels);
  return levels;
}

export function getRequestExtras(baseUrl) {
  return extras.get(normalizeBaseUrl(baseUrl)) || null;
}

// Merge into a body without overwriting anything the caller set itself.
export function applyRequestExtras(body, baseUrl) {
  const add = getRequestExtras(baseUrl);
  if (!add) return body;
  for (const [k, v] of Object.entries(add)) if (body[k] === undefined) body[k] = v;
  return body;
}
