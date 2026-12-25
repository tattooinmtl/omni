// Checkpoints and /rewind (core/checkpoints.mjs).
//
// The workspace is snapshotted into a shadow git store before each turn first
// changes something, and /rewind puts files (and the conversation) back.
// 3.6.60 rebuilt it after it filled a disk (103 GB) and froze Omni: git runs
// async and is killed as a tree, folders are size-checked first, failures
// leave nothing, old checkpoints are pruned, and a rewind never overwrites a
// file it has no backup of. Each of those is pinned here.
//
// Run: node tests/checkpoints.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const u = (p) => pathToFileURL(path.join(root, p)).href;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-cp-home-"));
process.env.OMNI_HOME = home;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "omni-cp-work-"));
process.chdir(work);

const cpm = await import(u("src/core/checkpoints.mjs"));
const { Checkpointer, storeName, legacyStoreName, maintainStore, sweepCheckpoints, sweepTempFiles, acquireStoreLock } = cpm;
const { runGit } = await import(u("src/core/git-run.mjs"));
const { Session, readSessionRecords } = await import(u("src/core/config.mjs"));
const { findCommand } = await import(u("src/cli/commands.mjs"));
const { restoreSessionMessages } = await import(u("src/cli/helpers.mjs"));

if (spawnSync("git", ["--version"]).status !== 0) {
  console.log("  SKIP git is not installed");
  process.exit(0);
}

const write = (rel, text, base = work) => { fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true }); fs.writeFileSync(path.join(base, rel), text); };
const read = (rel, base = work) => fs.readFileSync(path.join(base, rel), "utf8");
const exists = (rel, base = work) => fs.existsSync(path.join(base, rel));
const newWork = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `omni-cp-${name}-`));
const lsTree = (cp, tree) => spawnSync("git", [`--git-dir=${cp.gitDir}`, "ls-tree", "-r", "--name-only", tree], { encoding: "utf8" }).stdout.split(/\r?\n/).filter(Boolean);
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };

write("src/app.js", "v1\r\nline two\r\n");
write("notes.md", "keep me");
write("node_modules/pkg/index.js", "dependency");
write(".gitignore", "secret.env\n");
write("secret.env", "TOKEN=1");

const cp = new Checkpointer({ cwd: work, home });
let first;

await ok("a checkpoint is stored outside the project, which gets no .git", async () => {
  first = await cp.snapshot({ label: "refactor app.js", messageIndex: 3, recordCount: 2, session: "S1" });
  assert.equal(first.id, 1);
  assert.equal(first.label, "refactor app.js");
  assert.ok(fs.existsSync(path.join(home, "checkpoints")));
  assert.ok(!exists(".git"), "the project folder must not gain a .git");
});

await ok("the store's name never starts with a dash (ls/du/rm read those as options)", () => {
  const name = path.basename(cp.dir);
  assert.equal(name, storeName(work));
  assert.ok(!name.startsWith("-"), name);
  assert.notEqual(storeName("C:\\a\\b"), storeName("C:\\a-b"), "the hash keeps similar paths apart");
});

await ok("an unchanged workspace reuses the same snapshot", async () => {
  const again = await cp.snapshot({ label: "nothing changed" });
  assert.equal(again.commit, first.commit);
  assert.equal(again.id, 2);
  assert.equal(cp.list()[0].id, 2, "newest first");
});

await ok("each checkpoint has its own ref and no parent, so old ones can be pruned", () => {
  const refs = spawnSync("git", [`--git-dir=${cp.gitDir}`, "for-each-ref", "--format=%(refname)"], { encoding: "utf8" }).stdout;
  assert.match(refs, /refs\/omni\/cp\/1/);
  assert.match(refs, /refs\/omni\/cp\/2/);
  const parents = spawnSync("git", [`--git-dir=${cp.gitDir}`, "rev-list", "--parents", "-n1", first.commit], { encoding: "utf8" }).stdout.trim().split(" ");
  assert.equal(parents.length, 1, "no parent commit");
});

