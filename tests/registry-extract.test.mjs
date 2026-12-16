// A package from the registry is unpacked into a temp folder, then copied into
// Omni's install. The copy follows links, so a package holding a symlink or
// junction (to ~/.ssh, say) would pull that file in. assertExtractedTreeSafe
// refuses such a package before anything is copied.
// Run: node tests/registry-extract.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.OMNI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "omni-reg-extract-home-"));
const { assertExtractedTreeSafe } = await import("../src/integrations/registry.mjs");

let pass = 0, fail = 0, skip = 0;
async function test(label, fn) {
  try {
    const r = await fn();
    if (r === "skip") { console.log(`  SKIP ${label}`); skip++; }
    else { console.log(`  ✓ ${label}`); pass++; }
  } catch (e) { console.log(`  ✗ ${label}\n    ${e.message}`); fail++; }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-reg-extract-"));
const outside = path.join(tmp, "outside");
fs.mkdirSync(outside);
fs.writeFileSync(path.join(outside, "secret.txt"), "not yours");

function makePkg(name) {
  const d = path.join(tmp, name);
  fs.mkdirSync(path.join(d, "pkg", "lib"), { recursive: true });
  fs.writeFileSync(path.join(d, "pkg", "omni-pkg.json"), '{"name":"x","type":"skill"}');
  fs.writeFileSync(path.join(d, "pkg", "SKILL.md"), "# x");
  fs.writeFileSync(path.join(d, "pkg", "lib", "a.txt"), "a");
  return d;
}

console.log("\n[registry-extract] unpacked packages hold only plain files and folders");

await test("a package of plain files and folders passes", () => {
  assertExtractedTreeSafe(makePkg("plain"));
});

await test("a folder link (junction) anywhere in the package is refused", () => {
  const d = makePkg("junction");
  // "junction" needs no admin rights on Windows; elsewhere it is a symlink.
  fs.symlinkSync(outside, path.join(d, "pkg", "lib", "escape"), "junction");
  assert.throws(() => assertExtractedTreeSafe(d), /link \(pkg[\\/]lib[\\/]escape\)/);
});

await test("a file symlink is refused", () => {
  const d = makePkg("filelink");
  try {
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(d, "pkg", "SKILL2.md"), "file");
  } catch (e) {
    if (e.code === "EPERM") return "skip"; // Windows without Developer Mode can't make file symlinks
    throw e;
  }
  assert.throws(() => assertExtractedTreeSafe(d), /link \(pkg[\\/]SKILL2\.md\)/);
});

fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(process.env.OMNI_HOME, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed${skip ? `, ${skip} skipped` : ""}`);
process.exitCode = fail ? 1 : 0;
