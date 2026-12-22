// Image and video generation on cloud providers
// (src/integrations/media-providers.mjs, extensions/media-generate.js).
//
// MiniMax is a local mock that speaks its API (images, edits, the legacy
// image-01 call, v2 H3 video tasks, the v1 Hailuo flow with files/retrieve);
// nothing is paid and no real key is used.
//
// Run: node tests/media-generate.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

for (const k of Object.keys(process.env)) if (/^OMNI_.*_KEY\d*$/.test(k)) delete process.env[k];
const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-media-gen-"));
process.env.OMNI_HOME = home;
process.env.OMNI_MEDIA_POLL_MS = "50";
const work = path.join(home, "work");
fs.mkdirSync(work);
fs.writeFileSync(path.join(work, "ref.png"), Buffer.from("89504e470d0a1a0a", "hex"));
process.chdir(work);

// ── the mock MiniMax ─────────────────────────────────────────────────────────
const seen = [];
let mode = "ok";
let polls = 0;
let badFile = null;
const srv = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => { raw += d; });
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : null;
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    const json = (o, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    const base = `http://127.0.0.1:${srv.address().port}`;
    if (badFile?.test(req.url)) { res.writeHead(500); res.end(); return; }
    if (req.url.startsWith("/files/")) { res.writeHead(200); res.end(Buffer.from(req.url.endsWith(".mp4") ? "MP4DATA" : "JPEGDATA")); return; }
    if (mode === "broke") return json({ base_resp: { status_code: 1008, status_msg: "insufficient balance" } }, 402);
    if (req.url === "/v1/images/generations" || req.url === "/v1/images/edits") {
      return json({ output_format: "png", data: Array.from({ length: body.n }, (_, i) => ({ url: `${base}/files/img${i}.png`, size: "1024x1024" })), usage: { generated_images: body.n } });
    }
    if (req.url === "/v1/image_generation") return json({ data: { image_urls: [`${base}/files/legacy.jpg`] }, base_resp: { status_code: 0, status_msg: "success" } });
    if (req.url === "/v2/video_generation") return json({ task_id: "vid-1", base_resp: { status_code: 0 } });
    if (req.url.startsWith("/v2/query/video_generation/")) {
      polls++;
      return json({ task: { id: "vid-1", status: polls < 3 ? "running" : "succeeded", content: polls < 3 ? null : { url: `${base}/files/clip.mp4` } } });
    }
    if (req.url === "/v1/video_generation") return json({ task_id: "hai-1", base_resp: { status_code: 0 } });
    if (req.url.startsWith("/v1/query/video_generation")) return json({ status: "Success", file_id: "f9", base_resp: { status_code: 0 } });
    if (req.url.startsWith("/v1/files/retrieve")) return json({ file: { download_url: `${base}/files/hailuo.mp4` }, base_resp: { status_code: 0 } });
    json({ error: { message: "no route" } }, 404);
  });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({
  providers: { "minimax.io": { baseUrl: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: "sk-test-key", media: "minimax", label: "MiniMax" } },
  models: {},
}));

const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const M = await imp("src/integrations/media-providers.mjs");
const ext = (await imp("extensions/media-generate.js"));
const t = ext.default.impl;

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}
const asker = (answer) => { const asked = []; return { asked, ctx: { confirmTool: async (tool, summary) => { asked.push(`${tool}: ${summary}`); return answer; } } }; };
const settings = () => JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8"));

await ok("the best available model is picked per kind and preference; a named model needs its provider", () => {
  const s = settings();
  assert.equal(M.chooseModel(s, "image").id, "MiniMax-H3-Image");
  assert.equal(M.chooseModel(s, "image", { prefer: "cheap" }).id, "image-01");
  assert.equal(M.chooseModel(s, "image", { prefer: "fast" }).id, "MiniMax-H3-Image-Highspeed");
  assert.equal(M.chooseModel(s, "video").id, "MiniMax-H3");
  assert.equal(M.chooseModel(s, "video", { prefer: "fast" }).id, "MiniMax-H3-Max");
  assert.equal(M.chooseModel(s, "image", { needs: { references: true }, prefer: "cheap" }).id, "MiniMax-H3-Image", "image-01 can't take references");
  assert.throws(() => M.chooseModel(s, "image", { model: "gpt-image-1" }), /needs an openai provider with a key/);
  const withOpenAI = { providers: { ...s.providers, openai: { baseUrl: "https://api.openai.com/v1", apiKey: "sk-o" } } };
  assert.equal(M.chooseModel(withOpenAI, "image", { prefer: "text" }).id, "gpt-image-1");
  assert.throws(() => M.chooseModel({ providers: {} }, "video"), /no video generation model is available/);
  assert.equal(Object.keys(M.mediaAccounts({ providers: { x: { baseUrl: "https://api.minimax.io/v1", apiKey: "k" } } }))[0], "minimax", "found by its URL too");
});

