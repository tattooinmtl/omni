// The GitHub connection (extensions/github.js, /github).
//
// `gh` is a stand-in that records each call (its arguments and stdin) and
// answers like the real one; nothing reaches GitHub.
//
// Run: node tests/github.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-gh-"));
const LOG = path.join(tmp, "calls.jsonl");
const fake = path.join(tmp, "gh.mjs");
fs.writeFileSync(fake, `
import fs from "node:fs";
const a = process.argv.slice(2);
let input = "";
if (!process.stdin.isTTY) { try { input = fs.readFileSync(0, "utf8"); } catch {} }
fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ a, input, cwd: process.cwd(), prompt: process.env.GH_PROMPT_DISABLED }) + "\\n");
const mode = process.env.FAKE_GH_MODE || "ok";
const out = (s) => process.stdout.write(typeof s === "string" ? s : JSON.stringify(s));
if (mode === "logged-out") { process.stderr.write("You are not logged into any GitHub hosts. To log in, run: gh auth login\\n"); process.exit(1); }
const [x, y] = a;
if (x === "auth" && y === "status") { process.stderr.write("github.com\\n  ✓ Logged in to github.com account octo (keyring)\\n  - Token: gho_SECRETSECRET\\n  - Token scopes: 'repo', 'workflow'\\n"); process.exit(0); }
if (x === "repo" && y === "view") {
  if (process.cwd().includes("norepo")) { process.stderr.write("no git remotes found\\n"); process.exit(1); }
  out({ nameWithOwner: "octo/site", url: "https://github.com/octo/site", visibility: "PRIVATE", defaultBranchRef: { name: "main" }, description: "A site", stargazerCount: 3, pushedAt: "2026-11-28T10:00:00Z", name: "site" }); process.exit(0);
}
if (x === "repo" && y === "create") { out("https://github.com/octo/" + a[2] + "\\n"); process.exit(0); }
if (x === "pr" && y === "list") { out([{ number: 7, title: "Add logo", headRefName: "logo", author: { login: "octo" }, isDraft: false, url: "https://github.com/octo/site/pull/7" }]); process.exit(0); }
if (x === "pr" && y === "view") { out({ number: 7, title: "Add logo", state: "OPEN", body: "the body", url: "u", headRefName: "logo", baseRefName: "main", mergeable: "MERGEABLE", reviewDecision: "", statusCheckRollup: [{ name: "test", conclusion: "SUCCESS" }] }); process.exit(0); }
if (x === "pr" && y === "create") { out("Creating pull request\\nhttps://github.com/octo/site/pull/8\\n"); process.exit(0); }
if (x === "pr" && y === "merge") { out("✓ Merged pull request #7\\n"); process.exit(0); }
if ((x === "pr" || x === "issue") && y === "comment") { out("https://github.com/octo/site/issues/7#issuecomment-1\\n"); process.exit(0); }
if (x === "issue" && y === "create") { out("https://github.com/octo/site/issues/9\\n"); process.exit(0); }
if (x === "issue" && y === "list") { out([]); process.exit(0); }
if (x === "run" && y === "list") { out([{ databaseId: 1, displayTitle: "CI", status: "completed", conclusion: "success", workflowName: "test", headBranch: "main", url: "r" }]); process.exit(0); }
process.stderr.write("unknown command " + a.join(" ")); process.exit(1);
`);

