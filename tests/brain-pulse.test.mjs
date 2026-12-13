// The status line's brain (src/cli/brain-pulse.mjs): 🧠 at rest, 🧠⚡ while
// Omni thinks and for a moment after each brain read or write.
//
// Run: node tests/brain-pulse.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function test(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const u = (p) => pathToFileURL(path.join(here, "..", "src", p)).href;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-pulse-"));
process.env.OMNI_HOME = home;
const { publishActivity } = await import(u("local/activity-bus.mjs"));
const pulse = await import(u("cli/brain-pulse.mjs"));
const brain = await import(u("core/brain/store.mjs"));
const { stripAnsi } = await import(u("cli/footer.mjs"));

console.log("\nthe status line's brain:");

await test("at rest it is a plain brain, five columns wide", () => {
  pulse.resetBrainPulseForTests();
  assert.deepEqual(pulse.brainBadge(Date.now(), ""), { text: "🧠   ", width: 5 });
});

await test("it sparks while Omni thinks and calms when it stops", () => {
  pulse.resetBrainPulseForTests();
  let redraws = 0;
  pulse.onBrainPulse(() => redraws++);
  publishActivity({ kind: "thinking", phase: "start" });
  assert.equal(pulse.brainBadge(Date.now(), "").text, "🧠⚡ ");
  publishActivity({ kind: "thinking", phase: "stop" });
  assert.equal(pulse.brainBadge(Date.now(), "").text, "🧠   ");
  assert.equal(redraws, 2, "one redraw per change");
});

await test("a brain write flashes it, and it goes back after the flash", async () => {
  pulse.resetBrainPulseForTests();
  let redraws = 0;
  pulse.onBrainPulse(() => redraws++);
  brain.putNode({ category: "memory", label: "x", body: "x" });
  assert.equal(pulse.brainSparking(), true);
  assert.equal(pulse.brainSparking(Date.now() + 2000), false);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(pulse.brainSparking(), false);
  assert.ok(redraws >= 2, "redrawn when the flash starts and when it ends");
});

await test("a brain read flashes it too", () => {
  pulse.resetBrainPulseForTests();
  brain.putNode({ category: "memory", label: "pancakes", body: "pancakes on sunday" });
  pulse.resetBrainPulseForTests();
  assert.ok(brain.searchBrain("pancakes").length, "found");
  assert.equal(pulse.brainSparking(), true);
});

await test("replayed events don't flash it", () => {
  pulse.resetBrainPulseForTests();
  pulse.brainPulseEvent({ kind: "brain_write", replay: true });
  pulse.brainPulseEvent({ kind: "thinking", phase: "start", replay: true });
  assert.equal(pulse.brainSparking(), false);
});

await test("OMNI_BRAIN_ICON=ascii and =0", () => {
  pulse.resetBrainPulseForTests();
  assert.deepEqual(pulse.brainBadge(Date.now(), "ascii"), { text: "[B ] ", width: 5 });
  publishActivity({ kind: "thinking", phase: "start" });
  assert.equal(pulse.brainBadge(Date.now(), "ascii").text, "[B*] ");
  publishActivity({ kind: "thinking", phase: "stop" });
  assert.deepEqual(pulse.brainBadge(Date.now(), "0"), { text: "", width: 0 });
});

await test("the brain sits in front of Omi's face on the activity line", () => {
  pulse.resetBrainPulseForTests();
  const idle = "  (•‿•)ᕗ  Omi ready · / for commands";
  assert.equal(stripAnsi(pulse.withBrain(idle, 80, pulse.brainBadge(Date.now(), ""))), " 🧠   (•‿•)ᕗ  Omi ready · / for commands");
  publishActivity({ kind: "thinking", phase: "start" });
  assert.match(pulse.withBrain("  (•‿•)⌨  Omi: on it…", 80, pulse.brainBadge(Date.now(), "")), /^ 🧠⚡ \(•‿•\)⌨/);
  publishActivity({ kind: "thinking", phase: "stop" });
  assert.equal(pulse.withBrain(idle, 80, pulse.brainBadge(Date.now(), "0")), idle, "hidden: the line is untouched");
});

await test("a long activity line still fits one row with the brain in front", () => {
  pulse.resetBrainPulseForTests();
  const cols = 60;
  const long = "  (•‿•)⌨  " + "x".repeat(200);
  for (const on of [false, true]) {
    publishActivity({ kind: "thinking", phase: on ? "start" : "stop" });
    const b = pulse.brainBadge(Date.now(), "");
    const line = pulse.withBrain(long, cols, b);
    const emoji = on ? 2 : 1;                       // each draws one column wider than it counts
    assert.ok(Array.from(stripAnsi(line)).length + emoji <= cols - 1, `fits at ${cols} columns (sparking: ${on})`);
  }
  publishActivity({ kind: "thinking", phase: "stop" });
});

await test("the ctx status line no longer carries the brain", () => {
  const repl = fs.readFileSync(path.join(here, "..", "src", "cli", "repl.mjs"), "utf8");
  assert.match(repl, /statusText: statusBarText\(ctx\.model, ctx\.session, cols - 1\)/);
  assert.match(repl, /activity: withBrain\(activityText \|\| idleActivity\(\), cols\)/);
});

fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
