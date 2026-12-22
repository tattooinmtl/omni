// /gguf-scan and the gguf_scan tool (packages/gguf-radar). Hermetic: a temp
// OMNI_HOME, tiny GGUF files built here, and a fake Python (node running a
// script) for timeouts, Esc and sanitize cleanup. The real GGUF Radar runs
// only when a Python 3.10+ with numpy and jinja2 is installed; otherwise
// those cases are skipped.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let pass = 0;
let fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  PASS ${label}`); pass++; }
  catch (e) { console.log(`  FAIL ${label}\n    ${e.stack || e.message}`); fail++; }
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
const root = path.join(here, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-gguf-home-"));
process.env.OMNI_HOME = home;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "omni-gguf-work-"));

const g = await import(pathToFileURL(path.join(root, "packages/gguf-radar/gguf-scan.js")).href);
const settings = { python: null, maxMemoryMB: 512, chunkMB: 16 };

// A GGUF v3 file with no tensors: header + metadata, padded to 32 bytes.
function tinyGguf({ name = "Tiny Test", template = "{% for m in messages %}{{ m.content }}{% endfor %}", appended = null } = {}) {
  const parts = [];
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); parts.push(b); };
  const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); parts.push(b); };
  const str = (s) => { const b = Buffer.from(s, "utf8"); u64(b.length); parts.push(b); };
  parts.push(Buffer.from("GGUF")); u32(3); u64(0); u64(3);
  str("general.architecture"); u32(8); str("llama");
  str("general.name"); u32(8); str(name);
  str("tokenizer.chat_template"); u32(8); str(template);
  let b = Buffer.concat(parts);
  b = Buffer.concat([b, Buffer.alloc((32 - (b.length % 32)) % 32)]);
  return appended ? Buffer.concat([b, appended]) : b;
}

// A fake runner: node <script> reads the job on stdin, like omni_runner.py.
function fakeRunner(name, body) {
  const f = path.join(work, `${name}.mjs`);
  fs.writeFileSync(f, `import fs from "node:fs";\nconst job = JSON.parse(fs.readFileSync(0, "utf8"));\n${body}\n`);
  return f;
}
const useFake = (runner) => { g._test.python = process.execPath; g._test.pythonArgs = []; g._test.runner = runner; };
const useReal = () => { g._test.python = null; g._test.pythonArgs = null; g._test.runner = null; };
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return fn(); };

await ok("arguments: target, --mem, sanitize -o, compare --base, quoted paths", () => {
  assert.deepEqual(g.parseArgs(`"C:/My Models/a.gguf" --mem 1024`), { sub: "scan", target: "C:/My Models/a.gguf", out: null, base: null, mem: "1024" });
  assert.deepEqual(g.parseArgs("sanitize a.gguf -o b.gguf"), { sub: "sanitize", target: "a.gguf", out: "b.gguf", base: null, mem: null });
  assert.deepEqual(g.parseArgs("compare x.gguf --base Qwen/Qwen3-8B"), { sub: "compare", target: "x.gguf", out: null, base: "Qwen/Qwen3-8B", mem: null });
});

await ok("a Hugging Face repo is told apart from local paths", () => {
  for (const t of ["Qwen/Qwen3-8B-GGUF", "https://huggingface.co/unsloth/x-GGUF", "owner/repo/file.gguf"]) assert.equal(g.looksLikeHfRepo(t), true, t);
  for (const t of ["C:/models/a.gguf", "./a/b", "/home/u/a.gguf", "a.gguf"]) assert.equal(g.looksLikeHfRepo(t), false, t);
});

await ok("memory: 512 MB default; the user may raise it; the AI only with a reason and at most 2 GB", () => {
  assert.equal(g.resolveMemory({ settings }).mb, 512);
  assert.equal(g.resolveMemory({ requested: 4096, settings, by: "user" }).mb, 4096);
  assert.equal(g.resolveMemory({ requested: 1024, settings, by: "ai" }).mb, 512, "no reason: default");
  const ai = g.resolveMemory({ requested: 8192, settings, by: "ai", reason: "IQ tensors are read twice" });
  assert.equal(ai.mb, 2048);
  assert.match(ai.note, /IQ tensors are read twice/);
  assert.match(ai.note, /capped at 2048 MB/);
  assert.equal(g.resolveMemory({ requested: 50, settings, by: "user" }).mb, 512, "below 128 MB is ignored");
});

await ok("the Windows Store python stub is never used; a Python without numpy says what to install", () => {
  assert.equal(g.isStoreStub("C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe"), true);
  assert.equal(g.isStoreStub("C:\\Python312\\python.exe"), false);
  const noDeps = fakeRunner("nodeps", "");
  fs.writeFileSync(noDeps, `console.log("MISSING numpy,jinja2");\n`);
  const r = g.findPython(null, { candidates: [["C:\\x\\WindowsApps\\python.exe"], [process.execPath, noDeps]] });
  assert.equal(r.exe, undefined);
  assert.match(r.error, /missing numpy and jinja2/);
  assert.match(g.installHelp(r), /numpy/);
  const good = fakeRunner("good", "");
  fs.writeFileSync(good, `console.log("OK /usr/bin/python3");\n`);
  assert.equal(g.findPython(null, { candidates: [[process.execPath, noDeps], [process.execPath, good]] }).exe, "/usr/bin/python3");
});

await ok("a scan that runs too long is stopped with everything it started (no orphan)", async () => {
  const pidFile = path.join(work, "orphan.pid");
  useFake(fakeRunner("hang", `import { spawn } from "node:child_process";
