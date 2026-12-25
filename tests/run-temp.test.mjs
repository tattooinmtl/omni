// The test run's own cleaning (_run-temp.mjs): folders and forgotten servers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { startRunTemp, programsIn } from "./_run-temp.mjs";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "omni-rt-"));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

const server = (dir) => {
  const js = path.join(dir, "server.mjs");
  fs.writeFileSync(js, "setInterval(() => {}, 1000);");
  const p = spawn(process.execPath, [js], { detached: true, stdio: "ignore", windowsHide: true });
  p.unref();
  return p.pid;
};
const outside = server(base);
const run = startRunTemp(base);

test("a suite gets a temp folder of its own, and it goes when the suite ends", () => {
  const s = run.suite();
  const r = spawnSync(process.execPath, ["-e", "const fs=require('fs'),os=require('os'),p=require('path');const d=fs.mkdtempSync(p.join(os.tmpdir(),'x-'));fs.writeFileSync(p.join(d,'ro'),'1');fs.chmodSync(p.join(d,'ro'),0o444);console.log(d)"], { env: { ...process.env, ...s.env }, encoding: "utf8" });
  const made = r.stdout.trim();
  assert.equal(path.dirname(made), s.env.TEMP);
  assert.ok(fs.existsSync(made));
  assert.ok(s.done());
  assert.ok(!fs.existsSync(made), "read-only files too");
});

test("a server a suite forgot is stopped at the end; one from elsewhere is not", () => {
  const pid = server(run.suite().env.TEMP);
  assert.deepEqual(programsIn(run.dir).map((p) => p.pid), [pid]);
  const { gone, stopped } = run.end();
  assert.ok(gone);
  assert.deepEqual(stopped.map((p) => p.pid), [pid]);
  assert.ok(alive(outside));
});

test("the next run clears what a stopped run left; a run still going is left alone", () => {
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const left = path.join(base, `omni-t-${dead}-abcdef`), going = path.join(base, `omni-t-${process.ppid}-abcdef`), mine = path.join(base, "omni-t-notes");
  for (const d of [left, going, mine]) fs.mkdirSync(d);
  const again = startRunTemp(base);
  assert.ok(!fs.existsSync(left) && fs.existsSync(going) && fs.existsSync(mine));
  again.end();
});

process.kill(outside);
process.on("exit", () => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* the run's folder goes anyway */ } });
console.log(`\n${n} passed`);
