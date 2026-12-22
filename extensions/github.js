// Omni extension: GitHub through the GitHub CLI (`gh`).
// Contract: export default { name, tools: [...OpenAI schemas], impl: { name: fn } }
//
// The `github` tool reads and changes GitHub as the account `gh` is logged
// in with. Omni never sees or stores a token: `gh` keeps it (in the system
// keyring), and every call is `gh` with an argument list (no shell), with long
// text (a PR or issue body) passed on stdin.
//
//   read (allowed freely, also in plan mode):
//     status, repo_view, repo_list, pr_list, pr_view, issue_list, issue_view, run_list
//   change (the user is asked every time, with exactly what will happen):
//     repo_create (private unless public: true; can push this folder as its
//     first contents), pr_create, pr_comment, pr_merge, issue_create, issue_comment
//
// Without gh, or logged out, it says how to fix that: winget install GitHub.cli,
// then gh auth login. (/connect github is the other route: GitHub's own MCP
// server, with a personal access token.)

import { spawn } from "node:child_process";
import { resolveContained } from "./file-tools.js";
import { fenceUntrusted } from "../src/core/untrusted.mjs";

export const READ_ACTIONS = new Set(["status", "repo_view", "repo_list", "pr_list", "pr_view", "issue_list", "issue_view", "run_list"]);
export const WRITE_ACTIONS = new Set(["repo_create", "pr_create", "pr_comment", "pr_merge", "issue_create", "issue_comment"]);

let ghCmd = null;
export function _setGh(cmd) { ghCmd = cmd; }   // tests: [node, fake-gh.mjs]
const ghBin = () => ghCmd || [process.env.OMNI_GH_BIN || "gh"];

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}(\/[A-Za-z0-9_.-]{1,100})?$/;
const BRANCH = /^[A-Za-z0-9._\/-]{1,200}$/;
const clip = (s, n) => { const t = String(s ?? "").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

export function gh(args, { input = null, cwd = process.cwd(), timeoutMs = 120_000 } = {}) {
  const [file, ...lead] = ghBin();
  return new Promise((resolve) => {
    let out = "", err = "";
    let child;
    try {
      child = spawn(file, [...lead, ...args], { cwd, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }, stdio: [input == null ? "ignore" : "pipe", "pipe", "pipe"] });
    } catch (e) { resolve({ code: null, out: "", err: e.message }); return; }
    const t = setTimeout(() => { try { child.kill(); } catch { /* gone */ } err += `\n(timed out after ${Math.round(timeoutMs / 1000)}s)`; }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    if (input != null) { child.stdin.on("error", () => {}); child.stdin.end(String(input)); }
    child.on("error", (e) => { clearTimeout(t); resolve({ code: null, out, err: e.code === "ENOENT" ? "NOT_INSTALLED" : e.message }); });
    child.on("close", (code) => { clearTimeout(t); resolve({ code, out, err }); });
  });
}

function failure(r) {
  if (r.err === "NOT_INSTALLED") return "github error: the GitHub CLI (gh) is not installed. Install it with: winget install GitHub.cli — then log in with: gh auth login";
  const msg = (r.err || r.out).trim().split(/\r?\n/).slice(-4).join(" ");
  if (/auth login|not logged in|authentication/i.test(msg)) return `github error: gh is not logged in. Run gh auth login in a terminal, then try again (${clip(msg, 200)})`;
  return `github error: ${clip(msg, 600) || `gh exited ${r.code}`}`;
}

async function run(args, opts) {
  const r = await gh(args, opts);
  if (r.code !== 0) return { ok: false, text: failure(r) };
  return { ok: true, text: r.out.trim() };
}

function check(re, value, what) {
  if (value == null || value === "") return null;
  if (!re.test(String(value))) throw new Error(`${what} "${value}" isn't valid`);
  return String(value);
}

// How many commits this folder's branch has that its remote branch doesn't.
// null: no remote branch, no git, or not a repository (gh says what is wrong).
function unpushed() {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn("git", ["rev-list", "--count", "@{u}..HEAD"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 });
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 ? Number(out.trim()) : null));
  });
}

