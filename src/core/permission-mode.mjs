// Permission modes — how much the agent may do without asking.
//
//   default       your /perm settings exactly as they are
//   accept-edits  file edits run without asking (a "deny" still denies);
//                 shell commands and everything else follow your settings
//   plan          read-only: the agent investigates and proposes a plan with
//                 exit_plan_mode; nothing changes until you approve it
//   auto          /yolo. Nothing asks ("ask" counts as "allow"; "deny" still
//                 denies) except a command that deletes or removes something
//                 (isDeleteCommand in tools/index.mjs), any other high-risk
//                 command (commandRisk level "blocked": registry, services,
//                 firewall, boot config, force-push…), a tool call that
//                 amounts to one (toolCallCommand: delete_path, git_*), and
//                 create_tool.
//
// Shift+Tab cycles default → accept-edits → plan. auto is only set on
// purpose (/yolo, /mode auto, --mode auto, settings.permissionMode).
//
// The mode is process-wide, so a sub-agent spawned in plan mode is read-only
// too.

export const MODES = ["default", "accept-edits", "plan", "auto"];
const CYCLE = ["default", "accept-edits", "plan"];

let mode = "default";
let beforePlan = "default";
const listeners = new Set();

export function getPermissionMode() { return mode; }

export function normalizeMode(name) {
  const m = String(name || "").trim().toLowerCase().replace(/[_\s]+/g, "-");
  if (m === "acceptedits" || m === "edits" || m === "accept") return "accept-edits";
  if (m === "yolo" || m === "bypass") return "auto";
  if (m === "normal" || m === "ask") return "default";
  return MODES.includes(m) ? m : null;
}

export function setPermissionMode(name) {
  const next = normalizeMode(name);
  if (!next) throw new Error(`unknown mode "${name}" (one of ${MODES.join(", ")})`);
  if (next === mode) return mode;
  if (next === "plan") beforePlan = mode;
  const prev = mode;
  mode = next;
  for (const fn of listeners) { try { fn(next, prev); } catch { /* a listener must not break the switch */ } }
  return mode;
}

// The mode plan mode was entered from, where an approved plan returns to.
export function modeBeforePlan() { return beforePlan === "plan" ? "default" : beforePlan; }

export function cyclePermissionMode() {
  const i = CYCLE.indexOf(mode);
  return setPermissionMode(CYCLE[(i + 1) % CYCLE.length] || "default");
}

export function onPermissionModeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function modeLabel(m = mode) {
  return { default: "default", "accept-edits": "accept edits", plan: "plan mode", auto: "auto (yolo)" }[m] || m;
}

// Tools that only read. In plan mode these run; everything else is refused.
// Unknown tools (extensions, mcp) are refused too: their effects aren't known.
export const READ_ONLY_TOOLS = new Set([
  "read_file", "read_many_files", "list_dir", "find_files", "search", "find_symbol", "lsp",
  "git_status", "git_diff", "git_log", "project_inspect", "rag_search", "rag_index", "jq_query",
  "diff_files", "where_is", "search_pc", "system_info", "dev_env_report", "security_scan",
  "web_search", "web_fetch", "youtube_transcript",
  "memory_search", "memory_list", "memory_explain", "memory_atoms", "session_search",
  "find_skill", "invoke_skill", "ask_user", "agent_status", "process_status",
  "read_media_file", "read_video_file", "speech_to_text", "media_models", "self_review", "project_todo", "spawn_agent",
  "browser_navigate", "browser_snapshot", "browser_get_text", "browser_get_html", "browser_screenshot", "browser_extract", "browser_status",
  // Looking around a page without changing anything on it (navigating is
  // already reading, above). browser_tabs is read-only only for "list".
  "browser_scroll", "browser_hover", "browser_wait", "browser_back", "browser_forward", "browser_console", "browser_network",
  // Seeing the screen, once the user turned computer use on (/computer on).
  "computer_windows", "computer_screenshot", "computer_ui_tree",
  "exit_plan_mode", "goal_complete", "load_tools",
]);

// Edits accept-edits mode lets through without asking.
export const EDIT_TOOLS = new Set([
  "write_file", "edit_file", "edit_lines", "apply_patch", "find_replace", "move_file", "copy_file", "make_dir", "rename_symbol",
]);

