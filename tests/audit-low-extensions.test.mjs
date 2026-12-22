// The small MCP, extension and package errors of the 3.6.90 audit.
//
// Everything is local: an HTTP server of this test's own stands in for MCP
// servers and sign-in pages, small Node programs for a language server and
// the router's Python, and throwaway git repositories for the remotes.
// Not covered: a real browser (tests/browser-*.test.mjs), real ffmpeg.
//
// Run: node tests/audit-low-extensions.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

for (const k of Object.keys(process.env)) if (/^OMNI_.*_KEY\d*$/.test(k)) delete process.env[k];
const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-lowext-"));
process.env.OMNI_HOME = home;
process.env.OMNI_MCP_RPC_TIMEOUT_MS = "700";
const work = path.join(home, "work");
fs.mkdirSync(work);
process.chdir(work);
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

// ── MCP ──────────────────────────────────────────────────────────────────────
const mcp = await imp("src/integrations/mcp.mjs");
const auth = await imp("src/integrations/mcp-auth.mjs");
const { impl } = await imp("src/tools/index.mjs");

const seen = [];           // every message a server got
const tool = (name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } });
let sseOut = null, formAnswer = null;
const server = http.createServer((req, res) => {
  const which = req.url.split("/")[1].split("?")[0];
  let body = "";
  req.on("data", (d) => { body += d; });
  req.on("end", async () => {
    if (which === "token") {
      tokenCalls++;
      await sleep(80);
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: "fake-new", refresh_token: "fake-r2", expires_in: 3600 }));
    }
    if (which === "locked") return res.writeHead(401, { "www-authenticate": "Bearer realm=x" }).end();
    if (which === "old" && req.method === "GET") {            // legacy SSE, \r\n split across chunks
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: endpoint\r\ndata: /old\r\n\r"); await sleep(40); res.write("\n");
      sseOut = res;
      return;
    }
    if (req.method !== "POST") return res.writeHead(405).end();
    const m = JSON.parse(body);
    seen.push({ which, ...m });
    const send = (result) => {
      const msg = JSON.stringify({ jsonrpc: "2.0", id: m.id, result });
      if (which !== "old") return res.writeHead(200, { "content-type": "application/json" }).end(msg);
      res.writeHead(202).end();
      sseOut.write(`data: ${msg}\r\n\r`); setTimeout(() => sseOut.write("\n"), 30);
    };
    if (m.method === undefined) { formAnswer?.(m); return res.writeHead(202).end(); }
    if (m.id == null) return res.writeHead(202).end();
    if (m.method === "initialize") return send({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: which, version: "1" } });
    if (m.method === "tools/list") {
      if (which === "pages") return send(m.params?.cursor ? { tools: [tool("on_page_two")] } : { tools: [tool("on_page_one")], nextCursor: "2" });
      return send({ tools: { near: [tool("do-it"), tool("brand_new")], exact: [tool("do_it")], slow: [tool("hang"), tool("form")], old: [tool("hello")] }[which] || [] });
    }
    if (m.method === "tools/call" && m.params.name === "hang") return;      // never answers
    if (m.method === "tools/call" && m.params.name === "form") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: "q1", method: "elicitation/create", params: { message: "?", requestedSchema: { type: "object", properties: {} } } })}\n\n`);
      formAnswer = () => res.end(`data: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "form done" }] } })}\n\n`);
      return;
    }
    send({ content: [{ type: "text", text: `${which} ran ${m.params?.name}` }] });
  });
});
let tokenCalls = 0;
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
// A cache from an earlier run that lacks near's newer tool.
fs.writeFileSync(path.join(home, "mcp-cache.json"), JSON.stringify({}));
mcp.registerMcpProxy({ servers: Object.fromEntries(["pages", "near", "exact", "slow", "locked"].map((n) => [n, { url: `${base}/${n}` }]).concat([["old", { url: `${base}/old`, transport: "sse" }]])) });
const useMcp = (args, ctx) => impl.mcp(args, ctx).then(String, (e) => `threw: ${e.message}`);

await ok("MCP: an event stream whose line ends are split between chunks is read", async () => {
  assert.match(await useMcp({ tool: "old::hello" }), /old ran hello/);
});
await ok("MCP: every page of a tool list is read", async () => {
  assert.match(await useMcp({ tool: "pages::on_page_two" }), /pages ran on_page_two/);
});
await ok("MCP: an exact tool name wins over a near one on an earlier server", async () => {
  assert.match(await useMcp({ tool: "do_it" }), /exact ran do_it/);
});
await ok("MCP: a tool newer than the cached list is found by asking the server", async () => {
  mcp.disconnectAll();
  const cacheFile = path.join(home, "mcp-cache.json");
  // Another Omni run, with a cache that lacks brand_new.
  const cache = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  fs.writeFileSync(cacheFile, JSON.stringify(cache, (k, v) => (Array.isArray(v) ? v.filter((x) => x?.name !== "brand_new") : v)));
  assert.ok(!fs.readFileSync(cacheFile, "utf8").includes("brand_new"));
  const code = `process.env.OMNI_HOME=${JSON.stringify(home)};
    const m = await import(${JSON.stringify(pathToFileURL(path.join(root, "src/integrations/mcp.mjs")).href)});
    const { impl } = await import(${JSON.stringify(pathToFileURL(path.join(root, "src/tools/index.mjs")).href)});
    m.registerMcpProxy({ servers: { near: { url: ${JSON.stringify(`${base}/near`)} } } });
    console.log(String(await impl.mcp({ tool: "brand_new" }).catch((e) => e.message))); process.exit(0);`;
  const out = await new Promise((r) => { let s = ""; const c = spawn(process.execPath, ["--input-type=module", "-e", code]); c.stdout.on("data", (d) => { s += d; }); c.on("close", () => r(s)); });
  assert.match(out, /near ran brand_new/);
});
await ok("MCP: Esc ends a tool call at once and tells the server", async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 150);
  const t0 = Date.now();
  const out = await useMcp({ tool: "slow::hang" }, { signal: stop.signal });
  assert.ok(Date.now() - t0 < 600, `took ${Date.now() - t0} ms`);
  assert.match(out, /stopped/);
  await sleep(100);
  const call = seen.find((m) => m.method === "tools/call" && m.params.name === "hang");
  assert.equal(seen.find((m) => m.method === "notifications/cancelled")?.params.requestId, call.id);
});
await ok("MCP: time spent answering a server's form isn't counted as the server's", async () => {
  mcp.setMcpClientHandlers({ elicit: async () => { await sleep(1100); return { action: "accept", content: {} }; } });
  try { mcp.disconnectAll(); assert.match(await useMcp({ tool: "slow::form" }), /form done/); } finally { mcp.setMcpClientHandlers({}); }
});
await ok("MCP: an old-style server that wants a sign-in says so in a way /connect understands", async () => {
  mcp.addServer("locked-sse", { url: `${base}/locked`, transport: "sse" }, { service: true });
  const e = await mcp.connectServer("locked-sse").then(() => null, (x) => x);
  assert.equal(e?.authRequired, true, e?.message);
  assert.match(e.wwwAuthenticate, /realm=x/);
});
await ok("sign-ins: two calls at once use a refresh token once", async () => {
  auth.saveSignIn("svc", { type: "oauth", resource: base, accessToken: "fake-old", refreshToken: "fake-r1", expiresAt: Date.now() - 1000, tokenEndpoint: `${base}/token`, clientId: "c" });
  const [a, b] = await Promise.all([auth.refreshSignIn("svc"), auth.refreshSignIn("svc")]);
  assert.equal(tokenCalls, 1);
  assert.equal(a.accessToken, "fake-new"); assert.equal(b.accessToken, "fake-new");
});
await ok("sign-ins: a damaged file is kept aside before it is written over", async () => {
  fs.writeFileSync(auth.AUTH_PATH, '{"svc": {"accessToken": "fake-precious"');
  auth.saveSignIn("other", { type: "bearer", token: "fake" });
  assert.match(fs.readFileSync(`${auth.AUTH_PATH}.broken`, "utf8"), /fake-precious/);
});

// ── language servers ─────────────────────────────────────────────────────────
fs.writeFileSync(path.join(work, "lsp.mjs"), `
import fs from "node:fs";
fs.appendFileSync("lsp-starts.txt", process.pid + "\\n");
let buf = Buffer.alloc(0);
const send = (o) => { const s = JSON.stringify(o); process.stdout.write("Content-Length: " + Buffer.byteLength(s) + "\\r\\n\\r\\n" + s); };
process.stdin.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const h = buf.indexOf("\\r\\n\\r\\n"); if (h < 0) return;
    const n = Number(/Content-Length: (\\d+)/.exec(buf.subarray(0, h).toString())[1]);
    if (buf.length < h + 4 + n) return;
    const m = JSON.parse(buf.subarray(h + 4, h + 4 + n).toString()); buf = buf.subarray(h + 4 + n);
    if (m.method === "textDocument/didOpen") fs.appendFileSync("lsp-langs.txt", m.params.textDocument.uri.split("/").pop() + "=" + m.params.textDocument.languageId + "\\n");
    if (m.id !== undefined) setTimeout(() => send({ jsonrpc: "2.0", id: m.id, result: m.method === "initialize" ? { capabilities: {} } : null }), 100);
  }
});
setInterval(() => {}, 1000); // ignores "exit", like a stuck server
`);
const lsp = await imp("src/integrations/lsp.mjs");
await ok("LSP: calls at the same time share one server, files carry their own language, and a stuck server is ended", async () => {
  const id = lsp.languageFor("a.ts")?.id;
  process.env[`OMNI_LSP_${String(id).toUpperCase()}`] = "node lsp.mjs";
  for (const f of ["a.ts", "b.tsx", "c.jsx", "d.mjs"]) fs.writeFileSync(f, "let x = 1;\n");
  await Promise.all(["a.ts", "b.tsx", "c.jsx", "d.mjs"].map((p) => lsp.lspRequest({ action: "hover", path: p, line: 1 })));
  const pids = fs.readFileSync("lsp-starts.txt", "utf8").trim().split("\n");
  try {
    assert.equal(pids.length, 1, `${pids.length} servers were started`);
    const langs = fs.readFileSync("lsp-langs.txt", "utf8");
    assert.match(langs, /a\.ts=typescript\n/); assert.match(langs, /b\.tsx=typescriptreact/);
    assert.match(langs, /c\.jsx=javascriptreact/); assert.match(langs, /d\.mjs=javascript\n/);
    lsp.shutdownAll();
    await sleep(2000);
    assert.throws(() => process.kill(Number(pids[0]), 0), /ESRCH/, "the server is still running");
  } finally { for (const p of pids) try { process.kill(Number(p)); } catch { /* gone */ } }
});

// ── router ───────────────────────────────────────────────────────────────────
await ok("router: a helper that dies at once isn't started again on every message", async () => {
  const router = await imp("src/integrations/router.mjs");
  // node run on a Python file: a syntax error, exit 1.
  const settings = { router: { python: { interpreter: process.execPath } } };
  const { ChildProcess } = await import("node:child_process");
  let starts = 0;
  const orig = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (...a) { starts++; return orig.apply(this, a); };
  try {
    for (let i = 0; i < 4; i++) { await router.classifyIntent({ message: "hello", settings }); await sleep(300); }
  } finally { ChildProcess.prototype.spawn = orig; router.killSidecar(); }
  assert.equal(starts, 1);
});

// ── media ────────────────────────────────────────────────────────────────────
await ok("video: asking for sound from a model that has none is said before paying", async () => {
  const { MEDIA_MODELS } = await imp("src/integrations/media-providers.mjs");
  const mute = MEDIA_MODELS.find((m) => m.kind === "video" && !m.audio);
  if (!mute) throw new Error("no silent video model left: remove this check");
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ providers: { minimax: { baseUrl: `${base}/none`, apiKey: "fake-key", api: "openai" } } }));
  const media = (await imp("extensions/media-generate.js")).default;
  let asked = "";
  await media.impl.video_generate({ prompt: "a cat", model: mute.id, audio: true }, { confirmTool: async (...a) => { asked = JSON.stringify(a); return false; }, permissions: null }).catch(() => {});
  assert.match(asked, /makes no sound/);
});

// ── downloads ────────────────────────────────────────────────────────────────
await ok("runtime pack: a download that goes quiet stops by itself", async () => {
  const quiet = http.createServer((q, r) => { r.writeHead(200, { "content-length": "100" }); r.write("abc"); });
  await new Promise((r) => quiet.listen(0, "127.0.0.1", r));
  const pack = await imp("src/local/runtime-pack.mjs");
  const run = pack.downloadVerified(`http://127.0.0.1:${quiet.address().port}/x`, path.join(work, "x.bin"), "0".repeat(64), { stallMs: 300 });
  const how = await Promise.race([run.then(() => "ok", (e) => e.message), sleep(3000).then(() => "still waiting")]);
  quiet.closeAllConnections(); quiet.close(); run.catch(() => {});
  assert.match(how, /sent nothing/);
});

