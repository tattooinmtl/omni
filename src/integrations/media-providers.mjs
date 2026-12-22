// Image and video generation on cloud providers (extensions/media-generate.js).
//
// Which models exist, what they cost and what they're good at is the catalog
// below. Which of them this user can call comes from their own providers:
// a provider whose URL is MiniMax's, OpenAI's or xAI's and that has a key.
// chooseModel picks the best available one for what the agent asks
// (quality, fast, cheap, or text: lettering and logos), so asking for "a
// logo" or "a 5-second clip" needs no model name.
//
// Adapters, one per provider family:
//   minimax  images:  POST /v1/images/generations (MiniMax-H3-Image*), /v1/images/edits
//                     with references, the legacy /v1/image_generation (image-01)
//            video:   POST /v2/video_generation + GET /v2/query/video_generation/{id}
//                     (MiniMax-H3, MiniMax-H3-Max); the legacy /v1/video_generation,
//                     /v1/query/video_generation and /v1/files/retrieve (MiniMax-Hailuo-2.3)
//   openai   images:  POST /v1/images/generations (gpt-image-1)
//   xai      images:  POST /v1/images/generations (grok-2-image)
//
// A video task is recorded in <HOME>/media/tasks.json as soon as the provider
// accepts it, so it is never paid for twice: a status check or a download
// later uses the task id, never a new submit.

import fs from "node:fs";
import path from "node:path";
import { HOME } from "../core/config.mjs";
import { atomicWriteFileSync } from "../core/atomic-write.mjs";

export const MEDIA_DIR = path.join(HOME, "media");
const TASKS = path.join(MEDIA_DIR, "tasks.json");

// ── the catalog ─────────────────────────────────────────────────────────────
// score: 0–10 per preference. price: what the provider lists (2026-11).
export const MEDIA_MODELS = [
  { id: "gpt-image-1", kind: "image", family: "openai", label: "OpenAI GPT Image", score: { quality: 10, text: 10, fast: 5, cheap: 3 },
    price: "≈$0.04 per 1024² image (medium)", cost: () => 0.04, note: "best lettering and layout" },
  { id: "MiniMax-H3-Image", kind: "image", family: "minimax", label: "MiniMax H3 Image", score: { quality: 9, text: 9, fast: 6, cheap: 7 },
    price: "≈$0.022 per 1K image, $0.034 at 4K", cost: (o) => ({ "1K": 0.022, "2K": 0.023, "4K": 0.034 }[o.area] || 0.022), note: "strong layout, lettering and references" },
  { id: "MiniMax-H3-Image-Highspeed", kind: "image", family: "minimax", label: "MiniMax H3 Image Highspeed", score: { quality: 8, text: 8, fast: 9, cheap: 5 },
    price: "≈$0.035 per 1K image", cost: (o) => ({ "1K": 0.035, "2K": 0.036, "4K": 0.065 }[o.area] || 0.035), note: "faster H3 Image" },
  { id: "grok-2-image", kind: "image", family: "xai", label: "xAI Grok image", score: { quality: 7, text: 6, fast: 7, cheap: 5 },
    price: "≈$0.07 per image", cost: () => 0.07, note: "" },
  { id: "image-01", kind: "image", family: "minimax", label: "MiniMax image-01 (legacy)", score: { quality: 5, text: 4, fast: 8, cheap: 10 },
    price: "$0.0035 per image", cost: () => 0.0035, note: "cheapest; weaker lettering" },
  { id: "MiniMax-H3", kind: "video", family: "minimax", label: "MiniMax H3", score: { quality: 10, text: 8, fast: 5, cheap: 5 },
    price: "$0.08/s at 768P, $0.13/s at 2K", resolutions: ["768P", "2K"], durations: [4, 15], audio: true,
    cost: (o) => (o.resolution === "2K" ? 0.13 : 0.08) * o.duration, note: "best quality, native sound" },
  { id: "MiniMax-H3-Max", kind: "video", family: "minimax", label: "MiniMax H3 Max", score: { quality: 8, text: 7, fast: 10, cheap: 8 },
    price: "$0.05/s at 480P, $0.08/s at 768P", resolutions: ["480P", "768P"], durations: [5, 15], audio: true,
    cost: (o) => (o.resolution === "768P" ? 0.08 : 0.05) * o.duration, note: "fast (about 20 s), native sound, first/last frame only" },
  { id: "MiniMax-Hailuo-2.3", kind: "video", family: "minimax", label: "MiniMax Hailuo 2.3", score: { quality: 7, text: 5, fast: 7, cheap: 7 },
    price: "$0.28 per 6 s at 768P, $0.56 per 10 s, $0.49 per 6 s at 1080P", resolutions: ["768P", "1080P"], durations: [6, 10], audio: false,
    cost: (o) => (o.resolution === "1080P" ? 0.49 : o.duration === 10 ? 0.56 : 0.28), note: "silent" },
];