// Shell commands that only look. One command, no chaining or redirection.
const READ_ONLY_COMMAND = /^\s*(?:git\s+(?:status|log|diff|show|branch|remote\s+-v|rev-parse|ls-files|blame)\b|ls|dir|pwd|cat|type|head|tail|wc|tree|rg|grep|findstr|where|which|Get-ChildItem|Get-Content|Get-Location|Select-String|Test-Path|node\s+(?:-v|--version)|npm\s+(?:ls|view|-v|--version)|python\s+--version|cargo\s+--version)\b/i;

export function isReadOnlyCommand(command) {
  const cmd = String(command || "");
  if (!cmd.trim() || /[;&|>`]|\$\(|\r|\n/.test(cmd)) return false;
  // PowerShell runs ( ) and { } wherever they stand: dir (Remove-Item x)
  // deletes x. Inside plain quotes they are only text, and @{1} is git's.
  // Curly quotes also open and close strings there, so they are refused.
  const bare = cmd.replace(/"[^"]*"|'[^']*'/g, "''").replace(/@\{[\w.-]+\}/g, "");
  if (/[(){}\u2018-\u201e]/.test(bare) || /[\u2018-\u201e]/.test(cmd)) return false;
  return READ_ONLY_COMMAND.test(cmd) && !writesAnyway(cmd);
}

// Options that make a command of the list above write or run something.
function writesAnyway(cmd) {
  const words = cmd.replace(/["']/g, "").trim().split(/\s+/);
  const verb = words[0].toLowerCase(), rest = words.slice(1);
  if (verb === "rg") return rest.some((w) => /^--(?:pre|hostname-bin)\b/.test(w));
  if (verb === "tree") return rest.some((w) => /^-\w*o/.test(w));
  if (verb !== "git") return false;
  if (rest.some((w) => /^--ou/.test(w))) return true;
  const sub = rest[0].toLowerCase(), args = rest.slice(1);
  if (sub === "remote") return args.length > 1; // remote -v add x y adds one
  if (sub !== "branch") return false;
  // git branch lists only with these; a bare name creates a branch.
  const LISTS = /^--(?:list|merged|no-merged|contains|no-contains|points-at)(?:=|$)/;
  const LOOKS = /^(?:-[arvi]+|--(?:all|remotes|verbose|show-current|ignore-case|(?:no-)?color|(?:no-)?column|(?:sort|format|abbrev|color|column)=.*))$/;
  const listing = args.some((w) => LISTS.test(w));
  return !args.every((w) => LISTS.test(w) || LOOKS.test(w) || (listing && !w.startsWith("-")));
}

// Does a whole command line only look? Wider than isReadOnlyCommand, and only
// for deciding whether a checkpoint is due (plan mode keeps the strict one):
// several looking commands in a row, and any program asked for its version or
// help. "git log; git branch -a" and "llama-server.exe --version" used to
// count as changes, so a question about a folder snapshotted all of it.
const LOOKING_STEP = /^(?:cd|chdir|set-location|sl|echo|write-host|write-output|select-object|sort-object|measure-object|format-(?:table|list|wide)|out-string|out-null|get-item|get-process|get-command|get-filehash|resolve-path|sort|uniq|hostname|whoami)\b/i;
const VERSION_OR_HELP = /^(?:&\s*)?(?:"[^"]+"|'[^']+'|[^\s"']+)\s+(?:--version|--help|-version)$/i;
// Inside quotes ; & | > are only text ("dory|nemotron").
const plainQuotes = (s) => s.replace(/"[^"]*"|'[^']*'/g, (q) => q.replace(/[;&|>\r\n]/g, "."));
export function onlyLooks(command) {
  const cmd = String(command || "").replace(/\d?>&\d|\d?>\s*(?:\$null|\/dev\/null|nul\b)/gi, " ");
  // Anything that can run a command inside another, or hide where one ends.
  if (!cmd.trim() || /\$\(|`|\\["']|[\u2018-\u201e]/.test(cmd)) return false;
  const steps = [];
  let step = "", quote = "";
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) { step += ch; if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") { quote = ch; step += ch; continue; }
    if (/[(){}<>]/.test(ch)) return false;
    if (ch === "&" && cmd[i + 1] !== "&") {
      if (step.trim()) return false; // "x &" runs in the background
      step += ch; // PowerShell's call operator: & "C:\x.exe"
      continue;
    }
    if (/[;|&\r\n]/.test(ch)) { steps.push(step); step = ""; if (cmd[i + 1] === ch) i++; continue; }
    step += ch;
  }
  if (quote) return false;
  steps.push(step);
  return steps.map((s) => s.trim()).filter(Boolean).every((s) =>
    LOOKING_STEP.test(s) || VERSION_OR_HELP.test(s) || isReadOnlyCommand(plainQuotes(s).replace(/^git\s+-C\s+(?:"[^"]*"|'[^']*'|\S+)/, "git")));
}

// Is this call allowed in plan mode?
export function planModeAllows(name, args = {}) {
  if (READ_ONLY_TOOLS.has(name)) return true;
  if (name === "deps") return true; // detect / list / outdated / audit only read
  if (name === "browser_tabs") return !args?.action || args.action === "list";
  if (name === "schedule") return !args?.action || args.action === "list" || args.action === "inbox";
  // GitHub: reading repositories, PRs, issues and runs, not changing them.
  if (name === "github") return !args?.action || ["status", "repo_view", "repo_list", "pr_list", "pr_view", "issue_list", "issue_view", "run_list"].includes(args.action);
  // Planning on the board is what plan mode is for; starting work isn't.
  if (name === "board") return args?.action !== "run";
  if (name === "run_shell") return isReadOnlyCommand(args?.command) && !args?.allow_unsafe;
  return false;
}

// Does this call change anything? (Checkpoints are taken before the first one.)
export function isMutatingCall(name, args = {}) {
  if (name === "run_shell") return !isReadOnlyCommand(args?.command) && !onlyLooks(args?.command);
  if (name === "project_todo" || name === "spawn_agent" || name === "self_review" || name === "rag_index") return false;
  return !planModeAllows(name, args);
}

export const PLAN_DENIED =
  "DENIED (plan mode): this call would change something. In plan mode you only investigate: read files, search, " +
  "and run read-only commands. When you know what to do, call exit_plan_mode with the plan, and the user decides.";

// Per-turn note in the system prompt so the model knows the mode it is in.
const START = "<!-- omni:mode:start -->";
const END = "<!-- omni:mode:end -->";
const BLOCK_RE = /\n*<!-- omni:mode:start -->[\s\S]*?<!-- omni:mode:end -->\n*/;

const NOTES = {
  plan: [
    "# Plan mode",
    "The user switched you to PLAN MODE. Do not change anything: no file writes, no edits, no state-changing commands. They will be refused.",
    "Investigate with read-only tools until you understand the task. Then call exit_plan_mode with a concrete plan: the steps as a numbered list, the files each touches, and how you will verify it. The user approves it or tells you what to change.",
    "If the request is still vague, ask the user (ask_user) instead of guessing.",
  ].join("\n"),
  "accept-edits": "# Mode: accept edits\nFile edits run without asking the user. Shell commands still follow their permission settings.",
  auto: "# Mode: auto\nTools run without asking the user, except deleting or removing something, other high-risk commands (registry, services, firewall, force-push, discarding uncommitted work) and create_tool. Be deliberate: check before you change or delete anything the user did not point you at.",
};

export function syncModeGuidance(messages, m = mode) {
  const sys = messages?.[0];
  if (!sys || sys.role !== "system" || typeof sys.content !== "string") return false;
  const base = sys.content.replace(BLOCK_RE, "\n").replace(/\n+$/, "");
  const note = NOTES[m];
  const content = note ? `${base}\n\n${START}\n${note}\n${END}` : base;
  if (content !== sys.content) messages[0] = { ...sys, content };
  return Boolean(note);
}

// The numbered or bulleted steps in a plan, for project_todo.
export function planSteps(plan, max = 15) {
  const steps = [];
  for (const line of String(plan || "").split(/\r?\n/)) {
    const m = /^\s*(?:\d+[.)]|[-*•])\s+(.+?)\s*$/.exec(line);
    if (m && m[1].length > 2) steps.push(m[1].replace(/\*\*/g, "").slice(0, 160));
    if (steps.length >= max) break;
  }
  return steps;
}
