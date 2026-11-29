// Keys saved by `opencode auth login`, offered to Omni's providers.
//
// OpenCode keeps one credential per provider in
//   $XDG_DATA_HOME/opencode/auth.json   (default ~/.local/share/opencode/auth.json,
//                                         the same path on Windows)
// shaped { "<provider id>": { "type": "api", "key": "..." } } (or "oauth" /
// "wellknown" entries, which Omni can't use: they need OpenCode's own client).
//
// The keys fill only provider slots that are still empty after settings.json
// and the environment, and saveSettings strips them back out, the same way it
// does for env-supplied keys. So they are never copied into settings.json, and
// a key set with /apikey always wins.
//
// Off switches: settings.opencodeAuth = false, or OMNI_OPENCODE_AUTH=off. A
// path in OMNI_OPENCODE_AUTH reads that file instead (what the tests use).
//
// A leaf module (fs/os/path only) because core/config.mjs imports it.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// OpenCode provider ids (models.dev ids) that Omni names differently. Every
// other id maps to the Omni provider of the same name, if there is one.
export const OPENCODE_PROVIDER_ALIASES = {
  anthropic: "claude",
  minimax: "minimax.io",
  moonshotai: "kimi",
  "moonshotai-cn": "kimi",
  togetherai: "together",
  "fireworks-ai": "fireworks",
};

const OFF = /^(off|0|false|no|none)$/i;

export function opencodeAuthPath(env = process.env) {
  const override = String(env.OMNI_OPENCODE_AUTH || "").trim();
  if (override && OFF.test(override)) return null;
  if (override) return override;
  const dataHome = String(env.XDG_DATA_HOME || "").trim() || path.join(os.homedir(), ".local", "share");
  return path.join(dataHome, "opencode", "auth.json");
}

let cache = { file: null, mtimeMs: -1, entries: {} };

// { opencodeId: key } for every usable API-key entry. Missing or unreadable
// file → {}. Re-read only when the file changes.
export function readOpencodeKeys(env = process.env) {
  const file = opencodeAuthPath(env);
  if (!file) return {};
  let stat;
  try { stat = fs.statSync(file); } catch { return {}; }
  if (cache.file === file && cache.mtimeMs === stat.mtimeMs) return cache.entries;
  const entries = {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const [id, cred] of Object.entries(raw || {})) {
      const key = cred && cred.type === "api" && typeof cred.key === "string" ? cred.key.trim() : "";
      if (key) entries[id] = key;
    }
  } catch { /* half-written or not JSON: treat as no keys */ }
  cache = { file, mtimeMs: stat.mtimeMs, entries };
  return entries;
}

export function omniProviderFor(opencodeId) {
  const id = String(opencodeId || "").toLowerCase();
  return OPENCODE_PROVIDER_ALIASES[id] || id;
}

// The OpenCode key for an Omni provider, or undefined. An exact id match wins
// over an alias, so a custom OpenCode provider named "kimi" beats "moonshotai".
export function opencodeKeyFor(providerName, { settings = null, env = process.env } = {}) {
  if (settings && settings.opencodeAuth === false) return undefined;
  const name = String(providerName || "").toLowerCase();
  const keys = readOpencodeKeys(env);
  if (keys[name]) return keys[name];
  for (const [id, key] of Object.entries(keys)) {
    if (omniProviderFor(id) === name) return key;
  }
  return undefined;
}

// For /opencode: which OpenCode entries Omni can use, and which it can't.
export function opencodeKeyReport(providerNames, { settings = null, env = process.env } = {}) {
  const known = new Set((providerNames || []).map((n) => String(n).toLowerCase()));
  const used = [];
  const unmatched = [];
  for (const id of Object.keys(readOpencodeKeys(env))) {
    const target = known.has(id.toLowerCase()) ? id.toLowerCase() : omniProviderFor(id);
    if (known.has(target)) used.push({ id, provider: target });
    else unmatched.push(id);
  }
  return { file: opencodeAuthPath(env), enabled: !(settings && settings.opencodeAuth === false), used, unmatched };
}
