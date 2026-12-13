// NVIDIA NIM uses native tool calls. NIM strips <tool_call> text from a
// reply, so the old text protocol gave empty answers: the model "thought"
// about a tool and the turn ended with nothing (2026-12-13).
//
// Run: node tests/nvidia-native-tools.test.mjs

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

const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-nvidia-"));
process.env.OMNI_HOME = home;
process.env.OMNI_OPENCODE_AUTH = "off";

const cfg = await import(u("core/config.mjs"));
const { buildChatBody } = await import(u("core/provider.mjs"));
const TOOLS = [{ type: "function", function: { name: "list_dir", parameters: { type: "object", properties: { path: { type: "string" } } } } }];

await ok("the shipped NVIDIA provider sends native tools", () => {
  const m = cfg.resolveModel(cfg.DEFAULT_SETTINGS, "nvidia/nemotron-3-ultra-550b-a55b");
  assert.notEqual(m.nativeTools, false);
  const body = buildChatBody({ model: m, messages: [{ role: "system", content: "s" }, { role: "user", content: "hi" }], tools: TOOLS });
  assert.equal(body.tools?.length, 1);
  assert.equal(body.tool_choice, "auto");
});

await ok("a saved nativeTools:false for NVIDIA is dropped on load", async () => {
  fs.writeFileSync(cfg.SETTINGS_PATH, JSON.stringify({ providers: { nvidia: { baseUrl: "https://integrate.api.nvidia.com/v1", apiKey: "", nativeTools: false } } }));
  const s = await cfg.loadSettings();
  assert.notEqual(s.providers.nvidia.nativeTools, false);
});

fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
