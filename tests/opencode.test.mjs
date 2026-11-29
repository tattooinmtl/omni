// OpenCode: keys from `opencode auth login`, the Zen provider, and running
// tasks through the installed OpenCode for Zen's free models.
//
// Hermetic: a temp OMNI_HOME, a fake auth.json via OMNI_OPENCODE_AUTH, a fake
// spawn and a fake fetch. No OpenCode install or network is needed.
//
// Run: node tests/opencode.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.message}`); fail++; }
}

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const u = (p) => pathToFileURL(path.join(root, "src", p)).href;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-opencode-"));
process.env.OMNI_HOME = home;
const authFile = path.join(home, "opencode-auth.json");
process.env.OMNI_OPENCODE_AUTH = authFile;
// Env keys on the machine running the suite must not stand in for the file.
for (const k of Object.keys(process.env)) if (/^OMNI_.*_KEY\d*$|^OPENCODE_API_KEY$|^ATRIA_API_KEY$/.test(k)) delete process.env[k];

fs.writeFileSync(authFile, JSON.stringify({
  openrouter: { type: "api", key: "sk-or-from-opencode" },
  minimax: { type: "api", key: "mm-from-opencode" },
  agnes: { type: "api", key: "agnes-from-opencode" },
  opencode: { type: "api", key: "zen-from-opencode" },
  meta: { type: "api", key: "meta-from-opencode" },
  anthropic: { type: "oauth", access: "x", refresh: "y", expires: 1 },
}));

const cfg = await import(u("core/config.mjs"));
const auth = await import(u("core/opencode-auth.mjs"));
const oc = await import(u("integrations/opencode.mjs"));
const { PROVIDER_PRESETS } = await import(u("cli/models.mjs"));
const { tools, impl } = await import(u("tools/index.mjs"));
const { COMMAND_TOOLS, permissionState } = await import(u("core/agent.mjs"));

console.log("Keys from opencode auth login:");

await ok("API-key entries are read; OAuth entries (which need OpenCode's own client) are not", () => {
  const keys = auth.readOpencodeKeys();
  assert.equal(keys.openrouter, "sk-or-from-opencode");
  assert.equal(keys.anthropic, undefined);
});

await ok("OpenCode's provider ids map onto Omni's names (minimax → minimax.io)", () => {
  assert.equal(auth.opencodeKeyFor("minimax.io"), "mm-from-opencode");
  assert.equal(auth.opencodeKeyFor("openrouter"), "sk-or-from-opencode");
  assert.equal(auth.opencodeKeyFor("claude"), undefined, "an oauth login is not an API key");
});

await ok("OMNI_OPENCODE_AUTH=off and settings.opencodeAuth=false both turn it off", () => {
  assert.equal(auth.opencodeKeyFor("openrouter", { env: { OMNI_OPENCODE_AUTH: "off" } }), undefined);
  assert.equal(auth.opencodeKeyFor("openrouter", { settings: { opencodeAuth: false } }), undefined);
});

await ok("the default path is OpenCode's own: $XDG_DATA_HOME or ~/.local/share, then opencode/auth.json", () => {
  assert.equal(auth.opencodeAuthPath({ XDG_DATA_HOME: "/x" }), path.join("/x", "opencode", "auth.json"));
  assert.equal(auth.opencodeAuthPath({}), path.join(os.homedir(), ".local", "share", "opencode", "auth.json"));
});

await ok("loadSettings fills empty provider keys from OpenCode, agnes's first account included", async () => {
  const s = await cfg.loadSettings();
  assert.equal(s.providers.openrouter.apiKey, "sk-or-from-opencode");
  assert.equal(s.providers["minimax.io"].apiKey, "mm-from-opencode");
  assert.equal(s.providers.opencode.apiKey, "zen-from-opencode");
  assert.equal(s.providers.agnes.apiKey, "agnes-from-opencode");
  assert.equal(s.providers.agnes.accounts.agnes1, "agnes-from-opencode");
});

await ok("saveSettings never writes an OpenCode key into settings.json", async () => {
  const s = await cfg.loadSettings();
  await cfg.saveSettings(s);
  const disk = fs.readFileSync(cfg.SETTINGS_PATH, "utf8");
  for (const k of ["sk-or-from-opencode", "mm-from-opencode", "zen-from-opencode", "agnes-from-opencode"]) {
    assert.ok(!disk.includes(k), `${k} leaked into settings.json`);
  }
});

await ok("...even after /opencode auth off in the same session", async () => {
  const s = await cfg.loadSettings();
  s.opencodeAuth = false;
  await cfg.saveSettings(s);
  const disk = fs.readFileSync(cfg.SETTINGS_PATH, "utf8");
  assert.ok(!disk.includes("sk-or-from-opencode"), "the key loaded before the switch leaked");
  assert.match(disk, /"opencodeAuth": false/);
  const again = await cfg.loadSettings();
  assert.equal(again.providers.openrouter.apiKey, "", "off means not loaded on the next start");
  delete again.opencodeAuth;
  await cfg.saveSettings(again);
});

await ok("a key set in Omni wins over OpenCode's and is saved", async () => {
  const s = await cfg.loadSettings();
  cfg.setProviderKey(s.providers.openrouter, "sk-or-mine");
  await cfg.saveSettings(s);
  const again = await cfg.loadSettings();
  assert.equal(again.providers.openrouter.apiKey, "sk-or-mine");
  cfg.setProviderKey(again.providers.openrouter, "");
  await cfg.saveSettings(again);
});

await ok("the report lists OpenCode logins with no Omni provider", () => {
  const rep = auth.opencodeKeyReport(Object.keys(cfg.DEFAULT_SETTINGS.providers));
  assert.deepEqual(rep.unmatched, ["meta"]);
  assert.ok(rep.used.some((x) => x.id === "minimax" && x.provider === "minimax.io"));
});