const FAMILY_HOST = {
  minimax: /^https?:\/\/api\.minimaxi?\.(io|com|chat)(\/|$)/i,
  openai: /^https?:\/\/api\.openai\.com(\/|$)/i,
  xai: /^https?:\/\/api\.x\.ai(\/|$)/i,
};

// The user's providers that can generate media: { family → { name, origin, key } }.
export function mediaAccounts(settings) {
  const out = {};
  for (const [name, p] of Object.entries(settings?.providers || {})) {
    const key = String(p?.apiKey || "").trim();
    if (!key) continue;
    // "media": "minimax" names the family for a host that isn't the vendor's
    // own (a proxy that speaks its API).
    for (const [family, re] of Object.entries(FAMILY_HOST)) {
      if (out[family] || !(p.media === family || re.test(String(p.baseUrl || "")))) continue;
      out[family] = { name, key, origin: new URL(p.baseUrl).origin, base: String(p.baseUrl).replace(/\/+$/, "") };
    }
  }
  return out;
}

export function availableModels(settings, kind = null) {
  const acc = mediaAccounts(settings);
  return MEDIA_MODELS.filter((m) => (!kind || m.kind === kind) && acc[m.family]).map((m) => ({ ...m, provider: acc[m.family].name }));
}

export const PREFERENCES = ["quality", "fast", "cheap", "text"];

// Image models that take reference images here. The others would ignore them,
// and the user would pay for an unrelated picture.
const takesReferences = (m) => m.family === "minimax" && m.id !== "image-01";

// The best available model for the job, or a model the agent named.
export function chooseModel(settings, kind, { model = null, prefer = "quality", needs = {} } = {}) {
  const avail = availableModels(settings, kind);
  const withRefs = kind === "image" && needs.references;
  const refModels = () => avail.filter(takesReferences).map((x) => x.id).join(", ") || "none: it takes a MiniMax key (/apikey)";
  if (model) {
    const m = avail.find((x) => x.id.toLowerCase() === String(model).toLowerCase());
    if (m && withRefs && !takesReferences(m)) throw new Error(`${m.id} can't use reference images (available models that can: ${refModels()})`);
    if (m) return m;
    const known = MEDIA_MODELS.find((x) => x.id.toLowerCase() === String(model).toLowerCase());
    throw new Error(known
      ? `${known.id} needs ${/^[aeiou]/.test(known.family) ? "an" : "a"} ${known.family} provider with a key, and none is set up (available: ${avail.map((x) => x.id).join(", ") || "none"})`
      : `no ${kind} model "${model}" (available: ${avail.map((x) => x.id).join(", ") || "none"})`);
  }
  if (!avail.length) throw new Error(`no ${kind} generation model is available: add a key for MiniMax${kind === "image" ? ", OpenAI or xAI" : ""} (/apikey)`);
  const p = PREFERENCES.includes(prefer) ? prefer : "quality";
  const fit = avail.filter((m) => (!needs.audio || m.audio) && (!withRefs || takesReferences(m)));
  if (!fit.length && withRefs) throw new Error(`no available model can use reference images (${refModels()})`);
  const pool = fit.length ? fit : avail;
  return [...pool].sort((a, b) => (b.score[p] - a.score[p]) || (b.score.quality - a.score.quality))[0];
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────

async function postJson(url, key, body, { signal } = {}) {
  const res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  return readJson(res);
}

async function getJson(url, key, { signal } = {}) {
  return readJson(await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal }));
}

async function readJson(res) {
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  const base = json?.base_resp;
  if (!res.ok || (base && base.status_code && base.status_code !== 0)) {
    const msg = base?.status_msg || json?.error?.message || json?.message || text.slice(0, 300) || res.statusText;
    const err = new Error(`${res.status}${base?.status_code ? ` (${base.status_code})` : ""}: ${msg}`);
    err.status = res.status;
    err.code = base?.status_code;
    throw err;
  }
  return json || {};
}

