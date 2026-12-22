// The code index (integrations/rag.mjs): a file it skips (too big, binary)
// used to look changed at every search, so each one rebuilt the whole index.
//
// Run: node tests/rag-index.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
function ok(label, fn) {
  try { fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-rag-"));
process.env.OMNI_HOME = path.join(tmp, "home");
const work = path.join(tmp, "work");
fs.mkdirSync(work, { recursive: true });
process.chdir(work);
const rag = await import(pathToFileURL(path.join(root, "src/integrations/rag.mjs")).href);

fs.writeFileSync("a.js", "function walrusCounter() { return 1; }\n");
fs.writeFileSync("big.json", "x".repeat(3 * 1024 * 1024));
fs.writeFileSync("odd.txt", "a\0b");

ok("files the index skips don't make it stale", () => {
  assert.equal(rag.buildIndex().files, 1);
  assert.equal(rag.indexStatus().stale, 0);
  const first = rag.indexStatus().builtAt;
  assert.equal(rag.searchIndex("walrusCounter")[0].file, "a.js");
  assert.equal(rag.indexStatus().builtAt, first, "a search doesn't rebuild it");
  assert.equal(rag.indexStatus().files, 1, "skipped files aren't counted as indexed");
});

ok("a skipped file that changed, a new one and a deleted one are still noticed", () => {
  fs.writeFileSync("odd.txt", "now it is plain text about narwhals\n");
  fs.utimesSync("odd.txt", new Date(), new Date(Date.now() + 5000));
  assert.equal(rag.indexStatus().stale, 1);
  assert.equal(rag.searchIndex("narwhals")[0].file, "odd.txt");
  fs.rmSync("big.json");
  assert.equal(rag.indexStatus().stale, 1);
  fs.writeFileSync("new.md", "pangolin\n");
  assert.equal(rag.searchIndex("pangolin")[0].file, "new.md");
  assert.equal(rag.indexStatus().stale, 0);
});

ok("words with accents are found whole", () => {
  assert.deepEqual(rag.tokenize("Détecté à l'été"), ["détecté", "été"]);
  assert.deepEqual(rag.tokenize("détecterÉcran"), ["détecterécran", "détecter", "écran"]);
  assert.deepEqual(rag.tokenize("walrusCounter2 my_var"), ["walruscounter2", "walrus", "counter2", "my_var", "my", "var"]);
  fs.writeFileSync("notes.md", "Le câblage est détecté.\n");
  assert.equal(rag.searchIndex("détecté")[0].file, "notes.md");
});

ok("source folders named agent, bin, site or env are indexed; generated ones are not", () => {
  const put = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${f.replace(/\W/g, "")} puffin\n`); };
  for (const f of ["src/agent/a.js", "bin/cli.js", "src/site/s.js", "env/prod.js"]) put(f);
  for (const f of ["net/bin/x.json", "net/app.csproj", "py/env/pyvenv.cfg", "py/env/lib.py", "omni/agent/settings.json", "site/index.html"]) put(f);
  const got = rag.searchIndex("puffin", 20).map((h) => h.file).sort();
  assert.deepEqual(got, ["bin/cli.js", "env/prod.js", "src/agent/a.js", "src/site/s.js"]);
});

process.chdir(root);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