await ok("changesSince lists edits, deletions and new files, not ignored ones", async () => {
  write("src/app.js", "v2 broken\n");
  fs.rmSync(path.join(work, "notes.md"));
  write("src/new-module.js", "added later");
  write("node_modules/pkg/index.js", "changed dependency");
  write("secret.env", "TOKEN=2");
  const changes = await cp.changesSince(first);
  const byPath = Object.fromEntries(changes.map((c) => [c.path, c.status]));
  assert.equal(byPath["src/app.js"], "M");
  assert.equal(byPath["notes.md"], "D");
  assert.equal(byPath["src/new-module.js"], "A");
  assert.ok(!("node_modules/pkg/index.js" in byPath), "node_modules is excluded");
  assert.ok(!("secret.env" in byPath), "the project's .gitignore is honoured");
});

let undo;
await ok("restore puts files back byte for byte and removes files created since", async () => {
  const r = await cp.restore(first, { session: "S1" });
  undo = r.undo;
  assert.equal(read("src/app.js"), "v1\r\nline two\r\n", "CRLF must survive the round trip");
  assert.equal(read("notes.md"), "keep me");
  assert.ok(!exists("src/new-module.js"));
  assert.deepEqual(r.removed, ["src/new-module.js"]);
  assert.equal(read("secret.env"), "TOKEN=2", "ignored files are left alone");
  assert.equal(undo.kind, "undo");
});

await ok("a rewind can itself be rewound", async () => {
  await cp.restore(undo, {});
  assert.equal(read("src/app.js"), "v2 broken\n");
  assert.ok(exists("src/new-module.js"));
  assert.ok(!exists("notes.md"));
});

await ok("list can be limited to one session", () => {
  assert.ok(cp.list({ session: "S1" }).every((e) => !e.session || e.session === "S1"));
});

await ok("restoreSessionMessages applies rewind records", () => {
  const msgs = [{ role: "system", content: "SYS" }];
  restoreSessionMessages([
    { type: "user", content: "one" }, { type: "assistant", message: { role: "assistant", content: "a1" } },
    { type: "user", content: "two" }, { type: "assistant", message: { role: "assistant", content: "a2" } },
    { type: "rewind", keep: 2 },
    { type: "user", content: "two, again" },
  ], msgs);
  assert.deepEqual(msgs.map((m) => m.content), ["SYS", "one", "a1", "two, again"]);
});

await ok("/rewind <#> both restores files and cuts the conversation back to that prompt", async () => {
  write("src/app.js", "before the turn");
  const session = new Session();
  const ctx = { session, canRaw: false, checkpointer: cp, rl: { line: "", cursor: 0 }, messages: [{ role: "system", content: "SYS" }] };
  const say = async (role, content) => {
    if (role === "user") { ctx.messages.push({ role, content }); await session.append({ type: "user", content }); }
    else { ctx.messages.push({ role, content }); await session.append({ type: "assistant", message: { role, content } }); }
  };
  await say("user", "first prompt");
  await say("assistant", "first answer");
  await say("user", "rewrite app.js");
  // What the REPL does right before the turn's first change.
  const entry = await cp.snapshot({ label: "rewrite app.js", messageIndex: 3, recordCount: session.conversationLength - 1, session: session.file });
  write("src/app.js", "after the turn");
  await say("assistant", "rewrote it");

  await quiet(() => findCommand("rewind").handler(ctx, `${entry.id} both`));
  assert.equal(read("src/app.js"), "before the turn");
  assert.deepEqual(ctx.messages.map((m) => m.content), ["SYS", "first prompt", "first answer"]);
  assert.equal(ctx.rl.line, "rewrite app.js", "the prompt goes back in the box to edit and resend");
  await new Promise((r) => setTimeout(r, 50));
  // Resuming this session later shows the rewound conversation, not the old one.
  const resumed = [{ role: "system", content: "SYS" }];
  restoreSessionMessages(readSessionRecords(session.file), resumed);
  assert.deepEqual(resumed.map((m) => m.content), ["SYS", "first prompt", "first answer"]);
  fs.rmSync(session.file);
});