// What a provider error means for the user.
export function explainError(e, account) {
  const m = String(e?.message || e);
  if (e?.status === 402 || /insufficient|balance/i.test(m)) return `${account?.name || "the provider"} says the balance is too low for this (${m}). Top up the account, or pick a cheaper model.`;
  if (e?.status === 401 || e?.status === 403 || /invalid api key|unauthor|not (?:allowed|permitted)|plan/i.test(m)) return `${account?.name || "the provider"} refused the key for this model (${m}). Some plan keys only cover text models: a pay-as-you-go key may be needed for media.`;
  return m;
}

export async function download(url, file, { signal } = {}) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`download failed: ${res.status} ${res.statusText}`);
  // Written beside the target and renamed into place: a cut-off download
  // never leaves a half file under the real name.
  atomicWriteFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

// A local file or a URL, as something the provider can read.
export function asImageUrl(ref) {
  const r = String(ref || "");
  if (/^(https?:|data:)/i.test(r)) return r;
  const ext = path.extname(r).slice(1).toLowerCase();
  const mime = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic" }[ext];
  if (!mime) throw new Error(`${r}: not an image this can send (jpg, png, webp, gif, heic)`);
  return `data:${mime};base64,${fs.readFileSync(r).toString("base64")}`;
}

// ── images ───────────────────────────────────────────────────────────────────
// → [{ url } | { b64, ext }]

const OPENAI_SIZE = (ratio) => {
  const [w, h] = String(ratio || "1:1").split(":").map(Number);
  if (!w || !h || w === h) return "1024x1024";
  return w > h ? "1536x1024" : "1024x1536";
};

export async function generateImages({ model, account, prompt, aspect_ratio = "1:1", n = 1, area = "1K", references = [], signal }) {
  if (model.family === "minimax") {
    if (model.id === "image-01") {
      const j = await postJson(`${account.base}/image_generation`, account.key, { model: "image-01", prompt, aspect_ratio, n, response_format: "url" }, { signal });
      return (j.data?.image_urls || []).map((url) => ({ url, ext: "jpg" }));
    }
    const body = { model: model.id, prompt, aspect_ratio, area, n, response_format: "url" };
    const endpoint = references.length ? "images/edits" : "images/generations";
    if (references.length) body.images = references.map((r) => ({ image_url: asImageUrl(r) }));
    const j = await postJson(`${account.base}/${endpoint}`, account.key, body, { signal });
    const ext = j.output_format === "png" ? "png" : j.output_format === "webp" ? "webp" : "jpg";
    const items = j.data || [];
    const failed = items.filter((d) => d.error).map((d) => d.error.message || d.error.code);
    const ok = items.filter((d) => d.url).map((d) => ({ url: d.url, ext }));
    if (!ok.length) throw new Error(failed.length ? `no image came back: ${failed.join("; ")}` : "no image came back");
    return ok;
  }
  if (model.family === "openai") {
    const j = await postJson(`${account.base}/images/generations`, account.key, { model: model.id, prompt, n, size: OPENAI_SIZE(aspect_ratio) }, { signal });
    return (j.data || []).map((d) => (d.b64_json ? { b64: d.b64_json, ext: "png" } : { url: d.url, ext: "png" }));
  }
  if (model.family === "xai") {
    const j = await postJson(`${account.base}/images/generations`, account.key, { model: model.id, prompt, n, response_format: "url" }, { signal });
    return (j.data || []).map((d) => ({ url: d.url, ext: "jpg" }));
  }
  throw new Error(`no image adapter for ${model.family}`);
}

// ── video ────────────────────────────────────────────────────────────────────

// Duration and resolution checked against the model, with its defaults.
export function videoSpec(model, { duration, resolution, ratio = "16:9" } = {}) {
  const res = resolution ? String(resolution).toUpperCase() : model.resolutions[0];
  if (!model.resolutions.includes(res)) throw new Error(`${model.id} makes ${model.resolutions.join(" or ")} video (not ${resolution})`);
  let dur = duration == null ? model.durations[0] : Math.round(Number(duration));
  if (model.id === "MiniMax-Hailuo-2.3") {
    if (![6, 10].includes(dur)) throw new Error(`${model.id} makes 6 or 10 second videos`);
    if (dur === 10 && res === "1080P") throw new Error(`${model.id} makes 1080P only at 6 seconds`);
  } else if (!(dur >= model.durations[0] && dur <= model.durations[1])) {
    throw new Error(`${model.id} makes ${model.durations[0]} to ${model.durations[1]} second videos`);
  }
  if (!/^\d{1,2}:\d{1,2}$/.test(String(ratio))) throw new Error(`a ratio looks like 16:9 or 9:16 (not ${ratio})`);
  return { duration: dur, resolution: res, ratio: String(ratio) };
}