console.log("\nOpenCode Zen provider:");

await ok("opencode ships as a default provider and as a preset, on Zen's endpoint", () => {
  assert.equal(cfg.DEFAULT_SETTINGS.providers.opencode.baseUrl, "https://opencode.ai/zen/v1");
  assert.equal(PROVIDER_PRESETS.opencode.baseUrl, "https://opencode.ai/zen/v1");
});

await ok("OPENCODE_API_KEY (OpenCode's documented name) supplies the Zen key", () => {
  assert.deepEqual(cfg.providerKeyEnvVars("opencode"), ["OMNI_OPENCODE_KEY", "OPENCODE_API_KEY"]);
});

await ok("shipped Zen models resolve against the opencode provider", () => {
  const keys = Object.keys(cfg.DEFAULT_SETTINGS.models).filter((k) => k.startsWith("opencode/"));
  assert.ok(keys.length >= 3);
  for (const k of keys) assert.equal(cfg.DEFAULT_SETTINGS.models[k].provider, "opencode");
});

console.log("\nRunning tasks through OpenCode:");

await ok("finds the real .exe behind the Windows npm shim, never the .cmd", () => {
  const files = new Set([path.join("C:\\npm", "opencode.cmd"), path.join("C:\\npm", "node_modules", "opencode-ai", "bin", "opencode.exe")]);
  const bin = oc.findOpencode({ env: { PATH: "C:\\npm" }, platform: "win32", exists: (p) => files.has(p) });
  assert.equal(bin, path.join("C:\\npm", "node_modules", "opencode-ai", "bin", "opencode.exe"));
  assert.equal(oc.findOpencode({ env: { PATH: "" }, platform: "win32", exists: () => false }), null);
});

await ok("the task goes after --, so text starting with - is not read as a flag", () => {
  const args = oc.buildRunArgs({ task: "--help me", model: "opencode/big-pickle", agent: "plan", cwd: "/p" });
  assert.deepEqual(args.slice(-2), ["--", "--help me"]);
  assert.ok(args.includes("--format") && args.includes("json"));
  assert.deepEqual(args.slice(args.indexOf("--agent"), args.indexOf("--agent") + 2), ["--agent", "plan"]);
});

await ok("a bare model id means Zen; the default is opencode/big-pickle", () => {
  assert.equal(oc.normalizeModel("grok-code"), "opencode/grok-code");
  assert.equal(oc.normalizeModel("openrouter/x"), "openrouter/x");
  assert.equal(oc.normalizeModel(null), "opencode/big-pickle");
  assert.equal(oc.normalizeModel(null, { opencode: { model: "opencode/beam-free" } }), "opencode/beam-free");
});

function fakeSpawn(lines, { code = 0, capture = {} } = {}) {
  return (bin, args, opts) => {
    Object.assign(capture, { bin, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit("data", lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      child.emit("close", code);
    });
    return child;
  };
}

await ok("reads OpenCode's JSON events: reply text, tools used, files changed, session id", async () => {
  const capture = {};
  const r = await oc.runOpencode({
    task: "fix it", bin: "/bin/opencode", cwd: "/proj",
    spawnImpl: fakeSpawn([
      { type: "step_start", sessionID: "ses_1", part: { type: "step-start" } },
      { type: "tool_use", sessionID: "ses_1", part: { type: "tool", tool: "read", state: { status: "completed", title: "a.js" } } },
      { type: "tool_use", sessionID: "ses_1", part: { type: "tool", tool: "edit", state: { status: "completed", title: "a.js" } } },
      { type: "text", sessionID: "ses_1", part: { type: "text", text: "Fixed the bug." } },
    ], { capture }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.sessionId, "ses_1");
  assert.equal(capture.opts.shell, undefined, "never through a shell");
  const out = oc.formatRun(r);
  assert.match(out, /Fixed the bug\./);
  assert.match(out, /Files it changed: a\.js/);
  assert.match(out, /session_id "ses_1"/);
});

await ok("Zen's free-limit error is reported in plain words", async () => {
  const r = await oc.runOpencode({
    task: "x", bin: "/bin/opencode",
    spawnImpl: fakeSpawn([{ type: "error", sessionID: "s", error: { name: "FreeUsageLimitError", data: { message: "Free usage limit reached." } } }], { code: 1 }),
  });
  assert.equal(r.ok, false);
  assert.match(oc.formatRun(r), /free usage limit was reached/i);
});

await ok("no OpenCode install gives the install command, not a crash", async () => {
  const r = await oc.runOpencode({ task: "x", settings: { opencode: { bin: path.join(home, "nope.exe") } } });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /npm i -g opencode-ai/);
});

await ok("the free-model list keeps only chat models Zen prices at zero", async () => {
  oc._resetFreeCache();
  const price = (i, o) => ({ text: { input: { price: i }, output: { price: o } } });
  const fetchImpl = async () => ({ ok: true, json: async () => ({ data: [
    { id: "big-pickle", type: "chat", cost: price(0, 0) },
    { id: "kimi-k3", type: "chat", cost: price(3, 15) },
    { id: "free-embed", type: "embedding", cost: price(0, 0) },
  ] }) });
  assert.deepEqual(await oc.freeZenModels({ fetchImpl }), ["big-pickle"]);
});

console.log("\nThe opencode tool:");

await ok("is declared, needs a task, and follows run_shell's permission", async () => {
  assert.ok(tools.some((t) => t.function.name === "opencode"));
  await assert.rejects(() => impl.opencode({}), /task/);
  assert.ok(COMMAND_TOOLS.has("opencode"));
  assert.equal(permissionState("opencode", { run_shell: "ask" }), "ask");
});

fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