await ok("/rewind chat after a compaction still goes back to that prompt", async () => {
  const session = new Session();
  const ctx = { session, canRaw: false, checkpointer: cp, rl: { line: "", cursor: 0 }, messages: [{ role: "system", content: "SYS" }] };
  const say = async (role, content) => {
    ctx.messages.push({ role, content });
    await session.append(role === "user" ? { type: "user", content } : { type: "assistant", message: { role, content } });
  };
  await say("user", "first prompt"); await say("assistant", "first answer");
  await say("user", "second prompt");
  const entry = await cp.snapshot({ label: "second prompt", messageIndex: 3, recordCount: session.conversationLength - 1, session: session.file });
  (ctx.promptOf = new Map()).set(entry.id, ctx.messages[3]);
  write("src/app.js", "changed by the second turn");
  await say("assistant", "second answer");
  // Compacted, then the talk went on past the old position.
  ctx.messages.splice(1, 4, { role: "user", content: "[summary]" });
  for (let i = 0; i < 3; i++) { await say("user", `later ${i}`); await say("assistant", `answer ${i}`); }
  await quiet(() => findCommand("rewind").handler(ctx, `${entry.id} chat`));
  assert.deepEqual(ctx.messages.map((m) => m.content), ["SYS", "first prompt", "first answer"]);
  fs.rmSync(session.file);
});

await ok("/rewind on another conversation's checkpoint restores files only", async () => {
  write("src/app.js", "changed again");
  const session = new Session();
  const ctx = { session, canRaw: false, checkpointer: cp, messages: [{ role: "system", content: "SYS" }, { role: "user", content: "keep me" }] };
  await quiet(() => findCommand("rewind").handler(ctx, `${first.id}`));
  assert.equal(read("src/app.js"), "v1\r\nline two\r\n");
  assert.equal(ctx.messages.length, 2, "the conversation is untouched");
  fs.rmSync(session.file);
});

await ok("checkpoints turn themselves off after a failure instead of retrying every turn", async () => {
  const broken = new Checkpointer({ cwd: path.join(work, "does-not-exist"), home });
  await assert.rejects(() => broken.snapshot({ label: "x" }));
  assert.ok(broken.disabled);
  await assert.rejects(() => broken.snapshot({ label: "y" }), (e) => e.message === broken.disabled);
});

// ---- 3.6.60: what used to fill disks and freeze Omni ----------------------

await ok("a timed-out git is killed with everything it started (no orphan keeps writing)", async () => {
  // A launcher that starts a long-running child, like Windows' cmd\git.exe.
  const dir = newWork("launcher");
  const pidFile = path.join(dir, "child.pid");
  write("child.mjs", "setTimeout(() => {}, 60000);", dir);
  write("launcher.mjs", `import { spawn } from "node:child_process"; import fs from "node:fs";
const c = spawn(process.execPath, [${JSON.stringify(path.join(dir, "child.mjs"))}], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
setTimeout(() => {}, 60000);`, dir);
  const t0 = Date.now();
  await assert.rejects(
    () => runGit([path.join(dir, "launcher.mjs")], { bin: process.execPath, timeoutMs: 1500 }),
    (e) => e.code === "ETIMEDOUT",
  );
  assert.ok(Date.now() - t0 < 12000);
  const childPid = Number(fs.readFileSync(pidFile, "utf8"));
  let alive = true;
  for (let i = 0; i < 30 && alive; i++) {
    try { process.kill(childPid, 0); await new Promise((r) => setTimeout(r, 100)); } catch { alive = false; }
  }
  assert.equal(alive, false, `the launcher's child (pid ${childPid}) must not survive the timeout`);
});

