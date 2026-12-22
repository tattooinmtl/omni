// Omni extension: image and video generation on the user's cloud providers
// (src/integrations/media-providers.mjs).
// Contract: export default { name, tools: [...OpenAI schemas], impl: { name: fn } }
//
//   media_models     what can be generated with the keys set up, with prices
//   image_generate   new images, or edits from reference images; saved to files
//   video_generate   a video: submitted once, polled, downloaded as an MP4
//   video_status     an existing video task by its id: never a new submit
//
// The model is picked from the user's own providers (best for quality by
// default; fast, cheap or text-heavy work on request) unless the agent names one.
//
// Generation costs money, so it asks first: images once per session (with
// "a" for the rest of it), every video every time, with its estimated cost.
// A run with no one to ask (headless, a scheduled job) is refused.
// Results are files; they are not opened or checked by the agent.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MEDIA_DIR, MEDIA_MODELS, PREFERENCES, availableModels, chooseModel, mediaAccounts, generateImages,
  videoSpec, submitVideo, queryVideo, saveTask, findTask, loadTasks, download, explainError, slugFor, stamp,
} from "../src/integrations/media-providers.mjs";
import { resolveContained } from "./file-tools.js";
import { atomicWriteFileSync } from "../src/core/atomic-write.mjs";

let imagesApproved = false;
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener?.("abort", () => { clearTimeout(t); reject(new Error("interrupted")); }, { once: true });
});
const money = (n) => (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

async function settingsNow() {
  const { loadSettings } = await import("../src/core/config.mjs");
  return loadSettings();
}

// Where a result goes: the path asked for (inside the workspace), else ~/.omni/media.
// Never one that exists: the result is paid for, and so may be what is there.
function outFile(wanted, prompt, ext, i, count) {
  const file = wantedFile(wanted, prompt, ext, i, count);
  const cur = path.extname(file);
  const base = file.slice(0, file.length - cur.length);
  let free = file;
  for (let n = 2; fs.existsSync(free); n++) free = `${base}-${n}${cur}`;
  return free;
}

function wantedFile(wanted, prompt, ext, i, count) {
  const suffix = count > 1 ? `-${i + 1}` : "";
  if (wanted) {
    let p = resolveContained(String(wanted), { roots: [process.cwd(), MEDIA_DIR] });
    const isDir = (fs.existsSync(p) && fs.statSync(p).isDirectory()) || /[\\/]$/.test(String(wanted));
    if (isDir) return path.join(p, `${slugFor(prompt)}${suffix}.${ext}`);
    const cur = path.extname(p);
    const base = cur ? p.slice(0, -cur.length) : p;
    return `${base}${suffix}.${cur ? cur.slice(1) : ext}`;
  }
  return path.join(MEDIA_DIR, `${stamp()}-${slugFor(prompt)}${suffix}.${ext}`);
}

async function approve(ctx, summary, { allowAlways }) {
  if (typeof ctx?.confirmTool !== "function") throw new Error("generating media costs money and needs the user's OK, and there is no one to ask in this run");
  const a = String((await ctx.confirmTool(allowAlways ? "image generation" : "video generation", summary)) || "").trim().toLowerCase();
  if (allowAlways && (a === "a" || a === "always")) { imagesApproved = true; return; }
  if (a !== "y" && a !== "yes" && a !== "a" && a !== "always") throw new Error("the user did not want this generated. Don't try another way; ask what they want instead");
}

// ── media_models ─────────────────────────────────────────────────────────────

async function mediaModels({ kind } = {}) {
  const settings = await settingsNow();
  const acc = mediaAccounts(settings);
  const lines = [];
  for (const k of ["image", "video"]) {
    if (kind && kind !== k) continue;
    const avail = availableModels(settings, k);
    lines.push(`${k.toUpperCase()} — available with your keys:`);
    if (!avail.length) lines.push("  (none)");
    for (const m of avail) lines.push(`  ${m.id} (${m.provider}): ${m.price}${m.note ? ` · ${m.note}` : ""}`);
    for (const p of PREFERENCES) {
      try { lines.push(`  best for ${p}: ${chooseModel(settings, k, { prefer: p }).id}`); } catch { /* none */ }
    }
    const missing = MEDIA_MODELS.filter((m) => m.kind === k && !acc[m.family]);
    if (missing.length) lines.push(`  not set up: ${missing.map((m) => `${m.id} (needs ${/^[aeiou]/.test(m.family) ? "an" : "a"} ${m.family} key)`).join(", ")}`);
  }
  return lines.join("\n");
}

// ── image_generate ───────────────────────────────────────────────────────────

async function imageGenerate(args = {}, ctx = {}) {
  const prompt = String(args.prompt || "").trim();
  if (!prompt) return "image_generate error: prompt is required";
  const n = Math.max(1, Math.min(Number(args.n) || 1, 4));
  const references = (Array.isArray(args.references) ? args.references : []).map(String).filter(Boolean);
  let refs;
  try { refs = references.map((r) => (/^(https?:|data:)/i.test(r) ? r : resolveContained(r, { roots: [process.cwd(), MEDIA_DIR, os.tmpdir()] }))); }
  catch (e) { return `image_generate error: ${e.message}`; }
  const settings = await settingsNow();
  let model;
  try { model = chooseModel(settings, "image", { model: args.model, prefer: args.prefer, needs: { references: refs.length > 0 } }); }
  catch (e) { return `image_generate error: ${e.message}`; }
  const account = mediaAccounts(settings)[model.family];
  const area = ["1K", "2K", "4K"].includes(String(args.size || "").toUpperCase()) ? String(args.size).toUpperCase() : "1K";
  const cost = model.cost({ area }) * n;
  if (!imagesApproved) {
    await approve(ctx, `${n} image${n > 1 ? "s" : ""} with ${model.id} on ${account.name}, about ${money(cost)}${refs.length ? `, from ${refs.length} reference image(s)` : ""} — "a" allows images for this session. Prompt: ${clip(prompt, 200)}`, { allowAlways: true });
  }
  let items;
  try {
    items = await generateImages({ model, account, prompt, aspect_ratio: args.aspect_ratio || "1:1", n, area, references: refs, signal: ctx.signal });
  } catch (e) {
    return `image_generate error (${model.id}): ${explainError(e, account)}`;
  }
  // Paid for already: one that can't be fetched must not lose the others,
  // and its link still works for a while.
  const saved = [], lost = [];
  for (const [i, it] of items.entries()) {
    try {
      const file = outFile(args.path, prompt, it.ext || "jpg", i, items.length);
      if (it.b64) atomicWriteFileSync(file, Buffer.from(it.b64, "base64"));
      else await download(it.url, file, { signal: ctx.signal });
      saved.push(file);
    } catch (e) {
      lost.push(`  ${it.url || `image ${i + 1}`} (${e.message})`);
    }
  }
  return [
    `Made ${saved.length} image(s) with ${model.id} (${account.name}, about ${money(model.cost({ area }) * items.length)}):`,
    ...saved.map((f) => `  ${f}`),
    ...(lost.length ? [`${lost.length} more made and paid for, but could not be downloaded or saved. Don't generate again: give the user the link(s), which expire:`, ...lost] : []),
    items.length < n ? `${n - items.length} of the ${n} asked for did not come back (the provider filtered or failed them).` : "",
    "Give the user these files as they are; don't open them to check or redo them unless the user asks.",
  ].filter(Boolean).join("\n");
}

// ── video_generate / video_status ────────────────────────────────────────────

async function waitForVideo(task, account, { minutes, signal }) {
  const until = Date.now() + Math.max(0, minutes) * 60_000;
  for (;;) {
    let q;
    try { q = await queryVideo({ task, account, signal }); }
    catch (e) { return { state: "pending", error: explainError(e, account) }; }
    task.status = q.raw;
    task.checked = new Date().toISOString();
    if (q.state === "done") {
      if (!q.url) return { state: "failed", error: "the provider says it finished but gave no download link" };
      const file = task.file || outFile(task.path, task.prompt, "mp4", 0, 1);
      try { await download(q.url, file, { signal }); }
      catch (e) { saveTask(task); return { state: "undelivered", url: q.url, error: e.message }; }
      task.file = file;
      task.state = "done";
      saveTask(task);
      return { state: "done", file };
    }
    if (q.state === "failed") { task.state = "failed"; task.error = q.error; saveTask(task); return { state: "failed", error: q.error }; }
    saveTask(task);
    if (Date.now() >= until) return { state: "pending" };
    await sleep(Number(process.env.OMNI_MEDIA_POLL_MS) || 10_000, signal);
  }
}

function videoReport(task, r) {
  if (r.state === "done") return `Video ready (${task.model}, ${task.resolution}, ${task.duration} s): ${r.file}\nGive the user this file as it is.`;
  if (r.state === "undelivered") {
    return `The video is finished (${task.model}, task ${task.task_id}) but could not be downloaded: ${r.error}. Its link, which expires: ${r.url}\n` +
      `It is paid for: try again with video_status({task_id:"${task.task_id}"}); don't submit it again.`;
  }
  if (r.state === "failed") return `The video failed at the provider (${task.model}, task ${task.task_id}): ${r.error}. Nothing more was submitted.`;
  return `The video is still being made (${task.model}, task ${task.task_id}, status ${task.status || "queued"}${r.error ? `; last check: ${r.error}` : ""}). ` +
    `It is paid for and recorded: check it with video_status({task_id:"${task.task_id}"}); don't submit it again.`;
}

async function videoGenerate(args = {}, ctx = {}) {
  const prompt = String(args.prompt || "").trim();
  if (!prompt) return "video_generate error: prompt is required";
  const settings = await settingsNow();
  let model, spec, frames;
  try {
    model = chooseModel(settings, "video", { model: args.model, prefer: args.prefer, needs: { audio: args.audio === true } });
    spec = videoSpec(model, { duration: args.duration, resolution: args.resolution, ratio: args.ratio || "16:9" });
    frames = ["first_frame", "last_frame"].map((k) => (args[k] ? (/^(https?:|data:)/i.test(args[k]) ? args[k] : resolveContained(String(args[k]), { roots: [process.cwd(), MEDIA_DIR, os.tmpdir()] })) : null));
    if (model.id === "MiniMax-Hailuo-2.3" && frames[1]) throw new Error(`${model.id} takes a first frame, not a last frame`);
  } catch (e) {
    return `video_generate error: ${e.message}`;
  }
  const account = mediaAccounts(settings)[model.family];
  const cost = model.cost(spec);
  const noSound = args.audio === true && !model.audio
    ? (args.model ? `${model.id} makes no sound` : "no available model makes sound") : "";
  await approve(ctx, `a ${spec.duration} s ${spec.resolution} ${frames[0] ? "image-to-video" : spec.ratio} video with ${model.id} on ${account.name}${model.audio ? (args.audio === false ? ", silent" : ", with sound") : ", silent"}${noSound ? ` (${noSound})` : ""}, about ${money(cost)} charged to that account. Prompt: ${clip(prompt, 240)}`, { allowAlways: false });

  let submitted;
  try {
    submitted = await submitVideo({ model, account, prompt, spec, first_frame: frames[0], last_frame: frames[1], audio: args.audio !== false, signal: ctx.signal });
  } catch (e) {
    return `video_generate error (${model.id}): ${explainError(e, account)}. If this was a network error, the task may still exist at the provider: check its dashboard before trying again.`;
  }
  // Recorded before any waiting: from here on it is checked, never resubmitted.
  const task = saveTask({
    task_id: submitted.task_id, api: submitted.api, model: model.id, family: model.family, provider: account.name,
    prompt, ...spec, path: args.path || null, estimate: cost, created: new Date().toISOString(), state: "pending",
  });
  const r = await waitForVideo(task, account, { minutes: args.wait_minutes ?? 10, signal: ctx.signal }).catch((e) => ({ state: "pending", error: e.message }));
  const report = videoReport(task, r);
  return noSound ? `${report}\nSound was asked for, but ${noSound}: tell the user this video is silent.` : report;
}

async function videoStatus(args = {}, ctx = {}) {
  if (!args.task_id) {
    const tasks = loadTasks().slice(-10).reverse();
    return tasks.length ? "Recent video tasks:\n" + tasks.map((t) => `  ${t.task_id}  ${t.model}  ${t.state}${t.file ? ` → ${t.file}` : ""}  ${clip(t.prompt, 60)}`).join("\n") : "No video tasks yet.";
  }
  const task = findTask(args.task_id);
  if (!task) return `video_status error: no recorded task ${args.task_id}`;
  if (task.state === "done" && task.file && fs.existsSync(task.file)) return videoReport(task, { state: "done", file: task.file });
  const settings = await settingsNow();
  const account = mediaAccounts(settings)[task.family];
  if (!account) return `video_status error: the ${task.family} key is no longer set up`;
  const r = await waitForVideo(task, account, { minutes: args.wait_minutes ?? 0, signal: ctx.signal }).catch((e) => ({ state: "pending", error: e.message }));
  return videoReport(task, r);
}

export function _resetApproval() { imagesApproved = false; }

const fn = (name, description, properties, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const PREFER = { type: "string", enum: PREFERENCES, description: "What matters most when no model is named: quality (default), fast, cheap, or text (lettering, logos, layouts)" };

export default {
  name: "media-generate",
  tools: [
    fn("media_models", "List the image and video generation models the user's keys can use, with prices and which is best for quality, speed, cost or lettering.", {
      kind: { type: "string", enum: ["image", "video"] },
    }),
    fn("image_generate",
      "Generate images (or edit/compose from reference images) on the user's cloud provider, picking the best available model. " +
      "For logos, posters, layouts and anything with words in it, prefer: text. Writes the prompt in English, quotes any on-image words exactly, and keeps it concise. " +
      "Saves files and returns their paths; the user is asked to OK the cost first.", {
      prompt: { type: "string", description: "What to make. For edits, name the target and the change; don't describe what the reference already shows" },
      model: { type: "string", description: "A model id from media_models; omit to pick the best" },
      prefer: PREFER,
      aspect_ratio: { type: "string", description: "e.g. 1:1 (default), 16:9, 9:16, 3:4" },
      n: { type: "integer", description: "How many images, 1 (default) to 4" },
      size: { type: "string", enum: ["1K", "2K", "4K"], description: "MiniMax H3 Image resolution, default 1K" },
      references: { type: "array", items: { type: "string" }, description: "Reference images (workspace paths or URLs) to edit or compose from, as Picture 1, 2… in the prompt" },
      path: { type: "string", description: "Where to save (a file or folder in the workspace); default ~/.omni/media/" },
    }, ["prompt"]),
    fn("video_generate",
      "Generate a video on the user's cloud provider (MiniMax H3 by default: native sound; H3 Max is fast; Hailuo 2.3 is silent). " +
      "Describe subject, action, camera, setting, style, and any dialogue or sound. Each video is charged and asks the user first, with its cost. " +
      "It waits up to wait_minutes for the MP4; if not ready, use video_status with the task id — never generate it again.", {
      prompt: { type: "string", description: "The shot: subject, action, camera movement, setting, style, dialogue and sounds" },
      model: { type: "string", description: "MiniMax-H3, MiniMax-H3-Max or MiniMax-Hailuo-2.3; omit to pick" },
      prefer: PREFER,
      duration: { type: "integer", description: "Seconds: H3 4–15, H3 Max 5–15, Hailuo 2.3 6 or 10. Default: the model's shortest" },
      resolution: { type: "string", description: "H3: 768P or 2K; H3 Max: 480P or 768P; Hailuo 2.3: 768P or 1080P. Default: the model's lowest" },
      ratio: { type: "string", description: "16:9 (default), 9:16, 1:1… (ignored with a first frame)" },
      first_frame: { type: "string", description: "An image to start from (workspace path or URL)" },
      last_frame: { type: "string", description: "An image to end on (H3, H3 Max)" },
      audio: { type: "boolean", description: "Native sound (H3, H3 Max), default true" },
      path: { type: "string", description: "Where to save the MP4 (workspace); default ~/.omni/media/" },
      wait_minutes: { type: "integer", description: "How long to wait for the result, default 10" },
    }, ["prompt"]),
    fn("video_status", "Check a video task by its id (and download it when ready), or list recent tasks. Never submits anything.", {
      task_id: { type: "string" },
      wait_minutes: { type: "integer", description: "Keep checking this long, default 0 (once)" },
    }),
  ],
  impl: { media_models: mediaModels, image_generate: imageGenerate, video_generate: videoGenerate, video_status: videoStatus },
};
