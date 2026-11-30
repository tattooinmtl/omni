// findOnPath / findAllOnPath: the PATH scan that replaced spawning `which`,
// which Termux doesn't ship (so every tool read as "not installed" there).
// Plus the Android-safe CPU count and name from hardware-profile.
//
// The PATH used is made of relative folders inside a temp dir, so the Unix
// scan runs on any host, Windows included.
//
// Run: node tests/find-on-path.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findOnPath, findAllOnPath } from "../src/local/find-on-path.mjs";
import { logicalCpuCount, cpuNameFrom } from "../src/local/hardware-profile.mjs";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-find-on-path-"));
const cwd = process.cwd();
process.chdir(tmp);
for (const d of ["a", "b", "c"]) fs.mkdirSync(d);
const tool = (dir, name, mode = 0o755) => { fs.writeFileSync(path.join(dir, name), "#!/bin/sh\n"); fs.chmodSync(path.join(dir, name), mode); };
tool("b", "rg");
tool("c", "rg");
fs.mkdirSync(path.join("a", "fd")); // a folder named like the tool is not the tool
tool("c", "fd");
const env = { PATH: "a:b:c:b" };
const linux = { env, platform: "linux" };

await ok("finds a tool on PATH without spawning anything (Termux has no `which`)", () => {
  assert.equal(findOnPath("rg", linux), path.join("b", "rg"));
});

await ok("lists every match in PATH order, each once", () => {
  assert.deepEqual(findAllOnPath("rg", linux), [path.join("b", "rg"), path.join("c", "rg")]);
});

await ok("a folder with the tool's name is skipped", () => {
  assert.deepEqual(findAllOnPath("fd", linux), [path.join("c", "fd")]);
});

await ok("nothing found is null / empty, never a throw", () => {
  assert.equal(findOnPath("jq", linux), null);
  assert.deepEqual(findAllOnPath("", linux), []);
  assert.deepEqual(findAllOnPath("jq", { env: {}, platform: "linux" }), []);
});

if (process.platform !== "win32") {
  await ok("a file without the execute bit doesn't count", () => {
    tool("a", "jq", 0o644);
    tool("c", "jq");
    assert.equal(findOnPath("jq", linux), path.join("c", "jq"));
  });
}

await ok("CPU count: os.cpus() when it has entries", () => {
  assert.equal(logicalCpuCount({ cpus: [{}, {}, {}, {}], parallelism: 2, cpuinfo: "" }), 4);
});

await ok("CPU count on Android: empty os.cpus() falls back, never 0", () => {
  assert.equal(logicalCpuCount({ cpus: [], parallelism: 8, cpuinfo: "" }), 8);
  const cpuinfo = "processor\t: 0\nBogoMIPS\t: 38.40\n\nprocessor\t: 1\n\nprocessor\t: 2\n";
  assert.equal(logicalCpuCount({ cpus: [], parallelism: 0, cpuinfo }), 3);
  assert.equal(logicalCpuCount({ cpus: [], parallelism: 0, cpuinfo: "" }), 1);
});

await ok("CPU name: os.cpus() model, else /proc/cpuinfo (x86 and ARM keys)", () => {
  assert.equal(cpuNameFrom({ cpus: [{ model: "AMD Ryzen 7 5700U" }], cpuinfo: "" }), "AMD Ryzen 7 5700U");
  assert.equal(cpuNameFrom({ cpus: [], cpuinfo: "processor : 0\nmodel name : Intel(R) Core(TM) i5\n" }), "Intel(R) Core(TM) i5");
  assert.equal(cpuNameFrom({ cpus: [], cpuinfo: "processor\t: 0\nHardware\t: Qualcomm SM8550\n" }), "Qualcomm SM8550");
  assert.equal(cpuNameFrom({ cpus: [{ model: "unknown" }], cpuinfo: "" }), null);
});

process.chdir(cwd);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
