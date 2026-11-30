// Linux / macOS / Android parity: llama.cpp pins and tarball unpacking,
// Linux GPU detection (sysfs, rocm-smi), physical cores from /proc/cpuinfo,
// the per-OS models folder and server binary name, and the router's
// optional scikit-learn. All hermetic: fake sysfs trees, fake extractors,
// a fake pip.
//
// Run: node tests/linux-parity.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as build from "../src/local/llama-build.mjs";
import * as hw from "../src/local/hardware-profile.mjs";
import { defaultModelsDir, llamaConfig } from "../src/local/llama.mjs";
import { installRouterRequirements, parseRequirements, requirementName } from "../scripts/router-deps.mjs";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.stack || e.message}`); fail++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-linux-parity-"));

// ── llama.cpp ────────────────────────────────────────────────────────────

await ok("llama.cpp CPU builds are pinned for Linux and macOS, same tag, full hashes", () => {
  const want = { "linux-x64": "ubuntu-x64", "linux-arm64": "ubuntu-arm64", "darwin-x64": "macos-x64", "darwin-arm64": "macos-arm64" };
  for (const [key, name] of Object.entries(want)) {
    const [a] = build.pinnedAssets("cpu", key);
    assert.equal(a.url, `https://github.com/ggml-org/llama.cpp/releases/download/${build.LLAMA_BUILD.tag}/llama-${build.LLAMA_BUILD.tag}-bin-${name}.tar.gz`);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    assert.ok(a.size > 1e6);
  }
  assert.equal(build.pinnedAssets("cpu", "android-arm64"), null, "Termux uses pkg install llama-cpp");
});

await ok("CUDA is pinned for Windows and Linux (llama + its CUDA runtime), not macOS", () => {
  assert.deepEqual([...build.CUDA_BUILD_PLATFORMS].sort(), ["linux-arm64", "linux-x64", "win32-x64"]);
  for (const key of ["linux-x64", "linux-arm64"]) {
    const assets = build.pinnedAssets("cuda", key);
    assert.equal(assets.length, 2);
    assert.match(assets[0].url, /llama-b\d+-bin-ubuntu-cuda-13\.4-(x64|arm64)\.tar\.gz$/);
    assert.match(assets[1].url, /cudart-llama-b\d+-bin-ubuntu-cuda-13\.4-(x64|arm64)\.tar\.gz$/);
  }
  assert.equal(build.pinnedAssets("cuda", "darwin-arm64"), null);
  assert.equal(build.variantDownloadMB("cuda", "linux-x64"), 610);
  assert.equal(build.variantDownloadMB("cuda", "darwin-arm64"), null);
});

// A stand-in extractor: lays out `tree` ({ "a/b": "text" }) under dest.
const fakeExtract = (tree) => (_archive, dest) => {
  for (const [rel, body] of Object.entries(tree)) {
    fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
    fs.writeFileSync(path.join(dest, rel), body);
  }
};

await ok("unpackInto steps through a tarball's wrapping folder so llama-server lands at the top", () => {
  const staged = path.join(tmp, "s1");
  build.unpackInto("x.tar.gz", staged, { extract: fakeExtract({ "llama-b1/llama-server": "bin", "llama-b1/libllama.so": "lib" }) });
  assert.equal(fs.readFileSync(path.join(staged, "llama-server"), "utf8"), "bin");
  assert.ok(fs.existsSync(path.join(staged, "libllama.so")));
  assert.ok(!fs.existsSync(path.join(staged, "llama-b1")));
  assert.ok(!fs.existsSync(`${staged}.x`), "scratch folder removed");
});

await ok("unpackInto keeps a flat zip as it is, and merges a second archive (the CUDA runtime) beside it", () => {
  const staged = path.join(tmp, "s2");
  build.unpackInto("a.zip", staged, { extract: fakeExtract({ "llama-server.exe": "bin", "ggml.dll": "x" }) });
  build.unpackInto("b.tar.gz", staged, { extract: fakeExtract({ "cudart-x/libcudart.so.13": "rt" }) });
  assert.deepEqual(fs.readdirSync(staged).sort(), ["ggml.dll", "libcudart.so.13", "llama-server.exe"]);
});

await ok("unpackInto steps through nested single folders (build/bin/…)", () => {
  const staged = path.join(tmp, "s3");
  build.unpackInto("x.tar.gz", staged, { extract: fakeExtract({ "build/bin/llama-server": "bin", "build/bin/llama-cli": "cli" }) });
  assert.deepEqual(fs.readdirSync(staged).sort(), ["llama-cli", "llama-server"]);
});

await ok("llama config: the server binary has no .exe off Windows, and models default to ~/models there", () => {
  const cfg = llamaConfig({ llama: { binDir: path.join(tmp, "bin") } });
  assert.equal(path.basename(cfg.exe), process.platform === "win32" ? "llama-server.exe" : "llama-server");
  assert.equal(defaultModelsDir({ platform: "linux", home: path.join(tmp, "nohome") }), path.join(tmp, "nohome", "models"));
  assert.equal(defaultModelsDir({ platform: "win32" }), "C:\\models");
  if (process.platform !== "win32") {
    const saved = process.env.OMNI_MODELS_DIR;
    delete process.env.OMNI_MODELS_DIR;
    try {
      assert.notEqual(llamaConfig({ llama: { modelsDir: "C:\\models" } }).modelsDir, "C:\\models", "a Windows path from a copied settings file is ignored");
    } finally { if (saved !== undefined) process.env.OMNI_MODELS_DIR = saved; }
  }
});

