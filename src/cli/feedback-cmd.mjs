// src/cli/feedback-cmd.mjs — `/feedback`: report a bug (or an idea) straight to
// the Omni issue tracker on GitHub.
//
//   /feedback <what went wrong>        files a "bug" issue
//   /feedback idea <what you'd like>   files an "enhancement" issue
//
// With the GitHub CLI signed in, the issue is created on the spot and its link
// printed. Without it (no gh, not logged in, or gh refused), the browser opens
// GitHub's "new issue" page with the title, body and label already filled in,
// so the user only has to press Submit. The body carries the Omni version, OS,
// Node version and active model so a report is actionable; never keys, paths
// or conversation content.

import os from "node:os";
import { spawnSync } from "node:child_process";
import { infoLine, warnLine, errorLine } from "../ui.mjs";
import { currentVersion } from "../integrations/update-check.mjs";

export const FEEDBACK_REPO = "tattooinmtl/omni";
export const FEEDBACK_USAGE = "/feedback <what went wrong>  |  /feedback idea <suggestion>";
const TITLE_MAX = 80;

// Pure: turn the user's text + environment into { title, body, label }.
export function buildFeedbackIssue(text, env = {}) {
  let t = String(text || "").trim();
  let label = "bug";
  const m = t.match(/^(idea|feature|suggestion|enhancement)\b[:\s]*/i);
  if (m) { label = "enhancement"; t = t.slice(m[0].length).trim(); }
  else t = t.replace(/^bug\b[:\s]*/i, "").trim();
  if (!t) return null;

  const firstLine = t.split(/\r?\n/)[0].trim();
  const short = firstLine.length > TITLE_MAX ? firstLine.slice(0, TITLE_MAX - 1).trimEnd() + "…" : firstLine;
  const title = `[feedback] ${short}`;
  const envLines = [
    `- Omni: ${env.version || "unknown"}`,
    `- OS: ${env.os || "unknown"}`,
    `- Node: ${env.node || "unknown"}`,
    env.model ? `- Model: ${env.model}` : null,
  ].filter(Boolean);
  const body = `${t}\n\n---\n<sub>Sent with \`/feedback\` from Omni</sub>\n\n${envLines.join("\n")}\n`;
  return { title, body, label };
}

export function feedbackEnv(ctx) {
  return {
    version: currentVersion(),
    os: `${os.platform()} ${os.release()} (${os.arch()})`,
    node: process.version,
    model: ctx?.model?.key ? `${ctx.model.key}${ctx.model.providerLabel ? ` (${ctx.model.providerLabel})` : ""}` : "",
  };
}

export function newIssueUrl(issue, repo = FEEDBACK_REPO) {
  const q = new URLSearchParams({ title: issue.title, body: issue.body, labels: issue.label });
  return `https://github.com/${repo}/issues/new?${q.toString()}`;
}

function defaultGh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  return { status: r.error ? -1 : r.status, stdout: r.stdout || "", stderr: r.error ? r.error.message : r.stderr || "" };
}

async function defaultOpenUrl(url) {
  const { openUrlInBrowser } = await import("../integrations/mcp-auth.mjs");
  openUrlInBrowser(url);
}

// io is for tests: { gh(args) → { status, stdout, stderr }, openUrl(url), env }.
export async function runFeedbackCommand(ctx, arg, io = {}) {
  const issue = buildFeedbackIssue(arg, io.env || feedbackEnv(ctx));
  if (!issue) {
    errorLine(`usage: ${FEEDBACK_USAGE}`);
    return { ok: false, reason: "empty" };
  }
  const gh = io.gh || defaultGh;
  const openUrl = io.openUrl || defaultOpenUrl;

  const auth = gh(["auth", "status"]);
  if (auth.status === 0) {
    const args = ["issue", "create", "-R", FEEDBACK_REPO, "--title", issue.title, "--body", issue.body];
    let r = gh([...args, "--label", issue.label]);
    // Only maintainers may set labels; retry without one rather than fail.
    if (r.status !== 0 && /label/i.test(r.stderr)) r = gh(args);
    const url = (r.stdout.match(/https:\/\/github\.com\/\S+\/issues\/\d+/) || [])[0];
    if (r.status === 0 && url) {
      infoLine(`feedback sent — thank you! ${url}`);
      return { ok: true, via: "gh", url };
    }
    warnLine(`gh could not create the issue (${(r.stderr || r.stdout).trim().split("\n")[0] || "unknown error"}) — opening the browser instead`);
  }

  const url = newIssueUrl(issue);
  await openUrl(url);
  infoLine("opened GitHub's new-issue page with your feedback filled in — press Submit to send it");
  infoLine(`if no browser opened: ${url}`);
  return { ok: true, via: "browser", url };
}
