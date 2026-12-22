// The small command and server errors of the 3.6.90 audit: prompts taken for
// package commands, unknown flags, skills that skipped the prompt hook,
// /search, /image, /doctor, /logout, /goal, /loop, /llama setup and the
// products page's error banner.
//
// The CLI ones run the real bin/omni.mjs against a mock model. The llama one
// (Windows) runs a tiny llama-server stand-in built with the .NET compiler.
//
// Run: node tests/audit-low-commands.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

for (const k of Object.keys(process.env)) if (/^OMNI_.*_KEY\d*$/.test(k)) delete process.env[k];
const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-lowcmd-"));
process.env.OMNI_HOME = home;
const work = path.join(home, "work");
fs.mkdirSync(work);
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const { startMockProvider } = await imp("tests/_mock-provider.mjs");
const { COMMANDS, dispatchCommand } = await imp("src/cli/commands.mjs");
const { goalCommand } = await imp("src/cli/goal.mjs");
const { fmtInterval } = await imp("src/cli/loop-cmd.mjs");
const { isPackageCommand } = await imp("src/cli/headless.mjs");
const { productsPage } = await imp("src/cli/products-page.mjs");
const { resolveModel } = await imp("src/core/config.mjs");

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
async function said(fn) {
  const lines = [];
  const orig = { log: console.log, err: console.error };
  console.log = console.error = (...a) => lines.push(a.map(String).join(" "));
  try { await fn(); } finally { console.log = orig.log; console.error = orig.err; }
  return strip(lines.join("\n"));
}

const mock = await startMockProvider();
const hookLog = path.join(home, "hook.log");
const hookFile = path.join(home, "hook.mjs");
fs.writeFileSync(hookFile, `import fs from "node:fs";
let s = ""; for await (const d of process.stdin) s += d;
const p = JSON.parse(s).prompt; fs.appendFileSync(${JSON.stringify(hookLog)}, p + "\\n");
if (p.includes("secretword")) { console.error("no secrets"); process.exit(2); }
console.log("HOOK-NOTE");
`);
const settings = {
  defaultModel: "mock/main",
  providers: { mock: { baseUrl: mock.baseUrl, apiKey: "k-test" }, "minimax.io": { baseUrl: mock.baseUrl, apiKey: "sk-fake-1234567890" }, empty: { baseUrl: mock.baseUrl, apiKey: "k" } },
  models: {
    "mock/main": { provider: "mock", id: "main-model", maxTokens: 256, contextWindow: 32768 },
    "minimax.io/m": { provider: "minimax.io", id: "the-minimax-model", maxTokens: 256, contextWindow: 32768 },
  },
  router: { enabled: false },
  checkpoints: false,
  hooks: [{ event: "UserPromptSubmit", command: `"${process.execPath}" "${hookFile}"` }],
};
fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify(settings));

function omni(args, { stdin = "" } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, "bin", "omni.mjs"), ...args], {
      cwd: work, env: { ...process.env, OMNI_HOME: home, OMNI_REGISTRY: "http://127.0.0.1:9/" },
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.stdin.end(stdin);
    const timer = setTimeout(() => child.kill(), 60000);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out: strip(out) }); });
  });
}
const asked = () => mock.requests.map((r) => JSON.stringify(r.messages)).join("\n");

// ── the real CLI ────────────────────────────────────────────────────────────

await ok("a prompt that starts with list, search or install is a prompt", async () => {
  mock.requests.length = 0;
  const [a, b] = await Promise.all([omni(["list", "the", "files", "here"]), omni(["install", "numpy", "for", "me"])]);
  assert.equal(a.code, 0, a.out);
  assert.equal(b.code, 0, b.out);
  assert.match(asked(), /list the files here/);
  assert.match(asked(), /install numpy for me/);
  assert.equal(isPackageCommand(["list"]), true);
  assert.equal(isPackageCommand(["install", "blender"]), true);
  assert.equal(isPackageCommand(["install"]), true, "alone it still prints its usage");
  assert.equal(isPackageCommand(["search", "voxel tools"]), true, "one quoted query");
  assert.equal(isPackageCommand(["search", "the", "code", "for", "x"]), false);
  assert.equal(isPackageCommand(["hello"]), false);
});

