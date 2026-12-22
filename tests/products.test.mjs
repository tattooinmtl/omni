// The products dashboard: detection, install/start/link, and its local server.
// Hermetic: a scratch home, fake processes, fake probes and a fake spawn.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "omni-products-"));
const agentHome = path.join(scratch, "agent");
fs.mkdirSync(agentHome, { recursive: true });
process.env.OMNI_HOME = agentHome;

const products = await import("../src/integrations/products.mjs");
const { startProductsServer } = await import("../src/cli/products-server.mjs");
const { productsPage } = await import("../src/cli/products-page.mjs");
const { formatStatus } = await import("../src/cli/products-cmd.mjs");
const { findCommand } = await import("../src/cli/commands.mjs");
const { SERVICES_DIR } = await import("../src/integrations/services.mjs");

let pass = 0;
let fail = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    pass++;
  } catch (err) {
    console.error(`  ✗ ${name}:`, err.stack || err.message);
    fail++;
  }
}

// ---- a fake PC ------------------------------------------------------------------

let pcCount = 0;
function makePc() {
  const home = path.join(scratch, `pc${++pcCount}`);
  fs.mkdirSync(home, { recursive: true });
  fs.rmSync(SERVICES_DIR, { recursive: true, force: true });
  fs.rmSync(path.join(agentHome, "brains.json"), { force: true });
  return home;
}
function put(file, content = "") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
function installAll(home) {
  put(path.join(home, ".omni.brains-bin", "omni-brains.exe"), "x");
  put(path.join(home, ".brain-skills", "app", "bin", "brain-system.exe"), "x");
  put(path.join(home, ".brain-skills", "installed.json"), JSON.stringify({ version: "1.0.3" }));
  put(path.join(home, ".omnione", "app", "bin", "OmniOne.exe"), "x");
  put(path.join(home, ".omnione", "installed.json"), JSON.stringify({ version: "0.15.1" }));
  put(path.join(home, ".omnione", "app", ".gwn-mcp.json"), JSON.stringify({ mcpServers: { blender: { url: "http://127.0.0.1:8765/mcp" } } }, null, 2));
  put(path.join(home, ".omnibots", "omnibots", "__init__.py"), '__version__ = "0.12.0"\n');
  put(path.join(home, ".omni-verse", "server", "server.mjs"), "");
  put(path.join(home, ".omni-verse", "package.json"), JSON.stringify({ version: "0.1.0" }));
  put(path.join(home, ".omnicode", "bin", "omnicode.exe"), "x");
  put(path.join(home, ".brain-skills", "memory", "20-Concepts", "Brains.md"), "# Brains\nomni.brains is the shared memory.\n");
}

// url → { status, body }; anything else is "connection refused".
function fakeFetch(routes) {
  return async (url) => {
    const r = routes[url];
    if (!r) throw new Error("ECONNREFUSED");
    const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {});
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => body };
  };
}

function fakeSpawn() {
  const calls = [];
  const impl = (command, args, opts) => {
    calls.push({ command, args, opts });
    return { unref() {}, on() {} };
  };
  return { calls, impl };
}

function envFor(home, { routes = {}, procs = [], which = () => "C:\\npm\\omni.cmd", spawn = fakeSpawn(), selfIsSession = false } = {}) {
  return products.defaultEnv({
    home,
    omniHome: agentHome,
    selfPid: 1,
    selfIsSession,
    fetchImpl: fakeFetch(routes),
    listProcesses: async () => procs,
    spawnImpl: spawn.impl,
    which: (n) => (n === "omni" ? which() : null),
    appData: "",
    vaultEnv: "",
    nodePath: "C:\\node\\node.exe",
  });
}

const HEALTHY = {
  "http://127.0.0.1:3131/health": { status: 200, body: { status: "ok", version: "0.60.671.0" } },
  "http://localhost:3131/health": { status: 200, body: { status: "ok", version: "0.60.671.0" } },
  "http://127.0.0.1:6789/api/status": { status: 200, body: { ready: true, conversations: 184, notes: 147, skills: 252 } },
};

const decode = (args) => Buffer.from(args[args.indexOf("-EncodedCommand") + 1], "base64").toString("utf16le");
const byId = (s, id) => s.products.find((p) => p.id === id);
const link = (s, from, to) => s.links.find((l) => l.from === from && l.to === to);

// ---- detection -------------------------------------------------------------------