await ok("git runs without blocking Omni (Esc, spinner and streaming keep working)", async () => {
  let ticks = 0;
  const t = setInterval(() => ticks++, 25);
  const r = await runGit(["-e", "setTimeout(() => {}, 600)"], { bin: process.execPath, timeoutMs: 10000 });
  clearInterval(t);
  assert.equal(r.status, 0);
  assert.ok(ticks >= 5, `the event loop ran ${ticks} times while the child ran`);
});

await ok("a cancelled snapshot (Esc) leaves no store behind and doesn't turn checkpoints off", async () => {
  const dir = newWork("cancel");
  write("a.txt", "a", dir);
  const c = new Checkpointer({ cwd: dir, home });
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => c.snapshot({ signal: ac.signal }), /cancelled/);
  assert.equal(c.disabled, null);
  assert.ok(!fs.existsSync(c.gitDir), "a store with no recorded checkpoint is deleted");
});

await ok("model files and files over maxFileMB aren't snapshotted; the rest still is", async () => {
  const dir = newWork("big");
  write("code.js", "x", dir);
  write("weights/model.gguf", "GGUF".repeat(100), dir);
  write("assets/huge.bin2", "z".repeat(5000), dir);
  const c = new Checkpointer({ cwd: dir, home, limits: { maxFileMB: 0.001 } }); // ~1 KB
  const e = await c.snapshot({ label: "t" });
  const files = lsTree(c, e.tree);
  assert.deepEqual(files, ["code.js"]);
  assert.deepEqual(e.skipped, ["assets/huge.bin2"]);
});

await ok("half-written downloads (model.gguf.partial, .part, .crdownload…) aren't snapshotted", async () => {
  const dir = newWork("partial");
  write("code.js", "x", dir);
  for (const f of ["out/model.gguf.partial", "dl/model.gguf.part", "dl/x.crdownload", "dl/y.download", "dl/z.incomplete", "m/a.llamafile", "m/b.ggml", "store/blobs/sha256-abc"]) write(f, "data", dir);
  const c = new Checkpointer({ cwd: dir, home });
  const e = await c.snapshot({ label: "t" });
  assert.deepEqual(lsTree(c, e.tree), ["code.js"]);
});

await ok("files that appear, grow or vanish between the size check and staging can't slip in", async () => {
  const dir = newWork("race");
  write("code.js", "x", dir);
  write("grows.dat", "small", dir);
  write("old.txt", "tracked", dir);
  const c = new Checkpointer({ cwd: dir, home, limits: { maxFileMB: 0.001 } }); // ~1 KB
  await c.snapshot({ label: "first" });
  const scan = c.scan.bind(c);
  c.scan = async (opts) => {
    const s = await scan(opts);
    write("late/download.bin2", "z".repeat(5000), dir); // created after the check
    write("grows.dat", "G".repeat(5000), dir);           // grew past the limit after the check
    write("new-small.js", "y", dir);                     // created after the check too
    fs.rmSync(path.join(dir, "code.js"));                // deleted after the check
    return s;
  };
  const e = await c.snapshot({ label: "second" });
  const files = lsTree(c, e.tree);
  assert.ok(!files.includes("late/download.bin2"), "a file created after the check must not be staged");
  assert.ok(!files.includes("grows.dat"), "a file that grew past the limit must not be in the checkpoint");
  assert.ok(e.skipped.includes("grows.dat"));
  assert.ok(!files.includes("code.js"), "a file deleted after the check is dropped, not an error");
  assert.ok(files.includes("old.txt"));
});

await ok("/rewind never overwrites a file that has no backup (grew past the limit since)", async () => {
  const dir = newWork("grow");
  write("data.dat", "small", dir);
  const c = new Checkpointer({ cwd: dir, home, limits: { maxFileMB: 0.001 } });
  const e = await c.snapshot({ label: "t" });
  write("data.dat", "LARGE".repeat(1000), dir); // now over the limit: not in the undo checkpoint
  const r = await c.restore(e, {});
  assert.deepEqual(r.leftAlone, ["data.dat"]);
  assert.equal(read("data.dat", dir), "LARGE".repeat(1000), "the current version must survive");
});

