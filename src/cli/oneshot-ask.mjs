// Questions for a one-shot run typed in a terminal: `omni "do this"`.
//
// A one-shot run used to have no one to ask, even with the user sitting at the
// terminal that started it, so everything that needs their OK (a paid image,
// a GitHub write, a tool set to "ask", a high-risk command) was refused. When
// both ends are a terminal, it now asks there, the way the REPL does.
// Scripted runs (-p, --output json / stream-json, a pipe) still never ask.

import readline from "node:readline";
import { c, stopStatus } from "../ui.mjs";
import { stripAnsi } from "./footer.mjs";

// Whether this run has a person at the terminal to answer.
export function canAskInTerminal({ print = false, jsonOut = false, stdin = process.stdin, stdout = process.stdout } = {}) {
  return !print && !jsonOut && Boolean(stdin?.isTTY && stdout?.isTTY);
}

// The y/N/a question for a tool call. What doesn't fit in `max` characters
// (or takes several lines) comes back as `detail`, to print above it: nobody
// should approve a command whose end they can't see. Control characters are
// shown as "?", so a command can't draw over itself.
const DETAIL_MAX = 6000;
export function confirmQuestion(name, summary, max = 80, { once = false } = {}) {
  const text = stripAnsi(String(summary || "")).replace(/\r\n/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "?").trim();
  const ask = (what) => c.yellow(`  allow ${name}${what ? ` (${what})` : ""}? ${once ? "[y/N, this time only]" : "[y/N/a=always]"} `);
  if (text.length <= max && !text.includes("\n")) return { detail: "", question: ask(text) };
  const over = text.length - DETAIL_MAX;
  const shown = over > 0 ? `${text.slice(0, DETAIL_MAX)}\n… ${over} more characters NOT shown` : text;
  return { detail: c.yellow(`  ${name}:`) + "\n" + shown.split("\n").map((l) => `    ${l}`).join("\n"), question: ask("shown above") };
}

// { askLine, confirmTool, askUser } reading answers from `input`.
export function oneShotAsker({ input = process.stdin, output = process.stdout } = {}) {
  const askLine = (question) => new Promise((resolve) => {
    // The spinner would draw over the question.
    stopStatus();
    const rl = readline.createInterface({ input, output, terminal: Boolean(output?.isTTY) });
    let answered = false;
    rl.question(question, (answer) => { answered = true; rl.close(); resolve(answer); });
    // Ctrl-D or a closed stdin is a no.
    rl.on("close", () => { if (!answered) resolve(""); });
  });
  const confirmTool = (name, summary, info = {}) => {
    const { detail, question } = confirmQuestion(name, summary, 160, { once: info?.once });
    if (detail) { stopStatus(); output.write(detail + "\n"); }
    return askLine(question);
  };
  const askUser = async ({ question, options = [] }) => {
    output.write("\n" + c.bold("  " + String(question).trim().split("\n").join("\n  ")) + "\n");
    options.forEach((o, i) => output.write(`    ${c.cyan(String(i + 1))}. ${o}\n`));
    const answer = String(await askLine(c.yellow(options.length ? `  your answer (1-${options.length}, or type one): ` : "  your answer: ")) || "").trim();
    const n = /^\d+$/.test(answer) ? Number(answer) : 0;
    return n >= 1 && n <= options.length ? options[n - 1] : answer;
  };
  return { askLine, confirmTool, askUser };
}