await test("an empty PC: nothing installed or running, every link offered or explained", async () => {
  const home = makePc();
  const s = await products.productsStatus(envFor(home, { which: () => null }));
  for (const p of s.products) {
    assert.equal(p.installed, false, p.id);
    assert.equal(p.running, false, p.id);
  }
  assert.deepEqual(s.products.map((p) => p.id), ["omni", "omnibrains", "globalbrain", "obsidian", "omnione", "omnibots", "omniverse", "omnicode"]);
  assert.equal(link(s, "omni", "omnibrains").canLink, true);
  assert.equal(link(s, "omnione", "omnibrains").canLink, false);
  assert.match(link(s, "omnione", "omnibrains").note, /OAuth/);
  assert.equal(link(s, "omnione", "globalbrain").canLink, false, "OmniOne missing");
});

await test("a full PC: versions, running state from probes and processes", async () => {
  const home = makePc();
  installAll(home);
  const procs = [
    { pid: 50, name: "node.exe", cmd: 'node "C:\\npm\\node_modules\\omni-agent\\bin\\omni.mjs"' },
    { pid: 1, name: "node.exe", cmd: 'node "C:\\npm\\node_modules\\omni-agent\\bin\\omni.mjs" products' }, // this process
    { pid: 51, name: "OmniOne.exe", cmd: "OmniOne.exe" },
    { pid: 52, name: "pythonw.exe", cmd: "pythonw.exe -m omnibots" },
    { pid: 53, name: "omnicode.exe", cmd: "omnicode.exe" },
  ];
  const routes = { ...HEALTHY, "http://127.0.0.1:4777/": { status: 200, body: "<html>" } };
  const s = await products.productsStatus(envFor(home, { routes, procs }));
  for (const p of s.products) assert.equal(p.installed, true, `${p.id} installed`);
  for (const p of s.products) if (!p.onDemand) assert.equal(p.running, true, `${p.id} running`);
  assert.equal(byId(s, "obsidian").onDemand, true);
  assert.match(byId(s, "obsidian").detail, /1 notes · the Global Brain's memory vault/);
  assert.equal(byId(s, "omnibrains").version, "0.60.671.0");
  assert.equal(byId(s, "globalbrain").version, "1.0.3");
  assert.equal(byId(s, "omnione").version, "0.15.1");
  assert.equal(byId(s, "omnibots").version, "0.12.0");
  assert.match(byId(s, "omni").detail, /^1 session open/, "this process isn't counted outside a session");
  assert.match(byId(s, "globalbrain").detail, /184 sessions/);
});

await test("Omi counts itself when the dashboard runs inside a session", async () => {
  const home = makePc();
  const s = await products.productsStatus(envFor(home, { selfIsSession: true }));
  assert.equal(byId(s, "omni").running, true);
  assert.match(byId(s, "omni").detail, /^1 session open/);
});

await test("omni.brains: a private stdio brain is reported as the reason the shared one can't serve", async () => {
  const home = makePc();
  installAll(home);
  const routes = { ...HEALTHY, "http://127.0.0.1:3131/health": { status: 503, body: { status: "unavailable", user_message: "cannot open its brain" } } };
  const procs = [{ pid: 77, name: "omni-brains.exe", cmd: '"C:\\x\\omni-brains.exe" serve' }, { pid: 78, name: "omni-brains.exe", cmd: "omni-brains.exe serve --http --port 3131" }];
  const b = byId(await products.productsStatus(envFor(home, { routes, procs })), "omnibrains");
  assert.equal(b.running, false);
  assert.match(b.problem, /cannot open its brain/);
  assert.match(b.problem, /pid 77\)/, "only the stdio one, not the --http server");
});

// ---- links ------------------------------------------------------------------------

await test("Omi → omni.brains: an old stdio entry is flagged; a signed-in HTTP entry is linked", async () => {
  const home = makePc();
  fs.mkdirSync(SERVICES_DIR, { recursive: true });
  fs.writeFileSync(path.join(SERVICES_DIR, "omnibrains.json"), JSON.stringify({ command: "C:\\x\\omni-brains.exe", args: ["serve"] }));
  let l = link(await products.productsStatus(envFor(home)), "omni", "omnibrains");
  assert.equal(l.linked, false);
  assert.equal(l.problem, true);
  assert.match(l.note, /stdio/);

  fs.writeFileSync(path.join(SERVICES_DIR, "omnibrains.json"), JSON.stringify({ url: "http://localhost:3131/mcp" }));
  l = link(await products.productsStatus(envFor(home)), "omni", "omnibrains");
  assert.equal(l.linked, false);
  assert.match(l.note, /not signed in/);

  const { saveSignIn } = await import("../src/integrations/mcp-auth.mjs");
  saveSignIn("omnibrains", { type: "oauth", resource: "http://localhost:3131/mcp", accessToken: "t", expiresAt: new Date(Date.now() + 3600e3).toISOString() });
  l = link(await products.productsStatus(envFor(home)), "omni", "omnibrains");
  assert.equal(l.linked, true);
});

