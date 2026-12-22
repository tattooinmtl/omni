// Omni extension: the project's task board (src/core/board.mjs).
// Contract: export default { name, tools: [...OpenAI schemas], impl: { name: fn } }
//
// The `board` tool lets the agent plan work as cards and hand cards to
// sub-agents that run in parallel: run moves a card to doing and starts a
// sub-agent on it (a named agent, in its own worktree if asked); when the
// sub-agent ends, the card moves to review with its report, or to blocked.
// /board shows the same board to the user (src/cli/board-cmd.mjs).
//
// Only the main conversation can run a card (a sub-agent can't fan out
// further), and plan mode allows everything on the board except run.

import { loadBoard, saveBoard, addCard, moveCard, noteCard, removeCard, clearDone, findCard, syncAgents, formatBoard, cardPrompt } from "../src/core/board.mjs";

const MAX_RUNNING = 4;
const starting = new Set(); // cards whose sub-agent is being started right now

async function agentsApi() {
  const { startSubAgent, subAgentRecord } = await import("../src/tools/index.mjs");
  return { startSubAgent, subAgentRecord };
}

// Load the board with every finished sub-agent's card moved on.
export async function freshBoard(opts) {
  // Nothing waits between loading and saving, here and in the actions below,
  // so two board calls at once can't write over each other's change.
  const { subAgentRecord } = await agentsApi();
  const board = loadBoard(opts);
  if (syncAgents(board, subAgentRecord).length) saveBoard(board);
  return board;
}

// One board action, for the tool and for /board. `who` is "agent" or "user".
export async function boardAction(args = {}, ctx = {}, who = "agent") {
  const action = String(args.action || "list").toLowerCase();
  await freshBoard();
  let board = loadBoard();
  if (action === "list" || action === "show") return formatBoard(board, { full: Boolean(args.full) });
  if (action === "get") return formatBoard({ ...board, cards: [findCard(board, args.id)] }, { full: true });

  if (action === "add") {
    const card = addCard(board, { title: args.title, detail: args.detail, column: args.column || "todo", by: who });
    saveBoard(board);
    return `Added ${card.id} to ${card.column}: ${card.title}`;
  }
  if (action === "move") {
    const card = moveCard(board, args.id, args.to);
    if (args.note) noteCard(board, card.id, args.note, who);
    saveBoard(board);
    return `${card.id} is now in ${card.column}.`;
  }
  if (action === "note") {
    const card = noteCard(board, args.id, args.text || args.note, who);
    saveBoard(board);
    return `Noted on ${card.id}.`;
  }
  if (action === "remove") {
    const card = removeCard(board, args.id);
    saveBoard(board);
    return `Removed ${card.id}: ${card.title}`;
  }
  if (action === "clear") {
    const n = clearDone(board);
    saveBoard(board);
    return n ? `Cleared ${n} done card(s).` : "No done cards to clear.";
  }

  if (action === "run") {
    if (ctx.sessionKind && ctx.sessionKind !== "main") throw new Error("only the main conversation can run a card on a sub-agent");
    let card = findCard(board, args.id);
    if (card.column === "doing" && card.run && !card.run.ended) throw new Error(`${card.id} is already running on ${card.run.agentId}`);
    if (starting.has(card.id)) throw new Error(`${card.id} is already being started`);
    if (card.column === "done") throw new Error(`${card.id} is done; move it back to todo first if there is more to do`);
    const running = board.cards.filter((c) => c.column === "doing" && c.run && !c.run.ended).length + starting.size;
    if (running >= MAX_RUNNING) throw new Error(`${MAX_RUNNING} cards are already running; wait for one, or check them with board list`);
    starting.add(card.id);
    const started = await agentsApi().then(({ startSubAgent }) => startSubAgent({
      prompt: cardPrompt(card),
      name: `${card.id}: ${card.title}`.slice(0, 80),
      agent: args.agent || undefined,
      isolation: args.isolation || undefined,
      model: args.model || undefined,
      permissions: ctx.permissions ?? null,
      confirmTool: ctx.confirmTool ?? null,
    })).finally(() => starting.delete(card.id));
    if (!started.id) throw new Error(`the sub-agent did not start: ${started.message}`);
    // The board may have changed while it started.
    board = loadBoard();
    card = findCard(board, args.id);
    card.column = "doing";
    card.updated = new Date().toISOString();
    card.run = { agentId: started.id, agent: args.agent || null, isolation: args.isolation || "shared", started: card.updated, pid: process.pid };
    card.result = undefined;
    card.notes.push({ at: card.updated, by: who, text: `handed to ${started.id}${args.agent ? ` (${args.agent})` : ""}` });
    saveBoard(board);
    return `${card.id} is running: ${started.message}. It moves to review (or blocked) when the sub-agent ends; board list shows where it is.`;
  }
  throw new Error("action is list, get, add, move, note, run, remove or clear");
}

async function boardTool(args = {}, ctx = {}) {
  try { return await boardAction(args, ctx, "agent"); }
  catch (e) { return `board error: ${e.message}`; }
}

export default {
  name: "board",
  tools: [
    {
      type: "function",
      function: {
        name: "board",
        description:
          "The project's task board (Kanban: todo, doing, review, done, blocked). Plan a multi-part task as cards, track them, and hand " +
          "independent cards to sub-agents that work in parallel: action run starts a sub-agent on a card (optionally a named agent, " +
          "isolation worktree for its own branch); the card moves to review with the agent's report when it ends, or to blocked. " +
          "Review a card's result (action get) before moving it to done.",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["list", "get", "add", "move", "note", "run", "remove", "clear"], description: "Default list. clear removes the done cards." },
            id: { type: "string", description: "A card id, e.g. K3 (get, move, note, run, remove)" },
            title: { type: "string", description: "add: a short title" },
            detail: { type: "string", description: "add: what the card asks, written so a sub-agent with no other context can do it" },
            column: { type: "string", enum: ["todo", "doing", "review", "done", "blocked"], description: "add: where it starts (default todo)" },
            to: { type: "string", enum: ["todo", "doing", "review", "done", "blocked"], description: "move: the column" },
            text: { type: "string", description: "note: the note" },
            note: { type: "string", description: "move: a note to add with the move" },
            agent: { type: "string", description: "run: a named agent (e.g. tester, reviewer)" },
            isolation: { type: "string", enum: ["shared", "worktree"], description: "run: worktree gives the sub-agent its own branch (merge_agent merges it)" },
            model: { type: "string", description: "run: model key for the sub-agent" },
            full: { type: "boolean", description: "list: with details, notes and results" },
          },
        },
      },
    },
  ],
  impl: { board: boardTool },
};