await ok("a folder over the size limit is refused, and new sessions don't retry it", async () => {
  const dir = newWork("huge");
  write("a.txt", "x".repeat(4000), dir);
  const c = new Checkpointer({ cwd: dir, home, limits: { maxWorkspaceMB: 0.001 } });
  await assert.rejects(() => c.snapshot({}), /limit/);
  assert.ok(fs.existsSync(c.disabledFile), "the decision is saved");
  assert.ok(!fs.existsSync(c.gitDir), "nothing was hashed");
  const next = new Checkpointer({ cwd: dir, home, limits: { maxWorkspaceMB: 0.001 } });
  assert.match(next.disabled, /limit/, "the next session knows without trying");
  next.enable(); // /rewind on
  assert.equal(next.disabled, null);
  const e = await next.snapshot({});
  assert.equal(e.id, 1, "forced on, the size limit no longer applies");
});

await ok("too many files is refused the same way", async () => {
  const dir = newWork("many");
  for (let i = 0; i < 6; i++) write(`f${i}.txt`, "x", dir);
  const c = new Checkpointer({ cwd: dir, home, limits: { maxFiles: 5 } });
  await assert.rejects(() => c.snapshot({}), /files \(limit 5\)/);
  c.enable(); // /rewind on: the limit no longer applies, and the files are really in it
  const e = await c.snapshot({});
  write("f0.txt", "changed", dir);
  await c.restore(e);
  assert.equal(fs.readFileSync(path.join(dir, "f0.txt"), "utf8"), "x");
  assert.equal(fs.readdirSync(dir).length, 6);
});

await ok("the home folder, a drive root and Omni's own data folder are never checkpointed", async () => {
  for (const cwd of [os.homedir(), path.parse(work).root, path.join(home, "sessions")]) {
    const c = new Checkpointer({ cwd, home });
    assert.ok(c.disabled, `${cwd} must be refused`);
    await assert.rejects(() => c.snapshot({}));
  }
});

await ok("Omni's data folder inside the work tree is never snapshotted into itself", async () => {
  const dir = newWork("parent");
  const nestedHome = path.join(dir, "omni-data");
  write("omni-data/settings.json", "{}", dir);
  write("main.js", "x", dir);
  const c = new Checkpointer({ cwd: dir, home: nestedHome });
  const e = await c.snapshot({});
  assert.deepEqual(lsTree(c, e.tree), ["main.js"]);
});

await ok("another session holding the store makes this turn skip, not turn checkpoints off", async () => {
  const dir = newWork("lock");
  write("a.txt", "a", dir);
  const c = new Checkpointer({ cwd: dir, home });
  const held = acquireStoreLock(c.dir);
  await assert.rejects(() => c.snapshot({}), /busy/);
  assert.equal(c.disabled, null);
  held.release();
  assert.equal((await c.snapshot({})).id, 1);
});

await ok("a lock left by a dead process is taken over", async () => {
  const dir = newWork("stale");
  write("a.txt", "a", dir);
  const c = new Checkpointer({ cwd: dir, home });
  fs.mkdirSync(c.dir, { recursive: true });
  fs.writeFileSync(path.join(c.dir, "omni.lock"), JSON.stringify({ pid: 999999, time: Date.now() }));
  assert.equal((await c.snapshot({})).id, 1);
});

await ok("retention keeps the newest maxPerProject checkpoints and frees the rest", async () => {
  const dir = newWork("retain");
  const c = new Checkpointer({ cwd: dir, home, limits: { maxPerProject: 3 } });
  const made = [];
  for (let i = 0; i < 5; i++) { write("f.txt", `version ${i}`, dir); made.push(await c.snapshot({ label: `v${i}` })); }
  // Background maintenance may still hold the lock (a git gc on Windows can
  // take well over a fixed delay): retry until it lets go.
  let r = await maintainStore(c.dir, c.limits);
  for (let t = Date.now(); r.busy && Date.now() - t < 15000;) {
    await new Promise((res) => setTimeout(res, 200));
    r = await maintainStore(c.dir, c.limits);
  }
  assert.ok(!r.busy);
  assert.deepEqual(c.list().map((e) => e.id), [5, 4, 3]);
  const refs = spawnSync("git", [`--git-dir=${c.gitDir}`, "for-each-ref", "--format=%(refname)"], { encoding: "utf8" }).stdout.trim().split(/\r?\n/);
  assert.deepEqual(refs.sort(), ["refs/omni/cp/3", "refs/omni/cp/4", "refs/omni/cp/5"]);
  const gone = spawnSync("git", [`--git-dir=${c.gitDir}`, "cat-file", "-e", made[0].commit]);
  assert.notEqual(gone.status, 0, "the pruned checkpoint's commit is freed");
});

