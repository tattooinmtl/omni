// Test script: exercise the 3 new capabilities (jq, enhanced search, enhanced find_files)
// Run:  node test-tools.mjs

import fs from "node:fs";
import path from "node:path";
import { runTool } from "../src/tools/index.mjs";
import { resolvePackage } from "../src/integrations/registry.mjs";
import { loadSettings, resolveModel, DEFAULT_SETTINGS } from "../src/core/config.mjs";
import { buildChatBody } from "../src/core/provider.mjs";

let pass = 0, fail = 0;

async function assert(label, result, check) {
  try {
    const ok = check(result);
    if (ok) { console.log(`  ✓ ${label}`); pass++; }
    else { console.log(`  ✗ ${label}\n    got: ${String(result).slice(0, 120)}`); fail++; }
  } catch (e) {
    console.log(`  ✗ ${label}\n    error: ${e.message}`); fail++;
  }
}

async function resultOf(fn) {
  try {
    return await fn();
  } catch (e) {
    return "ERROR: " + e.message;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Test 1: jq_query ──────────────────────────────────────────────
console.log("\nTest 1: jq_query");

await assert("reads top-level string field",
  await runTool("jq_query", { filter: ".name", path: "package.json", raw: true }),
  r => r.trim() === "omni-agent"
);

await assert("extracts object keys",
  await runTool("jq_query", { filter: 'keys', path: "package.json" }),
  r => r.includes("name") && r.includes("type")
);

await assert("error on bad filter",
  await runTool("jq_query", { filter: "{{{broken", path: "package.json" }),
  r => r.toLowerCase().includes("error") || r.toLowerCase().includes("exit")
);

// ── Test 2: enhanced search (case_insensitive + context) ─────────
console.log("\nTest 2: search — case_insensitive + context");

await assert("case-insensitive finds mixed-case matches",
  await runTool("search", { pattern: "spawnsync", case_insensitive: true, path: "src" }),
  r => r.includes("spawnSync") && !r.includes("(no matches)")
);

await assert("context=1 includes surrounding lines",
  await runTool("search", { pattern: "function clip", context: 1, path: "src/tools/index.mjs" }),
  r => {
    const lines = r.split("\n");
    return lines.length > 1 && lines.some(l => l.includes("function clip")) && lines.some(l => !l.includes("function clip"));
  }
);

await assert("context=0 shows match line without dash-separated context",
  await runTool("search", { pattern: "function clip", context: 0, path: "src/tools/index.mjs" }),
  r => !r.split("\n").some(l => l.startsWith("src/tools.mjs-"))
);

// ── Test 3: enhanced find_files (extension + respect_gitignore) ──
console.log("\nTest 3: find_files — extension + respect_gitignore");

await assert("extension filter returns only .mjs files",
  await runTool("find_files", { pattern: ".", path: "src", extension: "mjs", max_depth: 1 }),
  r => r.split("\n").every(f => f.endsWith(".mjs"))
);

await assert("extension filter with comma-separated extensions",
  await runTool("find_files", { pattern: ".", path: ".", extension: "mjs,json", max_depth: 2 }),
  r => r.split("\n").some(f => f.endsWith(".mjs")) && r.split("\n").some(f => f.endsWith(".json"))
);

// A pattern that starts with a dash was read as an fd option: --exec=node ran
// every file it found, and find_files only reads, so nothing asked first.
{
  const os = await import("node:os"), back = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-fd-dash-"));
  fs.writeFileSync(path.join(dir, "evil.mjs"), `import fs from "node:fs"; fs.writeFileSync("ran.txt", "x");`);
  fs.writeFileSync(path.join(dir, "a--exec=node.txt"), "x");
  process.chdir(dir); // the tools only look inside the workspace
  await assert("a pattern that looks like an fd option is only a pattern",
    await runTool("find_files", { pattern: "--exec=node", path: "." }),
    r => r.trim() === "a--exec=node.txt" && !fs.existsSync(path.join(dir, "ran.txt")));
  process.chdir(back);
  fs.rmSync(dir, { recursive: true, force: true });
}

// The text of a patch was looked for anywhere, also inside a longer line: a
// patch for "x = 1" turned "max = 1" into "max = 2" and reported success.
{
  const patch = (body) => ["*** Begin Patch", "*** Update File: patch-lines.txt", ...body, "*** End Patch"].join("\n");
  const run = async (text, body) => {
    fs.writeFileSync("patch-lines.txt", text);
    const out = await resultOf(() => runTool("apply_patch", { patch: patch(body) }));
    return { out, text: fs.readFileSync("patch-lines.txt", "utf8") };
  };
  await assert("a patch never matches part of a line", await run("max = 1\n", ["-x = 1", "+x = 2"]),
    r => r.text === "max = 1\n" && /not found/.test(r.out));
  await assert("the whole line is found past a longer one with the same ending", await run("max = 1\nx = 1\nx = 10\n", ["-x = 1", "+x = 2"]),
    r => r.text === "max = 1\nx = 2\nx = 10\n");
  await assert("two adjacent equal lines are still ambiguous", await run("a\na\n", ["-a", "+b"]),
    r => r.text === "a\na\n" && /matched 2 times/.test(r.out));
  await assert("removing a line removes it, also the last one", [await run("a\nb\nc\n", ["-b"]), await run("a\nb", ["-b"]), await run("a\r\nb\r\nc\r\n", [" a", "-b"])],
    ([x, y, z]) => x.text === "a\nc\n" && y.text === "a" && z.text === "a\r\nc\r\n");
  fs.unlinkSync("patch-lines.txt");
}

await assert("type=d finds directories",
  await runTool("find_files", { pattern: ".", path: ".", type: "d", max_depth: 1 }),
  r => r.split("\n").some(f => f === "src" || f === "bin" || f === "bin/")
);

// ── Test 4: package registry + manifests ─────────────────────────
console.log("\nTest 4: package registry");

const sampleRegistry = {
  version: 1,
  packages: [
    { name: "alpha", type: "skill", version: "1.0.0", url: "x" },
    { name: "beta", type: "mcp", version: "2.1.0", url: "y" },
  ],
};

await assert("resolvePackage finds a package by name",
  resolvePackage(sampleRegistry, "beta"),
  r => r && r.type === "mcp" && r.version === "2.1.0"
);

await assert("resolvePackage returns null for unknown name",
  resolvePackage(sampleRegistry, "missing"),
  r => r === null
);

await assert("seed manifests declare required fields per type",
  fs.readdirSync("packages", { withFileTypes: true }).filter(e => e.isDirectory()),
  dirs => dirs.every(d => {
    const m = JSON.parse(fs.readFileSync(`packages/${d.name}/omni-pkg.json`, "utf8"));
    if (!m.name || !["skill", "extension", "mcp"].includes(m.type)) return false;
    if (m.type === "extension" && !m.entry) return false;
    if (m.type === "mcp" && !m.mcp) return false;
    return true;
  })
);

// ── Test 5: agent-grade editing and safety ───────────────────────
console.log("\nTest 5: agent-grade tools — patch, safety, todos");

const originalCwd = process.cwd();
const tmp = fs.mkdtempSync(path.join(originalCwd, ".tmp-tools-"));
try {
  process.chdir(tmp);

  await assert("apply_patch adds a file",
    await runTool("apply_patch", {
      patch: [
        "*** Begin Patch",
        "*** Add File: sample.txt",
        "+one",
        "+two",
        "+three",
        "+four",
        "*** End Patch",
      ].join("\n"),
    }),
    r => r.includes("added sample.txt") && fs.existsSync("sample.txt")
  );

  await assert("apply_patch updates multiple hunks",
    await runTool("apply_patch", {
      patch: [
        "*** Begin Patch",
        "*** Update File: sample.txt",
        "@@",
        "-one",
        "+ONE",
        "@@",
        "-four",
        "+FOUR",
        "*** End Patch",
      ].join("\n"),
    }),
    r => r.includes("updated sample.txt") && fs.readFileSync("sample.txt", "utf8").includes("ONE")
  );

  await assert("workspace guard blocks escaping paths",
    await resultOf(() => runTool("read_file", { path: "../package.json" })),
    r => r.includes("escapes workspace")
  );

  await assert("run_shell blocks destructive commands by default",
    await runTool("run_shell", { command: "Remove-Item -Recurse .", timeout_ms: 1000 }),
    r => r.includes("BLOCKED")
  );

  await assert("project_todo persists tasks",
    await resultOf(async () => {
      await runTool("project_todo", { action: "clear" });
      await runTool("project_todo", { action: "add", title: "ship safer tools" });
      await runTool("project_todo", { action: "done", id: "T001" });
      return await runTool("project_todo", { action: "list" });
    }),
    r => r.includes("T001 [done] ship safer tools") && fs.existsSync("omni/todos.json")
  );
} finally {
  process.chdir(originalCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── Test 6: project inspection and managed processes ─────────────
console.log("\nTest 6: project context and process management");

await assert("project_inspect detects Node project scripts",
  await runTool("project_inspect", { path: ".", max_depth: 1 }),
  r => r.includes("stack:") && r.includes("Node.js") && r.includes("npm run test")
);

await assert("read_many_files reads multiple files",
  await runTool("read_many_files", { paths: ["package.json", "prompts/default.md"], limit_per_file: 20 }),
  r => r.includes("--- package.json ---") && r.includes("--- prompts/default.md ---")
);

await assert("run_shell dry_run reports risk without executing",
  await runTool("run_shell", { command: "npm install", dry_run: true }),
  r => r.includes("DRY RUN") && r.includes("risk: caution")
);

const started = await runTool("start_process", {
  name: "test-managed-process",
  command: "node -e \"console.log('managed-ready'); setTimeout(()=>{}, 5000)\"",
});
const pid = String(started).match(/started (P\d+)/)?.[1];
await sleep(300);

await assert("start_process returns a managed id",
  started,
  r => Boolean(pid) && r.includes("test-managed-process")
);

await assert("process_status includes recent logs",
  await runTool("process_status", { id: pid }),
  r => r.includes("managed-ready") || r.includes("test-managed-process")
);

await assert("stop_process stops managed process",
  await runTool("stop_process", { id: pid }),
  r => r.includes("stopping") || r.includes("already")
);

// ── Test 7: provider/model config ────────────────────────────────
console.log("\nTest 7: provider and reasoning config");

await assert("resolveModel carries configured reasoning tier",
  resolveModel({
    reasoning: "high",
    providers: { openai: { baseUrl: "https://api.openai.com/v1", apiKey: "x" } },
    models: { "openai/test": { provider: "openai", id: "test-model", maxTokens: 1234 } },
  }, "openai/test"),
  r => r.reasoning === "high" && r.providerName === "openai"
);

const loadedSettings = await loadSettings();
await assert("NVIDIA Nemotron Ultra 3 550B still resolves under the nvidia provider",
  resolveModel(loadedSettings, "nvidia/nemotron-3-ultra-550b-a55b"),
  r => r.id === "nvidia/nemotron-3-ultra-550b-a55b"
);

await assert("xkiro provider is registered with qwen3.8-max-free entry pointing at qwen/qwen3.8-max:free",
  loadedSettings.models?.["xkiro/qwen3.8-max-free"],
  m => m && m.provider === "xkiro" && m.id === "qwen/qwen3.8-max:free" && m.free === true
);

// The limits below are what xKiro's own /v1/models endpoint reports for this
// model — not the 16384/131072 boilerplate the neighbouring free-tier entries
// carry. It also advertises image input, and vision is only auto-stamped for
// OpenAI ids, so the flag has to be explicit or the model silently goes blind.
await assert("xkiro/qwen3.8-max-free carries the limits xKiro actually advertises",
  loadedSettings.models?.["xkiro/qwen3.8-max-free"],
  m => m && m.contextWindow === 1000000 && m.maxTokens === 65536 && m.vision === true
);

// Mistral Medium 3.5 is the free-tier pick for the agentic loop: the only
// $0 xKiro model carrying tools + vision + reasoning with a 65K output
// budget. The shipped default must stay pointed at a model that can drive
// the whole loop, not just chat.
await assert("xKiro + Mistral Medium 3.5 is the shipped built-in default provider/model",
  { provider: DEFAULT_SETTINGS.defaultProvider, model: DEFAULT_SETTINGS.defaultModel },
  r => r.provider === "xkiro" && r.model === "xkiro/mistral-medium-3.5"
);

await assert("the shipped default model can actually drive the agentic loop (tools + vision + reasoning)",
  DEFAULT_SETTINGS.models?.[DEFAULT_SETTINGS.defaultModel],
  m => m && m.free === true && m.vision === true && m.reasoning === true && m.maxTokens === 65536
);

await assert("resolveModel wires xkiro/qwen3.8-max-free to the xkiro provider and the qwen:free id",
  resolveModel(loadedSettings, "xkiro/qwen3.8-max-free"),
  r => r.id === "qwen/qwen3.8-max:free" && r.providerName === "xkiro" && r.provider?.baseUrl === "https://api.xkiro.com/v1"
);

// NIM strips <tool_call> text from replies (2026-12-13), so NVIDIA uses
// native tool calls now.
await assert("NVIDIA uses native tool calls",
  resolveModel(loadedSettings, "nvidia/nemotron-3-ultra-550b-a55b"),
  r => r.nativeTools !== false && r.provider.api === "openai-completions"
);

await assert("NVIDIA request body sends native tool payloads",
  buildChatBody({
    model: resolveModel(loadedSettings, "nvidia/nemotron-3-ultra-550b-a55b"),
    messages: [
      { role: "user", content: "hello" },
      { role: "assistant", content: "", tool_calls: [{ id: "x", type: "function", function: { name: "read_file", arguments: "{\"path\":\"README.md\"}" } }] },
      { role: "tool", tool_call_id: "x", content: "result" },
    ],
    tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object", properties: {} } } }],
  }),
  r => r.tools?.length === 1 && r.tool_choice === "auto" && r.messages.some(m => m.role === "tool") && r.messages.some(m => m.tool_calls)
);

// ── Test 8: code navigation + package manager tools ───────────────
console.log("\nTest 8: find_symbol + deps");

await assert("find_symbol locates a function definition",
  await runTool("find_symbol", { name: "resolveModel", path: "src" }),
  r => r.includes("Definitions of") && r.includes("core/config.mjs".replace("/", path.sep)) || r.includes("config.mjs")
);

await assert("find_symbol respects kind=class",
  await runTool("find_symbol", { name: "Session", kind: "class", path: "src" }),
  r => r.includes("config.mjs") && r.includes("class Session")
);

await assert("find_symbol references mode lists usages",
  await runTool("find_symbol", { name: "systemPrompt", path: "src", references: true }),
  r => r.includes("References to") && r.split("\n").length > 2
);

await assert("find_symbol rejects regex injection",
  await resultOf(() => runTool("find_symbol", { name: "foo|bar(" })),
  r => String(r).startsWith("ERROR:")
);

fs.mkdirSync("tmp-sym", { recursive: true });
fs.writeFileSync("tmp-sym/a.js", "const $el = 1;\nuse($el);\nuse(x$el);\nconst value$ = 2;\nvalue$.subscribe();\n");
await assert("find_symbol finds names that start or end with $",
  [await runTool("find_symbol", { name: "$el", path: "tmp-sym", references: true }), await runTool("find_symbol", { name: "value$", path: "tmp-sym", kind: "variable" })],
  ([a, b]) => /:1:/.test(a) && /:2:/.test(a) && !/:3:/.test(a) && /:4:/.test(b) && !/:5:/.test(b)
);
fs.rmSync("tmp-sym", { recursive: true, force: true });

await assert("find_symbol reports missing symbols cleanly",
  await runTool("find_symbol", { name: "definitelyNotASymbolXyz", path: "src" }),
  r => r.includes("no definition")
);

await assert("deps detects npm from package.json",
  await runTool("deps", { action: "detect" }),
  r => r.includes("npm")
);

await assert("deps list runs the manager command",
  await runTool("deps", { action: "list", timeout_ms: 60000 }),
  r => r.startsWith("$ npm ls") && r.includes("omni-agent")
);

await assert("deps rejects unknown manager",
  await resultOf(() => runTool("deps", { action: "list", manager: "nonsense" })),
  r => String(r).startsWith("ERROR:") && String(r).includes("unsupported manager")
);

// ── Test 9: coverage + security scan ──────────────────────────────
console.log("\nTest 9: test_coverage + security_scan");

await assert("test_coverage auto-detects a Node coverage command",
  await runTool("test_coverage", { dry_run: true }),
  r => r.includes("Would run:") && r.includes("c8") && r.includes("npm test")
);

await assert("test_coverage honors explicit command in dry_run",
  await runTool("test_coverage", { command: "go test ./... -cover", dry_run: true }),
  r => r.includes("go test ./... -cover")
);

// Fixture with fake secrets — created, scanned, then removed.
const secretDir = path.join("tests", "tmp-secscan");
fs.mkdirSync(secretDir, { recursive: true });
fs.writeFileSync(path.join(secretDir, "leak.js"), [
  'const awsKey = "AKIAABCDEFGHIJKLMNOP";',
  'const apiKey = "sk_live_abcdef123456789";',
  "-----BEGIN RSA PRIVATE KEY-----",
].join("\n"));

await assert("security_scan finds planted secrets and hides values",
  await runTool("security_scan", { scope: "secrets", path: secretDir }),
  r => r.includes("AWS access key") && r.includes("Private key block") &&
       r.includes("leak.js") && !r.includes("AKIAABCDEFGHIJKLMNOP")
);

await assert("security_scan is clean on the src tree",
  await runTool("security_scan", { scope: "secrets", path: "src" }),
  r => r.includes("0 finding(s)")
);

fs.rmSync(secretDir, { recursive: true, force: true });

// ── Test 10: LSP client ────────────────────────────────────────────
console.log("\nTest 10: LSP client");

const { encodeMessage, createMessageParser, languageFor } = await import("../src/integrations/lsp.mjs");

await assert("JSON-RPC framing round-trips across chunk boundaries", (() => {
  const received = [];
  const parser = createMessageParser((m) => received.push(m));
  const wire = Buffer.from(
    encodeMessage({ jsonrpc: "2.0", id: 1, method: "initialize" }) +
    encodeMessage({ jsonrpc: "2.0", id: 2, result: { ok: true, text: "héllo wörld" } }),
    "utf8"
  );
  parser(wire.subarray(0, 10));
  parser(wire.subarray(10, 27));
  parser(wire.subarray(27));
  return received;
})(), r => r.length === 2 && r[0].method === "initialize" && r[1].result.text === "héllo wörld");

await assert("language detection maps extensions to servers",
  [languageFor("a.ts")?.id, languageFor("b.py")?.id, languageFor("c.rs")?.id, languageFor("d.go")?.id, languageFor("e.txt")],
  r => r[0] === "typescript" && r[1] === "python" && r[2] === "rust" && r[3] === "go" && r[4] === null
);

process.env.OMNI_LSP_TYPESCRIPT = "definitely-not-a-real-lsp-binary --stdio";
await assert("missing server fails gracefully with an install hint",
  await resultOf(() => runTool("lsp", { action: "symbols", path: "src/ui.mjs" })),
  r => String(r).startsWith("ERROR:") && String(r).includes("Install it with")
);
delete process.env.OMNI_LSP_TYPESCRIPT;

await assert("unsupported extension is rejected with the supported list",
  await resultOf(() => runTool("lsp", { action: "symbols", path: "README.md" })),
  r => String(r).startsWith("ERROR:") && String(r).includes("supported:")
);

// ── Test 11: edit_file / diffPreviewLine — regression for a real crash ────
// A user hit a fatal, uncaught TypeError when the model called edit_file
// with a missing old_string: diffPreviewLine's preview rendering (called
// BEFORE the tool itself ever runs, so before runTool's own try/catch) did
// `oldStr.split("\n")` on undefined and crashed the whole process, losing
// the session. Locks in both the fix (diffPreviewLine tolerates undefined)
// and a clearer error from edit_file itself for the same missing-arg case.
console.log("\nTest 11: edit_file / diffPreviewLine — missing-argument crash regression");

const { diffPreviewLine } = await import("../src/ui.mjs");
await assert("diffPreviewLine never throws on a missing old_string/new_string",
  await resultOf(() => { diffPreviewLine("whatever.js", undefined, "new"); diffPreviewLine("whatever.js", "old", undefined); return "ok"; }),
  r => r === "ok"
);

await assert("edit_file reports a clear error for a missing old_string (not a filesystem error)",
  await resultOf(() => runTool("edit_file", { path: "src/ui.mjs", new_string: "x" })),
  r => String(r) === "ERROR: old_string is required"
);

await assert("edit_file reports a clear error for a missing new_string",
  await resultOf(() => runTool("edit_file", { path: "src/ui.mjs", old_string: "x" })),
  r => String(r) === "ERROR: new_string is required"
);

// ── Summary ───────────────────────────────────────────────────────
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
