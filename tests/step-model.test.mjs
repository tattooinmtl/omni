// Every step's log record and metrics line names the model that answered it
// and the effort it ran at.
//
// The bug (2026-12-13): a session went badly and nothing in its log, its
// metrics or its state said which model had written it, so there was no way
// to tell whether the model or the harness was at fault.
//
// Run: node tests/step-model.test.mjs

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
const u = (p) => pathToFileURL(path.join(root, p)).href;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-step-model-"));
process.env.OMNI_HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.OMNI_HOME, { recursive: true });
fs.writeFileSync(path.join(process.env.OMNI_HOME, "settings.json"), JSON.stringify({ memory: { provider: "legacy-jsonl" } }));

const { runTurn } = await import(u("src/core/agent.mjs"));
const { resolveModel } = await import(u("src/core/config.mjs"));
const { startMockProvider, mockSettings, MockSession } = await import(u("tests/_mock-provider.mjs"));

const startCwd = process.cwd();
const project = path.join(tmp, "project");
fs.mkdirSync(project, { recursive: true });
fs.writeFileSync(path.join(project, "a.txt"), "hello\n");
process.chdir(project);

console.log("\nEach step names its model:");

await ok("assistant records and metrics carry the model key and effort", async () => {
  const mock = await startMockProvider([{ tool: "read_file", args: { path: "a.txt" } }, "done"]);
  try {
    const settings = { ...mockSettings(mock.baseUrl), reasoning: "high" };
    const session = new MockSession();
    session.file = path.join(tmp, "sessions", "s.jsonl");
    fs.mkdirSync(path.dirname(session.file), { recursive: true });
    const msgs = [{ role: "system", content: "S" }, { role: "user", content: "read a.txt" }];
    const out = await runTurn({ model: resolveModel(settings, "mock/main"), settings, messages: msgs, session, maxIterations: 4, diffPreview: false });
    assert.equal(out.stop, "done");
    const steps = session.records.filter((r) => r.type === "assistant");
    assert.equal(steps.length, 2);
    for (const r of steps) {
      assert.equal(r.model, "mock/main");
      assert.equal(r.effort, "high");
    }
    const metricsFile = path.join(session.file.replace(/\.jsonl$/, ""), "metrics.jsonl");
    const lines = fs.readFileSync(metricsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.ok(lines.every((l) => l.model === "mock/main" && l.effort === "high"), JSON.stringify(lines));
  } finally { await mock.close(); }
});

process.chdir(startCwd);
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
