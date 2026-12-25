// Omni extension: execute_code — a short JavaScript program that calls
// Omni's tools in a loop, so twenty small steps cost one model round trip.
// Contract: export default { name, tools: [...OpenAI schemas], impl: { name: fn } }
//
//   const files = (await omni.call("find_files", { pattern: "*.test.mjs" })).split("\n");
//   for (const f of files) {
//     const out = await omni.call("run_shell", { command: `node ${f}` });
//     if (!/0 failed/.test(out)) console.log(f, out.split("\n").slice(-3).join(" "));
//   }
//
// The program runs in its own Node process, in the workspace, with a global
// `omni` ({ call(tool, args) → result text, tools: [names] }). Every
// omni.call goes through the same gates as the model's own tool calls:
// plan mode, permission settings (and "ask" prompts), the high-risk command
// gate and PreToolUse hooks (src/core/agent.mjs, gateToolCall). What it
// prints is the result; so is what it returns, if anything.
//
// It is code running on this PC, like run_shell: it follows run_shell's
// permission unless you set execute_code's own (COMMAND_TOOLS), plan mode
// refuses it, and with the Docker or SSH backend it refuses to run, since
// it would run here rather than there.

import { fork } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { sessionTempDir, sessionTempEnv, noteCommand } from "../src/core/session-temp.mjs";

const MAX_CALLS = 200;
const MAX_OUTPUT = 60_000;
// Tools a program may not call: ones that talk to the user, start other
// agents, change Omni itself, or drive the screen.
const NOT_FROM_CODE = new Set([
  "execute_code", "spawn_agent", "merge_agent", "stop_agent", "ask_user", "exit_plan_mode", "goal_complete",
  "load_tools", "create_tool", "settings_add_model", "settings_set_apikey", "self_review", "schedule",
]);
const callable = (name) => !NOT_FROM_CODE.has(name) && !String(name).startsWith("computer_");

const PRELUDE = `
const __pending = new Map(); let __n = 0;
process.on("message", (m) => { const p = __pending.get(m.id); if (!p) return; __pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result); });
globalThis.omni = Object.freeze({
  tools: Object.freeze(JSON.parse(process.env.OMNI_CODE_TOOLS || "[]")),
  call(tool, args = {}) {
    if (typeof tool !== "string") return Promise.reject(new Error("omni.call(tool, args): tool is a name"));
    const id = ++__n;
    return new Promise((resolve, reject) => { __pending.set(id, { resolve, reject }); process.send({ id, tool, args }); });
  },
});
`;

function wrap(code) {
  // An async function, so the program can await and return.
  return `${PRELUDE}
(async () => {
${code}
})().then((v) => { if (v !== undefined) console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2)); process.exit(0); },
         (e) => { console.error(String(e && e.stack || e)); process.exit(1); });
`;
}

