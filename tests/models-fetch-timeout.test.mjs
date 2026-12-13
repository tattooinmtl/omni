// A provider that never answers /models no longer hangs /model or /provider:
// the list fetch gives up with "timed out" (2026-12-13).
//
// Run: node tests/models-fetch-timeout.test.mjs

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const { listProviderModelDetails } = await import(pathToFileURL(path.join(root, "src/core/provider.mjs")).href);

const hung = [];
const server = http.createServer((req, res) => { hung.push(res); }); // never answers
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const provider = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "k" };

await ok("a /models request that never answers times out", async () => {
  const t0 = Date.now();
  await assert.rejects(listProviderModelDetails(provider, { timeoutMs: 300 }), /timed out/);
  assert.ok(Date.now() - t0 < 5000, "gave up within the limit");
});

await ok("the caller's own stop still wins", async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 100);
  await assert.rejects(listProviderModelDetails(provider, { signal: ac.signal, timeoutMs: 5000 }), (e) => !/timed out/.test(e.message));
});

for (const res of hung) res.destroy();
await new Promise((r) => { server.close(r); server.closeAllConnections(); });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