await ok("video settings are checked against the model", () => {
  const h3 = M.MEDIA_MODELS.find((m) => m.id === "MiniMax-H3");
  const hai = M.MEDIA_MODELS.find((m) => m.id === "MiniMax-Hailuo-2.3");
  assert.deepEqual(M.videoSpec(h3), { duration: 4, resolution: "768P", ratio: "16:9" });
  assert.throws(() => M.videoSpec(h3, { duration: 30 }), /4 to 15 second/);
  assert.throws(() => M.videoSpec(h3, { resolution: "1080p" }), /768P or 2K/);
  assert.throws(() => M.videoSpec(hai, { duration: 10, resolution: "1080P" }), /1080P only at 6 seconds/);
  assert.equal(h3.cost({ resolution: "768P", duration: 4 }).toFixed(2), "0.32");
});

await ok("media_models lists what the keys can make, with prices and the best pick for each preference", async () => {
  const out = await t.media_models({});
  assert.match(out, /IMAGE — available with your keys:\n  MiniMax-H3-Image \(minimax\.io\): ≈\$0\.022/);
  assert.match(out, /best for cheap: image-01/);
  assert.match(out, /VIDEO — available[\s\S]*MiniMax-H3 \(minimax\.io\): \$0\.08\/s at 768P/);
  assert.match(out, /not set up: gpt-image-1 \(needs an openai key\)/);
});

await ok("images need an OK: refused with no one to ask, or on no; nothing is sent", async () => {
  seen.length = 0;
  await assert.rejects(t.image_generate({ prompt: "a logo" }, {}), /needs the user's OK/);
  await assert.rejects(t.image_generate({ prompt: "a logo" }, asker("n").ctx), /did not want this generated/);
  assert.equal(seen.length, 0);
});

await ok("a file that is already there is never written over: the new one gets a free name", async () => {
  fs.writeFileSync(path.join(work, "keep.png"), "mine");
  const out = await t.image_generate({ prompt: "a logo", path: "keep.png" }, asker("y").ctx);
  assert.match(out, /keep-2\.png/);
  assert.equal(fs.readFileSync(path.join(work, "keep.png"), "utf8"), "mine");
  assert.equal(fs.readFileSync(path.join(work, "keep-2.png"), "utf8"), "JPEGDATA");
  seen.length = 0;
});

await ok("an image is made, downloaded and saved where asked; 'a' covers the rest of the session", async () => {
  const a = asker("a");
  const out = await t.image_generate({ prompt: "A flat orange robot logo with the word \"OMNI\"", path: "brand/logo.png", aspect_ratio: "1:1" }, a.ctx);
  assert.match(a.asked[0], /^image generation: 1 image with MiniMax-H3-Image on minimax\.io, about \$0\.02/);
  assert.match(out, /Made 1 image\(s\) with MiniMax-H3-Image/);
  assert.equal(fs.readFileSync(path.join(work, "brand", "logo.png"), "utf8"), "JPEGDATA");
  const sent = seen.find((x) => x.url === "/v1/images/generations");
  assert.equal(sent.auth, "Bearer sk-test-key");
  assert.deepEqual({ model: sent.body.model, aspect_ratio: sent.body.aspect_ratio, area: sent.body.area, n: sent.body.n }, { model: "MiniMax-H3-Image", aspect_ratio: "1:1", area: "1K", n: 1 });
  const again = asker("n");
  await t.image_generate({ prompt: "two more", n: 2, path: "brand/" }, again.ctx);
  assert.equal(again.asked.length, 0, "not asked again after a");
  assert.ok(fs.existsSync(path.join(work, "brand", "two-more-1.png")) && fs.existsSync(path.join(work, "brand", "two-more-2.png")));
});

await ok("references go to the edit endpoint as data URIs; the cheap legacy model uses its own call", async () => {
  seen.length = 0;
  await t.image_generate({ prompt: "Put Picture 1 on a mug", references: ["ref.png"], path: "mug.png" }, {});
  const edit = seen.find((x) => x.url === "/v1/images/edits");
  assert.match(edit.body.images[0].image_url, /^data:image\/png;base64,/);
  await t.image_generate({ prompt: "cheap one", prefer: "cheap", path: "cheap.jpg" }, {});
  assert.ok(seen.some((x) => x.url === "/v1/image_generation" && x.body.model === "image-01"));
  assert.match(await t.image_generate({ prompt: "x", references: ["../../outside.png"] }, {}), /escapes workspace/);
});

await ok("a low balance is explained, not just shown as an error code", async () => {
  mode = "broke";
  try {
    assert.match(await t.image_generate({ prompt: "x", path: "x.png" }, {}), /says the balance is too low/);
  } finally { mode = "ok"; }
});

await ok("a video asks every time with its cost, is submitted once, waited for and saved as an MP4", async () => {
  seen.length = 0; polls = 0;
  await assert.rejects(t.video_generate({ prompt: "A robot waves" }, asker("n").ctx), /did not want/);
  assert.equal(seen.filter((x) => x.url === "/v2/video_generation").length, 0);
  const a = asker("y");
  const out = await t.video_generate({ prompt: "A robot waves at the camera, it says \"hello\"", path: "clips/wave.mp4" }, a.ctx);
  assert.match(a.asked[0], /^video generation: a 4 s 768P 16:9 video with MiniMax-H3 on minimax\.io, with sound, about \$0\.32 charged to that account/);
  assert.match(out, /Video ready \(MiniMax-H3, 768P, 4 s\): .*clips[\\/]wave\.mp4/);
  assert.equal(fs.readFileSync(path.join(work, "clips", "wave.mp4"), "utf8"), "MP4DATA");
  const submit = seen.filter((x) => x.url === "/v2/video_generation");
  assert.equal(submit.length, 1);
  assert.deepEqual(submit[0].body.content, [{ type: "text", text: "A robot waves at the camera, it says \"hello\"" }]);
  assert.deepEqual({ d: submit[0].body.duration, r: submit[0].body.resolution, ratio: submit[0].body.ratio, audio: submit[0].body.generate_audio }, { d: 4, r: "768P", ratio: "16:9", audio: true });
  const asked2 = asker("y");
  await t.video_generate({ prompt: "another", path: "clips/b.mp4" }, asked2.ctx);
  assert.equal(asked2.asked.length, 1, "asked again for the next video");
});

await ok("a video not ready in time stays recorded; video_status finishes it without submitting again", async () => {
  seen.length = 0; polls = 0;
  const out = await t.video_generate({ prompt: "slow one", wait_minutes: 0, path: "clips/slow.mp4" }, asker("y").ctx);
  assert.match(out, /still being made .*task vid-1.*video_status\(\{task_id:"vid-1"\}\); don't submit it again/);
  const done = await t.video_status({ task_id: "vid-1", wait_minutes: 1 }, {});
  assert.match(done, /Video ready/);
  assert.equal(seen.filter((x) => x.url === "/v2/video_generation").length, 1, "one submit only");
  assert.match(await t.video_status({}, {}), /vid-1\s+MiniMax-H3\s+done/);
  assert.match(await t.video_status({ task_id: "nope" }, {}), /no recorded task nope/);
});

await ok("what was paid for is not lost when a download fails: saved ones stay, links are given", async () => {
  badFile = /img1\.png|clip\.mp4/;
  try {
    const out = await t.image_generate({ prompt: "three parts", n: 3, path: "partial/" }, asker("y").ctx);
    assert.match(out, /Made 2 image\(s\)/);
    assert.ok(fs.existsSync(path.join(work, "partial", "three-parts-1.png")) && fs.existsSync(path.join(work, "partial", "three-parts-3.png")));
    assert.match(out, /could not be downloaded[^\n]*\n[^\n]*http:\/\/127\.0\.0\.1:\d+\/files\/img1\.png/);
    polls = 5;
    const v = await t.video_generate({ prompt: "lost clip", path: "clips/lost.mp4" }, asker("y").ctx);
    assert.match(v, /finished[^\n]*could not be downloaded/);
    assert.match(v, /files\/clip\.mp4/);
    badFile = null;
    assert.match(await t.video_status({ task_id: "vid-1" }, {}), /Video ready/);
  } finally { badFile = null; }
});

await ok("a damaged task record is kept aside, not written over", async () => {
  const file = path.join(M.MEDIA_DIR, "tasks.json");
  const broken = '{ "tasks": [ {"task_id": "paid-77", ';
  fs.writeFileSync(file, broken);
  M.saveTask({ task_id: "new-1", state: "pending" });
  assert.deepEqual(M.loadTasks().map((x) => x.task_id), ["new-1"]);
  const kept = fs.readdirSync(M.MEDIA_DIR).filter((f) => f.startsWith("tasks.json.damaged-"));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(M.MEDIA_DIR, kept[0]), "utf8"), broken);
});