async function executeCode(args = {}, ctx = {}) {
  const code = String(args.code || "");
  if (!code.trim()) return "execute_code error: code is required (JavaScript; await omni.call(tool, args) for Omni's tools)";
  const { currentBackend } = await import("../src/core/shell-backend.mjs");
  const backend = currentBackend();
  if (backend.kind !== "local") {
    return `execute_code error: commands run on ${backend.kind === "docker" ? "a Docker container" : `ssh ${backend.host}`} (/backend), and a program would run on this PC instead. Use run_shell with node there.`;
  }
  const { gateToolCall } = await import("../src/core/agent.mjs");
  const { tools, runTool } = await import("../src/tools/index.mjs");
  const names = tools.map((t) => t.function?.name).filter((n) => n && callable(n));

  const dir = fs.mkdtempSync(path.join(sessionTempDir(), "omni-code-"));
  const file = path.join(dir, "program.mjs");
  fs.writeFileSync(file, wrap(code));
  const timeoutMs = Math.max(1000, Math.min(Number(args.timeout_ms) || 120_000, 15 * 60_000));
  let out = "";
  let truncated = false;
  const take = (d) => { if (out.length > MAX_OUTPUT) { truncated = true; return; } out += d; };
  let calls = 0;
  const log = [];

  return await new Promise((resolve) => {
    const child = fork(file, [], {
      cwd: process.cwd(), silent: true, execArgv: [],
      env: { ...sessionTempEnv(), OMNI_CODE_TOOLS: JSON.stringify(names) },
      windowsHide: true,
    });
    noteCommand(child.pid);
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    let timedOut = false, aborted = false, ended = false;
    const timer = setTimeout(() => { timedOut = ended = true; child.kill(); }, timeoutMs);
    const onAbort = () => { aborted = ended = true; child.kill(); };
    ctx?.signal?.addEventListener?.("abort", onAbort, { once: true });

    child.on("message", async (m) => {
      const answer = (o) => { try { child.send({ id: m.id, ...o }); } catch { /* it exited */ } };
      if (!m || typeof m.tool !== "string") return answer({ error: "bad call" });
      if (!callable(m.tool) || !names.includes(m.tool)) return answer({ error: `${m.tool} can't be called from a program` + (names.includes(m.tool) ? "" : " (no such tool)") });
      if (++calls > MAX_CALLS) return answer({ error: `more than ${MAX_CALLS} tool calls in one program` });
      const callArgs = m.args && typeof m.args === "object" ? { ...m.args } : {};
      try {
        const gate = await gateToolCall(m.tool, callArgs, { permissions: ctx.permissions ?? null, confirmTool: ctx.confirmTool ?? null });
        // The question can outlive the program: nobody waits for the answer
        // any more, so the tool must not run.
        if (ended) { log.push(`${m.tool}: not run, the program had ended`); return; }
        if (!gate.permission.allowed) { log.push(`${m.tool}: refused`); return answer({ result: gate.permission.message }); }
        const r = await runTool(m.tool, gate.args, { permissions: ctx.permissions, confirmTool: ctx.confirmTool, signal: ctx.signal, sessionKind: ctx.sessionKind || "main" });
        log.push(m.tool);
        const text = typeof r === "string" ? r : String(r?.text ?? JSON.stringify(r));
        answer({ result: gate.hookNote ? `${text}\n\n${gate.hookNote}` : text });
      } catch (e) {
        log.push(`${m.tool}: error`);
        answer({ result: `ERROR: ${e.message || e}` });
      }
    });

    // "close" comes after the last output; "exit" can come before it. Something
    // the program left running can hold the pipes open, so don't wait long.
    child.on("exit", (code) => { ended = true; setTimeout(() => finish(code), 1000).unref?.(); });
    child.on("close", (code) => finish(code));
    child.on("error", (e) => { out += `could not start the program: ${e.message}`; finish(null); });
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = ended = true;
      clearTimeout(timer);
      ctx?.signal?.removeEventListener?.("abort", onAbort);
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ }
      const lines = [out.trimEnd() || "(no output)"];
      if (truncated) lines.push(`[output cut at ${MAX_OUTPUT} characters]`);
      if (timedOut) lines.push(`[stopped after ${Math.round(timeoutMs / 1000)}s; pass a larger timeout_ms for a long program]`);
      if (aborted) lines.push("[interrupted by the user]");
      const counts = {};
      for (const t of log) counts[t] = (counts[t] || 0) + 1;
      lines.push(`[${calls} tool call(s)${calls ? `: ${Object.entries(counts).map(([t, n]) => `${t}×${n}`).join(", ")}` : ""}; exit code ${timedOut || aborted ? "null" : code}]`);
      resolve(lines.join("\n"));
    };
  });
}

export default {
  name: "execute-code",
  tools: [
    {
      type: "function",
      function: {
        name: "execute_code",
        description:
          "Run a short JavaScript (Node, ES module) program that calls Omni's tools with `await omni.call(tool, args)` (each returns the tool's text result) — " +
          "for work that would otherwise take many tool steps: loops over files, filtering big outputs, a run of edits. " +
          "Every call goes through the same permission checks as yours. console.log what you want back, or return it. " +
          "It can't call ask_user, spawn_agent, schedule, self_review, settings or computer_* tools.",
        parameters: {
          type: "object",
          properties: {
            code: { type: "string", description: "The program body; top-level await works. `omni.tools` lists the tools it can call." },
            timeout_ms: { type: "integer", description: "Stop it after this long, default 120000 (max 15 min)" },
          },
          required: ["code"],
        },
      },
    },
  ],
  impl: { execute_code: executeCode },
};