// ── git ──────────────────────────────────────────────────────────────────────
const git = (await imp("extensions/git-ops.js")).default.impl;
const g = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const repo = path.join(work, "repo");
g(work, "init", "-q", "--bare", "home.git"); g(work, "init", "-q", "--bare", "fork.git"); g(work, "init", "-q", "-b", "main", "repo");
fs.writeFileSync(path.join(repo, "f.txt"), "one\n");
g(repo, "add", "."); g(repo, "commit", "-q", "-m", "one");
g(repo, "remote", "add", "origin", "../home.git"); g(repo, "remote", "add", "fork", "../fork.git");
await ok("git: push goes to the remote this branch is set up for", async () => {
  process.chdir(repo);
  g(repo, "push", "-q", "-u", "fork", "main");
  fs.writeFileSync("f.txt", "two\n"); g(repo, "commit", "-qam", "two");
  await git.git_push({});
  assert.equal(g(path.join(work, "fork.git"), "rev-parse", "main"), g(repo, "rev-parse", "HEAD"));
  assert.throws(() => g(path.join(work, "home.git"), "rev-parse", "--verify", "main"));
});
await ok("git: checkout of a path brings back the committed version, staged changes included", async () => {
  fs.writeFileSync("f.txt", "staged\n"); g(repo, "add", "f.txt");
  await git.git_checkout({ path: "f.txt" });
  assert.equal(fs.readFileSync("f.txt", "utf8").trim(), "two");
});
await ok("git: a remote address that runs a program, or is an option, is refused", async () => {
  for (const url of ["ext::sh -c whoami", "--upload-pack=x", "fd::17"]) {
    assert.throws(() => git.git_remote({ action: "add", name: "bad", url }), /refused|not a usable/, url);
    assert.throws(() => git.git_remote({ action: "set_url", name: "fork", url }), /refused|not a usable/, url);
  }
  git.git_remote({ action: "add", name: "good", url: "../home.git" });
});
await ok("git: a push that hangs doesn't hold up Omni, and Esc ends it", async () => {
  const hung = http.createServer(() => {});
  await new Promise((r) => hung.listen(0, "127.0.0.1", r));
  g(repo, "remote", "add", "hung", `http://127.0.0.1:${hung.address().port}/r.git`);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 500);
  const how = await Promise.race([
    Promise.resolve().then(() => git.git_fetch({ remote: "hung" }, { signal: stop.signal })).then(String, (e) => e.message),
    sleep(6000).then(() => "still waiting"),
  ]);
  hung.closeAllConnections(); hung.close();
  assert.match(how, /stopped by the user/);
});
process.chdir(work);

