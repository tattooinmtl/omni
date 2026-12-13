// The search, list and git tools run their command with spawnSync, which
// stops all of Omni while it runs. Each has a hard time limit now, and a
// timeout says so instead of falling back to a slower search (2026-12-13).
//
// Run: node tests/tool-timeouts.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const u = (p) => pathToFileURL(path.join(here, "..", p)).href;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-tooltime-"));
process.env.OMNI_HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.OMNI_HOME, { recursive: true });
process.env.OMNI_TOOL_TIMEOUT_MS = "1"; // read when the tools load
const project = path.join(tmp, "p");
fs.mkdirSync(project);
for (let i = 0; i < 50; i++) fs.writeFileSync(path.join(project, `f${i}.txt`), "needle\n");
execFileSync("git", ["init", "-q"], { cwd: project });
const startCwd = process.cwd();
process.chdir(project);

const { impl } = await import(u("src/tools/index.mjs"));

await ok("search that runs past the limit says so instead of hanging", async () => {
  const out = String(await impl.search({ pattern: "needle", path: "." }));
  assert.match(out, /^ERROR: search took longer than 1s and was stopped/);
});

await ok("git_status past the limit is an error, not a freeze", async () => {
  let out;
  try { out = String(await impl.git_status({})); } catch (e) { out = e.message; }
  assert.match(out, /took longer than 1s and was stopped/);
});

await ok("list_dir past the limit says so", async () => {
  assert.match(String(await impl.list_dir({ path: ".", recursive: true })), /^ERROR: list_dir took longer than/);
});

process.chdir(startCwd);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