const c = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
setInterval(() => {}, 1000);`));
  const r = await g.runJob({ mode: "scan" }, { python: process.execPath, pythonArgs: [], timeoutMs: 1500 });
  assert.equal(r.stopped, "timeout");
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  assert.ok(await until(() => !pidAlive(pid)), "the scan's child process must be gone");
  useReal();
});

await ok("Esc (abort) stops a scan, and the result says so", async () => {
  const f = path.join(work, "a.gguf");
  fs.writeFileSync(f, tinyGguf());
  useFake(fakeRunner("slow", "setInterval(() => {}, 1000);"));
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  const out = await g.scan(f, { settings, memoryMB: 512, signal: ac.signal });
  assert.equal(out.results[0].verdict, "ERROR");
  assert.equal(out.results[0].stopped, "cancelled");
  assert.ok(!fs.existsSync(path.join(home, "reports")), "a stopped scan keeps no report");
  useReal();
});

await ok("a folder scan says what it left out, and settings.json may hold comments", async () => {
  const dir = path.join(work, "folder");
  fs.mkdirSync(dir);
  for (const n of ["a", "b", "c"]) fs.writeFileSync(path.join(dir, `${n}.gguf`), tinyGguf());
  const memFile = path.join(work, "mem.txt");
  useFake(fakeRunner("list", `fs.writeFileSync(${JSON.stringify(memFile)}, String(job.maxMemoryMB));