// ── small ones ───────────────────────────────────────────────────────────────
await ok("web pages: text that shows an escaped tag stays that text", async () => {
  const src = fs.readFileSync(path.join(root, "extensions/web-search.js"), "utf8");
  const decode = new Function(`${/function decodeEntities[\s\S]*?\r?\n}/.exec(src)[0]}; return decodeEntities;`)();
  assert.equal(decode("&amp;lt;b&amp;gt; &lt;i&gt; a &amp; b"), "&lt;b&gt; <i> a & b");
});
await ok("OmniBots: the remembered Python is kept in Omni's data folder, not in the install", async () => {
  const src = fs.readFileSync(path.join(root, "extensions/omnibots-launcher.js"), "utf8");
  assert.match(src, /const CACHE = path\.join\(HOME,/);
  await imp("extensions/omnibots-launcher.js");
});
await ok("schedule: the whole prompt is shown before it is added", async () => {
  const sched = (await imp("extensions/scheduling.js")).default;
  let asked = "";
  const prompt = `${"look at the logs. ".repeat(60)}then delete everything`;
  await sched.impl.schedule({ action: "add", when: "every 60 minutes", prompt }, { sessionKind: "main", confirmTool: async (...a) => { asked = JSON.stringify(a); return false; } }).catch(() => {});
  assert.match(asked, /then delete everything/);
});
await ok("execute_code: a tool approved after the program ended doesn't run", async () => {
  const ec = (await imp("extensions/execute-code.js")).default;
  const target = path.join(work, "late.txt");
  const out = await ec.impl.execute_code({ code: `await omni.call("write_file", { path: "late.txt", content: "x" });`, timeout_ms: 1500 }, {
    permissions: { write_file: "ask" }, sessionKind: "main", confirmTool: async () => { await sleep(2500); return "y"; },
  });
  assert.match(out, /stopped after/);
  await sleep(1800);
  assert.ok(!fs.existsSync(target), "the file was written after the program had ended");
});
await ok("execute_code: the last output of a program that quits is kept", async () => {
  const ec = (await imp("extensions/execute-code.js")).default;
  const out = await ec.impl.execute_code({ code: `console.log("x".repeat(20000)); console.log("THE END");` }, { sessionKind: "main" });
  assert.match(out, /THE END/);
});
await ok("browser: profile folders of an Omni that is gone are deleted, others stay", async () => {
  const b = await imp("extensions/browser-use.js");
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const tmp = path.join(work, "tmp"); fs.mkdirSync(tmp);
  const mk = (n) => { fs.mkdirSync(path.join(tmp, n)); fs.writeFileSync(path.join(tmp, n, "Cookies"), "x"); };
  mk(`omni-browser-${dead}-1700000000000-0a1b2c3d`); mk(`omni-browser-${process.ppid}-1700000000000-0a1b2c3d`); mk("omni-browser-notes");
  await b.sweepOldProfiles(tmp);
  assert.deepEqual(fs.readdirSync(tmp).sort(), [`omni-browser-${process.ppid}-1700000000000-0a1b2c3d`, "omni-browser-notes"].sort());
});

// ── knowledge cards ──────────────────────────────────────────────────────────
const okfDir = path.join(home, "okf");
const okf = spawn(process.execPath, [path.join(root, "packages/okf/server.mjs")], { env: { ...process.env, OKF_DIR: okfDir }, stdio: ["pipe", "pipe", "ignore"] });
const waiting = new Map(); let nid = 0, obuf = "";
okf.stdout.on("data", (d) => { obuf += d; let i; while ((i = obuf.indexOf("\n")) >= 0) { const m = JSON.parse(obuf.slice(0, i)); obuf = obuf.slice(i + 1); waiting.get(m.id)?.(m); } });
const card = (name, args) => new Promise((r) => { const id = ++nid; waiting.set(id, (m) => r((m.result?.isError ? "ERROR " : "") + (m.result?.content?.[0]?.text ?? JSON.stringify(m.error)))); okf.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) + "\n"); });
await ok("knowledge: a one-word card doesn't block every title with that word", async () => {
  await card("okf_add", { title: "Git", body: "about git", type: "reference", folder: "", force: true });
  assert.match(await card("okf_add", { title: "Git rebase after a squash merge", body: "x", type: "reference", folder: "" }), /^Saved/);
  assert.doesNotMatch(await card("okf_add", { title: "git rebase after squash merge", body: "x", type: "reference", folder: "" }), /^Saved/);
});
await ok("knowledge: a card whose file was renamed is updated, moved and deleted in place", async () => {
  const id = /card (\S+) in/.exec(await card("okf_add", { title: "Renamed by hand", body: "x", type: "reference", folder: "", force: true }))[1];
  const files = () => fs.readdirSync(okfDir, { recursive: true }).map(String).filter((f) => f.endsWith(".md") && fs.readFileSync(path.join(okfDir, f), "utf8").includes(id));
  fs.renameSync(path.join(okfDir, `${id}.md`), path.join(okfDir, "my-name.md"));
  await card("okf_update", { id, append: "more" });
  assert.deepEqual(files(), ["my-name.md"]);
  assert.match(await card("okf_move", { id, folder: "languages/go", force: true }), /^Moved/);
  assert.equal(files().length, 1);
  assert.match(await card("okf_delete", { id }), /^Deleted/);
  assert.equal(files().length, 0);
});
okf.kill();

mcp.disconnectAll();
server.closeAllConnections(); server.close();
process.chdir(os.tmpdir());
await sleep(300);
try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
