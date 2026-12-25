// The slim summary of a session: a few KB that still say what was asked, what
// was done, which files changed and what is left, when nobody wants to open a
// log of many MB. Kept in <home>/sessions/<folder>/<time>/summary.md, beside
// the log, and rewritten as the work goes on, so a crash leaves it too.
//
// It is made from the log's own records, not by a model: it costs nothing,
// works offline, and an old log gets the same summary when it is compressed.

import fs from "node:fs";
import path from "node:path";
import { isMutatingCall } from "./permission-mode.mjs";

const MAX_TURNS = 20, MAX_FILES = 60, MAX_LEFT = 15;
const flat = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (p?.type === "text" ? p.text : p?.type === "image_url" ? "[picture]" : "")).join(" ") : "");

function changedPaths(name, args) {
  if (args.dry_run || !isMutatingCall(name, args)) return [];
  if (name === "apply_patch") return [...String(args.patch || "").matchAll(/^(?:\+\+\+ (?:b\/)?|\*\*\* (?:Add|Update|Delete) File: )(.+)$/gm)].map((m) => m[1].trim()).filter((p) => p !== "/dev/null");
  if (name === "create_markdown_report") return [args.filename];
  return [args.path, args.file, args.file_path, args.to, args.dest, args.destination];
}

export class SessionSummary {
  constructor({ cwd = null, code = null, started = null } = {}) {
    Object.assign(this, { cwd, code, started });
    this.reset();
  }

  reset() {
    this.turns = []; // { at, ask, did, stopped }
    this.files = new Map(); // path → times changed
    this.commands = 0;
    this.count = 0; // conversation records, what a rewind counts in
  }

  // Take in one log record. True when it ends a turn, one way or another.
  feed(r) {
    if (r.type === "session_start") { this.cwd ??= r.cwd; this.started ??= r.time; return false; }
    if (r.type === "rewind" && Number.isInteger(r.keep)) {
      if (r.keep === 0) this.reset();
      else { this.turns = this.turns.filter((t) => t.at < r.keep); this.count = Math.min(this.count, r.keep); }
      return true;
    }
    const turn = this.turns.at(-1);
    if (r.type === "error" || r.type === "interrupt_checkpoint") {
      if (turn && !turn.did) turn.stopped = flat(r.message || r.reason || "interrupted", 200);
      return true;
    }
    if (r.type === "user" || (r.type === "skill" && r.skill)) {
      const said = r.type === "skill" ? `/${r.skill} ${r.arg || ""}` : r.synthetic ? r.userText : text(r.content);
      // "(btw …" and "[…" are the notes Omni adds, as in describeSession.
      if (said && said.trim() && !/^(\(btw|\[(?!picture))/.test(said.trim())) this.turns.push({ at: this.count, ask: flat(said, 300), did: "", stopped: "" });
      this.count++;
      return false;
    }
    if (r.type === "assistant" && r.message) {
      this.count++;
      const said = text(r.message.content).trim();
      if (turn && said) turn.last = said;
      if (r.message.tool_calls?.length) return false;
      if (turn && said) { turn.did = said; turn.stopped = ""; }
      return true;
    }
    if (r.type === "tool") {
      if (r.tool_call_id) this.count++;
      if (typeof r.result === "string" && /^(ERROR|DENIED|BLOCKED|NOT RUN|DRY RUN)\b/.test(r.result)) return false;
      const args = r.args && typeof r.args === "object" ? r.args : {};
      if (r.name === "run_shell" || r.name === "start_process") this.commands++;
      for (const p of changedPaths(r.name, args)) {
        if (typeof p !== "string" || !p.trim()) continue;
        const rel = this.cwd ? path.relative(this.cwd, path.resolve(this.cwd, p)) : p;
        const name = !rel || rel.startsWith("..") ? p : rel.replaceAll("\\", "/");
        const n = this.files.get(name) || 0;
        this.files.delete(name); // the newest last
        this.files.set(name, n + 1);
      }
    }
    return false;
  }

  // What is left: the request that got no answer, then the open todos.
  left(todos = []) {
    const out = [];
    const turn = this.turns.at(-1);
    if (turn && !turn.did) out.push(`Not finished: ${turn.ask}${turn.stopped ? ` (stopped: ${turn.stopped})` : ""}${turn.last ? `. Last said: ${flat(turn.last, 300)}` : ""}`);
    const open = todos.filter((t) => t && t.status !== "done");
    for (const t of open.slice(0, MAX_LEFT)) out.push(`${t.id} [${t.status}] ${flat(t.title, 160)}`);
    if (open.length > MAX_LEFT) out.push(`… and ${open.length - MAX_LEFT} more in omni/todos.json`);
    return out;
  }

  // todos: the project's list now. null for a finished old session: today's
  // list says nothing about what was open then.
  render({ todos = null } = {}) {
    const turns = this.turns;
    if (!turns.length) return null;
    const shown = turns.length > MAX_TURNS ? [...turns.slice(0, 3), null, ...turns.slice(-(MAX_TURNS - 3))] : turns;
    const files = [...this.files];
    const left = this.left(todos || []);
    const last = turns.at(-1);
    return [
      `# ${flat(turns[0].ask, 90)}`,
      "",
      `- Folder: ${this.cwd || "unknown"}`,
      `- Started: ${this.started || "unknown"}`,
      ...(this.code ? [`- Resume: \`/resume ${this.code}\` or \`omni --resume ${this.code}\``] : []),
      "",
      "## Left to do",
      ...(left.length ? left.map((l) => `- ${l}`) : [todos ? "- Nothing open: the last request was answered and the todo list has no open item." : "- The last request was answered."]),
      "",
      `## What was done (${turns.length} request${turns.length === 1 ? "" : "s"}, ${this.commands} command${this.commands === 1 ? "" : "s"})`,
      ...shown.map((t) => (t ? `- **${flat(t.ask, 160)}** → ${t.did ? flat(t.did, 260) : t.stopped ? `stopped: ${t.stopped}` : "no answer yet"}` : `- … ${turns.length - MAX_TURNS} more …`)),
      "",
      ...(files.length ? [`## Files changed (${files.length})`, ...(files.length > MAX_FILES ? [`- … ${files.length - MAX_FILES} earlier ones`] : []), ...files.slice(-MAX_FILES).map(([f, n]) => `- ${f}${n > 1 ? ` (${n}×)` : ""}`), ""] : []),
      ...(last.did ? ["## Last answer", last.did.length > 1500 ? last.did.slice(0, 1500) + "…" : last.did, ""] : []),
    ].join("\n");
  }
}

export function projectTodos(cwd) {
  try { const t = JSON.parse(fs.readFileSync(path.join(cwd, "omni", "todos.json"), "utf8")).todos; return Array.isArray(t) ? t : []; } catch { return []; }
}

export function summaryOf(records, meta = {}) {
  const s = new SessionSummary(meta);
  for (const r of records) s.feed(r);
  return s;
}