await ok("an unknown flag is named, not dropped in silence", async () => {
  const r = await omni(["-p", "say", "hi", "--frobnicate", "--output", "text"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ignored --frobnicate/);
  assert.ok(!/ignored.*--output/.test(r.out));
});

await ok("omni /skill …: the prompt hook sees it, can stop it, and its note reaches the model", async () => {
  mock.requests.length = 0;
  fs.rmSync(hookLog, { force: true });
  const [denied, fine] = await Promise.all([omni(["-p", "/brainstorming secretword"]), omni(["-p", "/brainstorming a garden"])]);
  assert.equal(denied.code, 1);
  assert.match(denied.out, /prompt blocked by hook .*no secrets/);
  assert.equal(fine.code, 0, fine.out);
  assert.match(fs.readFileSync(hookLog, "utf8"), /\/brainstorming a garden/);
  assert.ok(!/secretword/.test(asked()));
  assert.match(asked(), /a garden[\s\S]*HOOK-NOTE/);
});

await ok("/skill at the prompt goes through the same hook", async () => {
  mock.requests.length = 0;
  const r = await omni([], { stdin: "/brainstorming secretword\n/exit\n" });
  assert.match(r.out, /prompt blocked by hook .*no secrets/, r.out.slice(-1500));
  assert.ok(!/secretword/.test(asked()));
});

// ── commands ────────────────────────────────────────────────────────────────

const newCtx = () => {
  const s = structuredClone(settings);
  return { settings: s, model: resolveModel(s, "mock/main"), messages: [{ role: "system", content: "You are Omni." }], session: { file: path.join(home, "s1.jsonl"), totalTokens: 0 }, canRaw: false };
};

await ok("/search without words prints its usage and nothing else", async () => {
  const out = await said(() => COMMANDS.find((x) => x.name === "search").handler(newCtx(), ""));
  assert.match(out, /usage: \/search/);
  assert.ok(!/undefined/.test(out), out);
});

await ok("/image keeps the picture's own type, and numbers go on whatever the type", async () => {
  fs.writeFileSync(path.join(home, "photo.JPG"), "x");
  fs.writeFileSync(path.join(home, "shot.webp"), "x");
  const image = COMMANDS.find((x) => x.name === "image");
  const ctx = newCtx();
  let a, b;
  await said(async () => { a = await image.handler(ctx, path.join(home, "photo.JPG")); b = await image.handler(ctx, `"${path.join(home, "shot.webp")}"`); });
  assert.match(a.prompt, /image-1\.jpg/);
  assert.match(b.prompt, /image-2\.webp/);
});

await ok("/doctor <provider> tests a model of that provider", async () => {
  const ctx = newCtx();
  mock.requests.length = 0;
  await said(() => dispatchCommand(ctx, "doctor", "minimax.io", ["/doctor", "minimax.io"]));
  assert.deepEqual([...new Set(mock.requests.map((r) => r.model))], ["the-minimax-model"]);
  mock.requests.length = 0;
  await said(() => dispatchCommand(ctx, "doctor", "mock", ["/doctor", "mock"]));
  assert.equal(mock.requests[0].model, "main-model", "the model in use when it is that provider's");
  assert.match(await said(() => dispatchCommand(ctx, "doctor", "empty", ["/doctor", "empty"])), /empty has no models yet/);
});

await ok("/logout takes the short names /login takes", async () => {
  const ctx = newCtx();
  const out = await said(() => dispatchCommand(ctx, "logout", "minimax", ["/logout", "minimax"]));
  assert.match(out, /cleared API key for minimax\.io/);
  assert.equal(ctx.settings.providers["minimax.io"].apiKey, "");
  assert.match(await said(() => dispatchCommand(ctx, "logout", "nosuch", ["/logout", "nosuch"])), /unknown provider "nosuch"/);
});

await ok("an edited, replaced or cleared goal leaves no old objective in the chat", async () => {
  const ctx = newCtx();
  const goals = () => ctx.messages.filter((m) => m.content.startsWith("# Active goal")).map((m) => m.content.split("\n")[1]);
  await said(() => goalCommand(ctx, "paint the shed red"));
  ctx.messages.push({ role: "user", content: "# Active goal\nObjective: typed by the user" });
  await said(() => goalCommand(ctx, "edit paint the shed blue"));
  assert.deepEqual(goals(), ["Objective: typed by the user", "Objective: paint the shed blue"]);
  await said(() => goalCommand(ctx, "mow the lawn"));
  assert.deepEqual(goals(), ["Objective: typed by the user", "Objective: mow the lawn"]);
  await said(() => goalCommand(ctx, "clear"));
  assert.deepEqual(goals(), ["Objective: typed by the user"]);
});

await ok("a loop's interval shows its seconds under 5 minutes", () => {
  assert.equal(fmtInterval(90_000), "1m30s");
  assert.equal(fmtInterval(60_000), "1 min");
  assert.equal(fmtInterval(120_000), "2 min");
  assert.equal(fmtInterval(600_000), "10 min");
  assert.equal(fmtInterval(5_400_000), "1h30m");
});

// ── the products page, on a stand-in for the browser's document ─────────────

await ok("a failed dashboard action's message survives the refresh that follows it", async () => {
  class El {
    constructor() { this.kids = []; this.on = {}; this.textContent = ""; this.hidden = true; this.className = ""; }
    append(...k) { this.kids.push(...k); }
    replaceChildren(...k) { this.kids = k; }
    setAttribute(k, v) { this[k] = v; }
    addEventListener(n, f) { this.on[n] = f; }
    all() { return [this, ...this.kids.flatMap((k) => (k instanceof El ? k.all() : []))]; }
    text() { return this.textContent + this.kids.map((k) => (k instanceof El ? k.text() : String(k))).join(""); }
  }
  const ids = {};
  const document = { getElementById: (id) => (ids[id] ??= new El()), createElement: () => new El(), createTextNode: (t) => t, activeElement: null };
  const state = { checkedAt: 0, products: [{ id: "omi", label: "Omi", installed: true, canStart: true, running: false }], links: [], brains: [], apps: [], jobs: [] };
  let actionFails = true, down = false, statusCalls = 0, tick;
  const fetch = async (url) => {
    if (down) throw new Error("fetch failed");
    if (url.endsWith("api/action")) return { ok: !actionFails, status: 500, statusText: "x", json: async () => (actionFails ? { error: "port in use" } : {}) };
    statusCalls++;
    return { ok: true, status: 200, json: async () => state };
  };
  const script = productsPage().match(/<script>([\s\S]*)<\/script>/)[1];
  vm.runInNewContext(script, { document, fetch, location: { pathname: "/t/" }, setInterval: (f) => { tick = f; }, console, Date, JSON });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  await settle();
  const start = ids.products.all().find((e) => e.on.click && e.text() === "Start");
  assert.ok(start, "a Start button");
  start.on.click(); await settle();
  assert.ok(statusCalls >= 2, "it refreshed after the action");
  assert.equal(ids.banner.textContent, "start failed: port in use");
  assert.equal(ids.banner.hidden, false);
  down = true; tick(); await settle();
  assert.match(ids.banner.textContent, /Can't reach/);
  down = false; tick(); await settle();
  assert.equal(ids.banner.hidden, true, "back online: that message goes");
  actionFails = false; start.on.click(); await settle();
  assert.equal(ids.banner.hidden, true);
});

// ── a stand-in llama-server ─────────────────────────────────────────────────

const csc = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
if (process.platform === "win32" && fs.existsSync(csc)) {
  await ok("/llama setup with another model running loads the new one; a server that talks a lot isn't blocked", async () => {
    const llama = await imp("src/local/llama.mjs");
    const bin = path.join(home, "server"), models = path.join(home, "models");
    fs.mkdirSync(bin); fs.mkdirSync(models);
    fs.writeFileSync(path.join(models, "alpha.gguf"), "x");
    fs.writeFileSync(path.join(models, "beta.gguf"), "x");
    const src = path.join(home, "fake.cs");
    // Writes 1 MB to stdout before it answers, as a chatty build would.
    fs.writeFileSync(src, `using System; using System.IO; using System.Net; using System.Net.Sockets; using System.Text;
class P { static void Main(string[] a) { int port = 0; for (int i = 0; i + 1 < a.Length; i++) if (a[i] == "--port") port = int.Parse(a[i + 1]);
 for (int i = 0; i < 10000; i++) Console.Out.WriteLine(new string('x', 100)); Console.Out.Flush();
 var l = new TcpListener(IPAddress.Loopback, port); l.Start();
 while (true) { using (var c = l.AcceptTcpClient()) { try { var s = c.GetStream(); var b = new byte[4096]; s.Read(b, 0, b.Length);
 var r = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\nConnection: close\\r\\n\\r\\nok"); s.Write(r, 0, r.Length); } catch (Exception) { } } } } }`);
    const built = spawnSync(csc, ["/nologo", `/out:${path.join(bin, "llama-server-cpu.exe")}`, src], { encoding: "utf8" });
    assert.equal(built.status, 0, built.stdout);
    const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
    const ctx = newCtx();
    ctx.settings.llama = { binDir: bin, modelsDir: models, port, languageGuard: false };
    try {
      const first = await Promise.race([llama.startServer(ctx.settings, "alpha", { backend: "cpu" }), new Promise((_, no) => setTimeout(() => no(new Error("the server is blocked on its own output")), 8000))]);
      assert.equal(first.model, "alpha.gguf");
      const out = await said(() => dispatchCommand(ctx, "llama", "setup beta", ["/llama", "setup", "beta"]));
      assert.equal(llama.status().model, "beta.gguf", out);
      assert.match(out, /stopping alpha\.gguf to load beta\.gguf/);
      assert.equal(ctx.model.id, "beta.gguf");
      const pid = llama.status().pid;
      await said(() => dispatchCommand(ctx, "llama", "setup beta", ["/llama", "setup", "beta"]));
      assert.equal(llama.status().pid, pid, "the right model already running is left alone");
    } finally { llama.stopServer(); await new Promise((r) => setTimeout(r, 800)); }
  });
} else console.log("  SKIP /llama setup (needs Windows and the .NET compiler)");

await mock.close?.();
try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
