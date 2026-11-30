import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.OMNI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "omni-feedback-"));

const { buildFeedbackIssue, newIssueUrl, runFeedbackCommand, FEEDBACK_REPO } = await import("../src/cli/feedback-cmd.mjs");
const { findCommand } = await import("../src/cli/commands.mjs");

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); pass++; }
  catch (err) { console.error(`  ✗ ${name}:`, err.message); fail++; }
}

const env = { version: "9.9.9", os: "win32 10 (x64)", node: "v22.0.0", model: "m1 (Prov)" };
const quiet = () => { const l = console.log, e = console.error; console.log = console.error = () => {}; return () => { console.log = l; console.error = e; }; };

console.log("\n/feedback:");

await test("registered as /feedback with /bug alias", () => {
  assert.equal(findCommand("feedback")?.name, "feedback");
  assert.equal(findCommand("bug")?.name, "feedback");
});

await test("builds a bug issue with environment, no secrets", () => {
  const i = buildFeedbackIssue("the footer flickers\nwhen resizing", env);
  assert.equal(i.label, "bug");
  assert.equal(i.title, "[feedback] the footer flickers");
  assert.match(i.body, /when resizing/);
  assert.match(i.body, /Omni: 9\.9\.9/);
  assert.match(i.body, /Model: m1 \(Prov\)/);
});

await test("'idea' prefix files an enhancement; empty text is rejected", () => {
  const i = buildFeedbackIssue("idea: dark theme toggle", env);
  assert.equal(i.label, "enhancement");
  assert.equal(i.title, "[feedback] dark theme toggle");
  assert.equal(buildFeedbackIssue("   ", env), null);
  assert.equal(buildFeedbackIssue("idea", env), null);
});

await test("long titles are trimmed", () => {
  const i = buildFeedbackIssue("x".repeat(300), env);
  assert.ok(i.title.length <= "[feedback] ".length + 80);
});

await test("browser URL targets the Omni repo with title/body/label encoded", () => {
  const u = new URL(newIssueUrl({ title: "a & b", body: "c=d #1", label: "bug" }));
  assert.equal(u.pathname, `/${FEEDBACK_REPO}/issues/new`);
  assert.equal(u.searchParams.get("title"), "a & b");
  assert.equal(u.searchParams.get("body"), "c=d #1");
  assert.equal(u.searchParams.get("labels"), "bug");
});

await test("creates the issue through gh when logged in", async () => {
  const calls = []; let opened = null;
  const gh = (args) => { calls.push(args); return args[0] === "auth" ? { status: 0, stdout: "", stderr: "" } : { status: 0, stdout: `https://github.com/${FEEDBACK_REPO}/issues/42\n`, stderr: "" }; };
  const restore = quiet();
  const r = await runFeedbackCommand({}, "it crashed", { gh, openUrl: (u) => { opened = u; }, env });
  restore();
  assert.equal(r.via, "gh");
  assert.equal(r.url, `https://github.com/${FEEDBACK_REPO}/issues/42`);
  assert.equal(opened, null);
  const create = calls.find((a) => a[0] === "issue");
  assert.deepEqual(create.slice(0, 4), ["issue", "create", "-R", FEEDBACK_REPO]);
  assert.ok(create.includes("--label") && create.includes("bug"));
});

await test("retries without a label when gh refuses it (non-maintainer)", async () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === "auth") return { status: 0, stdout: "", stderr: "" };
    if (args.includes("--label")) return { status: 1, stdout: "", stderr: "could not add label: 'bug' not found" };
    return { status: 0, stdout: `https://github.com/${FEEDBACK_REPO}/issues/7`, stderr: "" };
  };
  const restore = quiet();
  const r = await runFeedbackCommand({}, "oops", { gh, openUrl: () => {}, env });
  restore();
  assert.equal(r.via, "gh");
  assert.equal(calls.filter((a) => a[0] === "issue").length, 2);
});

await test("falls back to a prefilled browser page without gh", async () => {
  let opened = null;
  const gh = () => ({ status: -1, stdout: "", stderr: "spawn gh ENOENT" });
  const restore = quiet();
  const r = await runFeedbackCommand({}, "no gh here", { gh, openUrl: (u) => { opened = u; }, env });
  restore();
  assert.equal(r.via, "browser");
  assert.equal(opened, r.url);
  assert.equal(new URL(opened).searchParams.get("title"), "[feedback] no gh here");
});

await test("empty /feedback prints usage and sends nothing", async () => {
  let called = false;
  const restore = quiet();
  const r = await runFeedbackCommand({}, "", { gh: () => { called = true; return { status: 0 }; }, openUrl: () => { called = true; }, env });
  restore();
  assert.equal(r.ok, false);
  assert.equal(called, false);
});

console.log(`\n  ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