// ── GPU / CPU detection ──────────────────────────────────────────────────

function sysfs(cards) {
  const root = fs.mkdtempSync(path.join(tmp, "drm-"));
  for (const [card, files] of Object.entries(cards)) {
    fs.mkdirSync(path.join(root, card, "device"), { recursive: true });
    for (const [f, v] of Object.entries(files)) fs.writeFileSync(path.join(root, card, "device", f), `${v}\n`);
  }
  fs.mkdirSync(path.join(root, "card0-HDMI-A-1")); // a connector, not a card
  return root;
}

await ok("readDrmGpus: AMD VRAM from sysfs, most first; cards without a VRAM file report 0", () => {
  const root = sysfs({
    card0: { vendor: "0x8086" },
    card1: { vendor: "0x1002", mem_info_vram_total: String(16 * 1024 ** 3) },
    card2: { vendor: "0x1002", mem_info_vram_total: String(3 * 1024 ** 3) },
  });
  assert.deepEqual(hw.readDrmGpus(root), [
    { card: "card1", vendor: "AMD", vramGB: 16 },
    { card: "card2", vendor: "AMD", vramGB: 3 },
    { card: "card0", vendor: "Intel", vramGB: 0 },
  ]);
});

await ok("readDrmGpus: no /sys/class/drm (Android, containers) is an empty list", () => {
  assert.deepEqual(hw.readDrmGpus(path.join(tmp, "missing")), []);
});

await ok("parseRocmSmi: VRAM per card from rocm-smi's JSON, bad input is empty", () => {
  const out = JSON.stringify({ card0: { "VRAM Total Memory (B)": String(8 * 1024 ** 3), "VRAM Total Used Memory (B)": "1" }, card1: { "VRAM Total Memory (B)": String(24 * 1024 ** 3) } });
  assert.deepEqual(hw.parseRocmSmi(out).map((g) => [g.card, g.vramGB]), [["card1", 24], ["card0", 8]]);
  assert.deepEqual(hw.parseRocmSmi("not json"), []);
});

await ok("gpuNameFor names the card from lspci, else by vendor", () => {
  const gpus = [{ name: "Intel Corporation UHD Graphics 630" }, { name: "Advanced Micro Devices, Inc. [AMD/ATI] Navi 32 [Radeon RX 7800 XT]" }];
  assert.match(hw.gpuNameFor("AMD", gpus), /Radeon RX 7800 XT/);
  assert.equal(hw.gpuNameFor("AMD", []), "AMD GPU");
});

await ok("CUDA is recommended for NVIDIA on Linux now that a Linux CUDA build is pinned; macOS stays Vulkan", () => {
  assert.equal(hw.gpuBackendFor("NVIDIA GeForce RTX 4070", "linux-x64"), "cuda");
  assert.equal(hw.gpuBackendFor("NVIDIA GeForce RTX 4070", "win32-x64"), "cuda");
  assert.equal(hw.gpuBackendFor("NVIDIA GeForce RTX 4070", "darwin-x64"), "vulkan");
  assert.equal(hw.gpuBackendFor("AMD Radeon RX 7800 XT", "linux-x64"), "vulkan");
});

await ok("physical cores from /proc/cpuinfo: distinct (package, core) pairs; ARM without core ids is null", () => {
  const x86 = [0, 1, 2, 3].map((p) => `processor\t: ${p}\nphysical id\t: 0\ncore id\t\t: ${p % 2}\n`).join("\n");
  assert.equal(hw.physicalCoresFromCpuinfo(x86), 2);
  const twoSockets = [0, 1].map((p) => `processor : ${p}\nphysical id : ${p}\ncore id : 0\n`).join("\n");
  assert.equal(hw.physicalCoresFromCpuinfo(twoSockets), 2);
  assert.equal(hw.physicalCoresFromCpuinfo("processor\t: 0\nBogoMIPS\t: 38.40\n\nprocessor\t: 1\n"), null);
});

// ── router packages ──────────────────────────────────────────────────────

const REQS = "# router deps\nscikit-learn==1.6.1\njinja2>=3.1.0  # templates\n\n-r other.txt\n";

await ok("requirements are parsed without comments, blanks or pip options", () => {
  assert.deepEqual(parseRequirements(REQS), ["scikit-learn==1.6.1", "jinja2>=3.1.0"]);
  assert.equal(requirementName("scikit-learn==1.6.1"), "scikit-learn");
  assert.equal(requirementName("Jinja2>=3.1.0"), "jinja2");
});

await ok("no scikit-learn wheel (Termux): it is skipped with a warning, prebuilt-only, and setup goes on", () => {
  const calls = [];
  const warnings = [];
  const r = installRouterRequirements(REQS, {
    pip: (args) => { calls.push(args.join(" ")); return args.includes("scikit-learn==1.6.1") ? 1 : 0; },
    warn: (m) => warnings.push(m),
  });
  assert.deepEqual(calls, ["install --only-binary=:all: scikit-learn==1.6.1", "install jinja2>=3.1.0"]);
  assert.deepEqual(r, { installed: ["jinja2>=3.1.0"], skipped: ["scikit-learn==1.6.1"] });
  assert.match(warnings.join("\n"), /heuristics only/);
});

await ok("a required package that fails still fails setup", () => {
  assert.throws(
    () => installRouterRequirements(REQS, { pip: (args) => (args.includes("jinja2>=3.1.0") ? 1 : 0) }),
    /could not install jinja2>=3\.1\.0/,
  );
});

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* in use */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