const gh = await import(pathToFileURL(path.join(root, "extensions/github.js")).href);
const { planModeAllows } = await import(pathToFileURL(path.join(root, "src/core/permission-mode.mjs")).href);
gh._setGh([process.execPath, fake]);
const tool = gh.default.impl.github;
const calls = () => { try { return fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const reset = () => fs.rmSync(LOG, { force: true });
const asker = (answer) => { const asked = []; return { asked, ctx: { sessionKind: "main", confirmTool: async (t, s) => { asked.push(`${t}: ${s}`); return answer; } } }; };

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}

await ok("status says who is logged in and which repository this folder is, never the token", async () => {
  const out = await tool({ action: "status" }, {});
  assert.match(out, /^Logged in to GitHub as octo through gh \(scopes 'repo', 'workflow'\)\.\nthis folder is octo\/site \(private, default branch main\): https:\/\/github\.com\/octo\/site\.$/);
  assert.doesNotMatch(out, /gho_/);
  assert.equal(calls()[0].prompt, "1", "gh never stops to prompt");
});

// What others wrote on GitHub comes back marked as outside content.
const unfence = (s) => { const m = /^\[untrusted content from github\.com begins[^\n]*\]\n([\s\S]*)\n\[untrusted content from github\.com ends\]$/.exec(s); assert.ok(m, `not fenced: ${s}`); return m[1]; };

await ok("reads run without asking: PRs, a PR with its checks, runs, an empty issue list", async () => {
  assert.match(unfence(await tool({ action: "pr_list" }, {})), /^#7 Add logo \(logo\) by octo https:\/\/github\.com\/octo\/site\/pull\/7$/);
  assert.match(await tool({ action: "pr_view", number: 7 }, {}), /#7 Add logo \[OPEN\] logo → main u\nmergeable: MERGEABLE · review: none\nchecks: test: SUCCESS\n\nthe body/);
  assert.match(unfence(await tool({ action: "run_list", repo: "octo/site" }, {})), /^test: CI \(main\) completed\/success r$/);
  assert.equal(unfence(await tool({ action: "issue_list" }, {})), "(none)");
  for (const a of ["status", "pr_list", "pr_view", "issue_list", "issue_view", "repo_view", "repo_list", "run_list"]) assert.equal(planModeAllows("github", { action: a }), true, a);
  for (const a of ["repo_create", "pr_create", "pr_merge", "issue_create", "pr_comment", "issue_comment"]) assert.equal(planModeAllows("github", { action: a }), false, a);
});

await ok("creating a repository asks first, is private by default, and pushes this folder", async () => {
  const proj = path.join(tmp, "norepo-site");
  fs.mkdirSync(proj);
  const prev = process.cwd();
  process.chdir(proj);
  try {
    reset();
    assert.match(await tool({ action: "repo_create", name: "site2" }, asker("n").ctx), /did not want that done on GitHub/);
    assert.equal(calls().filter((c) => c.a[1] === "create").length, 0, "nothing created on no");
    const yes = asker("y");
    const out = await tool({ action: "repo_create", name: "site2", description: "My site" }, yes.ctx);
    assert.match(yes.asked[0], /^github: create the private GitHub repository site2 from .*norepo-site, pushing its commits — "My site"$/);
    assert.match(out, /^Created site2 \(private\): https:\/\/github\.com\/octo\/site2$/);
    const create = calls().find((c) => c.a[1] === "create").a;
    assert.deepEqual(create.slice(0, 4), ["repo", "create", "site2", "--private"]);
    assert.ok(create.includes("--push") && create.includes("--source") && create[create.indexOf("--remote") + 1] === "origin");
    const pub = asker("y");
    await tool({ action: "repo_create", name: "open-thing", public: true, source: "false" }, pub.ctx);
    assert.match(pub.asked[0], /create the PUBLIC GitHub repository open-thing$/);
    assert.ok(!calls().at(-1).a.includes("--source"));
  } finally { process.chdir(prev); }
  assert.match(await tool({ action: "repo_create", name: "site3" }, asker("y").ctx), /already has a GitHub repository as its remote/);
});

await ok("a PR, an issue and comments ask first and send their text on stdin", async () => {
  reset();
  const a = asker("y");
  assert.match(await tool({ action: "pr_create", title: "Add the logo", body: "Made with `image_generate`.\nLine 2 — \"quoted\"", base: "main", head: "logo" }, a.ctx), /^Opened https:\/\/github\.com\/octo\/site\/pull\/8$/);
  assert.match(a.asked[0], /^github: open a pull request from logo into main: "Add the logo"$/);
  const pr = calls().find((c) => c.a[1] === "create");
  assert.equal(pr.input, "Made with `image_generate`.\nLine 2 — \"quoted\"");
  assert.ok(pr.a.includes("--body-file") && pr.a[pr.a.indexOf("--body-file") + 1] === "-");
  await tool({ action: "issue_create", title: "Broken link", body: "on /about", labels: ["bug"] }, a.ctx);
  await tool({ action: "issue_comment", number: 9, body: "fixed in #8" }, a.ctx);
  assert.equal(calls().at(-1).input, "fixed in #8");
  assert.equal(a.asked.length, 3);
});

await ok("merging asks with the method, and a sub-agent or a run with no one to ask can't change GitHub", async () => {
  const a = asker("y");
  assert.match(await tool({ action: "pr_merge", number: 7, method: "squash", delete_branch: true }, a.ctx), /^Merged #7\./);
  assert.match(a.asked[0], /MERGE pull request #7 \(squash, deleting its branch\)/);
  assert.match(await tool({ action: "pr_merge", number: 7 }, { sessionKind: "subagent", confirmTool: async () => "y" }), /only the main conversation can change GitHub/);
  assert.match(await tool({ action: "issue_create", title: "x" }, {}), /needs the user's OK, and there is no one to ask/);
});

await ok("bad names are refused before gh runs; logged out and not installed say how to fix it", async () => {
  reset();
  assert.match(await tool({ action: "repo_create", name: "bad name; rm -rf" }, asker("y").ctx), /name "bad name; rm -rf" isn't valid/);
  assert.match(await tool({ action: "pr_create", title: "x", base: "main; evil" }, asker("y").ctx), /base "main; evil" isn't valid/);
  assert.equal(calls().length, 0);
  process.env.FAKE_GH_MODE = "logged-out";
  try { assert.match(await tool({ action: "status" }, {}), /gh is not logged in\. Run gh auth login/); }
  finally { delete process.env.FAKE_GH_MODE; }
  gh._setGh([path.join(tmp, "no-such-gh.exe")]);
  try { assert.match(await tool({ action: "pr_list" }, {}), /not installed\. Install it with: winget install GitHub\.cli/); }
  finally { gh._setGh([process.execPath, fake]); }
});

try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