export async function submitVideo({ model, account, prompt, spec, first_frame = null, last_frame = null, audio = true, signal }) {
  if (model.id === "MiniMax-Hailuo-2.3") {
    const body = { model: model.id, prompt, duration: spec.duration, resolution: spec.resolution };
    if (first_frame) body.first_frame_image = asImageUrl(first_frame);
    const j = await postJson(`${account.base}/video_generation`, account.key, body, { signal });
    if (!j.task_id) throw new Error("the provider accepted the request but returned no task id");
    return { task_id: String(j.task_id), api: "v1" };
  }
  const content = [{ type: "text", text: prompt }];
  if (first_frame) content.push({ type: "image_url", image_url: { url: asImageUrl(first_frame) }, role: "first_frame" });
  if (last_frame) content.push({ type: "image_url", image_url: { url: asImageUrl(last_frame) }, role: "last_frame" });
  const body = { model: model.id, content, duration: spec.duration, resolution: spec.resolution, ratio: first_frame ? "adaptive" : spec.ratio, generate_audio: audio !== false };
  const j = await postJson(`${account.origin}/v2/video_generation`, account.key, body, { signal });
  const id = j.task_id || j.id || j.task?.id;
  if (!id) throw new Error("the provider accepted the request but returned no task id");
  return { task_id: String(id), api: "v2" };
}

// → { state: "pending"|"done"|"failed", url?, error?, raw }
export async function queryVideo({ task, account, signal }) {
  if (task.api === "v1") {
    const j = await getJson(`${account.base}/query/video_generation?task_id=${encodeURIComponent(task.task_id)}`, account.key, { signal });
    const st = String(j.status || "").toLowerCase();
    if (st === "success") {
      const f = await getJson(`${account.base}/files/retrieve?file_id=${encodeURIComponent(j.file_id)}`, account.key, { signal });
      return { state: "done", url: f.file?.download_url, raw: st };
    }
    if (st === "fail" || st === "failed") return { state: "failed", error: j.base_resp?.status_msg || "the provider reported a failure", raw: st };
    return { state: "pending", raw: st || "processing" };
  }
  const j = await getJson(`${account.origin}/v2/query/video_generation/${encodeURIComponent(task.task_id)}`, account.key, { signal });
  const t = j.task || j;
  const st = String(t.status || "").toLowerCase();
  if (st === "succeeded" || st === "success") return { state: "done", url: t.content?.url || t.content?.[0]?.url || t.url, raw: st };
  if (st === "failed" || st === "cancelled" || st === "canceled") return { state: "failed", error: t.error?.message || t.error || st, raw: st };
  return { state: "pending", raw: st || "queued" };
}

// ── the task record ──────────────────────────────────────────────────────────

export function loadTasks() {
  try { return JSON.parse(fs.readFileSync(TASKS, "utf8")).tasks || []; } catch { return []; }
}

// A record that is there but can't be read holds the ids of paid videos: keep
// it beside the new one rather than write over it.
function keepDamagedTasks() {
  let raw;
  try { raw = fs.readFileSync(TASKS, "utf8"); } catch (e) { if (e.code === "ENOENT") return; throw e; }
  try { if (Array.isArray(JSON.parse(raw)?.tasks)) return; } catch { /* damaged */ }
  if (raw.trim()) fs.renameSync(TASKS, `${TASKS}.damaged-${stamp()}`);
}

export function saveTask(task) {
  keepDamagedTasks();
  const tasks = loadTasks().filter((t) => t.task_id !== task.task_id);
  tasks.push(task);
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  atomicWriteFileSync(TASKS, JSON.stringify({ tasks: tasks.slice(-200) }, null, 2) + "\n");
  return task;
}

export function findTask(id) {
  return loadTasks().find((t) => t.task_id === String(id)) || null;
}

export function slugFor(prompt) {
  return String(prompt || "media").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "media";
}

export function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}
