// Questions for a one-shot run typed in a terminal: `omni "do this"`.
//
// A one-shot run used to have no one to ask, even with the user sitting at the
// terminal that started it, so everything that needs their OK (a paid image,
// a GitHub write, a tool set to "ask", a high-risk command) was refused. When
// both ends are a terminal, it now asks there, the way the REPL does.
// Scripted runs (-p, --output json / stream-json, a pipe) still never ask.

import readline from "node:readline";
import { c, stopStatus } from "../ui.mjs";

// Whether this run has a person at the terminal to answer.
export function canAskInTerminal({ print = false, jsonOut = false, stdin = process.stdin, stdout = process.stdout } = {}) {
  return !print && !jsonOut && Boolean(stdin?.isTTY && stdout?.isTTY);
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
  const confirmTool = (name, summary) =>
    askLine(c.yellow(`  allow ${name}${summary ? ` (${String(summary).slice(0, 160)})` : ""}? [y/N/a=always] `));
  const askUser = async ({ question, options = [] }) => {
    output.write("\n" + c.bold("  " + String(question).trim().split("\n").join("\n  ")) + "\n");
    options.forEach((o, i) => output.write(`    ${c.cyan(String(i + 1))}. ${o}\n`));
    const answer = String(await askLine(c.yellow(options.length ? `  your answer (1-${options.length}, or type one): ` : "  your answer: ")) || "").trim();
    const n = /^\d+$/.test(answer) ? Number(answer) : 0;
    return n >= 1 && n <= options.length ? options[n - 1] : answer;
  };
  return { askLine, confirmTool, askUser };
}
