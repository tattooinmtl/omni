// Slim summaries, pictures out of the logs, and old logs compressed
// (core/session-summary.mjs, session-log.mjs, session-archive.mjs).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "omni-slog-")));
process.env.OMNI_HOME = path.join(base, "home");
const proj = path.join(base, "proj");
fs.mkdirSync(path.join(proj, "omni"), { recursive: true });
process.chdir(proj);
const mod = (p) => import(pathToFileURL(path.join(repo, p)).href);
const { Session, readSessionRecords, sessionSummaryPath, resolveSessionCode, describeSession, SESSIONS_DIR } = await mod("src/core/config.mjs");
const { listSessionLogs, compressSessionLog, picturesDir, readSessionLog, firstSessionRecord } = await mod("src/core/session-log.mjs");
const { archiveOldSessions, startArchive } = await mod("src/core/session-archive.mjs");
const { summaryOf } = await mod("src/core/session-summary.mjs");
const { searchSessions, formatHits } = await mod("src/core/session-search.mjs");
const { buildSessionTree } = await mod("src/core/session-tree.mjs");
const { resumeSessionInto, copyConversation } = await mod("src/cli/helpers.mjs");

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const png = crypto.randomBytes(30_000).toString("base64");
const url = `data:image/png;base64,${png}`;
const old = (f, days = 40) => { const d = new Date(Date.now() - days * 86_400_000); fs.utimesSync(f, d, d); };
const say = (s, content) => s.append({ type: "user", content, typed: true });
const reply = (s, content, tool_calls) => s.append({ type: "assistant", message: { role: "assistant", content, ...(tool_calls ? { tool_calls } : {}) } });
const tool = (s, name, args, result = "ok") => s.append({ type: "tool", name, args, result, tool_call_id: "c" + Math.random() });

let shot;
await test("a picture is one file, not text in the log twice, and comes back whole on resume", async () => {
  shot = new Session();
  await say(shot, "look at the zebra screen");
  await tool(shot, "browser_screenshot", {}, { _omni_image: true, mime: "image/png", base64: png, note: "n" });
  const shown = { type: "user", content: [{ type: "text", text: "[screen]" }, { type: "image_url", image_url: { url, detail: "low" } }], synthetic: true };
  await shot.append(shown);
  await reply(shot, "The zebra screen is fine.");
  const text = fs.readFileSync(shot.file, "utf8");
  assert.ok(text.length < 4000 && !text.includes(png.slice(0, 100)), `log is ${text.length} characters`);
  assert.equal(shown.content[1].image_url.url, url, "the live message keeps its pixels");
  const pics = fs.readdirSync(picturesDir(shot.file));
  assert.equal(pics.length, 1);
  assert.equal(fs.readFileSync(path.join(picturesDir(shot.file), pics[0])).toString("base64"), png);
  const ctx = { session: new Session(), messages: [] };
  await resumeSessionInto(ctx, shot.file);
  assert.deepEqual(ctx.messages.find((m) => Array.isArray(m.content)).content[1], { type: "image_url", image_url: { url, detail: "low" } });
});

await test("a picture whose file is gone turns into words, never a dead address", async () => {
  const dir = picturesDir(shot.file), hidden = dir + ".away";
  fs.renameSync(dir, hidden);
  try {
    const part = Session.load(shot.file).records.find((r) => Array.isArray(r.content)).content[1];
    assert.equal(part.type, "text");
    assert.match(part.text, /gone/);
  } finally { fs.renameSync(hidden, dir); }
});

