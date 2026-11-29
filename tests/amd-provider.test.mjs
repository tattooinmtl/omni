// AMD Radeon developer API: an OpenAI chat provider (amd) and the same host's
// Anthropic Messages endpoint (amd-anthropic), which uses amd's key.
//
// Hermetic: temp OMNI_HOME, no network.
// Run: node tests/amd-provider.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.message}`); fail++; }
}

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const u = (p) => pathToFileURL(path.join(root, "src", p)).href;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-amd-"));
process.env.OMNI_HOME = home;
process.env.OMNI_OPENCODE_AUTH = "off";
delete process.env.OMNI_AMD_KEY;
delete process.env.OMNI_AMD_ANTHROPIC_KEY;

const cfg = await import(u("core/config.mjs"));
const { PROVIDER_PRESETS } = await import(u("cli/models.mjs"));
const { apiKind, authHeaders } = await import(u("core/provider.mjs"));

const BASE = "https://developer.amd.com.cn/radeon/api/v1";

await ok("amd ships as an OpenAI chat provider on AMD's endpoint, and as a preset", () => {
  const p = cfg.DEFAULT_SETTINGS.providers.amd;
  assert.equal(p.baseUrl, BASE);
  assert.equal(apiKind(p), "chat");
  assert.equal(PROVIDER_PRESETS.amd.baseUrl, BASE);
});

await ok("amd sends the key as a Bearer token, like AMD's chat/completions example", () => {
  const h = authHeaders({ ...cfg.DEFAULT_SETTINGS.providers.amd, apiKey: "k1" });
  assert.equal(h.Authorization, "Bearer k1");
});

await ok("amd-anthropic speaks Messages: x-api-key plus anthropic-version 2023-06-01", () => {
  const p = { ...cfg.DEFAULT_SETTINGS.providers["amd-anthropic"], apiKey: "k1" };
  assert.equal(p.baseUrl, BASE);
  assert.equal(apiKind(p), "anthropic");
  const h = authHeaders(p);
  assert.equal(h["x-api-key"], "k1");
  assert.equal(h["anthropic-version"], "2023-06-01");
  assert.equal(h.Authorization, undefined);
  assert.equal(PROVIDER_PRESETS["amd-anthropic"].api, "anthropic");
});

await ok("Hy4-flash resolves on both, with AMD's exact model id", () => {
  for (const key of ["amd/hy4-flash", "amd-anthropic/hy4-flash"]) {
    const m = cfg.resolveModel(cfg.DEFAULT_SETTINGS, key);
    assert.equal(m.id, "Hy4-flash");
    assert.equal(m.provider.baseUrl, BASE);
  }
});

await ok("one AMD key works for both APIs: amd-anthropic borrows amd's", async () => {
  const s = await cfg.loadSettings();
  cfg.setProviderKey(s.providers.amd, "amd-key");
  await cfg.saveSettings(s);
  const again = await cfg.loadSettings();
  assert.equal(again.providers.amd.apiKey, "amd-key");
  assert.equal(again.providers["amd-anthropic"].apiKey, "amd-key");
});

await ok("the borrowed key is not saved onto amd-anthropic", async () => {
  const s = await cfg.loadSettings();
  await cfg.saveSettings(s);
  const disk = JSON.parse(fs.readFileSync(cfg.SETTINGS_PATH, "utf8"));
  assert.equal(disk.providers["amd-anthropic"].apiKey, "");
  assert.equal(disk.providers.amd.apiKey, "amd-key");
});

await ok("a key of its own wins and is saved", async () => {
  const s = await cfg.loadSettings();
  cfg.setProviderKey(s.providers["amd-anthropic"], "own-key");
  await cfg.saveSettings(s);
  const again = await cfg.loadSettings();
  assert.equal(again.providers["amd-anthropic"].apiKey, "own-key");
  assert.equal(again.providers.amd.apiKey, "amd-key");
});

await ok("an env-supplied amd key is borrowed but written nowhere", async () => {
  const s0 = await cfg.loadSettings();
  cfg.setProviderKey(s0.providers.amd, "");
  cfg.setProviderKey(s0.providers["amd-anthropic"], "");
  await cfg.saveSettings(s0);
  process.env.OMNI_AMD_KEY = "env-amd-key";
  const s = await cfg.loadSettings();
  assert.equal(s.providers["amd-anthropic"].apiKey, "env-amd-key");
  await cfg.saveSettings(s);
  assert.ok(!fs.readFileSync(cfg.SETTINGS_PATH, "utf8").includes("env-amd-key"));
  delete process.env.OMNI_AMD_KEY;
});

fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
