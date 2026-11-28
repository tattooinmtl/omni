// Profiles: separate Omni homes on one PC (settings and keys, memory,
// sessions, schedule, inbox), e.g. one for work and one for your own projects.
//
//   omni --profile work             run with the "work" profile (made on first use)
//   omni profile list               the profiles, and which is in use
//   omni profile create <name> [--copy-settings]
//   omni profile delete <name> --yes
//
// A profile lives in <home>/profiles/<name>, where <home> is the Omni home
// without a profile (OMNI_HOME, or <install>/agent). bin/omni.mjs reads
// --profile before anything else loads, since every module resolves the
// home once, at import. This file imports nothing of Omni's for that reason.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const INSTALL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

// The home without a profile.
export function baseHome(env = process.env) {
  return env.OMNI_PROFILE_BASE || env.OMNI_HOME || path.join(INSTALL_ROOT, "agent");
}

export function checkName(name) {
  const n = String(name || "");
  if (!NAME.test(n)) throw new Error(`a profile name is 1 to 32 letters, digits, - or _ (not "${n}")`);
  if (n.toLowerCase() === "default") throw new Error('"default" means no profile: run omni without --profile');
  return n.toLowerCase();
}

export function profileHome(name, base = baseHome()) {
  return path.join(base, "profiles", checkName(name));
}

// Take --profile <name> (or --profile=<name>) out of argv and point the
// environment at it. Returns the profile's name, or null.
export function applyProfileArg(argv, env = process.env) {
  let name = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--profile") { name = argv[i + 1]; argv.splice(i, 2); break; }
    if (a.startsWith("--profile=")) { name = a.slice(10); argv.splice(i, 1); break; }
  }
  if (name == null) return null;
  const n = checkName(name);
  const base = baseHome(env);
  env.OMNI_PROFILE_BASE = base;
  env.OMNI_PROFILE = n;
  env.OMNI_HOME = path.join(base, "profiles", n);
  fs.mkdirSync(env.OMNI_HOME, { recursive: true });
  return n;
}

export function listProfiles(base = baseHome()) {
  let names = [];
  try { names = fs.readdirSync(path.join(base, "profiles"), { withFileTypes: true }).filter((d) => d.isDirectory() && NAME.test(d.name)).map((d) => d.name); } catch { /* none yet */ }
  return names.sort().map((name) => {
    const dir = path.join(base, "profiles", name);
    return { name, dir, configured: fs.existsSync(path.join(dir, "settings.json")) };
  });
}

export function createProfile(name, { copySettings = false, base = baseHome() } = {}) {
  const dir = profileHome(name, base);
  if (fs.existsSync(dir)) throw new Error(`profile ${path.basename(dir)} already exists (${dir})`);
  fs.mkdirSync(dir, { recursive: true });
  let copied = false;
  const from = path.join(base, "settings.json");
  if (copySettings && fs.existsSync(from)) { fs.copyFileSync(from, path.join(dir, "settings.json")); copied = true; }
  return { dir, copied };
}

export function deleteProfile(name, { base = baseHome(), current = process.env.OMNI_PROFILE || null } = {}) {
  const n = checkName(name);
  if (current && current === n) throw new Error(`profile ${n} is the one in use; run without --profile ${n} to delete it`);
  const dir = profileHome(n, base);
  if (!fs.existsSync(dir)) throw new Error(`no profile ${n}`);
  fs.rmSync(dir, { recursive: true, force: true });
  return dir;
}

// `omni profile …` (before any of Omni loads). Returns the exit code.
export function profileCli(args, { log = console.log, err = console.error } = {}) {
  const [sub, name, ...rest] = args;
  try {
    if (!sub || sub === "list") {
      const list = listProfiles();
      const cur = process.env.OMNI_PROFILE || null;
      log(`${cur ? " " : "*"} default   ${baseHome()}`);
      for (const p of list) log(`${p.name === cur ? "*" : " "} ${p.name.padEnd(9)} ${p.dir}${p.configured ? "" : "  (not set up yet)"}`);
      log("run one with: omni --profile <name>");
      return 0;
    }
    if (sub === "create") {
      const r = createProfile(name, { copySettings: rest.includes("--copy-settings") });
      log(`made profile ${checkName(name)} in ${r.dir}${r.copied ? " (with a copy of your settings and keys)" : ""}`);
      log(`start it with: omni --profile ${checkName(name)}`);
      return 0;
    }
    if (sub === "delete" || sub === "remove") {
      if (!rest.includes("--yes")) {
        err(`this deletes the profile's settings, keys, memory and sessions for good. Run: omni profile delete ${name || "<name>"} --yes`);
        return 1;
      }
      log(`deleted ${deleteProfile(name)}`);
      return 0;
    }
    err("usage: omni profile [list | create <name> [--copy-settings] | delete <name> --yes]");
    return 1;
  } catch (e) {
    err(`profile: ${e.message}`);
    return 1;
  }
}