await ok("a pre-3.6.60 store is renamed, converted, and its checkpoints still restore", async () => {
  const dir = newWork("legacy");
  write("f.txt", "old content", dir);
  const legacyDir = path.join(home, "checkpoints", legacyStoreName(dir));
  const gitDir = path.join(legacyDir, "shadow.git");
  fs.mkdirSync(legacyDir, { recursive: true });
  const g = (args, input) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", `--git-dir=${gitDir}`, `--work-tree=${dir}`, ...args], { encoding: "utf8", input, cwd: dir });
  spawnSync("git", ["init", "--bare", "--quiet", gitDir]);
  g(["add", "-A", "."]);
  const t1 = g(["write-tree"]).stdout.trim();
  const c1 = g(["commit-tree", t1, "-m", "one"]).stdout.trim();
  write("f.txt", "newer content", dir);
  g(["add", "-A", "."]);
  const t2 = g(["write-tree"]).stdout.trim();
  const c2 = g(["commit-tree", t2, "-p", c1, "-m", "two"]).stdout.trim();
  g(["update-ref", "refs/omni/last", c2]);
  fs.writeFileSync(path.join(legacyDir, "checkpoints.jsonl"),
    JSON.stringify({ id: 1, commit: c1, tree: t1, time: new Date().toISOString(), label: "one", kind: "turn" }) + "\n" +
    JSON.stringify({ id: 2, commit: c2, tree: t2, time: new Date().toISOString(), label: "two", kind: "turn" }) + "\n");

  const c = new Checkpointer({ cwd: dir, home });
  assert.ok(!fs.existsSync(legacyDir), "the old --name-- folder is renamed");
  assert.equal(path.basename(c.dir), storeName(dir));
  await maintainStore(c.dir, c.limits);
  const refs = spawnSync("git", [`--git-dir=${c.gitDir}`, "for-each-ref", "--format=%(refname)"], { encoding: "utf8" }).stdout;
  assert.doesNotMatch(refs, /refs\/omni\/last/);
  assert.match(refs, /refs\/omni\/cp\/1/);
  write("f.txt", "edited by the agent", dir);
  await c.restore(c.list().find((e) => e.id === 1), {});
  assert.equal(read("f.txt", dir), "old content");
});

