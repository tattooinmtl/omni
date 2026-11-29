// An Obsidian vault as a brain: a small MCP server over stdio for a folder of
// Markdown notes (an Obsidian vault, or the Global Brain's memory vault).
//
//   node src/integrations/vault-mcp.mjs --vault <folder>
//
// The /dashboard links an app to it (Omi's mcp/obsidian-vault.json, OmniOne's
// .gwn-mcp.json). It needs no Obsidian app, plugin or download: it reads and
// writes the .md files directly, so Obsidian sees the changes as usual.
//
// Tools: vault_search, vault_read, vault_list, vault_recent, vault_write.
// Every path is relative to the vault and has to stay inside it; writes are
// Markdown only, and nothing is ever deleted. Dot-folders (.obsidian, .git,
// .trash) are skipped.

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { atomicWriteFileSync } from "../core/atomic-write.mjs";

const MAX_FILES = 20_000;
const MAX_READ = 200_000;

export const VAULT_TOOLS = [
  {
    name: "vault_search",
    description: "Search the notes in the vault (file names and text, case-insensitive). Returns matching notes with the lines that match.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "number", description: "most notes to return (default 20)" } }, required: ["query"] },
  },
  {
    name: "vault_read",
    description: "Read one note, by its path relative to the vault (e.g. \"20-Concepts/Brains.md\").",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "vault_list",
    description: "List the notes and folders in a vault folder (the vault's top level by default).",
    inputSchema: { type: "object", properties: { folder: { type: "string" } } },
  },
  {
    name: "vault_recent",
    description: "The most recently changed notes.",
    inputSchema: { type: "object", properties: { limit: { type: "number", description: "default 15" } } },
  },
  {
    name: "vault_write",
    description: "Create a note, append to one, or replace one. Markdown (.md) only; nothing is deleted.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        mode: { type: "string", enum: ["create", "append", "overwrite"], description: "create (default) fails if the note exists" },
      },
      required: ["path", "content"],
    },
  },
];

// A vault path → an absolute path inside the vault, or an error.
export function insideVault(vault, rel) {
  const root = path.resolve(vault);
  const p = path.resolve(root, String(rel || "").replace(/^[\\/]+/, ""));
  const back = path.relative(root, p);
  if (back.startsWith("..") || path.isAbsolute(back)) throw new Error(`"${rel}" is outside the vault`);
  if (back.split(/[\\/]/).some((part) => part.startsWith("."))) throw new Error(`"${rel}" is in a hidden folder`);
  return p;
}

const rel = (vault, p) => path.relative(path.resolve(vault), p).split(path.sep).join("/");

function* walk(dir, count = { n: 0 }) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p, count);
    else if (e.isFile() && /\.md$/i.test(e.name)) {
      if (++count.n > MAX_FILES) return;
      yield p;
    }
  }
}

export function vaultSearch(vault, query, limit = 20) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) throw new Error("query is empty");
  const words = q.split(/\s+/);
  const hits = [];
  for (const file of walk(path.resolve(vault))) {
    const name = rel(vault, file);
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch { continue; }
    const lower = text.toLowerCase();
    const nameHit = words.every((w) => name.toLowerCase().includes(w));
    if (!nameHit && !words.every((w) => lower.includes(w))) continue;
    const lines = text.split(/\r?\n/).map((l, i) => ({ n: i + 1, l })).filter(({ l }) => words.some((w) => l.toLowerCase().includes(w))).slice(0, 3);
    hits.push({ path: name, score: (nameHit ? 10 : 0) + lines.length, lines: lines.map(({ n, l }) => `${n}: ${l.trim().slice(0, 200)}`) });
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return hits.slice(0, Math.max(1, Math.min(100, Number(limit) || 20)));
}

export function vaultRead(vault, p) {
  const file = insideVault(vault, p);
  const text = fs.readFileSync(file, "utf8");
  return text.length > MAX_READ ? text.slice(0, MAX_READ) + "\n…(cut)" : text;
}

export function vaultList(vault, folder = "") {
  const dir = insideVault(vault, folder);
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith(".") && (e.isDirectory() || /\.md$/i.test(e.name)))
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    .sort();
}

export function vaultRecent(vault, limit = 15) {
  const files = [];
  for (const f of walk(path.resolve(vault))) {
    try { files.push({ path: rel(vault, f), mtime: fs.statSync(f).mtimeMs }); } catch { /* gone */ }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files.slice(0, Math.max(1, Math.min(100, Number(limit) || 15))).map((f) => ({ path: f.path, changed: new Date(f.mtime).toISOString() }));
}

export function vaultWrite(vault, p, content, mode = "create") {
  if (!/\.md$/i.test(String(p || ""))) throw new Error("notes are .md files: give a path ending in .md");
  const file = insideVault(vault, p);
  const there = fs.existsSync(file);
  if (mode === "create" && there) throw new Error(`${p} already exists: use mode "append" or "overwrite"`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (mode === "append" && there) {
    const old = fs.readFileSync(file, "utf8");
    fs.appendFileSync(file, (old.endsWith("\n") || !old ? "" : "\n") + String(content));
  } else {
    atomicWriteFileSync(file, String(content));
  }
  return `${there ? (mode === "append" ? "appended to" : "replaced") : "created"} ${rel(vault, file)}`;
}

export function callVaultTool(vault, name, args = {}) {
  switch (name) {
    case "vault_search": return JSON.stringify(vaultSearch(vault, args.query, args.limit), null, 2);
    case "vault_read": return vaultRead(vault, args.path);
    case "vault_list": return vaultList(vault, args.folder).join("\n");
    case "vault_recent": return JSON.stringify(vaultRecent(vault, args.limit), null, 2);
    case "vault_write": return vaultWrite(vault, args.path, args.content ?? "", args.mode || "create");
    default: throw new Error(`no tool "${name}"`);
  }
}

// One JSON-RPC message in, the reply out (null for a notification).
export function handleMessage(vault, msg) {
  if (!msg || typeof msg !== "object" || msg.id === undefined || msg.id === null) return null;
  const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      return ok({
        protocolVersion: msg.params?.protocolVersion || "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "obsidian-vault", version: "1.0.0" },
        instructions: `An Obsidian-style vault of Markdown notes at ${vault}. Search before writing; append to an existing note rather than making a near-duplicate.`,
      });
    case "ping": return ok({});
    case "tools/list": return ok({ tools: VAULT_TOOLS });
    case "tools/call":
      try {
        return ok({ content: [{ type: "text", text: callVaultTool(vault, msg.params?.name, msg.params?.arguments || {}) }] });
      } catch (e) {
        return ok({ content: [{ type: "text", text: e.message || String(e) }], isError: true });
      }
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } };
  }
}

export function serveVault(vault, input = process.stdin, output = process.stdout) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch {
      output.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }) + "\n");
      return;
    }
    const reply = handleMessage(vault, msg);
    if (reply) output.write(JSON.stringify(reply) + "\n");
  });
  return rl;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf("--vault");
  const vault = i !== -1 ? process.argv[i + 1] : process.env.OBSIDIAN_VAULT_PATH;
  if (!vault || !fs.existsSync(vault)) {
    process.stderr.write(`vault-mcp: no vault folder at ${vault || "(none given: --vault <folder>)"}\n`);
    process.exit(1);
  }
  serveVault(path.resolve(vault));
}
