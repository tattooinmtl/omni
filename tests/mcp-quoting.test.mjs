// Regression test for TODO.md bug #6: on Windows, MCP stdio servers were
// spawned via a shell-string concatenation with an arg quoter that only
// wrapped args containing whitespace in double quotes. An arg like
// `foo & calc.exe` was passed through unescaped, and cmd.exe interpreted
// `&` as a command separator — letting a malicious MCP config inject a
// second command.
//
// quoteForCmdExe wraps every argument in `"..."`, where & | < > ; ^ mean
// nothing to cmd.exe. (It used to escape them with ^ as well: inside quotes
// that ^ is just a character, and the server got it in its argument.)
//
// Run: node tests/mcp-quoting.test.mjs

import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";

let pass = 0, fail = 0;
function ok(label, fn) {
  try { fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const mcpUrl = pathToFileURL(path.join(root, "src/integrations/mcp.mjs")).href;
const { quoteForCmdExe } = await import(mcpUrl);

// ---- the actual injection vector ----

// What cmd.exe sees outside double quotes: only there do & | < > act.
const outsideQuotes = (q) => q.split('"').filter((_, i) => i % 2 === 0).join("");

ok("no metacharacter of an argument ends up outside the quotes, whatever quotes it holds", () => {
  for (const arg of ["foo & calc.exe", "a | b", "a < f.txt", "a > f.txt", 'x" & calc.exe & "y', '"', '""&calc', "%PATH% & calc", 'a"b"c|d']) {
    assert.doesNotMatch(outsideQuotes(quoteForCmdExe(arg)), /[&|<>]/, arg);
  }
});

ok("'%' is escaped, outside the quotes, where ^ works", () => {
  assert.equal(quoteForCmdExe("PATH=%USERPROFILE%"), '"PATH="^%"USERPROFILE"^%""');
});

// ---- normal args still work ----

ok("a simple identifier round-trips unchanged inside quotes", () => {
  assert.equal(quoteForCmdExe("hello"), '"hello"');
});

ok("a path with spaces gets double-quoted (not pre-escaped with backslashes)", () => {
  // The new quoter keeps things cmd.exe-style: outer double quotes, ^ for
  // metacharacters, NOT Windows-path-style backslash escaping.
  assert.equal(quoteForCmdExe("C:/Program Files/Tool/tool.exe"), '"C:/Program Files/Tool/tool.exe"');
});

ok("an arg with an internal double quote is wrapped with quotes doubled", () => {
  const out = quoteForCmdExe('say "hi"');
  assert.ok(out.includes('""hi""'), `internal quotes should be doubled: ${out}`);
});

// ---- through a real cmd.exe ----

ok("every argument arrives as it was written, straight and through a .cmd shim", () => {
  if (process.platform !== "win32") return console.log("    (skipped: Windows only)");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni quote-"));
  fs.writeFileSync(path.join(dir, "echo.mjs"), "console.log(JSON.stringify(process.argv.slice(2)))");
  fs.writeFileSync(path.join(dir, "shim.cmd"), `@"${process.execPath}" "%~dp0echo.mjs" %*\r\n`);
  const args = ["https://x.test/?a=1&b=2", "a|b", "a;b", "<tag>", "100%", "a\\%PATH%", "%PATH%", "%OS%x%OS%", "a^b", "C:\\my dir\\", 'say "hi" & echo pwned', 'x" & echo pwned & "y', "plain", "", "caf\u00e9"];
  const run = (cmd) => spawnSync(`${cmd} ${args.map(quoteForCmdExe).join(" ")}`, { shell: true, encoding: "utf8" });
  try {
    for (const cmd of [`${quoteForCmdExe(process.execPath)} ${quoteForCmdExe(path.join(dir, "echo.mjs"))}`, quoteForCmdExe(path.join(dir, "shim.cmd"))]) {
      const r = run(cmd);
      assert.deepEqual(JSON.parse(r.stdout), args, r.stderr);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
