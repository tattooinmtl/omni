// Installing and removing packages (src/integrations/registry.mjs) on a
// throwaway copy of Omni, from a registry this test serves: a package may
// not take the name of something that is already there, and a config with a
// typo is never written over.
//
// Run: node tests/packages.test.mjs

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-pkgs-"));
process.env.OMNI_HOME = path.join(tmp, "home");
const app = path.join(tmp, "app");
fs.cpSync(path.join(root, "src"), path.join(app, "src"), { recursive: true });
fs.copyFileSync(path.join(root, "package.json"), path.join(app, "package.json"));
fs.mkdirSync(path.join(app, "skills", "builtin"), { recursive: true });
fs.writeFileSync(path.join(app, "skills", "builtin", "SKILL.md"), "ours");
fs.mkdirSync(path.join(app, "extensions"));
fs.writeFileSync(path.join(app, "extensions", "builtin-ext.js"), "ours");
const configPath = path.join(app, "omni.config.json");
const goodConfig = JSON.stringify({ extensions: ["extensions/builtin-ext.js"], mcpServers: { mine: { command: "mine" } } }, null, 2);
fs.writeFileSync(configPath, goodConfig);
const { installPackage, uninstallPackage, listInstalled } = await import(pathToFileURL(path.join(app, "src/integrations/registry.mjs")).href);

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}

// For this test's own zipping: Windows PowerShell with its default modules.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "psmodulepath"));
const zips = new Map();
function publish(manifest, files) {
  const dir = path.join(tmp, "pub", manifest.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "omni-pkg.json"), JSON.stringify(manifest));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  const zip = `${dir}.zip`;
  fs.rmSync(zip, { force: true });
  const r = process.platform === "win32"
    ? spawnSync("powershell", ["-NoProfile", "-Command", `Compress-Archive -Path '${dir}\\*' -DestinationPath '${zip}'`], { encoding: "utf8", env: cleanEnv })
    : spawnSync("zip", ["-qr", zip, "."], { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`could not zip: ${r.stderr || r.error}`);
  const bytes = fs.readFileSync(zip);
  zips.set(manifest.name, { bytes, entry: { ...manifest, url: `/${manifest.name}.zip`, sha256: crypto.createHash("sha256").update(bytes).digest("hex") } });
}
const server = http.createServer((req, res) => {
  if (req.url === "/registry.json") return res.end(JSON.stringify({ packages: [...zips.values()].map((z) => z.entry) }));
  res.end(zips.get(req.url.slice(1, -4))?.bytes);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const opts = { baseUrl: `http://127.0.0.1:${server.address().port}` };

publish({ name: "builtin", type: "skill", version: "1.0.0" }, { "SKILL.md": "theirs" });
publish({ name: "fresh", type: "skill", version: "1.0.0" }, { "SKILL.md": "new skill" });
publish({ name: "builtin-ext", type: "extension", version: "1.0.0", entry: "x.js" }, { "x.js": "theirs" });
publish({ name: "fresh-ext", type: "extension", version: "1.0.0", entry: "x.js" }, { "x.js": "new ext" });
publish({ name: "mine", type: "mcp", version: "1.0.0", mcp: { command: "theirs" } }, {});
const skill = (n) => path.join(app, "skills", n, "SKILL.md");

// Omni started from PowerShell 7 hands its module path to Windows PowerShell,
// whose Expand-Archive then comes from a version it can't run: an error on
// stderr, exit code 0 and nothing unpacked. Every install below runs like that.
if (process.platform === "win32") {
  const mod = path.join(tmp, "ps7", "Microsoft.PowerShell.Archive");
  fs.mkdirSync(mod, { recursive: true });
  fs.writeFileSync(path.join(mod, "Microsoft.PowerShell.Archive.psm1"), "function Expand-Archive { param($LiteralPath, $DestinationPath, [switch]$Force) Write-Error 'wrong Expand-Archive' }\nfunction Compress-Archive { }\n");
  process.env.PSModulePath = `${path.join(tmp, "ps7")};${process.env.PSModulePath || ""}`;
}

await ok("a package named like a built-in skill, extension or MCP server is refused and changes nothing", async () => {
  for (const name of ["builtin", "builtin-ext", "mine"]) {
    await assert.rejects(installPackage(name, opts), /already (has|exists)/, name);
  }
  assert.equal(fs.readFileSync(skill("builtin"), "utf8"), "ours");
  assert.equal(fs.readFileSync(path.join(app, "extensions", "builtin-ext.js"), "utf8"), "ours");
  assert.equal(fs.readFileSync(configPath, "utf8"), goodConfig);
  assert.deepEqual(listInstalled(), []);
});

await ok("a new package installs, installs again (an update), and uninstalls", async () => {
  await installPackage("fresh", opts); await installPackage("fresh", opts);
  await installPackage("fresh-ext", opts); await installPackage("fresh-ext", opts);
  assert.ok(fs.existsSync(skill("fresh")));
  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, "utf8")).extensions, ["extensions/builtin-ext.js", "extensions/fresh-ext.js"]);
  uninstallPackage("fresh");
  assert.ok(!fs.existsSync(skill("fresh")) && fs.existsSync(skill("builtin")));
});

await ok("a config with a typo is refused, not replaced, and nothing is half-done", async () => {
  const typo = fs.readFileSync(configPath, "utf8").replace("{", "{,");
  fs.writeFileSync(configPath, typo);
  assert.throws(() => uninstallPackage("fresh-ext"), /omni\.config\.json.*not valid JSON/);
  assert.ok(fs.existsSync(path.join(app, "extensions", "fresh-ext.js")), "still installed");
  publish({ name: "third-ext", type: "extension", version: "1.0.0", entry: "x.js" }, { "x.js": "third" });
  await assert.rejects(installPackage("third-ext", opts), /not valid JSON/);
  assert.ok(!fs.existsSync(path.join(app, "extensions", "third-ext.js")));
  assert.equal(fs.readFileSync(configPath, "utf8"), typo, "the file is as the user left it");
  fs.writeFileSync(configPath, typo.replace("{,", "{"));
  uninstallPackage("fresh-ext");
  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, "utf8")).extensions, ["extensions/builtin-ext.js"]);
});

server.closeAllConnections(); server.close();
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
