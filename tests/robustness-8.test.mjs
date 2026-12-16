// Small robustness fixes.
//
//  - The MCP sign-in callback server built `new URL(req.url)` unguarded: a
//    request target that isn't a path ("//[") threw inside the handler and
//    took Omni down. It answers 400 now, and the sign-in still completes.
//  - When the terminal went away without a SIGHUP (a console host that
//    exits, a closed pipe), the next write failed with EPIPE and, with no
//    handler, crashed Omni (exit 1) without its cleanup. It now runs the
//    SIGHUP cleanup and exits 129.
//
// Run: node tests/robustness-8.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-robust8-"));
process.env.OMNI_HOME = home;
const auth = await import(pathToFileURL(path.join(root, "src/integrations/mcp-auth.mjs")).href);
const mcp = await import(pathToFileURL(path.join(root, "src/integrations/mcp.mjs")).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A raw request with any target, so it isn't normalized by a client.
function rawGet(port, target) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1", () => sock.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`));
    let data = "";
    sock.on("data", (d) => { data += d; });
    sock.on("end", () => resolve(data));
    sock.on("error", reject);
  });
}

await ok("a malformed callback request gets a 400 and the sign-in still completes", async () => {
  let authUrl = null;
  const tokenFetch = async () => new Response(JSON.stringify({ access_token: "tok", token_type: "Bearer", expires_in: 3600 }), { status: 200, headers: { "content-type": "application/json" } });
  const signIn = auth.oauthSignIn("svc", "https://mcp.example.test/mcp", {
    meta: { issuer: "https://auth.example.test", authorizationEndpoint: "https://auth.example.test/authorize", tokenEndpoint: "https://auth.example.test/token", scopes: [] },
    clientId: "omni-test",
    openUrl: (u) => { authUrl = u; },
    fetchImpl: tokenFetch,
    timeoutMs: 10000,
  });
  for (let i = 0; i < 50 && !authUrl; i++) await sleep(20);
  assert.ok(authUrl, "the sign-in page was opened");
  const a = new URL(authUrl);
  const cb = new URL(a.searchParams.get("redirect_uri"));
  const bad = await rawGet(Number(cb.port), "//[");
  assert.match(bad, /^HTTP\/1\.1 400/, bad.split("\r\n")[0]);
  const good = await fetch(`${cb.href}?code=abc&state=${a.searchParams.get("state")}`);
  assert.equal(good.status, 200);
  await signIn;
  assert.equal(auth.getSignIn("svc")?.accessToken || auth.getSignIn("svc")?.access_token, "tok");
});

await ok("when the terminal goes away (EPIPE), Omni cleans up and exits 129 instead of crashing", async () => {
  const runHome = fs.mkdtempSync(path.join(os.tmpdir(), "omni-robust8-run-"));
  fs.writeFileSync(path.join(runHome, "settings.json"), JSON.stringify({ providers: {}, models: {} }));
  const child = spawn(process.execPath, [path.join(root, "bin", "omni.mjs")], {
    env: { ...process.env, OMNI_HOME: runHome, OMNI_OPENCODE_AUTH: "off" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  // Close the reading ends at once: every write Omni makes after this fails.
  child.stdout.destroy();
  child.stderr.destroy();
  setTimeout(() => { try { child.stdin.write("/help\n"); } catch { /* already gone */ } }, 1500);
  const code = await new Promise((resolve) => {
    const t = setTimeout(() => { child.kill(); resolve("timeout"); }, 20000);
    child.on("exit", (c) => { clearTimeout(t); resolve(c); });
  });
  assert.equal(code, 129, "exit code (1 = crashed on the unhandled EPIPE)");
  try { fs.rmSync(runHome, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }
});

mcp.disconnectAll();
await sleep(300);
try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
