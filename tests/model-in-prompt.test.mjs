// The system message names the model the request goes to, and follows a
// model change.
//
// Omni's system prompt never said which model was answering, so a model knew
// only what it guessed about itself. A "# Model" note is now kept current in
// the system message, like the mode and backend notes: every step and every
// attempt, so /model and a failover hop each send the model's own name.
//
// Run: node tests/model-in-prompt.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.OMNI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "omni-model-note-home-"));
const { runTurn, syncModelGuidance, modelNote } = await import("../src/core/agent.mjs");
const { resolveModel } = await import("../src/core/config.mjs");
const { startMockProvider, mockSettings, MockSession } = await import("./_mock-provider.mjs");

let pass = 0, fail = 0;
async function test(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.message}`); fail++; }
}

const model = (id, key, label) => ({ id, key, providerName: key.split("/")[0], provider: { label } });

console.log("\nthe note:");

await test("names the model id, its Omni key and the provider", () => {
  assert.equal(
    modelNote(model("MiniMax-M4", "minimax.io/minimax-m4", "MiniMax")),
    "# Model\nThis request is answered by the model MiniMax-M4 (Omni model minimax.io/minimax-m4, served by MiniMax).",
  );
});

await test("is added once, replaced on a model change, and leaves the rest alone", () => {
  const messages = [{ role: "system", content: "base prompt" }, { role: "user", content: "hi" }];
  syncModelGuidance(messages, model("a-1", "p/a", "P"));
  syncModelGuidance(messages, model("a-1", "p/a", "P"));
  assert.equal((messages[0].content.match(/# Model/g) || []).length, 1);
  assert.match(messages[0].content, /^base prompt\n\n<!-- omni:model -->\n# Model\n.*a-1/);
  const before = messages[0];
  syncModelGuidance(messages, model("a-1", "p/a", "P"));
  assert.equal(messages[0], before, "unchanged model: same object, so the cached prefix holds");
  syncModelGuidance(messages, model("b-2", "q/b", "Q"));
  assert.doesNotMatch(messages[0].content, /a-1/);
  assert.match(messages[0].content, /b-2 \(Omni model q\/b, served by Q\)/);
  assert.ok(messages[0].content.startsWith("base prompt\n\n"));
  assert.equal(messages[1].content, "hi");
});

await test("no system message: nothing to do", () => {
  const messages = [{ role: "user", content: "hi" }];
  assert.equal(syncModelGuidance(messages, model("a", "p/a")), false);
  assert.equal(messages.length, 1);
});

console.log("\non the wire:");

await test("the request's system message names the model it is sent to, and follows /model", async () => {
  const srv = await startMockProvider(["first", "second"]);
  try {
    const settings = mockSettings(srv.baseUrl);
    const messages = [{ role: "system", content: "You are Omni Agent." }, { role: "user", content: "hi" }];
    await runTurn({ model: resolveModel(settings, "mock/main"), settings, messages, session: new MockSession(), maxIterations: 2, diffPreview: false });
    messages.push({ role: "user", content: "again" });
    await runTurn({ model: resolveModel(settings, "mock/cheap"), settings, messages, session: new MockSession(), maxIterations: 2, diffPreview: false });
    const sys = (r) => r.messages[0].content;
    assert.match(sys(srv.requests[0]), /answered by the model main-model \(Omni model mock\/main/);
    assert.match(sys(srv.requests[1]), /answered by the model cheap-model \(Omni model mock\/cheap/);
    assert.doesNotMatch(sys(srv.requests[1]), /main-model/);
  } finally { await srv.close(); }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
