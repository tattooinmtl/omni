// The llama.cpp build Omni runs, pinned to one release and verified.
//
// `/llama update` downloads the pinned build for this OS (Windows zip, Linux
// or macOS tarball; CUDA on Windows and Linux) from the official
// ggml-org/llama.cpp release, checks it against the SHA-256 GitHub publishes
// for that asset, unpacks it next to the current server folder, proves the
// new llama-server.exe runs and reports the expected build, and only then
// swaps it in. The previous folder is kept as `<binDir>.old` for rollback.
//
// Nothing downloads on its own: the user runs `/llama update`.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { downloadVerified, extractZip } from "./runtime-pack.mjs";

// b12125 (2026-11-05). Spark X2.6 (arch spark2_5) needs b10828 or later; the
// b8996 that older installs carry refuses to load it.
export const LLAMA_BUILD = {
  build: 12125,
  tag: "b12125",
  builds: {
    "win32-x64": {
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/llama-b12125-bin-win-cpu-x64.zip",
      sha256: "968091ccb8c230e0cf7e0eed386310703bebae4a4fd4375f0c57db53958307d8",
      size: 24730921,
    },
    // Linux and macOS: the release's own tarballs, same tag, GitHub's digests.
    // Termux (process.platform "android") has none: pkg install llama-cpp.
    "linux-x64": {
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/llama-b12125-bin-ubuntu-x64.tar.gz",
      sha256: "d23ae67c28cdae4b1fa5a4687442c787d0ef0e89d93512056e353b10495251ae",
      size: 23080676,
    },
    "linux-arm64": {
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/llama-b12125-bin-ubuntu-arm64.tar.gz",
      sha256: "be840bd4537ff05175b128fd93882468cfbc5fa21e3c3a82c66ec3495297f551",
      size: 18753340,
    },
    "darwin-arm64": {
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/llama-b12125-bin-macos-arm64.tar.gz",
      sha256: "2585d0d097ba3277b8856d81b8bb1b3d1b1556f27ccf3d6717f6438bb27070a6",
      size: 16671850,
    },
    "darwin-x64": {
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/llama-b12125-bin-macos-x64.tar.gz",
      sha256: "434b6c4bad334d937392a2f2629b4337544e39bb0881710659cf3b70d501f71a",
      size: 12411678,
    },
  },
  // CUDA 13.4, not 12.4: RTX 50-series (Blackwell, compute 12.0) has native
  // kernels only from CUDA 12.8 on. Needs NVIDIA driver 580 or newer. The
  // llama zip and the CUDA runtime (cuBLAS, cudart) unpack into one folder.
  cudaBuilds: {
    "win32-x64": [
      {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/llama-b12125-bin-win-cuda-13.4-x64.zip",
        sha256: "74e69c940f1c4a16703498ff68b4cb7992c59105c7c3244cac24f4053db4f88a",
        size: 170770422,
      },
      {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/cudart-llama-bin-win-cuda-13.4-x64.zip",
        sha256: "738f8c251ac22b70c3ae6f83a10cf222725df0395246a2cf58f32bdb85fbe668",
        size: 423535356,
      },
    ],
    "linux-x64": [
      {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/llama-b12125-bin-ubuntu-cuda-13.4-x64.tar.gz",
        sha256: "fcfe28f45f9ecab4ae99747355900074c8c20097d0c1942119abbc8cd124d343",
        size: 169888649,
      },
      {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/cudart-llama-b12125-bin-ubuntu-cuda-13.4-x64.tar.gz",
        sha256: "5a137d1eacdf18adf4dbe09e92ef971b742952cd429dfddf30ec0c31d1150286",
        size: 440232312,
      },
    ],
    "linux-arm64": [
      {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/llama-b12125-bin-ubuntu-cuda-13.4-arm64.tar.gz",
        sha256: "04b78a52ec7daa39c29b418512a5722f2a9ce0d880242a3f019662f374bdf678",
        size: 164909948,
      },
      {
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b12125/cudart-llama-b12125-bin-ubuntu-cuda-13.4-arm64.tar.gz",
        sha256: "fbde66e3a6a161b9f5419fd2ae59cd282b587e71d1b264d9633546987253fadd",
        size: 552521394,
      },
    ],
  },
};

