// src/cli/github-cmd.mjs — `/github`: the GitHub connection (extensions/github.js).
//
//   /github            who gh is logged in as, and this folder's repository
//   /github prs        open pull requests here
//   /github issues     open issues here
//   /github runs       recent Actions runs here
//   /github repos      your repositories

import { infoLine, errorLine } from "../ui.mjs";
import { githubAction } from "../../extensions/github.js";

export const GITHUB_USAGE = "/github [prs | issues | runs | repos]";
const ACTIONS = { "": "status", status: "status", prs: "pr_list", issues: "issue_list", runs: "run_list", repos: "repo_list" };

export async function runGithubCommand(ctx, arg) {
  const sub = String(arg || "").trim().toLowerCase();
  const action = ACTIONS[sub];
  if (!action) return errorLine(`usage: ${GITHUB_USAGE}`);
  try {
    for (const line of String(await githubAction({ action }, { sessionKind: "main" })).split("\n")) infoLine(line);
    if (action === "status") infoLine("the agent can create a repository for this folder, open PRs and issues, comment and merge — each after your OK");
  } catch (e) {
    errorLine(`github: ${e.message}`);
  }
}