await test("Omi → Global Brain: link writes the stdio service, any brain-system --mcp service counts, unlink removes it", async () => {
  const home = makePc();
  installAll(home);
  const env = envFor(home);
  assert.match(await products.linkProducts("omni", "globalbrain", env), /linked/);
  const def = JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, "global-brain.json"), "utf8"));
  assert.equal(def.command, path.join(home, ".brain-skills", "app", "bin", "brain-system.exe"));
  assert.deepEqual(def.args, ["--mcp"]);
  assert.equal(link(await products.productsStatus(env), "omni", "globalbrain").linked, true);

  // A service under another name (say, one /connect wrote) is the same link.
  fs.renameSync(path.join(SERVICES_DIR, "global-brain.json"), path.join(SERVICES_DIR, "gbrain2.json"));
  assert.equal(link(await products.productsStatus(env), "omni", "globalbrain").linked, true);
  await products.unlinkProducts("omni", "globalbrain", env);
  assert.equal(fs.existsSync(path.join(SERVICES_DIR, "gbrain2.json")), false);
  assert.equal(link(await products.productsStatus(env), "omni", "globalbrain").linked, false);
});

await test("Omi → Global Brain refuses when the Global Brain isn't installed", async () => {
  const home = makePc();
  await assert.rejects(products.linkProducts("omni", "globalbrain", envFor(home)), /install the Global Brain first/);
  assert.equal(fs.existsSync(path.join(SERVICES_DIR, "global-brain.json")), false);
});

await test("OmniOne → Global Brain: added to .gwn-mcp.json next to the user's own servers, and removed again", async () => {
  const home = makePc();
  installAll(home);
  const env = envFor(home);
  const file = path.join(home, ".omnione", "app", ".gwn-mcp.json");
  await products.linkProducts("omnione", "globalbrain", env);
  let cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(cfg.mcpServers.blender, { url: "http://127.0.0.1:8765/mcp" });
  assert.deepEqual(cfg.mcpServers["global-brain"].args, ["--mcp"]);
  assert.equal(link(await products.productsStatus(env), "omnione", "globalbrain").linked, true);
  await products.unlinkProducts("omnione", "globalbrain", env);
  cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(cfg.mcpServers), ["blender"]);
});