await ok("Hailuo 2.3 uses the v1 flow: task, file id, retrieve, download", async () => {
  seen.length = 0;
  const out = await t.video_generate({ prompt: "silent waves", model: "MiniMax-Hailuo-2.3", duration: 6, path: "clips/hai.mp4" }, asker("y").ctx);
  assert.match(out, /Video ready \(MiniMax-Hailuo-2\.3, 768P, 6 s\)/);
  assert.deepEqual(seen.map((x) => x.url.replace(/\?.*/, "")), ["/v1/video_generation", "/v1/query/video_generation", "/v1/files/retrieve", "/files/hailuo.mp4"]);
  assert.equal(fs.readFileSync(path.join(work, "clips", "hai.mp4"), "utf8"), "MP4DATA");
});

await ok("a model that can't take references is never used for them", async () => {
  const only = { providers: { o: { baseUrl: "https://api.openai.com/v1", apiKey: "k" }, m: { baseUrl: "https://api.minimax.io/v1", apiKey: "k" } } };
  assert.equal(M.chooseModel(only, "image", {}).id, "gpt-image-1", "without references the best one is still picked");
  assert.equal(M.chooseModel(only, "image", { needs: { references: true } }).id, "MiniMax-H3-Image");
  assert.throws(() => M.chooseModel(only, "image", { model: "gpt-image-1", needs: { references: true } }), /gpt-image-1 can't use reference images.*MiniMax-H3-Image/);
  delete only.providers.m;
  assert.throws(() => M.chooseModel(only, "image", { needs: { references: true } }), /can use reference images/);
});

srv.close();
process.chdir(root);
try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