await ok("the sweep deletes failed-snapshot debris, stale stores, and stays under the total cap", async () => {
  const sweepHome = fs.mkdtempSync(path.join(os.tmpdir(), "omni-cp-sweep-"));
  const cps = path.join(sweepHome, "checkpoints");
  // Debris: a store with objects but no recorded checkpoint (the 1 GB case).
  const debris = path.join(cps, "--C-mycreations-Godot--", "shadow.git", "objects", "ab");
  fs.mkdirSync(debris, { recursive: true });
  fs.writeFileSync(path.join(debris, "cdef"), "x".repeat(10000));
  fs.writeFileSync(path.join(cps, "--C-mycreations-Godot--", "shadow.git", "HEAD"), "ref: refs/heads/master\n");
  // A store used long ago.
  const dirOld = newWork("old");
  write("a.txt", "a", dirOld);
  const old = new Checkpointer({ cwd: dirOld, home: sweepHome });
  await old.snapshot({});
  const past = (Date.now() - 30 * 24 * 3600 * 1000) / 1000;
  for (const f of ["checkpoints.jsonl", "meta.json", "shadow.git"]) fs.utimesSync(path.join(old.dir, f), past, past);
  // A store in use.
  const dirNew = newWork("new");
  write("a.txt", "a", dirNew);
  const live = new Checkpointer({ cwd: dirNew, home: sweepHome });
  await live.snapshot({});
  await new Promise((r) => setTimeout(r, 300));

  const r = await sweepCheckpoints({ home: sweepHome, force: true });
  assert.ok(!fs.existsSync(path.join(cps, "--C-mycreations-Godot--")), "debris store deleted");
  assert.ok(!fs.existsSync(old.dir), "store unused for 30 days deleted");
  assert.ok(fs.existsSync(live.gitDir), "the live store stays");
  assert.ok(r.freedBytes >= 10000);
  const again = await sweepCheckpoints({ home: sweepHome });
  assert.ok(again.skipped, "at most one sweep every few hours");

  const capped = await sweepCheckpoints({ home: sweepHome, force: true, limits: { maxTotalMB: 0.0001 } });
  assert.ok(capped.removed.length >= 1 && !fs.existsSync(live.dir), "over the total cap, least recently used stores go");
});

await ok("the sweep keeps a saved 'off' decision while clearing its debris", async () => {
  const sweepHome = fs.mkdtempSync(path.join(os.tmpdir(), "omni-cp-off-"));
  const store = path.join(sweepHome, "checkpoints", "C-models-abc123");
  fs.mkdirSync(path.join(store, "shadow.git", "objects"), { recursive: true });
  fs.writeFileSync(path.join(store, "shadow.git", "HEAD"), "ref: refs/heads/master\n");
  fs.writeFileSync(path.join(store, "disabled.json"), JSON.stringify({ reason: "too big", time: Date.now() }));
  await sweepCheckpoints({ home: sweepHome, force: true });
  assert.ok(!fs.existsSync(path.join(store, "shadow.git")));
  assert.ok(fs.existsSync(path.join(store, "disabled.json")));
});

await ok("stale temp files from killed writes are swept; a live writer's are kept", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-cp-tmp-"));
  const dead = path.join(dir, "last-provider.json.tmp-999999-1796745278644-lpuiuz");
  const mine = path.join(dir, `settings.json.tmp-${process.pid}-${Date.now()}-abcdef`);
  const legacy = path.join(dir, "settings.tmp");
  const keep = path.join(dir, "settings.json");
  for (const f of [dead, mine, legacy, keep]) fs.writeFileSync(f, "{}");
  const old = (Date.now() - 2 * 3600 * 1000) / 1000;
  fs.utimesSync(legacy, old, old);
  assert.equal(sweepTempFiles(dir), 2);
  assert.ok(!fs.existsSync(dead) && !fs.existsSync(legacy));
  assert.ok(fs.existsSync(mine) && fs.existsSync(keep));
});

await ok("/rewind off, on, status and clear", async () => {
  const dir = newWork("cmd");
  write("a.txt", "a", dir);
  const c = new Checkpointer({ cwd: dir, home });
  await c.snapshot({});
  const ctx = { checkpointer: c, canRaw: false, settings: {} };
  const out = [];
  const log = console.log;
  console.log = (...a) => out.push(a.join(" "));
  try {
    await findCommand("rewind").handler(ctx, "off");
    assert.match(c.disabled, /\/rewind off/);
    assert.match(new Checkpointer({ cwd: dir, home }).disabled, /\/rewind off/, "off sticks across sessions");
    await findCommand("rewind").handler(ctx, "on");
    assert.equal(c.disabled, null);
    await findCommand("rewind").handler(ctx, "status");
    assert.ok(out.some((l) => /this folder: 1 checkpoint/.test(l)), out.join("\n"));
    await findCommand("rewind").handler(ctx, "clear");
    assert.ok(fs.existsSync(c.gitDir), "clear without yes only explains");
    await findCommand("rewind").handler(ctx, "clear yes");
    assert.ok(!fs.existsSync(c.dir));
  } finally {
    console.log = log;
  }
});