await test("links that can't be made are refused, not faked", async () => {
  const home = makePc();
  installAll(home);
  await assert.rejects(products.linkProducts("omnione", "omnibrains", envFor(home)), /can't be linked/);
  await assert.rejects(products.linkProducts("omnibots", "globalbrain", envFor(home)), /can't be linked/);
  await assert.rejects(products.linkProducts("nope", "omnibrains", envFor(home)), /can't be linked/);
});

// ---- install and start ----------------------------------------------------------------

await test("install opens each product's own installer in a visible PowerShell window", async () => {
  const home = makePc();
  const expect = {
    globalbrain: "https://raw.githubusercontent.com/tattooinmtl/Brain.Skills/main/install.ps1",
    omnione: "https://raw.githubusercontent.com/tattooinmtl/omnione/main/install.ps1",
    omnibots: "https://raw.githubusercontent.com/tattooinmtl/Omnibots/master/install.ps1",
    omniverse: "https://github.com/tattooinmtl/omni-verse.git",
    omnicode: "https://github.com/tattooinmtl/omnicode.git",
  };
  for (const [id, url] of Object.entries(expect)) {
    const spawn = fakeSpawn();
    assert.match(await products.installProduct(id, envFor(home, { spawn })), /new PowerShell window/);
    assert.equal(spawn.calls.length, 1);
    const { command, args, opts } = spawn.calls[0];
    assert.equal(command, "powershell.exe");
    assert.ok(args.includes("-NoExit"), "the window stays open");
    assert.equal(opts.detached, true, "its own console window");
    assert.notEqual(opts.windowsHide, true);
    assert.ok(decode(args).includes(url), `${id} installer: ${url}`);
  }
});

await test("installing omni.brains builds it from source with Bun into ~/.omni.brains-bin", async () => {
  const home = makePc();
  const spawn = fakeSpawn();
  await products.installProduct("omnibrains", envFor(home, { spawn }));
  const script = decode(spawn.calls[0].args);
  assert.match(script, /git clone 'https:\/\/github\.com\/tattooinmtl\/Omni\.Brains\.git'/);
  assert.match(script, /bun install/);
  assert.match(script, /bun run build/);
  assert.ok(script.includes(path.join(home, ".omni.brains-bin")));
  assert.match(script, /'omni-brains\.exe'/);
});

await test("installing Omi uses the installer in this checkout", async () => {
  const home = makePc();
  const spawn = fakeSpawn();
  await products.installProduct("omni", envFor(home, { spawn }));
  assert.match(decode(spawn.calls[0].args), /& '.*install[\\/]install\.ps1'/);
});

await test("start: launches the installed app; a missing one is refused", async () => {
  const home = makePc();
  let spawn = fakeSpawn();
  await assert.rejects(products.startProduct("globalbrain", envFor(home, { spawn })), /isn't installed/);
  assert.equal(spawn.calls.length, 0);

  installAll(home);
  spawn = fakeSpawn();
  assert.match(await products.startProduct("globalbrain", envFor(home, { spawn })), /Global Brain/);
  assert.equal(spawn.calls[0].command, path.join(home, ".brain-skills", "app", "bin", "brain-system.exe"));
  assert.deepEqual(spawn.calls[0].args, [], "the tray app, not --mcp");

  spawn = fakeSpawn();
  await products.startProduct("omnione", envFor(home, { spawn }));
  assert.equal(spawn.calls[0].command, path.join(home, ".omnione", "app", "bin", "OmniOne.exe"));

  spawn = fakeSpawn();
  await products.startProduct("omni", envFor(home, { spawn }));
  assert.equal(spawn.calls[0].command, "cmd.exe");
  assert.deepEqual(spawn.calls[0].args, ["/k", "omni"]);
});

await test("start omni.brains: an answering shared server isn't started twice", async () => {
  const home = makePc();
  installAll(home);
  const spawn = fakeSpawn();
  assert.match(await products.startProduct("omnibrains", envFor(home, { spawn, routes: HEALTHY })), /already running/);
  assert.equal(spawn.calls.length, 0);
});

// ---- choosing the brain ---------------------------------------------------------------

await test("the Obsidian vault brain: its folder comes from the dashboard, the env, Obsidian itself, or the Global Brain vault", async () => {
  const home = makePc();
  installAll(home);
  assert.equal(products.obsidianVault(envFor(home)).path, path.join(home, ".brain-skills", "memory"));
  const docs = path.join(home, "Documents", "Obsidian Vault");
  fs.mkdirSync(docs, { recursive: true });
  assert.equal(products.obsidianVault(envFor(home)).path, docs);
  const appData = path.join(home, "AppData");
  put(path.join(appData, "obsidian", "obsidian.json"), JSON.stringify({ vaults: { a: { path: "C:\\old", ts: 1 }, b: { path: "C:\\mine", ts: 2, open: true } } }));
  assert.equal(products.obsidianVault({ ...envFor(home), appData }).path, "C:\\mine");
  assert.equal(products.obsidianVault({ ...envFor(home), appData, vaultEnv: "D:\\env" }).path, "D:\\env");
  const picked = path.join(home, "notes");
  fs.mkdirSync(picked);
  await products.setObsidianVault(picked, envFor(home));
  assert.equal(products.obsidianVault({ ...envFor(home), appData, vaultEnv: "D:\\env" }).source, "chosen on the dashboard");
  await assert.rejects(products.setObsidianVault(path.join(home, "missing"), envFor(home)), /no folder/);
});

await test("switching Omi's brain: the new one is linked, the others removed (the old stdio omni.brains entry too)", async () => {
  const home = makePc();
  installAll(home);
  const env = envFor(home);
  fs.mkdirSync(SERVICES_DIR, { recursive: true });
  fs.writeFileSync(path.join(SERVICES_DIR, "omnibrains.json"), JSON.stringify({ command: "C:\\x\\omni-brains.exe", args: ["serve"] }));
  await products.linkProducts("omni", "globalbrain", env);

  assert.match(await products.useBrain("omni", "obsidian", env), /Omi now uses Obsidian vault \(removed omni\.brains, Global Brain\)/);
  assert.deepEqual(fs.readdirSync(SERVICES_DIR).sort(), ["obsidian-vault.json"]);
  const def = JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, "obsidian-vault.json"), "utf8"));
  assert.equal(def.command, "C:\\node\\node.exe");
  assert.match(def.args[0], /vault-mcp\.mjs$/);
  assert.deepEqual(def.args.slice(1), ["--vault", path.join(home, ".brain-skills", "memory")]);
  let s = await products.productsStatus(env);
  assert.equal(s.apps.find((a) => a.id === "omni").current, "obsidian");

  // Moving the vault re-links the apps that use it.
  const other = path.join(home, "vault2");
  fs.mkdirSync(other);
  assert.match(await products.setObsidianVault(other, env), /re-linked Omi/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(SERVICES_DIR, "obsidian-vault.json"), "utf8")).args[2], other);

  await products.useBrain("omni", "none", env);
  assert.deepEqual(fs.readdirSync(SERVICES_DIR), []);
  s = await products.productsStatus(env);
  assert.equal(s.apps.find((a) => a.id === "omni").current, "none");
});

