// saveSettings under concurrent calls (core/config.mjs).
//
// Every save used one fixed temp name (settings.json.tmp). Three saves at
// once raced on it: two renames failed with ENOENT, the callers swallowed
// it, and those changes (a new key, a model list) were silently lost. Saves
// now run one at a time, each through its own temp file.
//
// Run: node tests/settings-save.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-save-home-"));
process.env.OMNI_HOME = home;

const { loadSettings, saveSettings, SETTINGS_PATH } = await import(pathToFileURL(path.join(root, "src/core/config.mjs")).href);

await ok("25 saves at once all land, in order, and leave no temp file", async () => {
  const base = await loadSettings();
  const results = await Promise.allSettled(Array.from({ length: 25 }, (_, i) => saveSettings({ ...base, saveMarker: i + 1 })));
  assert.deepEqual(results.map((r) => r.status), Array(25).fill("fulfilled"), JSON.stringify(results.map((r) => r.reason?.message)));
  const saved = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8"));
  assert.equal(saved.saveMarker, 25, "the last call wins");
  const leftovers = fs.readdirSync(path.dirname(SETTINGS_PATH)).filter((f) => f.includes(".tmp"));
  assert.deepEqual(leftovers, []);
});

await ok("a failed save doesn't block the ones after it", async () => {
  const base = await loadSettings();
  const bad = saveSettings({ ...base, cycle: 1n }); // BigInt can't be JSON-serialized
  const good = saveSettings({ ...base, saveMarker: 4 });
  await assert.rejects(bad);
  await good;
  assert.equal(JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8")).saveMarker, 4);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