let work;
await test("the summary says what was asked, done, changed and left", async () => {
  work = new Session();
  fs.writeFileSync("omni/todos.json", JSON.stringify({ todos: [{ id: "T001", title: "Write the docs", status: "pending" }, { id: "T002", title: "Old thing", status: "done" }] }));
  await say(work, "build the login page");
  await tool(work, "write_file", { path: path.join(proj, "src", "login.js"), content: "x" });
  await tool(work, "edit_file", { path: "src/login.js" });
  await tool(work, "read_file", { path: "src/only-read.js" });
  await tool(work, "write_file", { path: "src/refused.js" }, "DENIED: no");
  await reply(work, "The login page works.");
  await say(work, "now the logout with token=abcdefgh12345678ijkl");
  await reply(work, "Starting with the button.", [{ id: "1", function: { name: "run_shell", arguments: "{}" } }]);
  await work.append({ type: "error", message: "Provider 500" });
  const md = fs.readFileSync(sessionSummaryPath(work.file), "utf8");
  assert.match(md, /^# build the login page/);
  assert.match(md, /Not finished: now the logout.*stopped: Provider 500.*Starting with the button/);
  assert.match(md, /T001 \[pending\] Write the docs/);
  assert.ok(!md.includes("T002"));
  assert.match(md, /build the login page\*\* → The login page works\./);
  assert.match(md, /- src\/login\.js \(2×\)/);
  assert.ok(!md.includes("only-read") && !md.includes("refused"));
  assert.ok(md.includes(work.code) && !md.includes("abcdefgh12345678ijkl"), "resume code in, secrets out");
  assert.equal(work.leftToDo().length, 2);
});

await test("a summary stays a few KB however long the session is", () => {
  const records = [];
  for (let i = 0; i < 500; i++) records.push({ type: "user", content: `ask ${i} ` + "x".repeat(5000) }, { type: "tool", name: "write_file", args: { path: `f${i}.js` }, result: "ok" }, { type: "assistant", message: { content: "y".repeat(9000) } });
  const md = summaryOf(records).render();
  assert.ok(md.length < 16_000, `${md.length}`);
  assert.match(md, /ask 0 /); assert.match(md, /ask 499 /); assert.match(md, /480 more/);
});

await test("rewinding takes the undone requests out of the summary", async () => {
  const s = new Session();
  await say(s, "first"); await reply(s, "did first"); await say(s, "second"); await reply(s, "did second");
  await s.append({ type: "rewind", keep: 2 });
  const md = fs.readFileSync(sessionSummaryPath(s.file), "utf8");
  assert.ok(md.includes("did first") && !md.includes("second"));
});

await test("old logs are compressed and still listed, searched, found by code and resumed", async () => {
  const before = readSessionRecords(work.file);
  const child = new Session();
  await copyConversation(before, child, { type: "forked_from", file: work.file, code: work.code });
  fs.rmSync(sessionSummaryPath(work.file));
  old(work.file);
  const r = archiveOldSessions();
  assert.deepEqual([r.logs, r.left], [1, 0]);
  assert.ok(!fs.existsSync(work.file) && fs.existsSync(work.file + ".gz"));
  assert.ok(fs.existsSync(shot.file), "a recent log is left alone");
  assert.deepEqual(readSessionRecords(work.file), before, "the old name still reads");
  assert.match(fs.readFileSync(sessionSummaryPath(work.file), "utf8"), /build the login page/);
  assert.equal(resolveSessionCode(work.code), work.file + ".gz");
  assert.equal(firstSessionRecord(work.file + ".gz").cwd, proj);
  const listed = Session.list().find((s) => s.code === work.code);
  assert.equal(listed.title, "build the login page");
  assert.ok(Date.now() - Date.parse(listed.updated) > 39 * 86_400_000, "still dated when it was last used");
  assert.match(formatHits(searchSessions("login page")), new RegExp(`/resume ${work.code}[\\s\\S]*summary\\.md`));
  const node = buildSessionTree().find((t) => t.info.code === work.code);
  assert.ok(node?.children.some((c) => c.info.code === child.code), "the fork still hangs under it");
  const ctx = { session: new Session(), messages: [] };
  assert.equal(await resumeSessionInto(ctx, resolveSessionCode(work.code)), before.filter((x) => ["user", "assistant", "tool"].includes(x.type)).length);
});

await test("written to again after compression: one log, all of it, nothing twice", async () => {
  const count = readSessionRecords(work.file).length;
  const extra = JSON.stringify({ eventId: "later", type: "user", content: "back again" }) + "\n";
  fs.appendFileSync(work.file, extra);
  assert.equal(listSessionLogs(path.dirname(work.file)).filter((f) => f.startsWith(work.file)).length, 1);
  assert.equal(readSessionRecords(work.file).length, count + 1);
  compressSessionLog(work.file);
  assert.equal(readSessionRecords(work.file).length, count + 1);
  fs.appendFileSync(work.file, extra); // a crash after the copy, before the delete
  assert.equal(readSessionRecords(work.file).length, count + 1);
  compressSessionLog(work.file);
  assert.equal(readSessionRecords(work.file).length, count + 1);
});

await test("an old log's inline pictures move out; damaged lines and base64 stay as they are", () => {
  const f = path.join(SESSIONS_DIR, "x", "2026-01-01T00-00-00-000Z.jsonl");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const bad = png.slice(0, 5000) + "[redacted]" + png.slice(5000);
  const lines = [{ type: "session_start", cwd: "x" }, { type: "tool", result: { mime: "image/png", base64: png } }, { type: "tool", result: { mime: "image/png", base64: bad } }].map((r) => JSON.stringify(r));
  fs.writeFileSync(f, lines.join("\n") + "\n{broken " + "z".repeat(3000) + "\n");
  assert.ok(compressSessionLog(f) > 30_000);
  assert.deepEqual(readSessionLog(f, { pictures: true }).map((r) => JSON.stringify(r)), lines);
  assert.equal(readSessionLog(f)[2].result.base64, bad);
});

await test("two sweeps at once: the second leaves it; a dead one's lock doesn't block", () => {
  const f = path.join(SESSIONS_DIR, "x", "2026-02-02T00-00-00-000Z.jsonl"), lock = path.join(SESSIONS_DIR, ".archive.lock");
  fs.writeFileSync(f, '{"type":"user","content":"a"}\n'); old(f);
  for (const held of [String(process.pid), ""]) { fs.writeFileSync(lock, held); assert.deepEqual(archiveOldSessions(), { logs: 0, left: 1, bytes: 0 }); }
  fs.writeFileSync(lock, "999999999");
  assert.equal(archiveOldSessions().logs, 1);
  assert.ok(!fs.existsSync(lock));
});

await test("the start-up job does it in a program of its own, and starts none for nothing", async () => {
  assert.equal(startArchive(), null);
  old(shot.file);
  const awake = setInterval(() => {}, 1000); // it is unref'd: it never holds Omni open
  const child = startArchive();
  assert.ok(child.pid);
  await new Promise((r) => child.once("exit", r));
  clearInterval(awake);
  assert.ok(fs.existsSync(shot.file + ".gz") && !fs.existsSync(shot.file));
  assert.ok(Session.load(shot.file).records.some((r) => r.result?.base64 === png));
  assert.ok(!fs.existsSync(path.join(SESSIONS_DIR, ".archive.lock")));
});

process.chdir(repo);
fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
console.log(`\n${n} passed`);