await test("switching to omni.brains: when its sign-in fails, Omi keeps the brain it had", async () => {
  const home = makePc();
  installAll(home);
  let env = envFor(home);
  await products.useBrain("omni", "globalbrain", env);
  env = { ...env, connectBrain: async () => { throw new Error("sign-in cancelled"); } };
  await assert.rejects(products.useBrain("omni", "omnibrains", env), /sign-in cancelled/);
  assert.ok(fs.existsSync(path.join(SERVICES_DIR, "global-brain.json")), "the Global Brain stays linked");

  env = { ...env, connectBrain: async () => { fs.writeFileSync(path.join(SERVICES_DIR, "omnibrains.json"), JSON.stringify({ url: "http://localhost:3131/mcp" })); return "linked"; } };
  assert.match(await products.useBrain("omni", "omnibrains", env), /now uses omni\.brains \(removed Global Brain\)/);
  assert.deepEqual(fs.readdirSync(SERVICES_DIR), ["omnibrains.json"]);
});

await test("switching OmniOne's brain keeps its other servers; brains it can't use are refused", async () => {
  const home = makePc();
  installAll(home);
  const env = envFor(home);
  const file = path.join(home, ".omnione", "app", ".gwn-mcp.json");
  await products.useBrain("omnione", "globalbrain", env);
  await products.useBrain("omnione", "obsidian", env);
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(cfg.mcpServers).sort(), ["blender", "obsidian-vault"]);
  await assert.rejects(products.useBrain("omnione", "omnibrains", env), /can't use omni\.brains: .*OAuth/);
  await assert.rejects(products.useBrain("omnibots", "globalbrain", env), /can't use Global Brain/);
  await assert.rejects(products.useBrain("omni", "nope", env), /no brain "nope"/);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers).sort(), ["blender", "obsidian-vault"], "a refused switch changes nothing");
});

