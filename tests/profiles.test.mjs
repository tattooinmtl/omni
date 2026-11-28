// Profiles: separate Omni homes (src/core/profiles.mjs, bin/omni.mjs, /profile).
//
// Everything happens under a temporary home: the real one is never touched.
//
// Run: node tests/profiles.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const base = fs.mkdtempSync(path.join(os.tmpdir(), "omni-profiles-"));
const prof = await import(pathToFileURL(path.join(root, "src/core/profiles.mjs")).href);

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}

await ok("--profile is taken out of the arguments and points the home at the profile", () => {
  const env = { OMNI_HOME: base };
  const argv = ["-p", "--profile", "Work", "hello"];
  assert.equal(prof.applyProfileArg(argv, env), "work");
  assert.deepEqual(argv, ["-p", "hello"]);
  assert.equal(env.OMNI_HOME, path.join(base, "profiles", "work"));
  assert.equal(env.OMNI_PROFILE_BASE, base);
  assert.equal(env.OMNI_PROFILE, "work");
  assert.ok(fs.existsSync(env.OMNI_HOME), "made on first use");
  const env2 = { OMNI_HOME: base };
  const argv2 = ["--profile=side"];
  assert.equal(prof.applyProfileArg(argv2, env2), "side");
  assert.deepEqual(argv2, []);
  assert.equal(prof.applyProfileArg(["x"], {}), null);
});

await ok("names are checked", () => {
  assert.throws(() => prof.checkName("../evil"), /1 to 32 letters/);
  assert.throws(() => prof.checkName(""), /1 to 32 letters/);
  assert.throws(() => prof.checkName("default"), /means no profile/);
  assert.throws(() => prof.applyProfileArg(["--profile", "a b"], { OMNI_HOME: base }), /1 to 32 letters/);
  assert.equal(prof.checkName("Client_2"), "client_2");
});

await ok("create (optionally with a copy of the settings), list, and delete", () => {
  fs.writeFileSync(path.join(base, "settings.json"), JSON.stringify({ defaultModel: "x/y" }));
  const r = prof.createProfile("copied", { copySettings: true, base });
  assert.equal(r.copied, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, "settings.json"), "utf8")).defaultModel, "x/y");
  assert.throws(() => prof.createProfile("copied", { base }), /already exists/);
  const list = prof.listProfiles(base);
  assert.deepEqual(list.map((p) => [p.name, p.configured]), [["copied", true], ["side", false], ["work", false]]);
  assert.throws(() => prof.deleteProfile("work", { base, current: "work" }), /the one in use/);
  prof.deleteProfile("side", { base, current: null });
  assert.equal(fs.existsSync(path.join(base, "profiles", "side")), false);
  assert.throws(() => prof.deleteProfile("side", { base, current: null }), /no profile side/);
});

const omni = (args, env = {}) => spawnSync(process.execPath, [path.join(root, "bin", "omni.mjs"), ...args], {
  encoding: "utf8", timeout: 60_000, env: { ...process.env, OMNI_HOME: base, OMNI_PROFILE: "", OMNI_PROFILE_BASE: "", ...env },
});

await ok("omni profile list / create / delete from the command line", () => {
  let r = omni(["profile", "list"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\* default\s+/m);
  assert.match(r.stdout, /^  copied\s+/m);
  r = omni(["--profile", "work", "profile", "list"]);
  assert.match(r.stdout, /^\* work\s+/m, "the profile in use is starred");
  r = omni(["profile", "create", "fresh"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /made profile fresh/);
  r = omni(["profile", "delete", "fresh"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /for good\. Run: omni profile delete fresh --yes/);
  assert.ok(fs.existsSync(path.join(base, "profiles", "fresh")), "not deleted without --yes");
  r = omni(["profile", "delete", "fresh", "--yes"]);
  assert.equal(r.status, 0);
  assert.equal(fs.existsSync(path.join(base, "profiles", "fresh")), false);
  r = omni(["--profile", "../x", "profile", "list"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /omni: a profile name is/);
});

await ok("a job scheduled under a profile runs under it", async () => {
  process.env.OMNI_HOME = path.join(base, "profiles", "copied");
  process.env.OMNI_PROFILE = "copied";
  process.env.OMNI_SCHEDULER = "none";
  const sched = await import(pathToFileURL(path.join(root, "src/core/scheduler.mjs")).href + "?profile");
  const { job } = sched.addJobFrom({ when: "daily 09:00", prompt: "check" }, { home: process.env.OMNI_HOME });
  assert.equal(job.profile, "copied");
  const tr = sched.taskSchedulerArgs(job)[sched.taskSchedulerArgs(job).indexOf("/TR") + 1];
  assert.match(tr, new RegExp(`schedule run ${job.id} --profile copied$`));
  delete process.env.OMNI_PROFILE;
  const { job: plain } = sched.addJobFrom({ when: "daily 09:00", prompt: "check" }, { home: process.env.OMNI_HOME });
  assert.equal(plain.profile, undefined);
  assert.match(sched.taskSchedulerArgs(plain).at(sched.taskSchedulerArgs(plain).indexOf("/TR") + 1), new RegExp(`schedule run ${plain.id}$`));
});

try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
