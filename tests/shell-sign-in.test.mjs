// run_shell and browser sign-ins (vercel login, gh auth login, npm login…).
//
// On 2026-12-18 Omni ran `npx vercel login 2>&1 | Select-Object -Last 20`
// through run_shell. The pipe held the device link back until the command
// ended, and the 120 s timeout killed the CLI that owned the code while the
// user was still signing in, so every link the user got was already dead.
// Each retry made a new code and Vercel then rate-limited the account.
// run_shell now hands these commands back instead of running them.
//
// No test here reaches a real sign-in service: the "vercel" that runs is a
// fake on PATH that only writes a marker file.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "omni-sign-in-"));
process.env.OMNI_HOME = tmpHome;

// A fake `vercel` first on PATH: running it leaves marker.txt behind.
const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-fake-vercel-"));
const marker = path.join(binDir, "marker.txt");
if (process.platform === "win32") {
  fs.writeFileSync(path.join(binDir, "vercel.cmd"), `@echo off\r\necho ran> "${marker}"\r\necho fake vercel ran\r\n`);
} else {
  const sh = path.join(binDir, "vercel");
  fs.writeFileSync(sh, `#!/bin/sh\necho ran > "${marker}"\necho fake vercel ran\n`);
  fs.chmodSync(sh, 0o755);
}
process.env.PATH = binDir + path.delimiter + process.env.PATH;

const tools = await import(pathToFileURL(path.join(root, "src", "tools", "index.mjs")).href);
const { runTool } = tools;

await ok("the fake vercel on PATH does run when called directly (the test can see a run)", async () => {
  const out = await runTool("run_shell", { command: "vercel whoami" });
  assert.match(out, /fake vercel ran/, out);
  assert.ok(fs.existsSync(marker), "marker file missing: the fake didn't run");
  fs.rmSync(marker, { force: true });
});

await ok("run_shell does not run `vercel login`, and says why", async () => {
  const out = await runTool("run_shell", { command: "vercel login" });
  assert.ok(!fs.existsSync(marker), `vercel login ran:\n${out}`);
  assert.match(out, /^NOT RUN:/, out);
  assert.match(out, /browser sign-in/i, out);
  assert.match(out, /own terminal/i, out);
  assert.match(out, /start_process/, out);
  assert.match(out, /don't start it again|do not start it again/i, out);
});

await ok("the exact 2026-12-18 command (npx, 2>&1, Select-Object -Last 20) is not run", async () => {
  const cmd = "npx vercel login 2>&1 | Select-Object -Last 20";
  assert.ok(typeof tools.signInCommand === "function", "signInCommand isn't exported");
  assert.equal(tools.signInCommand(cmd), "vercel login");
  const out = await runTool("run_shell", { command: cmd });
  assert.match(out, /^NOT RUN:/, out);
  assert.match(out, /vercel login/, out);
});

await ok("other browser sign-ins are recognised", async () => {
  const { signInCommand } = tools;
  const cases = {
    "gh auth login": "gh auth login",
    "gh auth login --web -h github.com": "gh auth login",
    "npm login": "npm login",
    "npm adduser": "npm adduser",
    "az login": "az login",
    "gcloud auth login": "gcloud auth login",
    "gcloud auth application-default login": "gcloud auth application-default login",
    "firebase login": "firebase login",
    "npx firebase-tools login": "firebase login",
    "npx wrangler login": "wrangler login",
    "netlify login": "netlify login",
    "npx supabase login": "supabase login",
    "railway login": "railway login",
    "heroku login": "heroku login",
    "fly auth login": "fly auth login",
    "flyctl auth login": "fly auth login",
    "aws sso login --profile dev": "aws sso login",
    "pnpm dlx vercel login": "vercel login",
    "npx -y vercel@latest login": "vercel login",
    "bunx vercel login": "vercel login",
    "vc login": "vercel login",
    "cd app; vercel login": "vercel login",
    "cd app && npx vercel login": "vercel login",
    "& vercel login": "vercel login",
    ".\\node_modules\\.bin\\vercel.cmd login": "vercel login",
  };
  for (const [cmd, want] of Object.entries(cases)) assert.equal(signInCommand(cmd), want, cmd);
});

await ok("ordinary and non-interactive commands are left alone", async () => {
  const { signInCommand } = tools;
  for (const cmd of [
    "npm test",
    "vercel deploy --prod",
    "npx vercel link",
    "npx vercel env pull",
    "vercel whoami",
    "echo vercel login",
    "git log --grep login",
    "git commit -m \"fix vercel login\"",
    "gh pr list",
    "gh auth status",
    "gh auth login --with-token < token.txt",
    "az login --service-principal -u x -p y --tenant z",
    "az login --identity",
    "gcloud auth login --cred-file=key.json",
    "vercel login --token abc",
    "npm run login",
    "node login.js",
  ]) assert.equal(signInCommand(cmd), null, cmd);
});

await ok("an ordinary command still runs through run_shell", async () => {
  const out = await runTool("run_shell", { command: "node -e \"console.log('still runs')\"" });
  assert.match(out, /still runs/, out);
  assert.match(out, /\[exit code: 0\]/, out);
});

await ok("dry_run still reports instead of refusing", async () => {
  const out = await runTool("run_shell", { command: "vercel login", dry_run: true });
  assert.match(out, /^DRY RUN: vercel login/, out);
  assert.ok(!fs.existsSync(marker), "dry_run ran it");
});

fs.rmSync(binDir, { recursive: true, force: true });
fs.rmSync(tmpHome, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