await test("the vault MCP server: search, read, list, recent and write, never outside the vault", async () => {
  const vm = await import("../src/integrations/vault-mcp.mjs");
  const vault = path.join(scratch, "vault");
  put(path.join(vault, "20-Concepts", "Brains.md"), "# Brains\nomni.brains is the shared memory.\nThe Global Brain indexes sessions.\n");
  put(path.join(vault, "30-Logs", "2026-11-29.md"), "Switched Omi to the vault.\n");
  put(path.join(vault, ".obsidian", "workspace.md"), "brains secret");
  const call = (name, args) => vm.handleMessage(vault, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }).result;

  const init = vm.handleMessage(vault, { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26" } });
  assert.equal(init.result.serverInfo.name, "obsidian-vault");
  assert.equal(vm.handleMessage(vault, { jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.deepEqual(vm.handleMessage(vault, { jsonrpc: "2.0", id: 2, method: "tools/list" }).result.tools.map((t) => t.name), ["vault_search", "vault_read", "vault_list", "vault_recent", "vault_write"]);

  const hits = JSON.parse(call("vault_search", { query: "brains" }).content[0].text);
  assert.deepEqual(hits.map((h) => h.path), ["20-Concepts/Brains.md"], "dot-folders are skipped");
  assert.match(call("vault_read", { path: "20-Concepts/Brains.md" }).content[0].text, /shared memory/);
  assert.deepEqual(call("vault_list", {}).content[0].text.split("\n"), ["20-Concepts/", "30-Logs/"]);
  assert.match(call("vault_recent", { limit: 1 }).content[0].text, /"path"/);

  assert.match(call("vault_write", { path: "00-Inbox/new.md", content: "hello" }).content[0].text, /created 00-Inbox\/new\.md/);
  assert.equal(call("vault_write", { path: "00-Inbox/new.md", content: "again" }).isError, true, "create won't overwrite");
  call("vault_write", { path: "00-Inbox/new.md", content: "more", mode: "append" });
  assert.equal(fs.readFileSync(path.join(vault, "00-Inbox", "new.md"), "utf8"), "hello\nmore");

  for (const bad of ["../outside.md", "..\\outside.md", ".obsidian/workspace.md"]) {
    assert.equal(call("vault_read", { path: bad }).isError, true, bad);
    assert.equal(call("vault_write", { path: bad, content: "x" }).isError, true, bad);
  }
  assert.equal(call("vault_write", { path: "script.js", content: "x" }).isError, true, "Markdown only");
  assert.equal(fs.existsSync(path.join(scratch, "outside.md")), false);
});

await test("the vault MCP server runs over stdio as an app would start it", async () => {
  const { spawn } = await import("node:child_process");
  const vault = path.join(scratch, "vault-stdio");
  put(path.join(vault, "a.md"), "alpha note\n");
  const child = spawn(process.execPath, [path.join(process.cwd(), "src", "integrations", "vault-mcp.mjs"), "--vault", vault], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = [];
  let buf = "";
  child.stdout.on("data", (c) => { buf += c; let i; while ((i = buf.indexOf("\n")) !== -1) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "vault_search", arguments: { query: "alpha" } } }) + "\n");
  for (let i = 0; i < 100 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 30));
  child.kill();
  assert.equal(lines[0].result.serverInfo.name, "obsidian-vault");
  assert.match(lines[1].result.content[0].text, /a\.md/);
});

// ---- the page and the command -----------------------------------------------------------

await test("the page is self-contained: nothing loaded from anywhere", () => {
  const html = productsPage();
  assert.doesNotMatch(html, /\b(src|href)\s*=\s*["']?(https?:)?\/\//i);
  assert.doesNotMatch(html, /@import|url\(\s*["']?https?:/i);
  assert.doesNotMatch(html, /fonts\.googleapis|cdn|unpkg|jsdelivr/i);
  assert.match(html, /<title>Omni Products<\/title>/);
  assert.match(html, /function brainPicker/);
  assert.match(html, /act\("use", appId, to\)/);
});

await test("/dashboard (alias /products) is the command; the text view lists every product and link", async () => {
  assert.equal(findCommand("dashboard")?.name, "dashboard");
  assert.equal(findCommand("products")?.name, "dashboard");
  const home = makePc();
  installAll(home);
  const plain = { green: (s) => s, red: (s) => s, dim: (s) => s, yellow: (s) => s };
  const text = formatStatus(await products.productsStatus(envFor(home, { routes: HEALTHY })), plain);
  assert.match(text, /omni\.brains\s+installed\s+running v0\.60\.671\.0/);
  assert.match(text, /OmniOne → omni\.brains: n\/a/);
  assert.match(text, /Omi → Global Brain: not linked/);
  assert.match(text, /Omi uses no brain\s+\(can use: omni\.brains, Global Brain, Obsidian vault\)/);
  assert.match(text, /OmniBots uses no brain\s+\(no brain setting\)/);
});

// ---- the server ---------------------------------------------------------------------------

function request(port, { method = "GET", path: p = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers: { Connection: "close", ...headers }, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* html */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}

await test("server: token path, host check, origin check, JSON only; actions run as jobs", async () => {
  const home = makePc();
  installAll(home);
  const srv = await startProductsServer({ port: 0, env: envFor(home, { routes: HEALTHY }), token: "tok-123" });
  try {
    const host = `127.0.0.1:${srv.port}`;
    assert.equal(srv.url, `http://${host}/tok-123/`);

    assert.equal((await request(srv.port, { path: "/" })).status, 404, "no token, no page");
    assert.equal((await request(srv.port, { path: "/wrong/api/status" })).status, 404);
    const page = await request(srv.port, { path: "/tok-123/" });
    assert.equal(page.status, 200);
    assert.match(page.headers["content-security-policy"], /default-src 'none'/);
    assert.match(page.text, /Omni products/);

    assert.equal((await request(srv.port, { path: "/tok-123/api/status", headers: { Host: "evil.example:80" } })).status, 403, "DNS rebinding");
    const st = await request(srv.port, { path: "/tok-123/api/status" });
    assert.equal(st.status, 200);
    assert.equal(st.json.products.length, 8);
    assert.deepEqual(st.json.apps.map((a) => a.id), ["omni", "omnione", "omnibots"]);

    const action = { action: "link", id: "omni", to: "globalbrain" };
    assert.equal((await request(srv.port, { method: "POST", path: "/tok-123/api/action", headers: { "Content-Type": "application/json", Origin: "http://evil.example" }, body: action })).status, 403);
    assert.equal((await request(srv.port, { method: "POST", path: "/tok-123/api/action", headers: { "Content-Type": "text/plain" }, body: action })).status, 415);
    assert.equal((await request(srv.port, { method: "POST", path: "/tok-123/api/action", headers: { "Content-Type": "application/json" }, body: { action: "explode", id: "omni" } })).status, 400);

    const posted = await request(srv.port, { method: "POST", path: "/tok-123/api/action", headers: { "Content-Type": "application/json", Origin: `http://${host}` }, body: action });
    assert.equal(posted.status, 202);
    assert.equal(posted.json.kind, "link");
    let job;
    for (let i = 0; i < 50; i++) {
      job = (await request(srv.port, { path: "/tok-123/api/status" })).json.jobs.find((j) => j.job === posted.json.job);
      if (job.state !== "running") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(job.state, "done", job.message);
    assert.ok(fs.existsSync(path.join(SERVICES_DIR, "global-brain.json")));

    const used = await request(srv.port, { method: "POST", path: "/tok-123/api/action", headers: { "Content-Type": "application/json" }, body: { action: "use", id: "omni", to: "obsidian" } });
    assert.equal(used.status, 202);
    for (let i = 0; i < 50; i++) {
      job = (await request(srv.port, { path: "/tok-123/api/status" })).json.jobs.find((j) => j.job === used.json.job);
      if (job.state !== "running") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(job.state, "done", job.message);
    assert.deepEqual(fs.readdirSync(SERVICES_DIR), ["obsidian-vault.json"], "switched: the Global Brain entry is gone");

    const failed = await request(srv.port, { method: "POST", path: "/tok-123/api/action", headers: { "Content-Type": "application/json" }, body: { action: "link", id: "omnione", to: "omnibrains" } });
    await new Promise((r) => setTimeout(r, 30));
    const fj = (await request(srv.port, { path: "/tok-123/api/status" })).json.jobs.find((j) => j.job === failed.json.job);
    assert.equal(fj.state, "failed");
  } finally {
    await srv.close();
  }
});

await test("server: a taken port falls back to a free one", async () => {
  const blocker = http.createServer(() => {});
  await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
  const taken = blocker.address().port;
  const srv = await startProductsServer({ port: taken, env: envFor(makePc()) });
  try {
    assert.notEqual(srv.port, taken);
  } finally {
    await srv.close();
    await new Promise((r) => blocker.close(r));
  }
});

await test("an OmniOne .gwn-mcp.json that can't be read is refused, never overwritten", async () => {
  const home = makePc();
  installAll(home);
  const env = envFor(home);
  const file = path.join(home, ".omnione", "app", ".gwn-mcp.json");
  const broken = '{ "mcpServers": { "mine": { "url": "http://127.0.0.1:9/mcp" }, } }';
  fs.writeFileSync(file, broken);
  await assert.rejects(products.linkProducts("omnione", "globalbrain", env), /\.gwn-mcp\.json.*nothing was changed/);
  await assert.rejects(products.unlinkProducts("omnione", "globalbrain", env), /nothing was changed/);
  assert.equal(fs.readFileSync(file, "utf8"), broken);
  await products.productsStatus(env); // the dashboard still opens
  fs.writeFileSync(file, JSON.stringify({ theme: "dark" }));
  await products.linkProducts("omnione", "globalbrain", env);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).theme, "dark", "its other settings stay");
});

fs.rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