async function approve(ctx, summary) {
  if (typeof ctx?.confirmTool !== "function") throw new Error("this changes GitHub and needs the user's OK, and there is no one to ask in this run");
  const a = String((await ctx.confirmTool("github", summary)) || "").trim().toLowerCase();
  if (!["y", "yes", "a", "always"].includes(a)) throw new Error("the user did not want that done on GitHub. Don't try it another way; ask what they want");
}

// One line per item from gh's JSON output.
const lines = (json, fmt) => { const a = JSON.parse(json || "[]"); return a.length ? a.map(fmt).join("\n") : "(none)"; };

export async function githubAction(args = {}, ctx = {}) {
  const action = String(args.action || "status");
  const repo = check(REPO, args.repo, "repo");
  const R = repo ? ["--repo", repo] : [];
  const num = args.number != null ? String(args.number).trim().replace(/^#/, "") : null;
  if (num !== null && !/^[1-9]\d{0,9}$/.test(num)) throw new Error(`number "${args.number}" isn't a PR or issue number`);
  if (WRITE_ACTIONS.has(action) && ctx.sessionKind && ctx.sessionKind !== "main") throw new Error("only the main conversation can change GitHub");

  switch (action) {
    case "status": {
      const r = await gh(["auth", "status"]);
      if (r.err === "NOT_INSTALLED") return failure(r);
      const text = `${r.out}\n${r.err}`.replace(/Token: \S+/g, "Token: (hidden)");
      const who = /account (\S+)/.exec(text)?.[1];
      const scopes = /Token scopes: (.*)/.exec(text)?.[1];
      if (r.code !== 0 || !who) return failure({ ...r, err: text });
      const origin = await gh(["repo", "view", "--json", "nameWithOwner,url,visibility,defaultBranchRef"]);
      let here = "this folder is not a GitHub repository (or has no GitHub remote)";
      try { const j = JSON.parse(origin.out); here = `this folder is ${j.nameWithOwner} (${j.visibility.toLowerCase()}, default branch ${j.defaultBranchRef?.name}): ${j.url}`; } catch { /* not a repo */ }
      return `Logged in to GitHub as ${who} through gh${scopes ? ` (scopes ${scopes})` : ""}.\n${here}.`;
    }
    case "repo_view": {
      const r = await run(["repo", "view", ...(repo ? [repo] : []), "--json", "nameWithOwner,description,url,visibility,defaultBranchRef,stargazerCount,pushedAt"]);
      if (!r.ok) return r.text;
      const j = JSON.parse(r.text);
      return `${j.nameWithOwner} (${j.visibility.toLowerCase()}) ${j.url}\n${j.description || "(no description)"}\ndefault branch ${j.defaultBranchRef?.name} · ${j.stargazerCount} stars · last push ${j.pushedAt}`;
    }
    case "repo_list": {
      const r = await run(["repo", "list", ...(args.owner ? [check(NAME, args.owner, "owner")] : []), "--limit", String(Math.min(Number(args.limit) || 20, 100)), "--json", "nameWithOwner,visibility,description,pushedAt"]);
      return r.ok ? lines(r.text, (x) => `${x.nameWithOwner} (${x.visibility.toLowerCase()}) ${clip(x.description || "", 70)}`) : r.text;
    }
    case "pr_list": {
      const r = await run(["pr", "list", ...R, "--state", ["open", "closed", "merged", "all"].includes(args.state) ? args.state : "open", "--limit", String(Math.min(Number(args.limit) || 20, 100)), "--json", "number,title,headRefName,author,isDraft,url"]);
      return r.ok ? lines(r.text, (x) => `#${x.number} ${x.title} (${x.headRefName}${x.isDraft ? ", draft" : ""}) by ${x.author?.login} ${x.url}`) : r.text;
    }
    case "pr_view": {
      if (!num) throw new Error("number is required");
      const r = await run(["pr", "view", num, ...R, "--json", "number,title,state,body,url,headRefName,baseRefName,mergeable,statusCheckRollup,reviewDecision"]);
      if (!r.ok) return r.text;
      const j = JSON.parse(r.text);
      const checks = (j.statusCheckRollup || []).map((c) => `${c.name || c.context}: ${c.conclusion || c.state || c.status}`).join(", ");
      return `#${j.number} ${j.title} [${j.state}] ${j.headRefName} → ${j.baseRefName} ${j.url}\nmergeable: ${j.mergeable} · review: ${j.reviewDecision || "none"}${checks ? `\nchecks: ${checks}` : ""}\n\n${clip(j.body, 3000)}`;
    }
    case "issue_list": {
      const r = await run(["issue", "list", ...R, "--state", ["open", "closed", "all"].includes(args.state) ? args.state : "open", "--limit", String(Math.min(Number(args.limit) || 20, 100)), "--json", "number,title,labels,url"]);
      return r.ok ? lines(r.text, (x) => `#${x.number} ${x.title}${x.labels?.length ? ` [${x.labels.map((l) => l.name).join(", ")}]` : ""} ${x.url}`) : r.text;
    }
    case "issue_view": {
      if (!num) throw new Error("number is required");
      const r = await run(["issue", "view", num, ...R, "--json", "number,title,state,body,url,comments"]);
      if (!r.ok) return r.text;
      const j = JSON.parse(r.text);
      return `#${j.number} ${j.title} [${j.state}] ${j.url}\n\n${clip(j.body, 3000)}${j.comments?.length ? `\n\n${j.comments.length} comment(s); the last: ${clip(j.comments.at(-1).body, 500)}` : ""}`;
    }
    case "run_list": {
      const r = await run(["run", "list", ...R, "--limit", String(Math.min(Number(args.limit) || 10, 50)), "--json", "databaseId,displayTitle,status,conclusion,workflowName,headBranch,url"]);
      return r.ok ? lines(r.text, (x) => `${x.workflowName}: ${x.displayTitle} (${x.headBranch}) ${x.status}${x.conclusion ? `/${x.conclusion}` : ""} ${x.url}`) : r.text;
    }

    case "repo_create": {
      const name = check(REPO, args.name, "name");
      if (!name) throw new Error("name is required (repo or owner/repo)");
      const pub = args.public === true;
      const push = args.push !== false;
      const flags = ["repo", "create", name, pub ? "--public" : "--private"];
      if (args.description) flags.push("--description", clip(args.description, 350));
      if (args.homepage) flags.push("--homepage", String(args.homepage));
      let where = "";
      if (args.source !== false && String(args.source) !== "false") {
        const src = resolveContained(String(args.source && args.source !== true ? args.source : "."));
        const isRepo = (await gh(["repo", "view", "--json", "name"], { cwd: src })).code === 0;
        if (isRepo) throw new Error(`${src} already has a GitHub repository as its remote (github action repo_view shows it)`);
        flags.push("--source", src, "--remote", "origin");
        if (push) flags.push("--push");
        where = ` from ${src}${push ? ", pushing its commits" : ""}`;
      }
      await approve(ctx, `create the ${pub ? "PUBLIC" : "private"} GitHub repository ${name}${where}${args.description ? ` — "${clip(args.description, 80)}"` : ""}`);
      const r = await run(flags);
      return r.ok ? `Created ${name} (${pub ? "public" : "private"}): ${r.text.split(/\r?\n/).find((l) => /https:\/\//.test(l)) || r.text}` : r.text;
    }
    case "pr_create": {
      const title = String(args.title || "").trim();
      if (!title) throw new Error("title is required");
      const base = check(BRANCH, args.base, "base");
      const head = check(BRANCH, args.head, "head");
      const flags = ["pr", "create", ...R, "--title", clip(title, 250), "--body-file", "-"];
      if (base) flags.push("--base", base);
      if (head) flags.push("--head", head);
      if (args.draft) flags.push("--draft");
      const ahead = repo || head ? null : await unpushed();
      if (ahead) throw new Error(`this branch has ${ahead} commit(s) that are not on GitHub yet: push first (git_push), or the pull request leaves them out`);
      await approve(ctx, `open a ${args.draft ? "draft " : ""}pull request${repo ? ` on ${repo}` : ""}${head ? ` from ${head}` : ""}${base ? ` into ${base}` : ""}: "${clip(title, 100)}"`);
      const r = await run(flags, { input: String(args.body || "") });
      return r.ok ? `Opened ${r.text.split(/\r?\n/).pop()}` : r.text;
    }
    case "pr_comment":
    case "issue_comment": {
      if (!num) throw new Error("number is required");
      const body = String(args.body || "").trim();
      if (!body) throw new Error("body is required");
      const kind = action === "pr_comment" ? "pr" : "issue";
      await approve(ctx, `comment on ${kind === "pr" ? "pull request" : "issue"} #${num}${repo ? ` in ${repo}` : ""}: "${clip(body, 160)}"`);
      const r = await run([kind, "comment", num, ...R, "--body-file", "-"], { input: body });
      return r.ok ? `Commented: ${r.text.split(/\r?\n/).pop()}` : r.text;
    }
    case "pr_merge": {
      if (!num) throw new Error("number is required");
      const method = ["merge", "squash", "rebase"].includes(args.method) ? args.method : "merge";
      const flags = ["pr", "merge", num, ...R, `--${method}`];
      if (args.delete_branch) flags.push("--delete-branch");
      await approve(ctx, `MERGE pull request #${num}${repo ? ` in ${repo}` : ""} (${method}${args.delete_branch ? ", deleting its branch" : ""})`);
      const r = await run(flags);
      return r.ok ? `Merged #${num}. ${clip(r.text, 300)}` : r.text;
    }
    case "issue_create": {
      const title = String(args.title || "").trim();
      if (!title) throw new Error("title is required");
      const flags = ["issue", "create", ...R, "--title", clip(title, 250), "--body-file", "-"];
      for (const l of Array.isArray(args.labels) ? args.labels : []) flags.push("--label", clip(l, 50));
      await approve(ctx, `open an issue${repo ? ` on ${repo}` : ""}: "${clip(title, 100)}"`);
      const r = await run(flags, { input: String(args.body || "") });
      return r.ok ? `Opened ${r.text.split(/\r?\n/).pop()}` : r.text;
    }
  }
  throw new Error(`action is one of ${[...READ_ACTIONS, ...WRITE_ACTIONS].join(", ")}`);
}

async function githubTool(args, ctx) {
  try {
    const out = await githubAction(args, ctx);
    const action = String(args?.action || "status");
    // Titles, bodies and comments are written by whoever posted them.
    return READ_ACTIONS.has(action) && action !== "status" && !out.startsWith("github error:") ? fenceUntrusted(out, "github.com") : out;
  }
  catch (e) { return `github error: ${e.message}`; }
}

export default {
  name: "github",
  tools: [
    {
      type: "function",
      function: {
        name: "github",
        description:
          "GitHub, as the account the GitHub CLI (gh) is logged in with: create a repository for this folder and push it, open and read pull requests and issues, comment, merge, see Actions runs. " +
          "Reading is free; anything that changes GitHub asks the user first. New repositories are private unless the user asked for public. " +
          "For local commits and pushes use the git_* tools.",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: [...READ_ACTIONS, ...WRITE_ACTIONS], description: "Default status" },
            repo: { type: "string", description: "owner/name; default: this folder's repository" },
            name: { type: "string", description: "repo_create: name or owner/name" },
            public: { type: "boolean", description: "repo_create: public (default private)" },
            description: { type: "string", description: "repo_create: one line" },
            homepage: { type: "string", description: "repo_create: a URL" },
            source: { type: "string", description: "repo_create: local folder to push (default this folder); false for an empty repository" },
            push: { type: "boolean", description: "repo_create: push the folder's commits (default true)" },
            number: { type: "integer", description: "A PR or issue number" },
            title: { type: "string", description: "pr_create, issue_create" },
            body: { type: "string", description: "pr_create, issue_create, the comment actions" },
            base: { type: "string", description: "pr_create: the branch to merge into" },
            head: { type: "string", description: "pr_create: the branch with the changes (default: current)" },
            draft: { type: "boolean", description: "pr_create" },
            method: { type: "string", enum: ["merge", "squash", "rebase"], description: "pr_merge, default merge" },
            delete_branch: { type: "boolean", description: "pr_merge" },
            labels: { type: "array", items: { type: "string" }, description: "issue_create" },
            state: { type: "string", description: "pr_list: open, closed, merged, all; issue_list: open, closed, all" },
            owner: { type: "string", description: "repo_list: a user or organization" },
            limit: { type: "integer" },
          },
        },
      },
    },
  ],
  impl: { github: githubTool },
};