// Platforms with a pinned CUDA build (/llama update cuda).
export const CUDA_BUILD_PLATFORMS = Object.keys(LLAMA_BUILD.cudaBuilds);

// Total download for a variant, in MB (10^6 bytes), or null when none is pinned here.
export function variantDownloadMB(variant = "cpu", key) {
  const assets = pinnedAssets(variant, key);
  return assets ? Math.round(assets.reduce((n, a) => n + a.size, 0) / 1e6) : null;
}

// Unpack one archive into `staged`, merged with what is already there. The
// Windows zips are flat; the Linux/macOS tarballs wrap everything in a
// folder (llama-b12125/…), so single wrapping folders are stepped through
// until the files show — llama-server has to sit at the top of binDir, with
// the libraries it loads from its own folder beside it.
export function unpackInto(archive, staged, { extract = extractZip } = {}) {
  const x = `${staged}.x`;
  fs.rmSync(x, { recursive: true, force: true });
  try {
    extract(archive, x);
    let src = x;
    for (;;) {
      const entries = fs.readdirSync(src, { withFileTypes: true });
      if (entries.length === 1 && entries[0].isDirectory()) src = path.join(src, entries[0].name);
      else break;
    }
    fs.mkdirSync(staged, { recursive: true });
    fs.cpSync(src, staged, { recursive: true, force: true, verbatimSymlinks: true });
  } finally {
    fs.rmSync(x, { recursive: true, force: true });
  }
}

export const BUILD_VARIANTS = ["cpu", "cuda"];

// Oldest build that can run the official model (see model-profiles.mjs).
export const MIN_BUILD_FOR_SPARK = 10828;

// Parse the build number out of `llama-server --version`. Two shapes exist:
//   new: "version: 0.9.0-dev (build 12125, commit 7d516e25e)"
//   old: "version: 8996 (c3c150539)"
export function parseBuildVersion(text) {
  const s = String(text || "");
  const m = s.match(/\(build\s+(\d+)/i) || s.match(/version:\s*(\d+)\b/i);
  return m ? Number(m[1]) : null;
}

// Ask a llama-server binary which build it is. Returns null when the binary
// is missing or does not answer. The first run of a freshly unpacked exe can
// stall while antivirus scans it (seen: one /llama update probe got no answer
// at all, the retry took 2.9 s), so allow a long timeout and try twice.
export function installedBuild(exePath, { attempts = 2, timeout = 60000, run = spawnSync } = {}) {
  if (!exePath || !fs.existsSync(exePath)) return null;
  for (let i = 0; i < attempts; i++) {
    const r = run(exePath, ["--version"], {
      cwd: path.dirname(exePath),
      encoding: "utf8",
      windowsHide: true,
      timeout,
    });
    const build = parseBuildVersion(`${r.stdout || ""}\n${r.stderr || ""}`);
    if (build !== null) return build;
  }
  return null;
}

const platformKey = () => `${process.platform}-${process.arch}`;
export function pinnedAsset(key = platformKey()) {
  return LLAMA_BUILD.builds[key] || null;
}

// Every archive a variant needs, in unpack order; null when none is pinned.
export function pinnedAssets(variant = "cpu", key = platformKey()) {
  if (!BUILD_VARIANTS.includes(variant)) return null;
  if (variant === "cuda") return LLAMA_BUILD.cudaBuilds[key] || null;
  const a = pinnedAsset(key);
  return a ? [a] : null;
}

// Where each variant lives: CPU in llama.binDir, CUDA next to it in
// <binDir>-cuda, so its own ggml DLLs never mix with the CPU build's.
export function variantDir(binDir, variant = "cpu") {
  return variant === "cuda" ? `${binDir}-cuda` : binDir;
}

// Which devices a build sees: "CUDA0: NVIDIA GeForce RTX 5060 Ti (8151 MiB…)".
// [] when there are none (no NVIDIA GPU, or a driver too old for CUDA 13).
export function listDevices(exePath, { run = spawnSync } = {}) {
  if (!exePath || !fs.existsSync(exePath)) return [];
  const r = run(exePath, ["--list-devices"], { cwd: path.dirname(exePath), encoding: "utf8", windowsHide: true, timeout: 60000 });
  const out = `${r.stdout || ""}\n${r.stderr || ""}`;
  const after = out.split(/Available devices:/i)[1] || "";
  return after.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[A-Za-z]+\d+\s*:/.test(l));
}

