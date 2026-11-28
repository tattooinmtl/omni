// src/cli/board-cmd.mjs — `/board`: the project's task board (extensions/board.js).
//
//   /board                         the board (cards whose sub-agent ended move on first)
//   /board full                    with details, notes and results
//   /board show <id>               one card in full
//   /board add <title> [-- detail] a card in todo
//   /board move <id> <column>      todo, doing, review, done, blocked
//   /board note <id> <text>
//   /board run <id> [agent] [--worktree]   hand the card to a sub-agent
//   /board rm <id>    /board clear (the done cards)

import { infoLine, errorLine, c } from "../ui.mjs";
import { boardAction } from "../../extensions/board.js";

export const BOARD_USAGE = "/board [full | show <id> | add <title> [-- detail] | move <id> <col> | note <id> <text> | run <id> [agent] [--worktree] | rm <id> | clear]";

const COLOR = { TODO: (s) => s, DOING: c.cyan, REVIEW: c.yellow, DONE: c.green, BLOCKED: c.red };

function print(text) {
  for (const line of String(text).split("\n")) {
    const head = /^(TODO|DOING|REVIEW|DONE|BLOCKED) \(\d+\)$/.exec(line);
    console.log(head ? `  ${c.bold((COLOR[head[1]] || ((s) => s))(line))}` : `  ${line}`);
  }
}

export async function runBoardCommand(ctx, arg) {
  const raw = String(arg || "").trim();
  const [sub = "", ...rest] = raw.split(/\s+/);
  const tail = raw.slice(sub.length).trim();
  const toolCtx = { sessionKind: "main", permissions: ctx.settings?.permissions ?? null, confirmTool: ctx.confirmToolUse ?? null };
  try {
    switch (sub.toLowerCase()) {
      case "": case "list": return print(await boardAction({ action: "list" }, toolCtx, "user"));
      case "full": return print(await boardAction({ action: "list", full: true }, toolCtx, "user"));
      case "show": case "get": return print(await boardAction({ action: "get", id: rest[0] }, toolCtx, "user"));
      case "add": {
        const [title, detail = ""] = tail.split(/\s+--\s+/);
        return infoLine(await boardAction({ action: "add", title, detail }, toolCtx, "user"));
      }
      case "move": case "mv": return infoLine(await boardAction({ action: "move", id: rest[0], to: rest[1] }, toolCtx, "user"));
      case "note": return infoLine(await boardAction({ action: "note", id: rest[0], text: rest.slice(1).join(" ") }, toolCtx, "user"));
      case "run": {
        const worktree = rest.includes("--worktree");
        const agent = rest.slice(1).find((x) => !x.startsWith("--"));
        return infoLine(await boardAction({ action: "run", id: rest[0], agent, isolation: worktree ? "worktree" : undefined }, toolCtx, "user"));
      }
      case "rm": case "remove": return infoLine(await boardAction({ action: "remove", id: rest[0] }, toolCtx, "user"));
      case "clear": return infoLine(await boardAction({ action: "clear" }, toolCtx, "user"));
      default: return errorLine(`usage: ${BOARD_USAGE}`);
    }
  } catch (e) {
    errorLine(`board: ${e.message}`);
  }
}
