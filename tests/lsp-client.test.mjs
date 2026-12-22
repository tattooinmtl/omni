// The LSP client (src/integrations/lsp.mjs) against a small language server
// of this test's own: a rename works on the files as they are now, and a
// server that never answers is not reported as "looks clean".
//
// Run: node tests/lsp-client.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "omni-lsp-"));
process.env.OMNI_HOME = path.join(work, "home");
const { lspRenamePlan, lspRequest } = await import(pathToFileURL(path.join(root, "src/integrations/lsp.mjs")).href);

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}

// Knows only the documents the client sent. Renames the word at the position
// in every open document. Publishes diagnostics unless the text says SILENT.
fs.writeFileSync(path.join(work, "server.mjs"), `
let buf = Buffer.alloc(0);
const docs = new Map();
const send = (o) => { const s = JSON.stringify(o); process.stdout.write("Content-Length: " + Buffer.byteLength(s) + "\\r\\n\\r\\n" + s); };
process.stdin.on("data", (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const h = buf.indexOf("\\r\\n\\r\\n"); if (h < 0) return;
    const n = Number(/Content-Length: (\\d+)/.exec(buf.subarray(0, h).toString())[1]);
    if (buf.length < h + 4 + n) return;
    const m = JSON.parse(buf.subarray(h + 4, h + 4 + n).toString()); buf = buf.subarray(h + 4 + n);
    if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { capabilities: { renameProvider: true, ...(process.argv[2] === "pull" ? { diagnosticProvider: {} } : {}) } } });
    else if (m.method === "textDocument/diagnostic") send({ jsonrpc: "2.0", id: m.id, result: { kind: "full", items: /BROKEN/.test(docs.get(m.params.textDocument.uri)) ? [{ severity: 1, message: "asked and told", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] : [] } });
    else if (m.method === "textDocument/didClose") docs.delete(m.params.textDocument.uri);
    else if (m.method === "textDocument/didOpen") {
      const { uri, text } = m.params.textDocument; docs.set(uri, text);
      if (!/SILENT/.test(text)) setTimeout(() => send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: {
        // Servers may spell the drive their own way.
        uri: uri.replace(/^file:\\/\\/\\/([A-Z]):/, (_, d) => "file:///" + d.toLowerCase() + "%3A"),
        diagnostics: /BROKEN/.test(text) ? [{ severity: 1, message: "it is broken", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] : [] } }), /SLOW/.test(text) ? 2500 : 20);
    } else if (m.method === "textDocument/rename") {
      const line = docs.get(m.params.textDocument.uri).split("\\n")[m.params.position.line];
      const word = /^\\w+/.exec(line.slice(m.params.position.character))[0];
      const changes = {};
      for (const [uri, text] of docs) text.split("\\n").forEach((l, i) => { for (const f of l.matchAll(new RegExp("\\\\b" + word + "\\\\b", "g"))) (changes[uri] ??= []).push({ range: { start: { line: i, character: f.index }, end: { line: i, character: f.index + word.length } }, newText: m.params.newName }); });
      send({ jsonrpc: "2.0", id: m.id, result: { changes } });
    } else if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, result: null });
  }
});
`);
process.env.OMNI_LSP_PYTHON = "node server.mjs";
process.chdir(work);

await ok("a rename uses the current text of every file the server has open", async () => {
  fs.writeFileSync("a.py", "def total(): pass\n");
  fs.writeFileSync("b.py", "from a import total\ntotal()\n");
  await lspRequest({ action: "hover", path: "a.py", line: 1 });
  await lspRequest({ action: "hover", path: "b.py", line: 1 });
  // Edited since: every position in b.py moved.
  fs.writeFileSync("b.py", "# a new first line\n# and a second\nfrom a import total\ntotal()\n");
  fs.utimesSync("b.py", new Date(), new Date(Date.now() + 5000));
  const plan = await lspRenamePlan({ path: "a.py", line: 1, character: 5, newName: "sum_all" });
  const b = plan.files.find((f) => f.relPath === "b.py");
  assert.equal(b.newContent, "# a new first line\n# and a second\nfrom a import sum_all\nsum_all()\n");
  assert.equal(plan.files.find((f) => f.relPath === "a.py").newContent, "def sum_all(): pass\n");
});

await ok("a file deleted since is closed, not renamed in", async () => {
  fs.rmSync("b.py");
  const plan = await lspRenamePlan({ path: "a.py", line: 1, character: 5, newName: "again" });
  assert.deepEqual(plan.files.map((f) => f.relPath), ["a.py"]);
});

await ok("diagnostics: found, clean, slow to come, and none at all are told apart", async () => {
  fs.writeFileSync("broken.py", "BROKEN\n");
  fs.writeFileSync("fine.py", "x = 1\n");
  fs.writeFileSync("slow.py", "BROKEN SLOW\n");
  fs.writeFileSync("silent.py", "SILENT\n");
  const diag = (p) => lspRequest({ action: "diagnostics", path: p });
  assert.match(await diag("broken.py"), /error 1:1 it is broken/);
  assert.match(await diag("fine.py"), /looks clean/);
  assert.match(await diag("slow.py"), /error 1:1 it is broken/);
  const silent = await diag("silent.py");
  assert.doesNotMatch(silent, /looks clean/);
  assert.match(silent, /sent no diagnostics/);
  // Fixed since: the old answer is not the new one.
  fs.writeFileSync("slow.py", "x = 1 # SLOW\n");
  fs.utimesSync("slow.py", new Date(), new Date(Date.now() + 5000));
  assert.match(await diag("slow.py"), /looks clean/);
});

await ok("a server that only answers when asked is asked", async () => {
  process.env.OMNI_LSP_GO = "node server.mjs pull";
  fs.writeFileSync("bad.go", "BROKEN SILENT\n");
  fs.writeFileSync("good.go", "SILENT\n");
  assert.match(await lspRequest({ action: "diagnostics", path: "bad.go" }), /asked and told/);
  assert.match(await lspRequest({ action: "diagnostics", path: "good.go" }), /looks clean/);
});

process.chdir(root);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