// The swap renames binDir → binDir.old, then binDir.new → binDir. If the
// process dies between the two, binDir is missing and .old holds the last
// good build: put it back. Called before every update and every server start.
// While an update holds the folder's lock, the missing folder is that
// update mid-swap, not a crash: leave it alone (the installer itself passes
// heldLock, since it owns the lock).
export function recoverInterruptedUpdate(binDir, { heldLock = false } = {}) {
  const backup = `${binDir}.old`;
  if (!heldLock && lockIsLive(`${binDir}.update.lock`)) return false;
  if (!fs.existsSync(binDir) && fs.existsSync(backup)) {
    fs.renameSync(backup, binDir);
    return true;
  }
  return false;
}

// One update per server folder at a time: both would share .new and .old.
// A lock older than 30 minutes is a leftover from a crashed update.
// The owner touches its lock every LOCK_HEARTBEAT_MS, so a lock is stale only
// when nothing has touched it for LOCK_STALE_MS — a crashed update — however
// long a slow CUDA download takes.
export const LOCK_HEARTBEAT_MS = 30 * 1000;
export const LOCK_STALE_MS = 5 * 60 * 1000;

function lockIsLive(lock, now = Date.now()) {
  try {
    return now - fs.statSync(lock).mtimeMs <= LOCK_STALE_MS;
  } catch {
    return false; // no lock
  }
}

function takeLock(binDir, { heartbeatMs = LOCK_HEARTBEAT_MS } = {}) {
  const lock = `${binDir}.update.lock`;
  if (fs.existsSync(lock) && !lockIsLive(lock)) fs.rmSync(lock, { force: true });
  try {
    fs.closeSync(fs.openSync(lock, "wx"));
  } catch (e) {
    if (e.code === "EEXIST") throw new Error(`another llama.cpp update is already running for ${binDir} (lock: ${lock})`);
    throw e;
  }
  const beat = setInterval(() => {
    try { const t = new Date(); fs.utimesSync(lock, t, t); } catch { /* lock gone */ }
  }, heartbeatMs);
  beat.unref();
  return () => { clearInterval(beat); fs.rmSync(lock, { force: true }); };
}

// A stalled connection must not leave /llama update hanging forever. This is
// how long nothing may arrive, not how long the download may take: the CUDA
// one is 400 MB and more, over any line.
export const DOWNLOAD_TIMEOUT_MS = 2 * 60 * 1000;