if (job.mode === "list") console.log(JSON.stringify({ ok: true, templatesLeftOut: 4, files: ["a", "b", "c"].map((n) => job.target + "/" + n + ".gguf") }));
else console.log(JSON.stringify({ ok: true, verdict: "CLEAN", files: [] }));`));
  const all = await g.scan(dir, { settings, memoryMB: 512 });
  assert.equal(all.results.length, 3);
  assert.equal(all.notes.length, 1);
  assert.match(all.notes[0], /4 chat template file\(s\) in this folder were NOT scanned/);
  const ac = new AbortController();
  const part = await g.scan(dir, { settings, memoryMB: 512, signal: ac.signal, onProgress: (f) => { if (/b\.gguf$/.test(f)) ac.abort(); } });
  assert.ok(part.results.length < 3);
  assert.match(part.notes.at(-1), /of the 3 files were NOT scanned \(stopped\)/);
  fs.writeFileSync(path.join(home, "settings.json"), '// my settings\n{\n  // memory\n  "ggufScan": { "maxMemoryMB": 700 }\n}\n');
  const text = await g.default.impl.gguf_scan({ target: dir }, {});
  assert.match(text, /4 chat template file\(s\)/);
  assert.equal(fs.readFileSync(memFile, "utf8"), "700");
  fs.rmSync(path.join(home, "settings.json"));
  useReal();
});

await ok("sanitize: a failed or stopped run deletes its .partial; success renames it", async () => {
  const src = path.join(work, "in.gguf");
  fs.writeFileSync(src, tinyGguf());
  // Fails after writing half a file.
  useFake(fakeRunner("sanfail", `fs.writeFileSync(job.output, "half"); console.log(JSON.stringify({ ok: false, error: "boom" }));`));
  let r = await g.sanitize(src, path.join(work, "out1.gguf"), { settings, memoryMB: 512 });
  assert.match(r.error, /boom/);
  assert.equal(fs.existsSync(path.join(work, "out1.gguf.partial")), false);
  assert.equal(fs.existsSync(path.join(work, "out1.gguf")), false);
  assert.equal(r.left, 0);
  // Stopped (Esc) while writing.
  useFake(fakeRunner("sanhang", `fs.writeFileSync(job.output, "half"); setInterval(() => {}, 1000);`));
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 400);
  r = await g.sanitize(src, path.join(work, "out2.gguf"), { settings, memoryMB: 512, signal: ac.signal });
  assert.match(r.error, /stopped/);
  assert.equal(fs.existsSync(path.join(work, "out2.gguf.partial")), false);
  // Success.
  useFake(fakeRunner("sanok", `fs.writeFileSync(job.output, "clean"); console.log(JSON.stringify({ ok: true, result: { template_action: "kept" }, peakMB: 20 }));`));
  r = await g.sanitize(src, path.join(work, "out3.gguf"), { settings, memoryMB: 512 });
  assert.equal(r.output, path.join(work, "out3.gguf"));
  assert.equal(fs.readFileSync(r.output, "utf8"), "clean");
  assert.equal(fs.existsSync(r.output + ".partial"), false);
  assert.equal(fs.existsSync(path.join(home, "gguf-scan", "partials.json")), false, "the ledger is empty again");
  await assert.rejects(g.sanitize(src, src, { settings, memoryMB: 512 }), /new file/);
  await assert.rejects(g.sanitize(src, path.join(work, "out3.gguf"), { settings, memoryMB: 512 }), /already exists/);
  useReal();
});

await ok("the AI can sanitize only with the user's yes, after the space check; no one to ask = refused", async () => {
  const src = path.join(work, "ai-in.gguf");
  fs.writeFileSync(src, tinyGguf());
  useFake(fakeRunner("aisan", `fs.writeFileSync(job.output, "clean"); console.log(JSON.stringify({ ok: true, result: {}, peakMB: 20 }));`));
  const tool = g.default.impl.gguf_scan;
  const out = (n) => path.join(work, `ai-out${n}.gguf`);
  let r = await tool({ action: "sanitize", target: src, output: out(1) }, {});
  assert.match(r, /refused/);
  assert.equal(fs.existsSync(out(1)), false);
  let asked = null;
  r = await tool({ action: "sanitize", target: src, output: out(2) }, { confirmTool: async (_t, detail) => { asked = detail; return "no"; } });
  assert.match(r, /did not approve/);
  assert.match(asked, /writes a full .* copy .* needs .* free on/, "the question shows the size and the free space");
  assert.equal(fs.existsSync(out(2)), false);
  r = await tool({ action: "sanitize", target: src, output: out(3) }, { confirmTool: async () => "yes", sessionKind: "sub" });
  assert.match(r, /refused/, "a sub-agent can't ask for a copy");
  r = await tool({ action: "sanitize", target: src, output: out(4) }, { confirmTool: async () => "yes" });
  assert.match(r, /cleaned copy written/);
  assert.equal(fs.readFileSync(out(4), "utf8"), "clean");
  assert.match(g.sanitizePlan(src, out(5)).text, /needs .* free on/);
  assert.throws(() => g.sanitizePlan(src, out(4)), /already exists/);
  useReal();
});

await ok("a template-only finding comes with the false-positive note, in the chat and for the AI", () => {
  const r = { label: "m.gguf", verdict: "SUSPICIOUS", files: [{ target: "m.gguf", verdict: "SUSPICIOUS", template_findings: [{ severity: "HIGH", category: "conditional_logic_bomb", description: "tests for 'audio_out'" }] }] };
  assert.equal(g.templateOnly(r), true);
  assert.match(g.FALSE_POSITIVE_NOTE, /audio, microphone/);
  assert.ok(g.advicePrompt({ results: [r] }).includes(g.FALSE_POSITIVE_NOTE));
  const appended = { ...r, files: [{ ...r.files[0], overlay_bytes: 70000 }] };
  assert.equal(g.templateOnly(appended), false, "appended data is not a template-only finding");
});

await ok("a .partial left by a crashed Omni is deleted at the next start; a live one is kept", () => {
  const dead = path.join(work, "dead.gguf.partial");
  const live = path.join(work, "live.gguf.partial");
  fs.writeFileSync(dead, "x");
  fs.writeFileSync(live, "x");
  const c = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" });
  const deadPid = Number(c.stdout.trim());
  fs.mkdirSync(path.join(home, "gguf-scan"), { recursive: true });
  fs.writeFileSync(path.join(home, "gguf-scan", "partials.json"), JSON.stringify([{ path: dead, pid: deadPid, time: 0 }, { path: live, pid: process.pid, time: 0 }]));
  assert.equal(g.sweepPartials(), 1);
  assert.equal(fs.existsSync(dead), false);
  assert.equal(fs.existsSync(live), true);
});

await ok("reports older than 30 days are deleted", () => {
  const dir = path.join(home, "reports", "gguf");
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, "old.json");
  const recent = path.join(dir, "new.json");
  fs.writeFileSync(old, "{}");
  fs.writeFileSync(recent, "{}");
  const t = (Date.now() - 31 * 86400000) / 1000;
  fs.utimesSync(old, t, t);
  assert.equal(g.pruneReports(), 1);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(recent), true);
  fs.rmSync(path.join(home, "reports"), { recursive: true, force: true });
});

await ok("the AI prompt for a bad result asks for a web search by model name, never a path", () => {
  const p = g.advicePrompt({ results: [{ label: "C:/secret/dir/m.gguf", verdict: "SUSPICIOUS", identity: { file: "m.gguf", name: "Tiny Test" }, files: [{ target: "C:/secret/dir/m.gguf", verdict: "SUSPICIOUS", template_findings: [{ severity: "HIGH", category: "conditional_logic_bomb", description: "tests for 'x'" }] }] }] });
  assert.match(p, /web_search/);
  assert.match(p, /name: Tiny Test/);
  assert.match(p, /never by a local path/);
  assert.ok(!p.includes("secret"), "no local folder names in the prompt");
  assert.ok(p.length < 2500);
});

await ok("the extension registers the gguf_scan tool and the /gguf-scan command", () => {
  const ext = g.default;
  assert.equal(ext.tools[0].function.name, "gguf_scan");
  assert.equal(typeof ext.impl.gguf_scan, "function");
  assert.equal(ext.commands[0].name, "gguf-scan");
});

// ---- the real GGUF Radar (needs Python 3.10+ with numpy and jinja2) ----------
useReal();
const py = g.findPython();
if (!py.exe) {
  console.log(`  SKIP real GGUF Radar scans: ${py.error}`);
} else {
  await ok("real scan: a clean tiny GGUF is CLEAN, nothing is written, memory stays small", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-gguf-real-"));
    const f = path.join(dir, "clean.gguf");
    fs.writeFileSync(f, tinyGguf());
    const out = await g.scan(f, { settings, memoryMB: 512 });
    assert.equal(out.results[0].verdict, "CLEAN", JSON.stringify(out.results[0]).slice(0, 400));
    assert.deepEqual(fs.readdirSync(dir), ["clean.gguf"], "the scan writes nothing next to the model");
    assert.ok(!fs.existsSync(path.join(home, "reports")), "a CLEAN result keeps no report");
    assert.ok(out.peakMB > 0 && out.peakMB < 512, `peak ${out.peakMB} MB`);
    assert.ok(!fs.existsSync(path.join(root, "packages/gguf-radar/py/gguf_radar/__pycache__")), "no bytecode written into Omni");
  });

  await ok("real scan: data appended after the model is MALICIOUS, with the model's name for the web search", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-gguf-real-"));
    fs.writeFileSync(path.join(dir, "a.gguf"), tinyGguf());
    fs.writeFileSync(path.join(dir, "b.gguf"), tinyGguf({ name: "Evil Test", appended: Buffer.concat([Buffer.from("MZ"), Buffer.alloc(70000, 7)]) }));
    const out = await g.scan(dir, { settings, memoryMB: 512 });
    const byName = Object.fromEntries(out.results.map((r) => [path.basename(r.label), r]));
    assert.equal(byName["a.gguf"].verdict, "CLEAN");
    assert.equal(byName["b.gguf"].verdict, "MALICIOUS");
    assert.equal(byName["b.gguf"].identity.name, "Evil Test");
    assert.match(g.summarize(byName["b.gguf"]), /appended after the model/);
    assert.ok(byName["b.gguf"].report && fs.existsSync(byName["b.gguf"].report), "a bad result keeps a report");
  });

  await ok("real scan: the memory cap stops the scan instead of growing", async () => {
    const f = path.join(work, "cap.gguf");
    fs.writeFileSync(f, tinyGguf());
    const out = await g.scan(f, { settings, memoryMB: 1 });
    assert.equal(out.results[0].verdict, "ERROR");
    assert.equal(out.results[0].kind, "memory");
    assert.match(out.results[0].error, /1 MB memory cap/);
  });
}

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(work, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