await ok("model files stay out even when the project's .gitignore takes them back in", async () => {
  const dir = newWork("negated");
  write(".gitignore", "*.gguf\n!/models/vocab-*.gguf\n", dir);
  write("models/vocab-a.gguf", "weights", dir);
  write("models/Vocab-B.GGUF", "weights", dir);
  write("a.txt", "a", dir);
  const c = new Checkpointer({ cwd: dir, home });
  const e = await c.snapshot({});
  assert.deepEqual(lsTree(c, e.tree), [".gitignore", "a.txt"]);
  // One an older Omni already took is dropped from the next checkpoint, and left on disk.
  spawnSync("git", [`--git-dir=${c.gitDir}`, `--work-tree=${dir}`, "add", "-f", "models/vocab-a.gguf"], { cwd: dir });
  write("a.txt", "b", dir);
  assert.deepEqual(lsTree(c, (await c.snapshot({})).tree), [".gitignore", "a.txt"]);
  assert.ok(exists("models/vocab-a.gguf", dir));
});

await ok("a first snapshot is one pack, not a file per file, and restores byte for byte", async () => {
  const dir = newWork("pack");
  for (let i = 0; i < 300; i++) write(`d${i % 10}/f${i}.txt`, `file ${i}\r\nline\n`, dir);
  write("empty.txt", "", dir);
  const c = new Checkpointer({ cwd: dir, home });
  const e = await c.snapshot({});
  const counts = spawnSync("git", [`--git-dir=${c.gitDir}`, "count-objects", "-v"], { encoding: "utf8" }).stdout;
  assert.ok(Number(/in-pack: (\d+)/.exec(counts)[1]) >= 300 && Number(/^count: (\d+)/m.exec(counts)[1]) < 50, counts);
  assert.equal(lsTree(c, e.tree).length, 301);
  write("d1/f1.txt", "changed", dir);
  fs.rmSync(path.join(dir, "d2/f2.txt"));
  await c.restore(e);
  assert.equal(read("d1/f1.txt", dir), "file 1\r\nline\n");
  assert.equal(read("d2/f2.txt", dir), "file 2\r\nline\n");
});

await ok("dropping a checkpoint frees what its pack held", async () => {
  const dir = newWork("packfree");
  write("old.txt", "only in the first checkpoint", dir);
  const c = new Checkpointer({ cwd: dir, home });
  await c.snapshot({});
  const blob = spawnSync("git", ["hash-object", "old.txt"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  const has = () => spawnSync("git", [`--git-dir=${c.gitDir}`, "cat-file", "-e", blob]).status === 0;
  assert.ok(has());
  fs.rmSync(path.join(dir, "old.txt"));
  write("new.txt", "second", dir);
  const second = await c.snapshot({});
  await maintainStore(c.dir, { ...cpm.DEFAULT_LIMITS, maxPerProject: 1 });
  assert.ok(!has(), "the dropped checkpoint's file is still in the store");
  assert.deepEqual(lsTree(c, second.tree), ["new.txt"]);
});

await ok("a folder that was only slow is tried again after a day, one that is too big after a week", () => {
  const dir = newWork("slow");
  const c = new Checkpointer({ cwd: dir, home });
  const off = (reason, hours) => {
    fs.mkdirSync(c.dir, { recursive: true });
    fs.writeFileSync(c.disabledFile, JSON.stringify({ reason, time: Date.now() - hours * 3600e3, manual: false }));
    return c.disabled;
  };
  assert.match(off("snapshotting took over 20s (folder too big or too slow)", 23), /took over/);
  assert.equal(off("snapshotting took over 20s (folder too big or too slow)", 25), null);
  assert.match(off("folder is 2.0 GB (limit 1.0 GB)", 25), /2\.0 GB/);
  assert.equal(off("folder is 2.0 GB (limit 1.0 GB)", 24 * 7 + 1), null);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