// Download, verify, stage, prove, swap. `binDir` is the folder Omni spawns
// llama-server from. Returns { from, to, binDir, backup, leftBehind }, where
// leftBehind lists split backend binaries (llama-server-vulkan.exe …) the CPU
// archive doesn't carry: they stay in the backup, since they link against the
// old build's DLLs and would break next to the new ones.
// `binDir` is the variant's own folder (see variantDir).
export async function installPinnedBuild(binDir, { onProgress, onStep, fetchImpl = fetch, key, probe = installedBuild, timeoutMs = DOWNLOAD_TIMEOUT_MS, variant = "cpu" } = {}) {
  if (!BUILD_VARIANTS.includes(variant)) {
    throw new Error(`unknown llama.cpp build variant "${variant}" — expected one of: ${BUILD_VARIANTS.join(", ")}`);
  }
  const assets = pinnedAssets(variant, key);
  if (!assets) {
    throw new Error(
      `no pinned llama.cpp ${variant} build for ${key || platformKey()} — download one from https://github.com/ggml-org/llama.cpp/releases and set llama.binDir`
    );
  }
  const release = takeLock(binDir);
  try {
    recoverInterruptedUpdate(binDir, { heldLock: true });
    return await installLocked(binDir, assets, { onProgress, onStep, fetchImpl, key, probe, timeoutMs, variant });
  } finally {
    release();
  }
}

async function installLocked(binDir, assets, { onProgress, onStep, fetchImpl, key, probe, timeoutMs, variant }) {
  const exeName = process.platform === "win32" || (key || "").startsWith("win32") ? "llama-server.exe" : "llama-server";
  const from = probe(path.join(binDir, exeName));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `omni-llama-${LLAMA_BUILD.tag}-`));
  const staged = `${binDir}.new`;
  const backup = `${binDir}.old`;
  let stall = null, abort = null;
  const alive = () => {
    clearTimeout(stall);
    stall = setTimeout(() => abort?.abort(new DOMException("no data arrived", "TimeoutError")), timeoutMs);
  };
  const timedFetch = (url, opts = {}) => {
    abort = new AbortController();
    alive();
    return fetchImpl(url, { ...opts, signal: abort.signal });
  };
  try {
    fs.rmSync(staged, { recursive: true, force: true });
    for (const asset of assets) {
      const zip = path.join(tmp, path.basename(new URL(asset.url).pathname));
      onStep?.(`downloading ${path.basename(zip)} (${(asset.size / 1048576).toFixed(1)} MB)`);
      try {
        await downloadVerified(asset.url, zip, asset.sha256, { onProgress: (...p) => { alive(); onProgress?.(...p); }, fetchImpl: timedFetch, maxBytes: asset.size });
      } catch (e) {
        if (e.name === "TimeoutError" || e.name === "AbortError") {
          throw new Error(`the download stalled (nothing arrived for ${Math.round(timeoutMs / 1000)} s) and was stopped; nothing was installed — run /llama update${variant === "cuda" ? " cuda" : ""} again`);
        }
        throw e;
      } finally {
        clearTimeout(stall);
      }
      onStep?.("checksum ok — unpacking");
      unpackInto(zip, staged);
      fs.rmSync(zip, { force: true }); // the CUDA runtime is 400 MB; don't hold both
    }
    const stagedExe = path.join(staged, exeName);
    if (!fs.existsSync(stagedExe)) throw new Error(`the archive has no ${exeName}; nothing was installed`);

    const to = probe(stagedExe);
    if (to !== LLAMA_BUILD.build) {
      throw new Error(`the new ${exeName} reports build ${to ?? "?"} instead of ${LLAMA_BUILD.build}; nothing was installed`);
    }

    onStep?.("swapping it in");
    fs.rmSync(backup, { recursive: true, force: true });
    const hadOld = fs.existsSync(binDir);
    if (hadOld) fs.renameSync(binDir, backup);
    try {
      fs.renameSync(staged, binDir);
    } catch (e) {
      if (hadOld) fs.renameSync(backup, binDir); // roll back
      throw e;
    }
    const leftBehind = hadOld
      ? fs.readdirSync(backup).filter((f) => /^llama-server-.+\.exe$|^llama-server-[^.]+$/i.test(f) && !fs.existsSync(path.join(binDir, f)))
      : [];
    return { from, to, binDir, backup: hadOld ? backup : null, leftBehind };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(staged, { recursive: true, force: true });
  }
}
