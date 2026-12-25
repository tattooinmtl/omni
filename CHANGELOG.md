# Changelog

The single record of every change that reached `main`: what changed, in which
version, and how it got there (PR, merge commit, branch, agent session).
Newest first. The rules for keeping it up to date are in [AGENTS.md](AGENTS.md).

Each entry's **Shipped** line reads:
`PR · merge commit · branch · session`. A `—` means it wasn't recorded (older
entries were rebuilt from git history).

## 3.6.93 — 2026-12-24

- **Shipped:** this PR · — · TattooAI/checkpoint-snapshot-perf-171530 · a8c72978-715b-428a-a1fb-40bec76b63b9
- **One temp folder per session, erased when the session ends.** Commands Omni runs, programs from `execute_code`, and the video, speech and PDF tools write their temp files in `omni-temp/<session>` inside the system's temp folder.
  - A program the session left running keeps the folder. After a crash, a later Omni erases it once the session and its programs are gone. What can't be checked is kept.
  - New `/clean`, and `omni clean` outside a session: lists what is left and why the rest is kept, then asks (`yes` skips the question). A running session is never touched. It also covers the folders that older versions and crashed installs left, once a day old.
  - The system prompt says where temp files go and to clean with `omni clean`.
- **A slim summary per session.** `summary.md` beside each log holds what was asked and done, files changed, what is left (the unfinished request and open todos) and the resume code. It is a few KB, made without a model, and rewritten as the work goes on. `/resume` shows what was left; `/history` and `session_search` give its path.
- **Smaller session logs.**
  - A picture is stored once in `agent/session-pictures` instead of twice as text in the log.
  - Logs untouched for 30 days are compressed, never deleted; `/resume`, `/history`, `/tree` and session codes read them as before. The original goes only after the copy has been read back and matches.
  - On copies of 23 real logs: 103 MB became 48 MB, and every record came back the same.
- **Test runs clean up.** `npm test` gives each suite its own temp folder and erases it, stops programs a suite left running, and clears what a stopped run left. The MCP test's server now ends with its test.
- Tests: `session-temp` (10, one drives the real program), `session-log` (10), `run-temp` (3).
- Still open:
  - Programs that choose their own folder (Visual Studio) and Omni's MCP and language servers don't use the session folder. A browser profile is still erased by the browser tool. Installs (`llama`, `runtime`, packages) still use the system temp folder and erase it themselves.
  - A program two starts away from a command that has ended, with no file open in the folder, isn't recognised on Windows. On a Mac this goes for any program left in the background.
  - The Linux check (reading `/proc`) was not run on Linux here, only its decision was tested.
  - Pictures an earlier version damaged with `[redacted]` stay in their old logs as they are.
  - Version 3.6.92 or older can't read compressed logs or the new picture entries.
  - Nothing deletes pictures, as nothing deletes logs.
  - A suite started on its own (`node tests/x.test.mjs`) still leaves its temp folder.
  - On Windows, disconnecting an MCP server stops only the shell around it; a server that ignores a closed input keeps running.
  - `computer-use` and `mcp-http-timeout` can still fail when suites run three at a time; they pass alone.
  - `browser-actions` failed once in the final `npm test` (the browser had one tab more than expected) and passed in four other runs. Cause unknown; neither the browser tool nor that test changed here.
  - README doesn't list `/clean` yet.

## 3.6.92 — 2026-12-24

- **Shipped:** this PR · — · TattooAI/checkpoint-snapshot-perf-171530 · a8c72978-715b-428a-a1fb-40bec76b63b9
- **Omni never copies a repository onto your disk without your yes.** Asked whether `C:\models` held the right llama.cpp, it ran a full-history `git clone` (1.2 GB) with no question.
  - It asks and waits in every mode, `/yolo` included. No permission setting, no `allow_unsafe` and no `/yolo` typed at the question answers it. A yes covers that one clone, and the question offers no "always" (`[y/N, this time only]`). With no one to ask (`omni -p`, a scheduled job) it is refused.
  - Covered: `git clone`, the `git_clone` tool, `gh`/`glab repo clone`, `gh repo fork --clone`, submodules, a repository's zip or tarball, `degit`, and a clone inside `execute_code`, `run_test`, `start_process` or `process_input`.
  - The question says when the full history comes along (no `--depth 1`). After a no, the model is told not to get the repository another way.
  - The system prompt says to look for a copy on the PC first, fetch single files instead, clone with `--depth 1`, and delete temporary folders it made.
- **Looking at a folder no longer takes a `/rewind` checkpoint.** Several read-only commands in a row (`git log; git status`) and `program --version` or `--help` counted as changes. Plan mode is as strict as before.
- **The first checkpoint of a folder is faster.** Its files go into one git pack instead of one file each.
- **Model files stay out of checkpoints even when a `.gitignore` takes them back in**, as every llama.cpp does for `ggml-vocab-*.gguf` (213 MB in `C:\models`). The same goes for archives, disk images and media.
- A folder that was only slow to checkpoint is tried again after a day, not a week (`settings.checkpoints.slowRetryDays`). Too big stays a week.
- Dropped checkpoints free their space when it is in a pack too; `git prune` alone never touched packs.
- Tests: `clone-gate` (10, one drives the real program), `checkpoints` (+4), `permission-mode` (+1).
- Still open:
  - A clone hidden inside a script file, a build step (CMake FetchContent, npm git dependencies), `git fetch` of a URL into an empty repository, or another agent that Omni starts (`opencode`) is not seen by the check.
  - A first checkpoint of 10,000 files or more can still pass the 20 s limit: `C:\models` did, at 20.4 s, so it stays without checkpoints. Nothing is left behind when that happens.
  - `computer-use` (twice), `mcp-http-timeout` and `audit-low-commands` (once each) failed when the suites ran three or four at a time, and passed when run alone.
  - The test suites leave thousands of `omni-*` folders in the Temp folder.
  - A test run can leave its `omni-mcp-sse-*` server running (seen in two runs of two).
  - README's `/yolo` text doesn't list clones yet.

## 3.6.91 — 2026-12-22

- **Shipped:** [#153](https://github.com/tattooinmtl/omni/pull/153) · 776211e · TattooAI/omni-tab-sidebar-missing-8733ad · fcdfe049-07b2-415d-9ace-30d80cca5fc2
- The two test files that failed on `main` after 3.6.90 (Node 24).
- **Closing Omni's tabs in your own browser.** On a busy PC, `browser_close` said "closed" while a tab was still open for a moment, up to 136 ms when measured. It now waits until the tabs are gone, 2 seconds at most.
- **Tests.**
  - `browser-connect` makes the browser answer 300 ms before the tab closes, so it fails every time without the wait. Before, it failed only on a busy PC. Its second failure, on disconnect, came from the first.
  - `installer-runtime` gives the installed files an older date than the release's, as in a real update. Written in the same clock tick they had the same date and size, and `robocopy` skipped them. The installer itself did not change.
- Still open:
  - `subagent` failed once on `main` (3.6.89, Node 20) and passed on the next run. The cause was not looked for.
  - `browser-connect` needs Node 21 or newer, so CI runs its browser part on Node 24 only.

## 3.6.90 — 2026-12-22

- **Shipped:** [#152](https://github.com/tattooinmtl/omni/pull/152) · 3cd21fe · TattooAI/audit-low-fixes · 3edeba10-155a-4a30-9cb9-1749ceadbbd1
- The low errors of the same audit, and the three that waited for a decision (R1, C7, A6). That is everything on the list (`docs/fix_plan.md`, local) except the Linux, macOS and Termux items.
- **The three decisions.**
  - A command that changes something runs only when it starts a prompt you typed, never from pasted text or from the middle of a sentence.
  - The built-in fallback chain asks before the chat goes to another provider.
  - `grok` gets the same step limit as `xai`, 200. No limit went down.
- **Asked, checked, or kept out.**
  - A project's agents and command templates load only in a trusted folder.
  - Text from the browser, GitHub and other outside sources is marked as outside content, so it can't pass for instructions. `browser_extract` and object results of `browser_evaluate` are now marked text holding JSON.
  - A tool approved after an `execute_code` program had ended crashed Omni. It is not run, and Omni goes on.
  - The schedule and computer-use questions show the whole text. The log keeps only the length of what was typed.
  - git refuses remote addresses that run a program (`ext::…`) or are really options.
  - Skills and one-shot prompts go through the prompt hook too, in the terminal and in editors.
  - An extension can't replace a built-in tool, and an unreadable config file is not written over.
- **Esc and time limits.**
  - Esc ends an MCP tool call and a git push, pull, fetch or clone. Remote git commands no longer hold up Omni while they run.
  - Time you take to answer an MCP server's form isn't counted against the server.
  - ffmpeg, sign-in requests and runtime pack downloads that go quiet end by themselves.
  - The router's Python helper is not started again on every message when it can't run.
- **MCP servers, sign-ins and language servers.**
  - Every page of a server's tool list is read, an exact tool name wins over a near one, and a tool newer than the cached list is found.
  - Events split between two network packets are read. An old-style server that wants a sign-in offers it.
  - Two calls at once refresh a sign-in once, and a damaged sign-in file is kept aside as `mcp-auth.json.broken`.
  - One language server per language, even with several calls at once. `.tsx`, `.jsx` and `.js` files are announced as what they are.
- **Your files and chats.**
  - `C:\a\b` and `C:\a-b` no longer share a session folder. Memory is kept per project, and accented words are searched whole.
  - `git_checkout` with a path restores the committed version. `git_push` and `git_pull` use the remote the branch is set up for.
  - A knowledge card whose file was renamed is updated in place, and a one-word card no longer blocks other titles.
  - Browser profile folders are deleted on close, and those of an Omni that is gone at the next launch. A browser that starts too slowly for Omni is closed when it does come up; it used to stay open.
- **Commands that said or did the wrong thing.**
  - A one-shot prompt that starts with "list" or "install" is a prompt again. Unknown flags are reported.
  - `/doctor <provider>`, `/logout` with a short name, `/search` without words, `/image` file types, `/loop` seconds, an edited `/goal`, and `/llama setup` with another model running.
  - The API server refuses images and tool messages it would have dropped, and skips requests whose client left.
  - Asking for a video with sound from a model that has none says so before you pay.
- **Docs, skills and scripts:** the README's news and skill count, `xkiro` as default in the example settings and `.env.example`, dead links and files that don't ship in 4 skills, `eval_intent_model.py` measures the model that ships, and 10 unused imports removed.
- One item was not an error: OC1. Omni already starts the real `opencode.exe`.
- Tests: new `audit-low-commands`, `audit-low-extensions` and `audit-low-scripts`, and additions to other suites. Nearly all were run on the old code too and fail there. Not proven that way: SVG in the code index and the last output of a program, whose tests also pass on the old code, and the o3-mini vision flag and skill order, which have no test of their own.
- Still open:
  - Linux, macOS and Termux: the 10 items at the end of the plan.
  - A one-line paste can't be told from typing, so it counts as typed.
  - `omni --rpc` skills still skip the prompt hook.
  - A finished goal's text stays in the chat until the next goal or `/clear`.
  - `/opencode` can wait 15 seconds for a version that never comes.
  - A board card stays in "doing" if its Omni was closed and Windows gave its process number to another program.
  - Two memory or board names that differ only in punctuation can still share a file.
  - The items under "Still open" of 3.6.89, apart from R1, C7, A6 and the low errors.
  - Not run: ffmpeg with a file that hangs, real paid video, `pack.mjs` on Linux and macOS, and typing with computer use, which takes over the keyboard.
  - `mcp-lifecycle` waits only 400 ms for a process to start and can fail when many suites run at once. It passes alone.

## 3.6.89 — 2026-12-21

- **Shipped:** [#151](https://github.com/tattooinmtl/omni/pull/151) · 3aa1337 · TattooAI/omni-errors-audit-fixes-5d6746 · 3edeba10-155a-4a30-9cb9-1749ceadbbd1
- 64 of the 65 medium errors of the same audit (`docs/fix_plan.md`, local); two of them were already fixed with 3.6.88. The last one, R1, waits for a decision.
- **Your work and paid results are kept.**
  - Editing a file that isn't UTF-8 destroyed its accents. Its bytes are kept.
  - `move_file` replaced an existing file without a word. It refuses unless `overwrite` is asked, and it works between drives.
  - A stopped worktree agent's edits were lost at `merge_agent`. They are committed, and an older worktree is never reused.
  - A typo in `omni.config.json`, or an unreadable `.gwn-mcp.json`, made the next save replace the whole file. The save is refused. A damaged media `tasks.json` is set aside first.
  - One failed download lost the links of every image already paid for. Each is saved on its own, and links that could not be fetched are listed.
  - The Windows installer's `-Force` dropped local commits. They stay on an `omni-backup-<date>` branch. `-NoUpdate` also works in zip mode.
  - Session records could land out of order, a second compaction lost the first request, and `/rewind` failed in very large folders.
  - A package can no longer take a built-in skill's name, whose removal then deleted the built-in.
  - With Omni started from PowerShell 7, no package could be installed ("omni-pkg.json not found"): the unzip did nothing and reported success. It works from any terminal.
- **Nothing hidden before you approve.**
  - The permission question cut the command at 80 characters. It shows the whole command, in the terminal, in one-shot runs and in ACP editors.
  - The browser checked only the first address for private networks. Every page load is checked, redirects, clicks and popups included.
  - On Windows the browser starts with Chrome's sandbox, and says so if it can't.
  - A restarted desktop helper came back without its banner and Ctrl+Alt+Esc stop key. It gets them back before it acts.
  - Sign-ins are no longer sent to another site after a redirect, or to an address an MCP SSE server names.
- **Models and providers.**
  - Failover also covers 408 and every 5xx. The next model gets its own effort levels, and no images if it can't see.
  - Tool calls without an id or an index keep their results. OpenAI reasoning models get the fields they accept.
  - The context probe signs in the way the provider's requests do.
- **Tools that said the wrong thing.**
  - `find_replace` anchors match each line, `read_many_files` says where it stopped, `json_query` sorts numbers as numbers.
  - Several JavaScript pages fetched together all returned the last one's text. Dev pages are read fresh, and results that mention a CAPTCHA count as results.
  - Diagnostics said "looks clean" when the language server had not answered. Rename works on the current text.
  - Reference images only go to a model that uses them.
  - `/llama start` refuses a port another program answers on. A slow llama.cpp download goes on as long as data arrives.
  - The code index was rebuilt at every search when it had skipped a file.
- **Commands and servers.**
  - `--resume` works in one-shot and headless runs, and a mistyped code is an error.
  - `/goal resume` gets a new allowance, `/addprovider minimax` works, a removed built-in provider stays removed, and `/rewind chat` works after a compaction.
  - `omni --serve` survives `GET //` and a token with accents, and keeps accents split between two network packets.
  - RPC and ACP end when their client goes away during a question. A new ACP session no longer moves a running turn to another folder.
  - MCP arguments with `&`, `%` or `|` arrive as written on Windows, and a restarted HTTP server is initialized again.
  - `git rebase --continue` no longer waits for an editor. Turning brain sync off during a sync stays off.
  - Also: `$&` in instructions, code blocks inside lists, Omni's own sentences saved as the user's rules, shared images `read_media_file` refused, a disk error during the runtime pack download, scrolling pages that moved under a click, the router scripts' scikit-learn import, and the README's Zed path.
- Tests: new `lsp-client`, `packages`, `rag-index`; additions to about 38 suites. The command question was also read in the real terminal chat, rename and diagnostics tried with a real TypeScript server, the browser on a real page, and the router scripts run.
- Still open:
  - R1: a `/command` anywhere in a prompt runs, pasted text included. Waits for a decision, like C7 (step caps) and A6 on the low list.
  - The low errors of the plan, and everything for Linux, macOS and Termux: `install.sh -Force` still drops local commits, and the browser starts there without a sandbox.
  - The installer's `-Force` still drops edits that were never committed.
  - The browser check covers page loads, not images or background requests. It doesn't apply to the user's own connected browser, and pages inside frames from another site were not tested.
  - The runtime pack's fallback unzip, used only when Windows' own `tar` fails, has the same PowerShell 7 problem. Omni's other PowerShell calls were not tested from PowerShell 7.
  - `copy_file` still replaces a file silently, and `write_file` on a non-UTF-8 file rewrites it as UTF-8.
  - An MCP server that answers a lost session with something other than 404 is not initialized again.
  - Language server: references and definitions can still use old text of other open files.
  - `omni --rpc --resume` is still ignored. A command longer than 6000 characters is cut in the one-shot question.
  - Folders of worktree agents that were never merged pile up under `~/.omni/worktrees`.
  - `browser-connect` failed once with 12 other suites running at the same time, and passes alone and in later runs. `computer-use` reads real screen pixels and can fail if the screen changes.
  - The `/logout` menu, paid image and video services, a real Zed editor and a real CUDA download were not run.

## 3.6.88 — 2026-12-21

- **Shipped:** [#151](https://github.com/tattooinmtl/omni/pull/151) · 3aa1337 · TattooAI/omni-errors-audit-fixes-5d6746 · 3edeba10-155a-4a30-9cb9-1749ceadbbd1
- The 16 high errors of the full audit of 3.6.87 (`docs/OMNI-AUDIT.md`, local), each with a test that fails on the old code.
- **API keys no longer leak.**
  - A key that only the environment holds was written to `settings.json` in plain text by the second load and save of one run. The first load had put it into the shared defaults, so the next one took it for a saved key.
  - The session log removed only keys of a known shape. It now removes every configured key.
  - Memory stored keys typed in a sentence, or shown by a failing tool, and memory goes into later prompts to any provider. They are removed first.
- **Nothing runs that wasn't asked for.**
  - A tool call whose arguments arrived cut or garbled ran with no arguments. It is refused, the model is told, and the broken JSON isn't sent back.
  - The risk check now sees deletes on a second line, in `{ }`, after `then`/`do`, and inside `cmd /c`, `bash -c`, `pwsh`; git commands behind git's own options (`git -C repo reset --hard`); and writes to Omni's settings through `~`, `$HOME` or `%USERPROFILE%`.
  - Plan mode took `git branch -D`, `git diff --output=`, `git remote -v add` and `dir (Remove-Item x)` for reads. It refuses them.
  - `find_files` with a pattern like `--exec=node` ran every file found. The pattern is only a pattern now.
  - A `settings.json` with `//` comments lost its Docker or SSH shell backend without a word, and commands ran on this PC. Comments are read; a file that can't be parsed but names Docker or SSH stops the command.
- **No more lost work.**
  - A zip update on Windows replaced `omni.config.json`, so installed packages and MCP servers were gone. New `install/merge-config.mjs` keeps the user's file and adds only settings, extensions and skills that are new in the release.
  - `git_commit` on a folder committed its `.env`, and with a very long file list also `node_modules`. It checks the files really staged, and says what it left out.
  - `apply_patch` matched inside a line (`x = 1` changed `max = 1`). It matches whole lines, and removing a line no longer leaves an empty one.
  - An answer that mentions the `<think>` tag was cut there. The API server and the Anthropic and Responses providers had their own copies of that cut; all use one version now.
  - On providers without native tools, edits lost their first line's indentation and files their final newline.
- **No more hidden failures.**
  - `run_shell` output over 30,000 characters lost its end, exit code included. The middle is cut instead.
  - `stop_process` stopped only the shell, and the dev server kept its port. It stops the whole tree.
  - One `GET //` to the brain view ended Omni. It gets a 400.
- Filled in the Shipped line of 3.6.87 (#150).
- Tests: new `git-commit-safety.test.mjs`; additions to `settings-save`, `redact-secrets`, `memory`, `leaked-calls`, `busy-slash-yolo`, `model-choice`, `permission-mode`, `tools`, `shell-backends`, `installer-runtime` (the real `Update-FromZip` against a made-up release), `toolcalls`, `shell-exec`, `neuralview-server`.
- Still open:
  - The audit's medium and low errors (`docs/fix_plan.md`, local). Linux, macOS and Termux are left for later at the user's request, including the `install.sh` half of the `omni.config.json` loss.
  - The API server has the same `GET //` crash (`src/cli/serve.mjs`, V1 in the plan).
  - A key already written to a `settings.json`, a session log or memory by an older version stays there: nothing cleans old files.
  - A zip update keeps the user's values, so a changed default (theme, registry address) or a new shipped MCP server doesn't reach an install that has the old one.
  - A `<think>` pair written in plain words, with no backticks or quotes ("between <think> and </think>"), still loses the text between the tags.
  - Command checks still match text: they can't see inside `node -e`, a script or a variable. A line that starts with `rm` or `del` inside a multi-line quoted text now asks.
  - A Qwen-style text call whose `arguments` is a broken JSON string still runs with none (`src/core/toolcalls.mjs`, `parseBlock`); only native calls are checked.
  - Not run against a live provider, a real Docker or SSH host, or a real zip download.

## 3.6.87 — 2026-12-18

- **Shipped:** [#150](https://github.com/tattooinmtl/omni/pull/150) · 7b32245 · TattooAI/unruffled-nobel-cb17b1 · be218a5e-d130-463e-8637-704a28735328
- **`run_shell` no longer runs browser sign-ins; it hands them back.** On 2026-12-18 the agent ran `npx vercel login 2>&1 | Select-Object -Last 20` through `run_shell`. The pipe held the device link back until the command ended. The 120 s timeout then stopped the CLI that owned the code while the user was still signing in by email (Vercel's 6-digit code), so every link the user got was already dead. Each retry made a new code, and Vercel rate-limited the account. Now `vercel login` (also `vc`, through `npx`/`pnpm dlx`/`bunx`/`yarn dlx`), `gh auth login`, `npm login`/`adduser`, `az login`, `gcloud auth [application-default] login`, `firebase login`, `wrangler login`, `netlify login`, `supabase login`, `railway login`, `heroku login`, `fly auth login` and `aws sso login` get a `NOT RUN:` answer. It tells the model to ask the user to run the command in their own terminal, or to start it once with `start_process`, pass on the link once, and never restart or retry it. Logins with a token or service identity (`--with-token`, `--token`, `--service-principal`, `--identity`, `--cred-file`, `--federated-token`) still run. `dry_run` still reports. The `run_shell` description says so in one sentence.
  - How: `signInCommand(command)` in `src/tools/index.mjs` checks each `;`/`&&`/`|` segment of the command, after any launcher (`npx -y`, `pnpm dlx`, `cmd /c`, `&`…), with path and `@version` stripped from the program name.
- This was not Omni's `/connect vercel` (MCP OAuth): no Vercel service or sign-in had been saved, and the session log shows the CLI device flow.
- Tests: new `shell-sign-in.test.mjs`. A fake `vercel` on PATH writes a marker file, so no test contacts a sign-in service. Tests cover: `run_shell("vercel login")` runs nothing and says why; the exact 2026-12-18 command is caught; 25 sign-in forms are recognised; 17 ordinary or non-interactive look-alikes (`vercel link`, `vercel env pull`, `echo vercel login`, `gh auth login --with-token`, `npm run login`…) are not; an ordinary command still runs; `dry_run` still reports. Against the old code, 5 of its 7 tests fail (the fake `vercel login` ran).
- Still open:
  - Only `run_shell` (and `run_test`/`deps`, which share it) checks this. `start_process` still runs a sign-in, which is the route the reply points to, and nothing stops a model from restarting it there.
  - The check matches text. A sign-in reached through a script, an alias, `node -e` or a package.json script (`npm run login`) isn't seen. Other sign-in CLIs not in the list aren't either.
  - Not tested live against Vercel (the account was rate-limited, and the fix needs no network). Not driven through a full model turn: the tool was called the way the agent calls it.
  - Found while tracing this, not changed: `/connect vercel` uses dynamic client registration, but Vercel MCP only accepts clients that use a Client ID Metadata Document (CIMD) or that Vercel has reviewed, so it may be refused (not tested: testing would register a client at Vercel). It also asks only for `openid`, without `offline_access`, so it gets 1-hour tokens with no refresh. Omni sends `resource=https://mcp.vercel.com` while Vercel's metadata says `https://mcp.vercel.com/`.

## 3.6.86 — 2026-12-18

- **Shipped:** [#149](https://github.com/tattooinmtl/omni/pull/149) · eebc439 · TattooAI/codebase-audit-fixes-3f72f3 · 9d947f43-78c2-49f6-92ce-4af78f4455d8
- Fixes A1–A3 of the 3.6.85 re-audit: tools that do what a high-risk shell command does now ask like that command.
- **`delete_path` can no longer wipe the project, and asks like `rm`.** `delete_path({path:"."})` (or `src/..`, or the workspace's own path) passed the containment check as "inside the workspace" and deleted every file in it, with no prompt in any mode. It is now refused outright. Deleting a folder asks in every mode, auto mode included, like `rm -r`; deleting one file asks in auto mode, like `rm`. A run with no one to ask refuses a folder delete.
- **The git tools ask like the git command they run.** `git_push` with `force` and `git_checkout` with `path` (= `git checkout -- <path>`) ran with no prompt in any mode, while the same commands through `run_shell` asked. Now they ask in every mode. `git_stash` drop/clear, `git_branch` delete (`-d`/`-D`), `git_tag` delete or `force`, and `git_remote` remove ask in auto mode, as their shell commands do. The shell got the same rule for `git tag -d`/`-f` and `git remote remove`.
  - How: one helper, `toolCallCommand` (`src/tools/index.mjs`), turns such a tool call into the shell command it amounts to, with names and paths replaced by `x`, and `checkCommandRisk` judges that with the shell's own patterns. A tool and its shell command can't drift apart, and a file called `shutdown.txt` can't trip an unrelated pattern. The question names the target (`⚠ HIGH RISK — src: recursively deletes files`). `allow_unsafe` is only added to shell tools.
- **More git commands count as high risk:** `git switch -f` / `--force` / `--discard-changes` (they discard uncommitted changes) and `git switch -C` / `--force-create`, `git checkout -B` (they reset an existing branch). `-C` and `-B` are matched case-sensitively: lowercased, they read as the safe `-c` and `-b`.
- **`create_tool` asks in auto mode too**, and turning /yolo on at that question doesn't answer it.
- README, `/mode`, `/yolo` and the model's auto-mode note say what auto mode asks about now. The README's auto-mode paragraph had contradicted its own table since 3.6.84.
- **Agent rules:** AGENTS.md describes the local work log (`~/.omni/docs/WORKLOG.md`, gitignored, main checkout only: one short entry per job so a worktree can be removed without losing how to revert its work), the worktree rules (keep the 5 most recent merges, stop and warn over 10 GB, loose files can go) and "finish what you start, and check everything you touched". `CLAUDE.md` points to the work log.
- Filled in the Shipped lines of 3.6.79–3.6.85 (#142–#148).
- Tests: new `tool-risk-gate.test.mjs` (`delete_path` on the workspace, folder or file in default/auto/headless, every git tool call against its shell command, safe git calls never ask); `busy-slash-yolo.test.mjs` (the new git switch/checkout patterns and their safe look-alikes, `create_tool` asks in auto mode). Run against the old code, 11 of the new suite's 15 tests and the 2 changed `busy-slash-yolo` tests fail.
- Still open (unchanged from 3.6.85 unless noted):
  - B1–B3, C1, C2 of the re-audit: a broken `omni.config.json` is overwritten by package installs and `create_tool`; `/uninstall` deletes `packages.json` paths unchecked; `move_file`/`copy_file` overwrite; cron `every 90m` runs hourly; a `http://[::1]` registry is refused.
  - In default mode a single-file `delete_path` and the git deletes (`stash clear`, `branch -D`, `tag -d`) still don't ask, the same as `rm file` and `git branch -D` through the shell. That is the existing default-mode rule, not changed here.
  - `git_merge`/`git_rebase` `abort` and `git_pull` aren't judged (their shell commands aren't either).
  - Command checks match text: they can't see inside `node -e`, `python -c`, a script or a variable, and quoted text can trigger them (`git commit -m 'git push --force notes'`).
  - Archive checks, unsigned `registry.json`, unpinned `main` installs, LSP through the shell on Windows, browser-use bare timeouts, stdio MCP helper processes, the waived router-bridge timeout: as listed in 3.6.85.
  - The website fallback version (`v3.6.59` in `~/.omni/website`): AGENTS.md step 3 says to update it, but the user's standing instruction is to leave it alone. Not touched; the user decides.

## 3.6.85 — 2026-12-16

- **Shipped:** [#148](https://github.com/tattooinmtl/omni/pull/148) · 437efd3 · TattooAI/pr-ci-green · 13f78c08-3342-4ecc-8c4e-1f1c7fd66bef
- Makes a PR's GitHub CI able to pass, so merges can wait for it. On PR #147 it failed on both Node versions, for three different reasons.
- **The browser tool waits for a page that is still loading before it reads it or acts on it.** A click or a submit starts a navigation and returns. Reading right after it (`snapshot`, `text`, `html`, `extract`, `screenshot`) or acting on the new page (click, type, press, scroll, select) ran on a page that had only just arrived: empty, with no `<body>`, so `snap()` crashed ("Cannot read properties of null (reading 'childNodes')") and lookups said "no element matches". They now wait until the page is parsed, up to 10 s, then read it anyway as before. `browser_wait`'s `url` matches the page that is actually showing, once it is parsed, not the address the moment a navigation starts. `snap()` on a page with no root element yet says it has no content instead of crashing. `back`/`forward` (`history()`) use the same page-wait helper instead of their own copy of the loop. `goto()` also waits for a page committed after it started: Chrome's load event carries no page id, so a page still loading when a navigation begins could end the wait early. That one could not be reproduced (two tries; CI's `snap()` crash turned out to be reading right after a click), so it is a safeguard, not a proven fix. Every fixed wait in the file is a named constant now (`PAGE_POLL_MS`, `READY_TIMEOUT_MS`, `ACTION_SETTLE_MS`, `LAUNCH_TIMEOUT_MS`, `LAUNCH_POLL_MS`, `DEVTOOLS_PROBE_TIMEOUT_MS`, `PORT_RELEASE_MS`, `DOWNLOAD_START_MS`, `DIALOG_SETTLE_MS`), same values as before. The user's own JavaScript (`eval`, `browser_evaluate`) does not wait, on purpose: it may mean to run on a loading page, and `wait()` is there when it doesn't.
- **The installer tests work on a PR checkout.** A PR checkout has no branch, so they passed `OMNI_BRANCH=HEAD` and the clone failed with "Remote branch HEAD not found" on every PR. A shared helper, `tests/_installer-source.mjs`, then copies the commit into a throwaway repo on a named branch (the checkout itself is not touched). The installers did nothing wrong: a real install always has a branch.
- **router-bridge: diagnostics, not a fix.** Once in 28 CI jobs (Windows, Node 24) the first reply from `service.py` took over 15 s, stderr empty, while every later reply was fine. It never happens locally (first reply in about 100 ms), and it isn't the model load (no model file ships). The cause is unknown, so the test now reports the process state on a timeout and logs when a late reply arrives. The user waived this one failure; it is listed in AGENTS.md.
- **Merges now wait for CI, and happen without the user.** `main` is protected: both CI test jobs (`test (20)`, `test (24)`) must pass; no reviews are required and admins can still override. "Allow auto-merge" is on for the repo, and AGENTS.md step 6 says to open every PR with auto-merge on, so GitHub merges it once CI passes. If CI fails only on a failure the user waived (listed in AGENTS.md), the agent merges with the admin override and reports what it printed; anything else blocks until fixed. This PR is the first to go through it.
- **Still open: every known gap, so none is only in a chat.**
  - Security, next PR (3.6.86): `git switch -f` / `--discard-changes` / `-C` and `git checkout -B` don't ask; `create_tool` runs without asking in auto mode; the runtime pack and llama.cpp downloads have no link check after unpacking; no archive is checked before unpacking (`..` paths, absolute paths, links, zip-bomb size and file-count limits).
  - Command checks match text, so they can't see inside `node -e`, `python -c`, a script file or a variable; quoted text can trigger them for no reason; a bare `git checkout file.js` looks like switching branches. A real fix is a sandbox.
  - `registry.json` isn't signed: whoever controls the registry can serve a package with a matching hash.
  - Installs and `/update-omni` run what is on `main`, not a pinned release (branch protection, on since this PR, narrows who can change it).
  - LSP on Windows starts the server through the shell from the project folder, so a planted `.cmd` there could run in its place (folder trust narrows it).
  - `install/install.ps1` unpacks Omni's own zip with no path check (it is code that runs anyway; the risk is the unpinned `main` above).
  - router-bridge's rare first-reply timeout: cause unknown, diagnostics in place, waived.
  - `extensions/browser-use.js` still has about 20 call timeouts as bare numbers in default values (lines 370, 616, 622, 659, 729, 772, 1033, 1069, 1109, 1115, 1155, 1223, 1236, 1400, 1408, 1568, 1864, 1919); to become named constants.
  - The user's own JavaScript in the browser (`eval`, `browser_evaluate`) doesn't wait for a loading page, by design.
  - AGENTS.md step 3 says to update the website's fallback version, but the website copy updates itself and isn't in git; one of the two is out of date.
- Tests: `browser-run.test.mjs` (a slow page: `wait({url})`, and `snap()`, `text()` and `type()` right after a click; on the old code these fail with the CI errors), `termux-installer` / `unix-installer-deps` pass on a detached HEAD.

## 3.6.84 — 2026-12-16

- **Shipped:** #147 · c66f245 · TattooAI/security-findings-review-f7780f · 13f78c08-3342-4ecc-8c4e-1f1c7fd66bef
- Three fixes from a security review.
- **Auto mode (/yolo) asks before every high-risk command again, not only deletes.** Registry edits, scheduled tasks, services, `Set-ExecutionPolicy`, Defender, firewall, `bcdedit`, `shutdown`, force-push and shell writes into Omni's own folder used to run without a prompt in auto mode. Now they ask, the same as in default mode, and turning /yolo on at that question doesn't answer it. A non-interactive auto session refuses them. `create_tool` and "ask" tools still run without asking. The /mode, /yolo and README wording says so.
- **Git commands that throw away work or overwrite the remote now count as high risk:** `git checkout -- <path>`, `git checkout .`, `git checkout -f`, `git restore` (unless it only unstages with `--staged`) and `git push --force` / `-f` / `--force-with-lease` / `+branch`. A bare `git checkout file.js` still isn't caught, because its text looks like switching to a branch.
- **A registry package that unpacks to a symlink, junction or special file is refused.** The install copy followed links, so a package could pull in a file from outside itself (`~/.ssh`, say) or write through a link.
- Tests: `busy-slash-yolo.test.mjs` (high-risk commands still ask in auto mode, and the git patterns with their safe look-alikes), new `registry-extract.test.mjs` (links are refused; the file-symlink case is skipped on Windows without Developer Mode).

## 3.6.83 — 2026-12-16

- **Shipped:** #146 · 759d7ab · TattooAI/reaudit-3-6-82 · acf167b9-d172-42c4-938e-dce3edf8b5e6
- **The terminal-gone fix from 3.6.82 now covers startup too (main CI was red on Node 20).** The EPIPE/EIO handler was set up after Omni's first writes (the one-time hardware scan notice, early warnings). A terminal that was already gone made that first write fail, `main()` rejected and Omni exited 1 without cleanup. The handler is now registered at the top of `main()`; the model save plugs in once it exists. It passed on Node 24 only by write timing: a small check showed a late handler exits 1 on both Node 20 and 24.
- Tests: `robustness-8.test.mjs` passes on Node 20.20.2 and 24.18.0.

## 3.6.82 — 2026-12-16

- **Shipped:** [#145](https://github.com/tattooinmtl/omni/pull/145) · 422df38 · TattooAI/pidev-gaps-5-8 · 0597ddac-87ee-4ec7-9425-4359cc26ca5c
- The second half of the pi.dev changelog comparison (gaps 5 to 8).
- **MCP speaks a current protocol revision.** Omni asked every server for 2024-11-05 while offering elicitation, a 2025-06-18 feature, so a server going by the revision would never send it a form. It now asks for 2025-11-25, goes on in whichever revision the server answers with, and names it on every later HTTP request (`MCP-Protocol-Version`, required since 2025-06-18). `clientInfo` carries Omni's real version instead of `0.1.0`.
  - A server's `notifications/tools/list_changed` reads the tool list again (stdio, SSE, and notifications inside an HTTP reply). Tools a server added later stayed invisible until a reconnect.
  - A tool result sent only as `structuredContent` is shown as its JSON, and a `resource_link` names what it links to (it was a bare `[resource_link]`).
- **`/cost` counts everything the session spent.** Only the conversation's own steps were counted. Now self_review, in-process sub-agents (their sessions name the main one as parent, looked up when the usage arrives, so `/clear` in between is fine), worktree sub-agents (from their result line) and compaction summaries (`/compact`, auto, and the overflow recovery) all count in the totals. They are shown apart as "of which … by sub-agents, reviews and summaries" and never make the conversation look fuller.
  - Cached prompt tokens are read from each provider's field (OpenAI `prompt_tokens_details.cached_tokens`, DeepSeek `prompt_cache_hit_tokens`, Anthropic `cache_read_input_tokens`, Responses `input_tokens_details.cached_tokens`). `/cost` shows how many came from cache, with a percentage, so MiniMax's automatic prefix cache can finally be measured. A headless run's `usage` carries `cachedTokens`.
- **Thinking levels follow what the model takes.** A model or provider entry can list `reasoningLevels`. The effort sent is the `/effort` tier if listed, else the nearest listed one (a tie goes up). So `xhigh` is sent as `xhigh` where a model lists it, and a model without `low` or `medium` is never sent one. Without a list nothing changes: `xhigh` still goes out as `high`. Both chat and Responses requests use it (new leaf `core/effort.mjs`).
  - **llama.cpp:** when a local server's chat template reports its levels (`GET /props` → `chat_template_caps.reasoning_effort_levels`, asked once per model, only for the `local` provider or one marked `llamaCpp: true`), `/effort` goes with each request (`reasoning_effort` plus `chat_template_kwargs.enable_thinking`/`reasoning_effort`), without restarting the server. `off` turns thinking off. A server Omni started with a profile's fixed level (Spark) keeps that level and is not asked. Not yet tried against a live llama-server that reports levels.
- **Two crashes fixed.**
  - The MCP sign-in callback answers 400 to a request target that isn't a path (`//[`) instead of throwing inside its handler and taking Omni down.
  - When the terminal goes away without a SIGHUP (a console host that exits, a closed pipe), the next write's EPIPE/EIO crashed Omni with exit 1 and no cleanup. It now runs the SIGHUP cleanup (saves the model, stops background children) and exits 129.
- Not done: ending a stdio MCP server's helper processes when the server exits on its own. On Windows the server runs under `cmd.exe`, which keeps the pipe open, so the exit can't be seen in time, and the process tree is gone once it can. A Linux-only fix could not be tested here or in CI (Windows).
- Tests: new `mcp-protocol.test.mjs`, `usage-accounting.test.mjs`, `thinking-levels.test.mjs`, `robustness-8.test.mjs`.

## 3.6.81 — 2026-12-16

- **Shipped:** [#144](https://github.com/tattooinmtl/omni/pull/144) · b0d4a21 · TattooAI/pidev-harness-changelog-review-7cd9ec · 0597ddac-87ee-4ec7-9425-4359cc26ca5c
- Four fixes found by comparing Omni with the pi.dev agent harness changelog (1.8.0 to 1.10.0).
- **An error sent inside a chat stream is retried instead of ending on an empty reply.** A gateway that loses the upstream after its 200 (OpenRouter's "upstream SSE stream failed") reports it as an SSE chunk `{"error": …}` with no choices. The reader skipped every such chunk, so the turn ended on an empty reply. It now throws `Provider <status> stream error: …`, using the error's own code, else 429 for a rate limit and 500 otherwise, which failover retries like any other server error. Lines written as `data:{…}` without the space (allowed by the SSE spec) were also dropped and are now read. Both the chat and the `/completions` stream readers are fixed.
- **Gemini thought signatures and OpenRouter reasoning survive to the next request.** Tool calls were rebuilt from id, name and arguments only, so Gemini's `extra_content` (its thought signature, which Gemini 3 wants back on the next request) was lost. Reasoning was read only from `reasoning_content`, so OpenRouter's `reasoning` field never showed and its `reasoning_details` (signed thinking) never went back. All three are kept now. `reasoning_details` pieces are merged by index, with the signature kept. Both fields go back only to the endpoint that produced them (stored as `reasoning_origin`, which is never sent), so a strict provider never sees them. Not yet tested against Gemini or OpenRouter live.
- **A "too long for the model" refusal compacts and resends instead of ending the turn.** Omni compacted only ahead of a request, at a mark based on the configured window. When the window was unknown or wrong, or one step added more than the room left, the provider's 400 (`maximum context length`, `prompt is too long`, Gemini's input token count, llama.cpp's context size, a 413) ended the turn. Now the turn compacts and resends the step once. If it still doesn't fit, it ends with the provider's error, with no loop. Such a refusal is also no longer retried or failed over as a server error. A refused `max_tokens` and Bedrock's "Too many tokens" throttle are not treated as overflow.
- **The system message names the model each request goes to.** Omni never said which model was answering. A `# Model` note (model id, Omni key, provider) is now kept current like the mode and backend notes: every step, and every attempt inside the retry loop, so `/model`, a failover hop and a vision hop each send the right name. It changes only when the model does, so the cached prompt prefix holds. pi.dev found Qwen skipped its reasoning on about half its steps without such a line.
- Tests: new `stream-errors.test.mjs`, `reasoning-state.test.mjs`, `context-overflow.test.mjs`, `model-in-prompt.test.mjs`.

## 3.6.80 — 2026-12-14

- **Shipped:** [#143](https://github.com/tattooinmtl/omni/pull/143) · fa83933 · TattooAI/minimax-missing-models-c80860 · 93a914eb-ef9f-4dbd-a99a-eebacc9d0a05
- **`/provider minimax.io` shows every model MiniMax serves now, not just the three shipped ones.** The card opened on the models saved in `settings.json` and never asked MiniMax, so `DeepSeek-Flash`, which MiniMax's `/v1/models` lists, could not be picked there. It now loads the live list first (saving new models, retired pre-M3 ones still filtered out) and falls back to the saved list when MiniMax can't be reached or returns nothing. Other providers are unchanged.
- Tests: `provider-card.test.mjs` (a live-only MiniMax model shows up and is saved; the saved list when MiniMax is unreachable).

## 3.6.79 — 2026-12-13

- **Shipped:** [#142](https://github.com/tattooinmtl/omni/pull/142) · 61a4156 · TattooAI/omni-output-quality-8543e3 · 8affa584-7a29-4151-b934-1b555fa5ff77
- **MiniMax thinks with its earlier reasoning again, and M4 gets its effort back.** The 3.6.75 revert took these out together with the token-saving work, and answers got noticeably worse: in a Three.js session the model reasoned in a line or two per step, guessed a sword's rotation four times and never checked it. Only these two parts come back; the prompt-cache bookkeeping, Claude `cache_control` and in-place skill bodies stay out.
  - `minimax.io` sends each reply's reasoning back with it (`echoReasoning: "if-present"`), as MiniMax's tool-use guide requires. A reply without reasoning is sent as it is, never refused.
  - `minimax.io/m4` ships again with its own effort, `reasoning_effort: "medium"`, whatever `/effort` says; `/effort` names it. M3 and M3.1 Flash still send no effort. The MiniMax default model is unchanged (M3.1 Flash).
  - A retired id saved under M4's key no longer deletes the shipped M4.
- **Each step's log record and metrics line name the model that answered it and its effort** (`model`, `effort`). A bad session's log couldn't say which model wrote it.
- **The Three.js model skill makes the model look before it says done:** run the page, screenshot the part, compare it with the request, and say so when it can't be seen. It also covers pivots and local axes, arm poses that leak into a "rest" angle, porting code the user gives (axis conventions included), and never replacing a whole model file with `write_file`.
- Tests: `minimax.test.mjs` (M4 ships, its pinned effort, `/effort`, the M4-key migration), `reasoning-stream.test.mjs` (the MiniMax echo), new `step-model.test.mjs`.

## 3.6.78 — 2026-12-13

- **Shipped:** [#141](https://github.com/tattooinmtl/omni/pull/141) · 041d6a7 · TattooAI/low-findings · 6d5f6f4d-7c77-407c-80db-09c81cfd5dfe
- **Low findings of the 3.6.76 audit.**
  - **The OmniBots launcher cache and the web page cache are written safely.** Both used a plain `fs.writeFileSync`, which a crash can leave half-written. They now go through `atomicWriteFileSync`. An unreadable launcher cache was already treated as empty and rewritten; with the safe write it can no longer be left half-written in the first place.
  - **`tests/atomic-write.test.mjs` now checks `extensions/` too.** The three raw writes left there are listed with their reason: screenshots, the script `execute_code` runs, and a temp PDF.
  - **`writing-skills` no longer links to two files that don't exist** (`codex-tools.md`, `gemini-tools.md`); it points to Omni's skills folder and `omni-tools.md`.
  - `process.exit` in `execute-code.js` and `vault-mcp.mjs` stays: both run as their own child process, where it is right.
- Also checked, no change needed: `/rewind` can no longer make huge backups (model files and big files are skipped since 3.6.60–3.6.61; the live store is 112 MB), and Omni copies a GitHub repo only when you install a product from the dashboard.

## 3.6.77 — 2026-12-13

- **Shipped:** [#140](https://github.com/tattooinmtl/omni/pull/140) · 6f1aba5 · TattooAI/medium-timeouts · 6d5f6f4d-7c77-407c-80db-09c81cfd5dfe
- **More places that could hang Omni now have a time limit** (the medium findings of the 3.6.76 audit). None is in the agent loop; each froze only its own command.
  - `/model`, `/provider` and model discovery: the `/models` list gives up after 15 s.
  - Package installs: the registry list after 30 s, the download after 5 min, the unzip (and the runtime-pack unzip) after 5 min.
  - The local llama health check and the browser launch check: 2 s per try, so a try can't outlive its own deadline.
  - `npm root -g` (TypeScript language server), Task Scheduler for `omni schedule`: 15 s. The Documents-folder registry lookup: 5 s.
  - `/llama bench`: stopped after 15 min with a note to try a smaller model.
  - Image and video jobs were on the list too, but they already stop with Esc; nothing changed there.
- Tests: `tests/models-fetch-timeout.test.mjs`.

## 3.6.76 — 2026-12-13

- **Shipped:** [#139](https://github.com/tattooinmtl/omni/pull/139) · 2b5d163 · TattooAI/nvidia-native-tools · 6d5f6f4d-7c77-407c-80db-09c81cfd5dfe
- **NVIDIA models run tools again.** Every NVIDIA model thought about a tool ("Let me inspect the project…") and then the turn ended with nothing. Omni forced NVIDIA NIM onto the text protocol (`<tool_call>` written in the reply), and NIM now strips that text from replies: the answer came back empty (`content: null`, `finish_reason: stop`). Sent as native tools, the same model and prompt returned a `list_dir` call (measured 2026-12-13 on `nemotron-3.5-super`). NVIDIA now uses native tool calls, and a saved `nativeTools: false` for it is dropped on load.
- **A reply with no answer and no tool call no longer ends the turn in silence.** A model that only thought ("Let me inspect…") and stopped used to end the turn with nothing on screen. Omni now tells it nothing happened and asks it to make the call or answer, up to twice, with a warning line each time.
- **A reply that stops coming in mid-stream now times out.** After the headers arrived nothing watched the stream, so a provider that went quiet froze the app. After 90 s with no data the request fails as a timeout and moves on (`idleTimeoutMs` per provider changes it; local servers have no limit).
- **A timeout moves on at once.** A request with no answer waited 120 s and was then tried again on the same provider, about 4 minutes of nothing. The wait is now 45 s and a timeout goes straight to the next provider. A 503 still gets one retry on the same one.
- **Search, list and git tools can no longer freeze the app.** `rg`, `fd`, `jq` and `git` ran with no time limit and blocked everything while they ran. They now stop after 30 s (`OMNI_TOOL_TIMEOUT_MS`) with a note to narrow the request, and git runs its real binary.
- **MCP servers over HTTP/SSE and DuckDuckGo lookups have a time limit** (30 s; `OMNI_MCP_RPC_TIMEOUT_MS` for MCP). Before, a server that never answered hung the turn forever.
- Also found: CoArena answered every request with 503 "maintenance mode" on 2026-12-13, so Omni fell over to NVIDIA. That one is on CoArena's side.
- Tests: `tests/nvidia-native-tools.test.mjs` (the shipped provider sends tools, a saved `false` is dropped), `tests/empty-reply.test.mjs` (the nudge, its cap, a stalled stream), `tests/tool-timeouts.test.mjs`, `tests/mcp-http-timeout.test.mjs`; `tests/provider-fallback.test.mjs` now expects a timeout to move on at once.

## 3.6.75 — 2026-12-13

- **Shipped:** [#138](https://github.com/tattooinmtl/omni/pull/138) · 1cdef1a · TattooAI/restore-pre-token-loop · 6d5f6f4d-7c77-407c-80db-09c81cfd5dfe
- **The agent loop, the provider requests and the token handling are back to how they were in 3.6.62.** Since the token-saving work, every model the user tried stopped after its thinking and did nothing. The work is taken back out whole. Nothing else is reverted: the brain, `/gguf-scan`, the browser fix and the rest stay.
  - **3.6.63 removed:** prompt-cache bookkeeping in the loop, and the cache lines in `/cost` and `/context` (`src/core/cache-stats.mjs` is gone).
  - **3.6.65 removed:**
    - Claude `cache_control` markers.
    - Skill bodies stay in place as user turns (they are folded into the top system prompt again, as before).
    - The `Skill folder:` line.
  - **3.6.66–3.6.67 removed:**
    - The per-model `reasoningParam`.
    - `echoReasoning: "if-present"` (MiniMax's reasoning is stripped again).
    - The M4 default, the effort pinning and the tier/effort status.
  - `src/core/provider.mjs`, `provider-anthropic.mjs`, `src/cli/helpers.mjs`, `models.mjs` and `src/ui.mjs` are now byte-for-byte 3.6.62. `agent.mjs` differs from 3.6.62 only by the brain's digest record, which sends nothing to the model.
  - Settings already saved by those versions (`minimax.io` `echoReasoning: "if-present"`, `minimax.io/m4` `reasoningParam`, the default model) are left as they are. The 3.6.62 code ignores the first two.
- Tests: the suites for the removed work (`cache-stats`, the M4, echo and in-place skill checks) are back to their 3.6.62 form.

## 3.6.74 — 2026-12-13

- **Shipped:** [#137](https://github.com/tattooinmtl/omni/pull/137) · 87d4e58 · TattooAI/audit-minor-fixes · 6d5f6f4d-7c77-407c-80db-09c81cfd5dfe
- **Minor fixes from the audit of 3.6.62–3.6.71.**
  - **A worktree sub-agent hangs under the session that started it in the brain.** It runs as its own `omni` process, which didn't know its parent, so it showed up as an unlinked session. The parent now passes its session id in `OMNI_PARENT_SESSION`, and the child's session gets a "spawned" link from it. The child still keeps its own memories under its own session.
  - **Two long brain ids no longer share one omni.brains page.** Sync cut every id to 120 characters, so long todo ids that start the same way landed on the same page. An id over 120 characters now keeps its first 107 plus a 12-character hash of the whole id. Shorter ids keep their page names. A long id already synced gets a new page once; the old page stays.
  - **`/cost` gives the right reason for a skill cache break.** It still said a skill "is moved into the system prompt", which stopped being true in 3.6.65. It now says the skill was loaded, or dropped after its turn.
- Tests: `tests/brain-store.test.mjs` (a sub-agent with a parent in `OMNI_PARENT_SESSION`, and one without), `tests/brain-sync.test.mjs` (long ids get their own stable page within 120 characters).

## 3.6.73 — 2026-12-13

- **Shipped:** [#136](https://github.com/tattooinmtl/omni/pull/136) · a68760e · TattooAI/red-suite-guard · 6d5f6f4d-7c77-407c-80db-09c81cfd5dfe
- **Two browser sessions can no longer end up in the same browser.** Each browser Omni launched got a random port from 9300 to 9499, which was never checked. When two sessions, or two sub-agents' browsers, drew the same port, the second browser couldn't take it. Omni then attached to whatever browser answered there, so both sessions drove one browser and shared its cookies and logins. The browser now picks a free port itself (`--remote-debugging-port=0`), and Omni reads that port from the `DevToolsActivePort` file in the browser's own profile folder. Each profile folder also gets a random suffix, so two launches can't share one. Found because `browser-connect.test.mjs` failed now and then ("alpha" saw "beta"'s cookie).
- **A red test run can't slip through as easily.**
  - `npm test` ends a failing run with a `FAILED:` list naming each failing suite, not just a count.
  - AGENTS.md: before starting work, check that `main`'s last CI run passed, and fix it first if it didn't. Any failing suite blocks the merge, with no "pre-existing" or "not my change" exception. From 3.6.62 to 3.6.71, CI failed on all ten merges and nobody followed up.
- Tests: `tests/browser-connect.test.mjs` checks how the port file is read (missing, empty, valid, not a port). Its two-sessions test no longer fails at random.

## 3.6.72 — 2026-12-13

- **Shipped:** [#135](https://github.com/tattooinmtl/omni/pull/135) · c64b971 · TattooAI/audit-since-v-x-x-61-56d146 · 6d5f6f4d-7c77-407c-80db-09c81cfd5dfe
- **The test suite is green again.** It had been red since 3.6.62, from an audit of 3.6.62 to 3.6.71.
  - **`/gguf-scan` writes its files safely.** Its scan reports and its list of half-written sanitize copies were saved with a plain `fs.writeFileSync`, which a crash can leave half-written. Both now go through `atomicWriteFileSync`, as every other state file does. `tests/atomic-write.test.mjs` was failing on this.
  - **A flaky checkpoint test is fixed.** "retention keeps the newest maxPerProject checkpoints" waited a fixed 300 ms for the background cleanup to release the store lock. On Windows a git gc can take longer, so the test sometimes read the store as busy. It now retries until the lock is free (up to 15 s). Only the test changed.

## 3.6.71 — 2026-12-12

- **Shipped:** [#134](https://github.com/tattooinmtl/omni/pull/134) · 7bdba57 · TattooAI/brain-badge-by-omi · 36c7b60f-f3f2-46da-91ac-a70584811ec7
- **The brain sits in front of Omi's face.** The 🧠 (🧠⚡ while Omni thinks or uses its brain) moved from the start of the `ctx …` status line to Omi's activity line above the prompt, just before the face: ` 🧠   (•‿•)ᕗ  Omi ready…`. The `ctx` line is back to its full width. The rest of Omi's line is fitted to what the brain leaves of the row, so a long line can't wrap.
- README: the "Omni's brain" section says where the brain is.
- Tests: `tests/brain-pulse.test.mjs` checks the brain is in front of the face at rest and while sparking, that the line is left alone when hidden, that a long line still fits one row, and that the `ctx` line no longer carries it.

## 3.6.70 — 2026-12-12

- **Shipped:** [#133](https://github.com/tattooinmtl/omni/pull/133) · 31abb30 · TattooAI/omni-brain-sync · 36c7b60f-f3f2-46da-91ac-a70584811ec7
- **Omni's brain can sync to omni.brains.** This is phase 3 of 3 of the brain and neural-view revamp. It is optional and off by default, because it copies memory text to the omni.brains server you connected, which may not be on this computer.
  - **Commands:** `/brain sync on` turns it on and `/brain sync off` stops it. `/brain sync now` copies what's new right away. `/brain sync status` and `/brain` show what was copied, what's waiting and the last result.
  - **Automatic:** with sync on, Omni copies its brain about 30 s after each brain write, in the background.
  - **What gets copied:** each node becomes the omni.brains page `omni/<category>/<id>`, with its title, text, tags, Omni ID and dates. Each link becomes an omni.brains link, with Omni's link kind as its context. Pages go 50 per `put_pages` call, with a fresh request ID per batch, and a batch still committing is read back until it lands.
  - **Only changes are sent:** `~/.omni/brain/sync.json` remembers each node's last copied version and each link made, so a run sends only new or changed nodes, and links once both their pages are there.
  - **Failures:**
    - it runs only while the omni.brains server answers and never starts it;
    - a failed or uncommitted page waits for the next run;
    - a page omni.brains lost is sent again with its link;
    - a failure never reaches the turn: it's shown by `/brain sync status`.
  - **One way:** Omni's brain stays the source of truth and keeps working with no server.
- **README:** a new "Omni's brain" section covers `/brain view`, `/brain sync`, nodes, show and search. omni.brains' own view is now listed as `/brain view sync`.
- Tests: `tests/brain-sync.test.mjs` runs against a fake omni.brains with the real server's reply shapes. It checks:
  - the page format;
  - off by default, not connected, and server down;
  - a full sync and then only the changes;
  - read-back of a pending batch;
  - a failed, uncommitted or lost page;
  - automatic sync after a write;
  - `/brain sync` and `/brain` output.

  Also run once by hand against a throwaway omni.brains (0.60.671) over stdio: 3 pages and 2 links accepted, and a second run sent nothing.

## 3.6.69 — 2026-12-12

- **Shipped:** [#132](https://github.com/tattooinmtl/omni/pull/132) · 8ded688 · TattooAI/omni-neural-view · 36c7b60f-f3f2-46da-91ac-a70584811ec7
- **`/brain view` shows Omni's brain live in 3D.** This is phase 2 of 3, ported from DariusAI's neural view.
  - **The brain:** a real brain mesh sits at the centre and turns as you drag. Electricity crawls over it while Omni thinks.
  - **The network:** a hub for each kind of brain node (memories, summaries, plans, todos, sessions, projects) and for each tool route (Files, Tools, Chat memory, Code graph, Knowledge). Omni's brain nodes and the tool calls of the current run branch out from them.
  - **Energy flows both ways:**
    - a tool call pulses out from the brain to its route and back when it finishes (green if it worked, red if it failed);
    - a brain write runs out from the brain to the new node;
    - a brain search runs from each recalled node back to the brain;
    - a new link pulses along itself;
    - a node that's in use glows and its wires crackle.
  - **The page:** the sparking brain icon heads it. Clicking a node shows its text, a search box dims everything else, and the camera frames the graph until you move it.
- **Local and locked down.** The page is one self-contained file: no libraries, fonts or CDN. Its server, brought back from the one 3.6.9 removed, starts only when you run `/brain view` and closes with Omni.
  - It listens on 127.0.0.1 only and refuses any Host that isn't localhost, which blocks DNS rebinding.
  - It sends a strict Content-Security-Policy.
  - New: every request needs a random key made fresh at each start. Only the link `/brain view` prints works.
  - The event stream carries only the events the page draws. Memory text stays in the process, and node bodies are fetched only when you click a node.
- **`/brain view stop`** closes the view. **`/brain view sync`** opens omni.brains' own Neural view, which `/brain view` used to open.
- **The status line has the brain too.** It shows 🧠 at rest and 🧠⚡ while Omni thinks, and the ⚡ flashes each time Omni reads or writes its brain. `OMNI_BRAIN_ICON=ascii` shows `[B ]` and `[B*]` instead; `OMNI_BRAIN_ICON=0` hides it.
- Tests:
  - `tests/neuralview-server.test.mjs`: key and Host checks, CSP, no remote resources, the graph built from the brain and live nodes, node detail, the live stream and its replay (memory text not streamed), start and stop, `/brain view`.
  - `tests/brain-pulse.test.mjs`: the status-line brain at rest, while thinking, on a brain read or write, and in ASCII and hidden modes; it fits the terminal width.

## 3.6.68 — 2026-12-12

- **Shipped:** [#131](https://github.com/tattooinmtl/omni/pull/131) · c3993ad · TattooAI/omni-brain-store · 36c7b60f-f3f2-46da-91ac-a70584811ec7
- **Omni has its own brain.** Phase 1 of 3 of the brain and neural-view revamp, modeled on DariusAI's brain. It is a graph of what Omni knows and has done, kept in `~/.omni/brain/`. It needs no server and no login, and works on Termux too.
  - **Sessions:** every session is a node under its project, with its ID and resume code. A sub-agent or self-review session hangs under the session that started it.
  - **Memories:** every memory, from `memory_save` and from the automatic fact extractor, under either memory provider, is linked to the session it was learned in.
  - **Summaries:** every compaction digest (`/compact`, auto-compaction and lean mode's mechanical one) is linked to its session. The same digest twice in one session is one node.
  - **Plans and todos:** an approved plan is kept whole, which nothing did before (only its step titles became todos). Each step's todo links to it. Every todo is mirrored, and a status change from `project_todo` updates its node. A todo added outside a plan links to the session.
  - **Live events:** every write, link and search is announced on the activity bus (`brain_write`, `brain_link`, `brain_read`), ready for the neural view in phase 2.
  - **Storage:** two append-only files, `nodes.jsonl` and `edges.jsonl`. Nothing is rewritten, so a sub-agent in another process can write at the same time. A reader only parses what was added since its last look, and a half-written line waits until it's complete. The brain is a record, never a dependency: a write that fails is dropped without breaking the turn.
- **`/brain` leads with Omni's brain.** `/brain` shows its counts first. `/brain search <words>` searches it, plus omni.brains when that's connected. `/brain nodes [category]` lists the newest nodes, and `/brain show <id>` prints one with its links. omni.brains (`/brain connect` and the rest) stays as an optional sync.
- Tests: `tests/brain-store.test.mjs` (nodes, links, append-only reads across processes, half-written and broken lines, session linking, plan steps, todo changes, search, live events, helpers never throw), `tests/brain-hooks.test.mjs` (each writer through its real code path, and the `/brain` output).

## 3.6.67 — 2026-12-12

- **Shipped:** [#130](https://github.com/tattooinmtl/omni/pull/130) · 132b5f7 · TattooAI/m4-tier-effort-status · 36c7b60f-f3f2-46da-91ac-a70584811ec7
- **Fixes from a review of 3.6.66.**
  - **MiniMax-M4 ranks "strong" when Omni picks a model for a sub-agent.** Omni guesses a model's strength from its name. That guess knows `m3` but not `m4`, so the new flagship ranked "balanced", below M3. The M4 entry now says `tier: "strong"`.
  - **`/status` shows the effort actually sent.** With M4 it read `effort: xhigh` (the global `/effort`) while M4 ran at its own medium. It now reads `medium (set by minimax.io/m4; /effort is xhigh)`. `/effort` with no argument names the model's own effort, and `/effort <tier>` adds that M4 keeps its own and the new tier applies to other models. Models that follow `/effort` show exactly what they did before.
- **Changelog traces filled in.** Twelve entries still read "this PR": 3.6.0, 3.6.1, 3.6.4, 3.6.6, 3.6.9 and 3.6.60 to 3.6.66. Each now names its PR (#62, #63, #66, #68, #71, #123 to #129) and merge commit, looked up on GitHub by branch.
- Tests: `tests/model-choice.test.mjs` (M4 strong, while its name alone says balanced), `tests/minimax.test.mjs` (`/status` line with and without a pinned effort, `/effort` listing).

## 3.6.66 — 2026-12-12

- **Shipped:** [#129](https://github.com/tattooinmtl/omni/pull/129) · 6946c0c · TattooAI/minimax-m4-cache · 36c7b60f-f3f2-46da-91ac-a70584811ec7
- **MiniMax-M4 is the MiniMax default, at medium effort.**
  - `minimax.io/m4` ships: MiniMax-M4, 1M context, 131072 output (MiniMax's recommended cap; its maximum is 262144), image input, 200 tool calls per prompt. A setting that pointed at a retired MiniMax model now moves to M4. A copy `/getmodel` saved earlier as `minimax.io/MiniMax-M4` (8192 output) folds into the shipped entry, keeping its health record.
  - M4 always sends `reasoning_effort: "medium"`, whatever the global `/effort` says. Before, minimax.io sent no effort at all, so MiniMax ran M4 at its default, `max`. M3 and M3.1 Flash are unchanged: they still send none. A model entry can now pin its own effort (`reasoning: "medium"`) and the request field that carries it (`reasoningParam`), and a failover switch carries both.
  - Fixed along the way: a retired id saved under a shipped key other than the default (now `m3.1-flash`) deleted that shipped model. It now stays.
- **MiniMax gets each reply's reasoning back.** MiniMax's tool-use guide says the reasoning "must be kept in the message history and passed back to the model in the next request"; Omni stripped it. It is now sent back wherever a reply has it, and a reply without reasoning is sent as it is (`echoReasoning: "if-present"`, unlike Reflection's strict `true`). MiniMax caches automatically by matching the start of each request and takes no `cache_control` markers, so this, plus 3.6.65's in-place skill bodies, is its cache fix. Not yet measured live: the account's token plan was at its limit (429).
- Tests: `tests/minimax.test.mjs` (M4 default, fold, effort pinned, M3/M3.1 unchanged, shipped key kept), `tests/reasoning-stream.test.mjs` (MiniMax echo, blank reasoning dropped, never refused).

## 3.6.65 — 2026-12-11

- **Shipped:** [#128](https://github.com/tattooinmtl/omni/pull/128) · 554699b · TattooAI/cache-fixes · dc00a9f8-7c41-4335-8082-e296e051f2ec
- **Fewer prompt-cache misses, with the same information sent.** Step P1 of the token and cache plan.
  - **Claude (`api: "anthropic"`) gets prompt caching.** No cache markers were sent before, so every Claude call paid full price for the whole request. Now there are two explicit `cache_control` markers. The one on the system prompt also covers the tools, which come first. The one on the conversation's last block lets each step read the previous step's cache. Explicit markers rather than the top-level field, which hosts without automatic caching refuse.
  - **Loading a skill no longer throws away the cache.** A skill body used to be moved into the top system prompt on the wire, so loading it, and evicting it after the turn, each changed the start of the request: two full misses for the whole conversation. It now stays where it was added, as a user turn joined to its neighbour so roles still alternate. Everything before it stays byte-identical. In memory it is still a system message, so post-turn eviction, `/expand-skill` and the MiniMax ordering fix work as before.
  - **Skills name their folder.** Every skill body now starts with `Skill folder: <dir>`, so links in it, such as `references/…` or `scripts/…`, can be opened. Before, the model never saw where a skill lived, so the R3F skills' reference files, and any other skill's, were unreachable.
  - Not changed on purpose: `load_tools`, and the mode and backend notes. Each costs one miss when it happens, and `/cost` now counts those misses, so they change only if the numbers show it matters.

## 3.6.64 — 2026-12-11

- **Shipped:** [#127](https://github.com/tattooinmtl/omni/pull/127) · 6a1b0b5 · TattooAI/skills-dedupe · dc00a9f8-7c41-4335-8082-e296e051f2ec
- **Each skill command now has a single version.** Before, 31 commands had two or three copies, and only one of them could answer.
  - Removed 24 byte-identical copies, keeping one of each. The 15 top-level `skills/*-coding` copies are gone; `skills/languages/` holds them. `design/` keeps brandkit, design-taste-frontend, high-end-visual-design and redesign-existing-projects; `tooling/extend-omni` stays. code-review, project-doctor, html-game-builder and vs-project-starter keep their top-level copy, which `omni.config.json` names.
  - Where two versions had different content, the richer one stays. `superpowers/` keeps writing-plans, systematic-debugging, test-driven-development, requesting-code-review and subagent-driven-development, which come with their reviewer prompts and technique files; the `software-development/` copies are removed. The top-level find-skills stays, and `tooling/extend-nimagent` is removed (written for another harness).
  - The codebase starters no longer clash with the language skills: they answer `/rust-starter`, `/go-starter`, `/cpp-starter` and so on, while `/rust`, `/go` and the rest stay with `skills/languages/`.

## 3.6.63 — 2026-12-11

- **Shipped:** [#126](https://github.com/tattooinmtl/omni/pull/126) · 760fcd9 · TattooAI/cache-metrics · dc00a9f8-7c41-4335-8082-e296e051f2ec
- **`/cost` and `/context` now show prompt-cache hits, and why the cache was missed.** Measurement only: nothing Omni sends to the model changed.
  - The cache hit rate for the session and for the last call, read from every provider's usage shape: OpenAI-format `cached_tokens`, DeepSeek `prompt_cache_hit_tokens`, and Anthropic `cache_read_input_tokens` / `cache_creation_input_tokens` (the Anthropic reader used to fold these into the prompt total and drop the split). A provider that reports nothing says so instead of showing 0%.
  - **Cache breaks by cause.** Each request is fingerprinted and compared with the previous one. The first changed part names the cause: system prompt changed, skill added, tool loaded, old output trimmed, compaction, or a pause long enough for the cache to expire. `metrics.jsonl` records `cachedTokens`, `cacheWriteTokens` and `cacheBreak` per step.
  - This is step P0 of the token and cache plan: the numbers each later change is checked against.

## 3.6.62 — 2026-12-11

- **Shipped:** [#125](https://github.com/tattooinmtl/omni/pull/125) · 5a4896c · TattooAI/gguf-scan · dc00a9f8-7c41-4335-8082-e296e051f2ec
- **New: `/gguf-scan` checks model files for hidden malware and poisoned chat templates**, using GGUF Radar 0.1.8 (MIT, copied unchanged into `packages/gguf-radar/py`). Needs Python 3.10+ with numpy and jinja2; says how to install them when they're missing.
  - `/gguf-scan <file | folder | owner/repo> [--mem MB]`. The agent gets the same as the deferred `gguf_scan` tool.
  - **A scan never copies the model.** It reads the file in place, 16 MB at a time, and writes nothing. Measured: 16.6 GB in about 4 min with a 160 MB peak; 2.4 GB peaks at 96 MB.
  - **Memory is capped**: 512 MB by default (`settings.ggufScan.maxMemoryMB`). Each file runs in its own Python process, which stops itself past the cap; its memory goes back when it exits. The user can raise the cap with `--mem`. The AI may raise it only with a stated reason, up to 2 GB. Esc or a time limit stops the whole process tree.
  - **OK is said plainly. Anything else goes to the AI**, which web-searches the model by name or repo (never a local path) and explains what to do. Template-only findings come with a note that they're often false positives (audio, microphone, image and tool-calling templates).
  - **Sanitize writes a full cleaned copy, so it is gated.** `/gguf-scan sanitize <file> [-o out]` runs only when the user types it. The agent may run it only with the user's yes to the exact copy (size, place, free space); sub-agents are refused. The free space (model size + 10%) is checked before anything is written. The copy is written as `.partial` and renamed on success; a failed or stopped one is deleted, and a leftover from a crash is deleted at the next start.
  - Reports are kept only for results that aren't CLEAN, in `<HOME>/reports/gguf`, for 30 days. Hugging Face is contacted only for a repo the user names, without the user's token.

## 3.6.61 — 2026-12-11

- **Shipped:** [#124](https://github.com/tattooinmtl/omni/pull/124) · 5ed8c27 · TattooAI/rewind-partial-files · dc00a9f8-7c41-4335-8082-e296e051f2ec
- **`/rewind` can't pick up a download or model rewrite in progress.**
  - **Half-written files are never snapshotted.** `model.gguf.partial`
    didn't match `*.gguf`, so a model being downloaded or sanitized could
    be hashed into the store. Now excluded: `*.part`, `*.partial`,
    `*.incomplete`, `*.download`, `*.crdownload`, `*.llamafile`,
    `*.ggml` and Ollama blobs in a custom folder (`blobs/sha256-*`).
  - **Only files that passed the size check are staged.** The snapshot
    used `git add -A .`, so a file created or grown between the size check
    and the add was hashed anyway. It now stages exactly the checked paths,
    drops paths deleted in between, and takes any file that grew past
    `maxFileMB` back out of the checkpoint (listed as skipped).

## 3.6.60 — 2026-12-09

- **Shipped:** [#123](https://github.com/tattooinmtl/omni/pull/123) · a6d1534 · TattooAI/rewind-addition-app-audit-014a83 · b3fd77a0-e918-4f39-8eef-d05f06ac10e3
- **`/rewind` checkpoints no longer fill the disk or freeze Omni.**
  - **A timed-out git is actually stopped.** On Windows `git` is usually
    `Git\cmd\git.exe`, a launcher. The old 30 s timeout killed only the
    launcher, and the real git kept writing into the checkpoint store for
    minutes. Omni now runs the real git binary and, on timeout or Esc, kills
    the whole process tree and waits for it to exit.
  - **Snapshots no longer block Omni.** Git runs async, so Esc, Ctrl+C, the
    spinner and streaming keep working while a checkpoint is taken. A
    snapshot has one 20 s budget, and Esc cancels it.
  - **Folders are checked before git touches them.** Model, disk-image,
    archive and media files are never snapshotted (`*.gguf`,
    `*.safetensors`, `*.zip`, `*.mp4`…), and neither are engine caches
    (`.godot/`, `.import/`, `Library/`…). A single file over 50 MB is
    skipped. A folder over 1 GB or 30,000 files gets no checkpoints, and
    says so once. Drive roots, the home folder and Omni's own data folder
    are always refused.
  - **"Off" sticks.** A folder that's too big or too slow is remembered
    (`disabled.json`) for 7 days, so new sessions don't retry it and leak
    again.
  - **A failed snapshot leaves nothing behind.** Locks and half-written
    objects are deleted, and a store with no recorded checkpoint is deleted
    whole. One such store held 1 GB.
  - **Old checkpoints are actually freed.** Each checkpoint now has its own
    ref and no parent, so pruning works. Each folder keeps 30 checkpoints
    for 14 days, and all stores together stay under 3 GB. A background
    sweep 10 s after start (at most every 6 h) applies these limits,
    converts pre-3.6.60 stores, packs loose objects, and deletes temp files
    left by killed writes. It says how much it cleared.
  - **`/rewind` never overwrites a file it has no backup of.** A file that
    grew past the limit since the checkpoint is left alone and reported.
  - **Two sessions in one folder don't collide.** A store lock makes the
    second one wait, then skip that turn's checkpoint, instead of turning
    checkpoints off.
  - **Store folders no longer start with `--`**, which `ls`, `du` and `rm`
    read as options. Old stores are renamed when their folder is next used.
  - **New: `/rewind status`, `/rewind on` and `/rewind off` for this folder,
    and `/rewind clear [all]`.** `/rewind on` also overrides the size limits.
    The limits are settings: `settings.checkpoints.{maxFileMB, maxWorkspaceMB,
    maxFiles, snapshotSeconds, maxPerProject, keepDays, maxTotalMB}`.
    `"checkpoints": false` still turns them off everywhere.
- **Settings saves no longer get lost.** Every save used the same temp file
  (`settings.json.tmp`), so concurrent saves raced, one failed silently, and
  that change (a key, a model list) was dropped. Saves now run one at a time,
  each through its own temp file.
- **Sub-agent worktree git calls are bounded.** They use the real git binary
  with a 120 s timeout, so a `git worktree add` on a huge repo can no longer
  freeze Omni indefinitely.
- **One process-tree killer.** The five slightly different copies (hooks,
  shell tool, MCP servers, sub-agents) are now `core/kill-tree.mjs`.
- Tests: `tests/checkpoints.test.mjs` (29). Process-tree kill on timeout with
  a launcher child, the event loop keeps running during git, cancel leaves no
  store, excludes and the per-file limit, restore never overwrites a file
  without a backup, the folder size and file-count limits persist across
  sessions, `/rewind on` overrides them, refused folders, Omni's data folder
  is never snapshotted into itself, store lock and stale-lock takeover,
  retention frees pruned commits, pre-3.6.60 store migration, sweep of debris,
  stale stores and the total cap, the temp-file sweep, and
  `/rewind off|on|status|clear`. `tests/settings-save.test.mjs`: 25
  concurrent saves all land (fails on the old code).

## 3.6.59 — 2026-12-07

- **Shipped:** #122 · 2e33d33 · TattooAI/slash-multi-autocompact · f4595ef6-d73d-4308-9f11-d1a0f6903b26
- **`Enter` on the `/` menu chooses the `/command` or `/skill` instead of sending the prompt.**
  While the live `/` menu is open (from `/`, arrow navigation, or prefix filtering
  like `/co`), pressing `Enter` or `Tab` inserts the highlighted name plus a
  trailing space and closes the menu without submitting, so you can keep typing
  arguments or chain more `/` commands in the same prompt. Pressing `Enter`
  with the menu closed submits the prompt.
- **Multiple `/commands` and `/skills` anywhere in the same prompt.** The `/`
  menu now offers built-in `/commands` as well as `/skills` on later `/` tokens
  (including after a `/skill` or after prompt text). `parseSlashLine` runs
  commands and loads skills in any order without 0-arg or 1-arg commands eating
  the user's trailing prompt text, `recognizedSlashRanges` highlights each
  recognised command and skill in blue, and prompts with multiple `/commands`
  plus text (and no `/skill`) now run an agent turn on the remaining text
  instead of dropping it.
- **Re-added `/auto-compact (<80>%)` (alias `/autocompact`).** Pass a plain
  percentage number with no `%` required (e.g. `/auto-compact 60` or
  `/auto-compact 80`) to set when auto-compaction runs as a percentage of the
  active model's context window (`settings.compaction.autoCompactPercent`,
  saved to `settings.json`); `/auto-compact off` disables auto-compaction,
  `/auto-compact reset` restores the default threshold, and a bare
  `/auto-compact` prints the current setting. Also runs mid-turn.
- Tests: `tests/slash-anywhere.test.mjs` and `tests/slash-menu.test.mjs` pin
  `Enter`/`Tab` menu selection without submitting, `/commands` offered after
  skills and text, mixed multi-command + skill + prompt parsing in any order,
  blue highlighting, and `/auto-compact` (`60`, `80`, `off`, `reset`) threshold
  calculation and persistence.

## 3.6.58 — 2026-12-01

- **Shipped:** [#121](https://github.com/tattooinmtl/omni/pull/121) · a2aadae · TattooAI/slash-commands-agent-blocking-1bd8d6 · faed9b8b-f91c-4646-8009-9a2a6e867ebb
- **/commands and /skills no longer wait for Omi to finish.** Typed while a
  turn runs, `/yolo`, `/mode`, a bare `/plan` and the read-only commands
  (`/status`, `/cost`, `/help`…) run right away, and `/python fix the parser`
  goes into the running turn, which loads the skill at its next step (3.6.17
  only did this for ↑ + Enter on a queued prompt). `/yolo /python go` runs
  `/yolo`, then sends the skill. Commands that change the conversation
  (`/model`, `/clear`, `/plan <prompt>`…) are queued and now say so.
- **A /command typed at a permission question isn't the answer any more.**
  `/yolo` at `allow run_shell? [y/N/a]` used to be read as "no"; now it runs
  (or is queued) and the question comes back, and when it turned auto mode on
  an ordinary question is answered yes. A delete is asked again.
- **New `/yolo` command.** `/yolo` toggles auto mode (`/yolo on`, `/yolo
  off`), without the y/N that `/mode auto` asks. Auto mode now asks only
  before deleting or removing something: `rm`/`del`/`Remove-Item` (even one
  file), `rmdir`, `git rm`/`clean`/`reset --hard`/`branch -D`, `reg delete`,
  `find -delete`, package uninstalls, `docker rm`, `DROP TABLE`… Registry
  writes, scheduled tasks, shutdown, writes into Omni's own folder and
  `create_tool` used to ask in auto mode too; they no longer do. Default mode
  is unchanged (a single `rm file` still doesn't ask there).
- **Queued prompts get a green ✓ (send now)** next to ✎ and 🗑. A click is
  the same as ↑ to it and Enter: mid-turn it goes into the running turn, and
  a command that can't run yet moves to the front of the queue.
- Tests: `tests/busy-slash-yolo.test.mjs` pins the mid-turn routing, what
  counts as a /command at a question, `/yolo` on/off, the delete detector,
  auto mode asking only before deletes (and /yolo not approving one), default
  mode unchanged, and the `autoOk` hint. `tests/prompt-queue.test.mjs` pins
  the ✓ column and its click.

## 3.6.57 — 2026-11-30

- **Shipped:** [#120](https://github.com/tattooinmtl/omni/pull/120) · bbdefd9 · TattooAI/omni-feedback-command-43ba07 · 2967d795-df12-48ed-84e3-528ae8d3a7c5
- **New `/feedback` command (alias `/bug`).** `/feedback <what went wrong>`
  files an issue on github.com/tattooinmtl/omni labelled `bug`;
  `/feedback idea <suggestion>` labels it `enhancement`. With `gh` signed in
  the issue is created directly and its link printed (if gh refuses the label,
  as it does for non-maintainers, it retries without one). Without gh, the
  browser opens GitHub's new-issue page already filled in, so the user just
  presses Submit. The body adds the Omni version, OS, Node version and active
  model; no keys, paths or conversation content.
- Tests: `tests/feedback.test.mjs` covers registration, the issue text, the
  gh path, the label retry, the browser fallback and empty input.

## 3.6.56 — 2026-11-30

- **Shipped:** [#119](https://github.com/tattooinmtl/omni/pull/119) · d19efb3 · TattooAI/linux-android-parity · 694020ac-ad92-4422-b43d-3abbe2dc0bd5
- **The runtime pack downloads on Linux and macOS.** ripgrep 15.2.0, fd 10.5.0
  and jq 1.8.2 now have pinned, checksum-verified builds for linux-x64,
  linux-arm64, darwin-x64 and darwin-arm64. The Linux builds are static musl
  binaries, so they run on any distro. `.tar.gz` archives unpack like the zips.
  ffmpeg still comes from the package manager there, because no versioned
  static build exists to pin. Termux keeps `pkg install …`.
- **`/llama update` works on Linux and macOS.** It pins llama.cpp b12125's
  ubuntu-x64/arm64 and macos-x64/arm64 builds, plus CUDA 13.4 on Linux
  (`/llama update cuda`: the llama build and its CUDA runtime, about 610 MB).
  These tarballs wrap their files in a folder, so the unpack step now steps
  through any single wrapping folder before the swap. Off Windows, the server
  is looked for as `llama-server`, not `llama-server.exe`.
- **Local models default to `~/models` off Windows** (it was `C:\models`
  everywhere). A `C:\models` carried over in settings copied from Windows is
  ignored.
- **GPU detection on Linux.** nvidia-smi first, then AMD VRAM from sysfs
  (`mem_info_vram_total`), then `rocm-smi`, with the card named from lspci.
  The bigger card wins. NVIDIA cards on Linux now get the CUDA recommendation,
  since a Linux CUDA build is pinned. Physical cores come from
  `/proc/cpuinfo` instead of the logical count.
- **`install.sh` matches `install.ps1`:** `--with-runtime` (`OMNI_RUNTIME=1`),
  `--llama none|cpu|cuda|auto` (`OMNI_LLAMA`) and `--models-dir DIR`
  (`OMNI_MODELS_DIR`, default `~/models`, `''` skips it). On Termux, `--llama`
  means `pkg install llama-cpp` and the runtime pack is left to pkg. A failed
  optional download warns and never fails the install.
- **`setup --with-router` no longer fails where scikit-learn has no wheel**
  (Termux, some ARM boards). Each requirement installs on its own, and
  scikit-learn is tried as a prebuilt wheel only (no long source build). If it
  can't install, it is skipped with a warning and the router runs on its
  heuristics. A failed jinja2 still fails setup.
- Tests: `tests/linux-parity.test.mjs` (llama pins, wrapping-folder unpack,
  sysfs/rocm-smi GPUs, cpuinfo cores, models folder, router packages),
  `tests/runtime-pack.test.mjs` (per-platform builds, a real `.tar.gz`
  install), and `tests/termux-installer.test.mjs` (`--llama`,
  `--with-runtime`, `--models-dir`).

## 3.6.55 — 2026-11-30

- **Shipped:** [#118](https://github.com/tattooinmtl/omni/pull/118) · 3f2cf65 · TattooAI/termux-installer-support-a16193 · 694020ac-ad92-4422-b43d-3abbe2dc0bd5
- **The Linux installer now works on Termux (Android phones).** `install/install.sh`
  detects Termux (`$TERMUX_VERSION` or a `com.termux` `$PREFIX`; `OMNI_TERMUX=1/0`
  overrides) and then: installs packages with `pkg` and no sudo; installs Node
  with `pkg install nodejs-lts`, because nodejs.org's glibc builds don't run on
  Android; puts temp files in `$PREFIX/tmp`, because Android has no writable
  `/tmp` and TMPDIR can be unset; writes the `omni` launcher to `$PREFIX/bin`
  (already on PATH) with `#!$PREFIX/bin/sh` (there is no `/bin/sh`).
- On every system, the installer now always gives `mktemp` an explicit folder,
  and falls back to `~/.cache/omni/tmp` when neither TMPDIR nor `/tmp` is writable.
- A Node left in `~/.local/share/omni/node` that can't run (a glibc build on
  Termux or musl) is skipped with a warning. It used to be put first on PATH,
  hiding the working Node and breaking the install.
- **Omni sees the tools Termux installed.** Finding a program on PATH used to
  spawn `which`, which Termux doesn't ship, so ffmpeg/rg/fd/jq/git/python all
  showed as "not installed" in `omni runtime`, the hardware profile, the
  dev-env report and the omni-brains lookup. A pure-JS PATH scan
  (`src/local/find-on-path.mjs`) replaces it (Windows keeps where.exe).
- The hardware profile no longer reports 0 CPU cores on Android: when
  `os.cpus()` is empty it uses `os.availableParallelism()`, then
  `/proc/cpuinfo`, and reads the CPU name from `/proc/cpuinfo` ("Hardware"
  on ARM). llama.cpp's default thread count has the same fallback.
- Runtime-pack hints: Android gets `pkg install …`. The Linux fd hint no longer
  needs sudo or `/usr/local/bin`: it links `fdfind` into `~/.local/bin`.
- `--help` prints the whole header, however long it gets.
- Tests: `tests/termux-installer.test.mjs` (temp folder, unrunnable Node,
  pkg without sudo, launcher location and `#!`) and
  `tests/find-on-path.test.mjs` (PATH scan, Android CPU count and name).

## 3.6.54 — 2026-11-30

- **Shipped:** — · — · TattooAI/tool-calls-minimax-blocking-3be2ba · —
- **MiniMax gets 200 tool calls per prompt, sub-agents included.** Sub-agents
  had a flat 40-step limit on every provider (and the 3.6.53 pause skips
  sub-agents), so a MiniMax sub-agent stopped at 40 calls. A sub-agent now
  gets its own model's provider cap (MiniMax 200, nvidia 40, agnes/openrouter/
  groq 30, at most 200); `subagents.maxSteps` still sets a fixed number.
- The MiniMax per-prompt cap is back to 200 (was 500). A saved 500 on the
  minimax.io provider or its models is moved to 200 on load; any other number
  you set stays. Reaching 200 pauses 60s and resumes (3.6.53).
- Tests: `tests/max-tool-iterations.test.mjs` updated for 200 and the 500 → 200
  migration.

## 3.6.53 — 2026-11-29

- **Shipped:** [#115](https://github.com/tattooinmtl/omni/pull/115) · 036b401 · TattooAI/tool-limit-retry-logic-200deb · session 1427668b-da57-4c64-b06e-9ac8ac20c31c
- **Hitting the tool limit no longer ends the turn.** On providers with a
  tight per-turn cap (30 on agnes, reflection, openrouter and groq; 40 on
  nvidia, vs 500 on minimax.io), reaching it used to stop with "Stopped after
  30 tool iterations." Now Omni waits 60 seconds, gives the model a fresh
  budget and tells it to carry on from where it stopped, retrying its last
  action if it didn't complete. If the provider still refuses after the wait
  (a 429), the failover chain moves the request to the next account, then the
  next provider, with the whole history.
- Set with `settings.toolLimitPause`: `waitMs` (default 60000), `maxPauses`
  (default 10 per turn, a runaway guard; after that the turn stops as before)
  and `enabled: false` for the old stop. The "3 tool iterations remain"
  wrap-up note is held back until the last budget.
- Applies to top-level turns (REPL, headless, ACP, RPC, serve). Sub-agents and
  a hard `--max-turns` limit never pause.
- Tests: `tests/tool-limit-pause.test.mjs` covers the wait and resume, the
  resume note reaching the model with the last tool results, the held-back
  nudge, `maxPauses`, opting out, and a 429 after the wait failing over to a
  second provider.

## 3.6.52 — 2026-11-29

- **Shipped:** [#114](https://github.com/tattooinmtl/omni/pull/114) · 6b4a24e · TattooAI/amd-provider · session 16c53917-f45f-4383-b390-0c6afca4bd00
- **AMD Radeon developer API, both of its APIs.** `amd` is the OpenAI chat
  endpoint (`https://developer.amd.com.cn/radeon/api/v1/chat/completions`,
  Bearer key). `amd-anthropic` is the same host's Anthropic Messages endpoint
  (`/messages`, `x-api-key` + `anthropic-version: 2023-06-01`), spoken
  natively. Both ship `Hy4-flash` (`/model amd/hy4-flash` or
  `amd-anthropic/hy4-flash`). AMD's `/models` needs a key, so the limits come
  from OpenCode Zen's listing of the same model: 1M context, output capped at 32k.
- **One key for both.** Set it once with `/apikey amd <key>` or `OMNI_AMD_KEY`.
  `amd-anthropic` borrows it (new `keyFrom` provider field) unless it has a
  key of its own. The borrowed copy is runtime-only: saveSettings puts the
  empty slot back, so the key is stored once, and an env key is stored nowhere.
- Tests: `tests/amd-provider.test.mjs` covers both endpoints' auth headers,
  the model ids, borrowing, the borrowed key not being saved, its own key
  winning, and an env key not being written.

## 3.6.51 — 2026-11-29

- **Shipped:** [#113](https://github.com/tattooinmtl/omni/pull/113) · 9c8efc4 · TattooAI/opencode-auth-omni-915709 · session 16c53917-f45f-4383-b390-0c6afca4bd00
- **Omni uses the keys saved by `opencode auth login`.** It reads OpenCode's
  `auth.json` (`$XDG_DATA_HOME/opencode/`, default
  `~/.local/share/opencode/`, on Windows too) and fills every provider that
  has no key of its own. OpenCode ids map onto Omni names (`minimax` →
  `minimax.io`, `anthropic` → `claude`, `moonshotai` → `kimi`, …). A key in
  settings.json or the environment wins, and like env keys these are stripped
  out again on save, so they never land in settings.json, even after
  `/opencode auth off` mid-session. OAuth logins are skipped (they need
  OpenCode's own client). Off: `/opencode auth off` or `OMNI_OPENCODE_AUTH=off`.
- **OpenCode Zen's free models, through OpenCode.** Zen's free models refuse
  any client but OpenCode ("Free models work in OpenCode"), so the new
  `opencode` tool and `/opencode <task>` run the installed OpenCode
  (`opencode run --format json -m opencode/<model> --dir <cwd> -- <task>`,
  default `opencode/big-pickle`) and report its reply, the tools it used,
  the files it changed and a session id to continue. The binary starts with
  no shell (on Windows, the `.exe` behind the npm `.cmd` shim). The task
  goes after `--`. The tool follows `run_shell`'s permission, and plan
  mode refuses it. `/opencode models` lists Zen's free models from its
  public price list. `/opencode model <id>` sets the default.
- **`opencode` provider for Zen's paid models** (`https://opencode.ai/zen/v1`),
  plus `opencode/kimi-k3`, `glm-5.3`, `deepseek-v4.1-flash` and `minimax-m3`.
  Key from `opencode auth login`, `/apikey opencode`, `OMNI_OPENCODE_KEY` or
  `OPENCODE_API_KEY`.
- Tests: `tests/opencode.test.mjs` covers key import and id mapping, the
  never-saved guarantee (also after switching off), precedence, the shim
  lookup, the `--` separator, event parsing, the free-limit message and the
  tool's permission. `tests/run-all.mjs` sets `OMNI_OPENCODE_AUTH=off` for
  every suite, so this machine's OpenCode logins can't leak into tests.

## 3.6.50 — 2026-11-29

- **Shipped:** [#112](https://github.com/tattooinmtl/omni/pull/112) · ed144ea · TattooAI/linux-installer-auto-deps-0e5fcc · session caeea428-2943-49ff-a8c4-48bd33826cb6
- **The Linux and macOS installer installs its own dependencies.** Before
  it does anything else, `install/install.sh` installs what is missing:
  - **git, curl and tar, then ripgrep, fd, jq and ffmpeg**, from the system
    package manager. It finds apt, dnf, yum, pacman, zypper, apk or
    Homebrew, or you can pick one with `OMNI_PKG_MANAGER`. It asks `sudo`
    (or doas) only for what is missing. On Debian and Ubuntu, fd's binary is
    `fdfind`, so the installer links `~/.local/bin/fd` to it.
  - **Node.js**, when it is missing or older than 20. Node 24 LTS comes from
    nodejs.org into `~/.local/share/omni/node`, checked against the
    release's SHASUMS256.txt and installed without `sudo`. A download that
    doesn't match is refused. The system Node is left alone, and the `omni`
    launcher runs this Node (first on its PATH). Homebrew and Alpine install
    their own current `node` instead.
  - `--no-tools` skips the four optional tools, `--no-deps` (or
    `OMNI_NO_DEPS=1`) skips the whole step, and `--deps-only` installs the
    dependencies and stops. `OMNI_NODE_DIR`, `OMNI_NODE_MAJOR` and
    `OMNI_NODE_DIST_URL` choose the folder, the Node line and a mirror.
  - Package-manager commands read from `/dev/null`, so under
    `curl … | bash` none of them can swallow the rest of the script.
  - The closing note names only the optional tools that are still missing.
- **Tests:** `tests/unix-installer-deps.test.mjs` runs the real script
  against stand-ins: a fake `uname` that says Linux, a fake `sudo` and
  `apt-get` that only log what they're asked, an old `node` that says v18,
  and a local nodejs.org mirror. It checks that missing tools go to apt
  through sudo, with one `apt-get update`, and that an old Node is replaced
  by a checksum-checked private one. A second run installs nothing. A bad
  checksum is refused. `--no-deps` touches nothing. A full install writes a
  launcher that runs Omni on the private Node.
  `tests/unix-installer.test.mjs` now sets `OMNI_NO_DEPS=1`, so a Linux run
  never calls the real sudo.

## 3.6.49 — 2026-11-29

- **Shipped:** [#111](https://github.com/tattooinmtl/omni/pull/111) · abafd4f · TattooAI/sleepy-nobel-d5959c · session 41d38f25-2d49-4c48-9ab1-48432ecf6f30
- **Change the brain an app uses, from `/dashboard`.** The Brains table
  has a **Uses** picker for each app: omni.brains, the Global Brain, the
  Obsidian vault, or no brain. **Switch** links the new brain first, then
  removes the app's other brain entries, including an old stdio
  `omnibrains.json`. If the new link fails (say, the omni.brains sign-in
  is cancelled), the app keeps the brain it had. OmniOne's other MCP
  servers are left alone. From the prompt:
  `/dashboard use <app> <omnibrains|globalbrain|obsidian|none>`.
  `/dashboard status` now starts with which brain each app uses.
- **A third brain: an Obsidian vault.** It is any folder of Markdown
  notes, served by a small MCP server that ships with Omi
  (src/integrations/vault-mcp.mjs). It needs no Obsidian app, plugin or
  download.
  - **Tools:** `vault_search`, `vault_read`, `vault_list`,
    `vault_recent`, `vault_write`.
  - **Writes** are Markdown only and never delete. Every path has to stay
    inside the vault, and hidden folders such as `.obsidian` are skipped.
  - **Folder:** the one you pick on its dashboard card (or
    `/dashboard vault <folder>`), else OBSIDIAN_VAULT_PATH, the vault
    Obsidian has open, `~/Documents/Obsidian Vault`, or the Global Brain's
    own memory vault. Picking another folder re-links every app that uses
    it.
  - **Linking it** writes Omi's `mcp/obsidian-vault.json`, or an
    `obsidian-vault` entry in OmniOne's `.gwn-mcp.json`.
- The page keeps what you picked or typed while it refreshes, and doesn't
  redraw under a picker or text field you're using.
- Tests: tests/products.test.mjs (6 new checks, 24 in all): where the
  vault folder comes from, switching Omi's brain (the old stdio entry
  removed, the vault re-linked when it moves), a failed omni.brains
  sign-in leaving the old brain linked, switching OmniOne's brain without
  touching its other servers, the vault server's tools and path guards,
  and the vault server over stdio. The server test also covers a "use"
  job.

## 3.6.48 — 2026-11-29

- **Shipped:** [#110](https://github.com/tattooinmtl/omni/pull/110) · 7439f9a · TattooAI/sleepy-nobel-d5959c · session 41d38f25-2d49-4c48-9ab1-48432ecf6f30
- **`/dashboard`: one page for every Omni product.** `/dashboard` (alias
  `/products`) opens a page in your browser that Omi serves on
  127.0.0.1, port 3140 or a free one. It also runs on its own with `omni
  dashboard`, and `omni dashboard status` prints the same picture as
  text. For Omi, omni.brains, the Global Brain, OmniOne, OmniBots,
  Omniverse and OmniCode it shows whether each one is installed (with its
  version) and whether it is running. Each card has buttons to install,
  start, open or update the product:
  - **Install** opens the product's own installer in a PowerShell
    window you can watch. omni.brains has no release download, so it is
    built from its source with Bun into `~/.omni.brains-bin`.
  - **Start** starts the product. For omni.brains it starts the shared
    server on localhost:3131 (only if it isn't already running).
- **Links to the brains.** A table shows which apps use omni.brains and
  the Global Brain, with Link and Unlink buttons:
  - **Omi → omni.brains** runs the `/brain connect` flow. An old stdio
    `omnibrains.json`, which locks the shared server out, is flagged
    "needs fixing".
  - **Omi → Global Brain** writes `mcp/global-brain.json`, which runs
    `brain-system.exe --mcp`. Any service that runs that command counts
    as linked, whatever its name.
  - **OmniOne → Global Brain** adds an entry to OmniOne's
    `.gwn-mcp.json` and leaves your other servers in it alone.
  - Pairs that can't be linked yet say why instead of writing an entry
    that wouldn't work. OmniOne's MCP client has no OAuth, so it can't
    sign in to omni.brains. OmniBots takes its servers from Omni's
    omni.config.json.
- **The omni.brains card says why the brain isn't serving:** it shows
  the brain's own reason, and names any private stdio brain (by pid) that
  holds its database.
- **Safety:**
  - The page loads nothing from outside: its style and script are inline
    and its Content-Security-Policy forbids everything else.
  - Every path needs a token made when the dashboard starts.
  - A request with another Host header (DNS rebinding) is refused, and so
    is a POST from another origin or one that isn't JSON.
- Tests: tests/products.test.mjs (18 checks): detection on an empty and a
  full scratch PC, the stdio-brain diagnosis, each link and unlink, the
  installer each product opens (including the omni.brains build steps),
  start, the self-contained page, the command alias, and the server's
  token, host, origin and job handling.

## 3.6.47 — 2026-11-29

- **Shipped:** [#109](https://github.com/tattooinmtl/omni/pull/109) · 54ad681 · TattooAI/installer-handoff-clixml · session 75006066-b573-405f-b3ea-768ad0375627
- **An update that changes the installer no longer prints raw XML.** When
  an update brings a new install/install.ps1, the running installer hands
  the rest of the job to the new one in a child PowerShell. It started
  that child with `-EncodedCommand`. With the output redirected, as
  `/update-omni` runs it, that makes PowerShell write its messages,
  warnings and progress to stderr as CLIXML. The update to 3.6.46 printed
  a screenful of `#< CLIXML <Objs ...>` between its normal lines.
  Invoke-NewInstaller now passes the same base64 text to a plain
  `-Command` that decodes it, so quoting is just as safe, the exit code
  still comes back, and the output is plain text.
- Tests: tests/installer-powershells.test.mjs (1 new check per
  PowerShell found, 5.1 and 7: the handoff's host, information and
  warning lines arrive as text with no CLIXML, and its exit code comes
  back).

## 3.6.46 — 2026-11-28

- **Shipped:** [#108](https://github.com/tattooinmtl/omni/pull/108) · 3180194 · TattooAI/omni-update-uncommitted-changes-98a7ea · session 75006066-b573-405f-b3ea-768ad0375627
- **An update no longer stops just because you and it edited the same
  file.** An `appinventor` MCP server added at the bottom of
  omni.config.json blocked the update to 3.6.45, which only added
  extensions at the top. The installer (Update-FromGit in
  install/install.ps1) now test-merges your edit with the update first,
  using `git stash create` and `git merge-tree`, which touch neither your
  files nor your stash list. If the merge is clean, it updates and puts
  the merged file back as an uncommitted edit. It still stops, naming only
  the files that really conflict, when both sides changed the same lines,
  or when git is older than 2.40. If the update fails half way, your edits
  are put back as they were, and the commit that saved them is named.
- Tests: tests/installer-local-edits.test.mjs (3 new checks: a clean
  merge, a real conflict that leaves the tree alone, a clean merge
  alongside a file deleted on both sides).

## 3.6.45 — 2026-11-28

- **Shipped:** [#107](https://github.com/tattooinmtl/omni/pull/107) · 44ae9cf · TattooAI/oneshot-approval · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **A one-shot run in a terminal asks for your OK there.** `omni "do this"`
  had no one to ask even with you at the terminal, so a paid image, a
  GitHub change, an `ask` tool or a high-risk command was always refused.
  When stdin and stdout are both a terminal it now asks in place, the same
  y/N/a question as the REPL, and ask_user works too (src/cli/oneshot-ask.mjs).
  Runs for scripts (`-p`, `--output json`/`stream-json`, a piped prompt)
  still never ask.
- **A refusal for want of anyone to ask now says stop.** After its paid
  image was refused, the agent searched Omni's settings and source for the
  check. Every such result, whether from a permission gate or a tool's own
  check, now ends with a note (withNoWorkaround in src/core/agent.mjs): don't look
  for a way around it or retry, finish what can be done, and tell the
  user what is left to approve. ask_user's no-one-there answer no longer
  lets an assumption stand in for the user's OK.
- Tests: tests/oneshot-approval.test.mjs (8 checks).

## 3.6.44 — 2026-11-28

- **Shipped:** [#106](https://github.com/tattooinmtl/omni/pull/106) · 4e2a58a · TattooAI/subagent-pick-fixes · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Fixes from a full end-to-end build run** (a one-page site with copy and
  review sub-agents, a commit, and a GitHub repo step, driven headless on
  minimax.io/m3.1-flash).
- **The shell can no longer write into Omni's own install or home** from
  another folder. In a 3.6.19 run, create_tool (no one to confirm) and
  write_file (outside the workspace) both refused, and the agent then
  copied its own extension into the install and registered it in
  omni.config.json with run_shell. Such a command is now high risk
  (touchesOmniInstall in src/tools/index.mjs): it asks, and a run with no
  one to ask refuses it. Reading the install, stream redirects, and working
  on Omni itself (the workspace inside the install) are unaffected.
- **Automatic model choice:**
  - A model the provider says is gone (410, end of life, no such model) is
    kept in subagent-models.json as gone and left out of every pick, not
    just for six hours. The run's first pick, nvidia/qwen3.5-397b, had
    reached end of life; the rerun on the session's model saved the task.
  - Models on a local server are picked only when they are the session's,
    or with subagents.allowLocal. A key on the provider no longer makes a
    local llama.cpp or Ollama server count as running.
- **Sub-agents get 40 steps instead of 20** (subagents.maxSteps changes it),
  and one that runs out says so at the top of its result: in the run, a
  reviewer stopped at 20 and its last progress line read like its answer.
- tests/model-choice.test.mjs covers the gone and local rules and the
  install guard.

## 3.6.43 — 2026-11-28

- **Shipped:** [#105](https://github.com/tattooinmtl/omni/pull/105) · bc2f9ec · TattooAI/subagent-model-choice · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Sub-agents get a model picked for the task** (new
  `src/core/model-choice.mjs`). `spawn_agent` with no `model` (or
  `model: "auto"`), and board cards run without one, no longer just reuse the
  session's model.
  - **Reading the task:** code, vision (screenshots, image files, looking at
    pictures), reasoning, research, writing, quick chores, or general, plus
    whether it is a big read. `task_kind` lets the agent say so when the
    prompt doesn't.
  - **Only models that can run now:** configured, with a key (a keyless local
    server counts only when it is the session's), a context window of at
    least 32k, not cooling down after a rate limit, no failed health check,
    and no failed sub-agent in the last six hours.
  - **Scoring:** a strong coder for code, a strong model for reasoning, a
    fast free one for chores, only image-capable models for vision, big
    context windows for big reads. Another provider than the session's
    scores higher, so the sub-agent runs on a separate rate limit. Tiers and
    coder strength come from the model's name (tokenized, so MiniMax isn't
    "mini"), or from `tier` and `strengths` on the model entry.
  - **When the pick fails:** the task reruns from the start on the session's
    model, and the failure is kept in `<HOME>/subagent-models.json` so that
    model sits out the next picks. Successes give a model a small edge.
  - **Settings:** `subagents.models` pins a model per kind,
    `subagents.avoid` keeps models out, `subagents.auto: false` restores
    the old behaviour. `model: "session"` keeps one sub-agent on the
    session's model; a named model, or an agent definition's model, is used
    as given.
  - `spawn_agent`'s reply and `agent_status` say which model ran and why, and
    when a task was rerun.
- **A sub-agent whose provider fails now ends as `error`** with the
  provider's message, instead of `done` with no text.
- New `tests/model-choice.test.mjs`.

## 3.6.42 — 2026-11-28

- **Shipped:** [#104](https://github.com/tattooinmtl/omni/pull/104) · a3edc63 · TattooAI/github-connection · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **A GitHub connection: the `github` tool** (new `extensions/github.js`, on
  by default), through the GitHub CLI as the account it is logged in with.
  - **No token in Omni:** `gh` keeps it. Every call is `gh` with an argument
    list (no shell), `GH_PROMPT_DISABLED`, and PR, issue and comment bodies
    passed on stdin (`--body-file -`).
  - **Reading** (allowed in plan mode): `status`, which never shows the
    token, plus `repo_view`, `repo_list`, `pr_list`, `pr_view` (with
    mergeability, review and checks), `issue_list`, `issue_view` and
    `run_list`.
  - **Changing** asks the user every time with a plain summary:
    - `repo_create` makes a private repository unless `public`, pushing this
      folder as `origin`; it refuses a folder that already has a GitHub
      remote;
    - `pr_create`, `pr_comment`, `pr_merge` (merge, squash or rebase,
      optionally deleting the branch), `issue_create`, `issue_comment`.
  - Only the main conversation can change GitHub. Repository and branch
    names are checked before `gh` runs. A missing or logged-out `gh` says
    how to fix it.
- **`/github`** (alias `/gh`) shows the login and this folder's repository;
  `/github prs|issues|runs|repos` lists the rest.
- **CI was red since 3.6.14 for one test, now fixed.** `search-pc` decided
  whether its temp folder was outside the workspace with
  `path.relative(...).startsWith("..")`. On GitHub's Windows runners the
  checkout is on D: and the temp folder on C:, where `path.relative` returns
  an absolute path, so the check failed there and nowhere else. It now
  counts an absolute result as outside too.
- New `tests/github.test.mjs` (6 checks with a stand-in `gh`). Checked live
  and read-only with the user's `gh` login: status, this repository, merged
  PRs, Actions runs. That check is how the red CI was noticed.

## 3.6.41 — 2026-11-28

- **Shipped:** [#103](https://github.com/tattooinmtl/omni/pull/103) · f162fd1 · TattooAI/media-generation · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Image and video generation on cloud providers** (new
  `src/integrations/media-providers.mjs` and `extensions/media-generate.js`,
  on by default).
  - **Catalog:** models with their listed prices and scores for quality,
    speed, price and lettering. MiniMax: `MiniMax-H3-Image`,
    `MiniMax-H3-Image-Highspeed`, `image-01`, and the videos `MiniMax-H3`,
    `MiniMax-H3-Max`, `MiniMax-Hailuo-2.3`. OpenAI `gpt-image-1`; xAI
    `grok-2-image`.
  - **Which models can be used:** those of the user's providers whose URL is
    the vendor's and that have a key. `"media": "minimax"` names the family
    for a proxy.
  - **Picking:** `chooseModel` picks the best for the job unless the agent
    names one. A job with reference images skips models that can't take
    them.
- **Tools:**
  - **`media_models`** lists what the keys can make, its prices, and the
    best pick per preference. It is read-only, so allowed in plan mode.
  - **`image_generate`** uses MiniMax `/v1/images/generations`, or
    `/v1/images/edits` with references sent as data URIs, and the legacy
    `/v1/image_generation` for `image-01`. OpenAI and xAI use
    `/v1/images/generations`. Results are downloaded to `~/.omni/media/`
    or a workspace path.
  - **`video_generate`** uses MiniMax v2 (`/v2/video_generation` with a
    `content` array, and `/v2/query/video_generation/{id}`) for H3 and H3
    Max. Hailuo 2.3 uses the v1 task, query and `files/retrieve` flow.
    Duration and resolution are checked against the model.
    - The task is recorded in `~/.omni/media/tasks.json` as soon as it is
      accepted, then polled every 10 s up to `wait_minutes` (default 10).
      The MP4 is written beside the target and renamed into place.
  - **`video_status`** checks or finishes a recorded task by id, or lists
    recent ones. It never submits.
- **Asking first:** images are confirmed once per session (`a` covers the
  rest), every video every time with its estimated cost. With no one to ask,
  generation is refused. A 402 or low-balance answer, and a key the provider
  won't accept for media, are explained in plain words.
- **`/media`** lists the models, prices and picks; `/media tasks` and
  `/media check <task>` show and finish video tasks.
- New `tests/media-generate.test.mjs` (10 checks against a mock that speaks
  MiniMax's API). Checked live with the user's own minimax.io key:
  - one `image-01` image and one `MiniMax-H3-Image` image (picked
    automatically for a logo), the latter in 9 s;
  - `/media` reading the real settings.

## 3.6.40 — 2026-11-28

- **Shipped:** [#102](https://github.com/tattooinmtl/omni/pull/102) · d51ecf6 · TattooAI/unix-installer · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **A Linux and macOS installer** (new `install/install.sh`, bash 3.2+),
  the counterpart of `install/install.ps1`, with the same rules:
  - **Updating:** clone, or fast-forward only. An uncommitted edit to a file
    the update also changes stops it (edits elsewhere are kept), and so do
    local commits that aren't on the remote. `--no-update` only reports, and
    `--force` overrides.
  - **Without git**, it syncs GitHub's branch archive (or
    `OMNI_ARCHIVE_URL`) and keeps `agent/`, `.env` and `vendor/`.
  - **Setup:** it checks `install/required-files.json`, runs
    `scripts/setup.mjs` (`--with-router` too), and writes an `omni` launcher
    to `~/.local/bin` (`--bin-dir`), with no sudo or `npm link`. A file that
    isn't Omni's launcher is never overwritten, and it prints the line to
    add when the folder isn't on `PATH`.
  - It records `.setup-version`, and says plainly when the installed version
    isn't the branch's.
  - **Settings:** `--dir`/`OMNI_INSTALL_DIR`, `--branch`/`OMNI_BRANCH`,
    `OMNI_REPO_URL` for a mirror. It refuses an existing folder that isn't
    an Omni install.
- `.gitattributes`: `*.sh text eol=lf`, so a Windows checkout can't give the
  script CRLF line endings that break it on Linux and macOS. It is committed
  executable.
- New `tests/unix-installer.test.mjs` (8 checks), run for real with Git's
  bash against a local git repo standing in for GitHub: a fresh install and
  its launcher, nothing to do, `--no-update`, a fast-forward, both refusals,
  an archive refresh that keeps your files, and bad input.

## 3.6.39 — 2026-11-28

- **Shipped:** [#101](https://github.com/tattooinmtl/omni/pull/101) · 3159c8a · TattooAI/kanban · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **A Kanban task board per project** (new `src/core/board.mjs`).
  - Columns: todo, doing, review, done, blocked (with aliases like backlog,
    in progress, finished).
  - The board is stored in `<HOME>/boards/<project>.json`, keyed by the git
    root, not in the repo. Cards have a title, detail and notes; ids look
    like `K3`, and `3` or `#K3` work too.
- **The agent's `board` tool** (new `extensions/board.js`): list (with
  `full`), get, add, move (with a note), note, run, remove, clear (the done
  cards).
  - **`run`** hands a card to a sub-agent through spawn_agent's machinery,
    with an optional named agent, `isolation: worktree` or a model. It is
    exported from `src/tools/index.mjs` as `startSubAgent` and
    `subAgentRecord`.
  - The sub-agent's task is the card, with an instruction to check the work
    and report. The card moves to doing at once.
  - When the sub-agent ends, the next board read moves the card to review
    (with the report, and for a worktree card the `merge_agent` line), or to
    blocked (with the error). A card whose agent ran in an earlier Omni
    session goes to blocked.
  - Up to 4 cards run at once, and only the main conversation can run one.
  - Plan mode allows everything but `run`.
- **`/board`** (alias `/kanban`, new `src/cli/board-cmd.mjs`): show, full,
  show `<id>`, add `<title> [-- detail]`, move, note, run `<id> [agent]
  [--worktree]`, rm, clear. It takes its whole line, so a title can say
  `/api`.
- New `tests/board.test.mjs` (7 checks, including a real in-process
  sub-agent on a mock model moving its card to review). Checked live in the
  REPL.

## 3.6.38 — 2026-11-28

- **Shipped:** [#100](https://github.com/tattooinmtl/omni/pull/100) · f49cb8b · TattooAI/execute-code · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **`execute_code`: programs that call Omni's tools** (new
  `extensions/execute-code.js`, on by default).
  - A JavaScript (Node, ES module) program runs in its own process in the
    workspace, with `omni.call(tool, args)` resolving to the tool's text.
    `omni.tools` lists what it may call. What it prints, or returns, is the
    result, with a count of the calls it made.
  - Limits: 200 calls, a timeout (default 2 min, at most 15), 60k
    characters of output. Esc stops it.
  - **Gates:** every call goes through `gateToolCall`, newly factored out of
    the agent loop in `src/core/agent.mjs`, which now uses it too. That is
    plan mode, permission settings with "ask" prompts, the high-risk command
    gate, the `create_tool` gate and `PreToolUse` hooks. A refused call
    returns the same DENIED text the model would get.
  - It can't call `ask_user`, `spawn_agent` and the agent tools,
    `exit_plan_mode`, `goal_complete`, `create_tool`, the settings tools,
    `self_review`, `schedule`, `computer_*`, or itself.
  - It counts as running code: in `COMMAND_TOOLS`, so it follows
    `run_shell`'s permission unless it has its own. Plan mode refuses it, and
    it refuses to run while `/backend` sends commands to Docker or SSH,
    since the program would run on this PC instead.
- New `tests/execute-code.test.mjs` (9 checks running real programs:
  loops, deny, ask yes/no, plan mode, the risk gate, a hook, refused tools,
  errors, the timeout, the backend). The permission-mode, risk-gate and hook
  tests pass unchanged after the refactor.

## 3.6.37 — 2026-11-28

- **Shipped:** [#99](https://github.com/tattooinmtl/omni/pull/99) · 643de82 · TattooAI/provider-apis · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Anthropic's Messages API, spoken natively** (new
  `src/core/provider-anthropic.mjs`). A provider with `"api": "anthropic"`
  is sent `/v1/messages` with `x-api-key` and `anthropic-version`, so
  `/models` listing, context detection and `/usage` follow along.
  - System messages become the top-level `system`.
  - Tool calls become `tool_use` blocks, and tool results become
    `tool_result` blocks, merged into one user message and marked
    `is_error` for ERROR, DENIED or BLOCKED.
  - Same-role messages merge, so roles alternate. Image parts become base64
    image blocks, and earlier think text isn't sent back.
  - The stream is parsed for text, `tool_use` input in pieces, thinking
    (shown as `<think>`), stop reasons and usage (cache tokens included). An
    error event becomes "Provider 429/529/500 …", so failover classifies it.
  - The `claude` preset uses it, and is no longer "needs proxy". An older
    settings.json's `claude` provider on api.anthropic.com gets the API and
    the new label on load. A provider on api.anthropic.com without `api` is
    treated as Anthropic anyway.
- **OpenAI's Responses API** (new `src/core/provider-responses.mjs`), with
  `"api": "openai-responses"`.
  - System messages become `instructions`. Tool calls and results become
    `function_call` and `function_call_output` items, and images
    `input_image`.
  - `store: false`. Reasoning (`effort`, `summary: auto`) is sent only when
    the provider takes a reasoning parameter.
  - The stream is parsed for text, arguments in pieces, reasoning summaries
    (as `<think>`), completed and incomplete results, and failures.
- `provider.mjs`: `apiKind()` picks the wire, and `chatStream` dispatches
  through the existing timeout, token-cap retry and error path. Text
  tool-calling still flattens messages first. The one-request check
  (`probeModel`) posts the right body to each API.
- New `tests/provider-apis.test.mjs` (9 checks, a mock server for each API
  in its real wire format, with a whole agent turn on each). The fallback,
  provider-key and provider-card tests pass unchanged.

## 3.6.36 — 2026-11-28

- **Shipped:** [#98](https://github.com/tattooinmtl/omni/pull/98) · 704e508 · TattooAI/profiles · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Profiles: separate Omni homes on one PC** (new `src/core/profiles.mjs`).
  Each has its own settings and keys, memory, sessions, schedule and inbox.
  - `omni --profile <name>` (or `--profile=<name>`) runs with the profile in
    `<home>/profiles/<name>`, making it on first use. `bin/omni.mjs` reads
    the flag before any of Omni loads, since every module resolves the home
    at import, and then loads `main` dynamically.
  - Sub-agents, `/bg` and worktree runs inherit the profile.
  - `omni profile list` stars the profile in use. `omni profile create
    <name> [--copy-settings]` and `omni profile delete <name> --yes` (it
    refuses the profile in use, and does nothing without `--yes`).
  - Names are 1 to 32 letters, digits, `-` or `_`; `default` means no
    profile.
  - The REPL says which profile it runs under, and `/profile` lists them.
  - A job scheduled under a profile records it, and its Task Scheduler and
    crontab command carry `--profile`, so it runs in that profile's home.
- `new-tools`'s `process_input` check no longer assumes the process starts
  within 500 ms. After this PC's Windows update, PowerShell plus Node took
  ~1 s, so the echo came after the tool's short wait. The test now reads
  the reply from the process log, for up to 8 s.
- New `tests/profiles.test.mjs` (5 checks, all under a temporary home, with
  real `bin/omni.mjs` runs). Checked live: a REPL started with `--profile`
  says so and reads that profile's settings.

## 3.6.35 — 2026-11-28

- **Shipped:** [#97](https://github.com/tattooinmtl/omni/pull/97) · 0378548 · TattooAI/media-tools · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Local speech tools** (new `extensions/media-tools.js`, on by default in
  `omni.config.json`). Nothing goes to a cloud service.
  - **`text_to_speech`** uses Windows' own speech engine (SAPI). It writes a
    WAV to a workspace path or `~/.omni/media/`, and can play it aloud;
    `list_voices` lists what is installed. The text reaches PowerShell on
    stdin and the voice, rate and path through the environment, so nothing
    the model writes becomes part of a command line.
  - **`speech_to_text`** uses whisper.cpp when installed (`whisper-cli`, or
    `OMNI_WHISPER_BIN` plus `OMNI_WHISPER_MODEL`), otherwise Windows' offline
    dictation. A file that isn't 16-bit PCM WAV is converted with ffmpeg
    first. Paths stay inside the workspace. It counts as read-only in plan
    mode.
- New `tests/media-tools.test.mjs` (5 checks). Zira says a sentence into a
  WAV, Windows transcribes it, and the same again through an MP3 with
  ffmpeg. Dictation is rough ("build a screen" for "build is green"), so the
  test checks the words it reliably catches.

## 3.6.34 — 2026-11-28

- **Shipped:** [#96](https://github.com/tattooinmtl/omni/pull/96) · a9924d0 · TattooAI/acp · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **`omni --acp`: the Agent Client Protocol for editors** (new
  `src/cli/acp.mjs`). It is JSON-RPC on stdio like `--rpc`, sharing its
  stdout capture, with the UI on stderr.
  - **`initialize`:** protocol 1, text and embedded-context prompts, no
    image or audio, no `loadSession`.
  - **`session/new`:** a fresh conversation in the editor's `cwd`. Omni
    changes to that folder and updates the working-directory line of its
    system prompt.
  - **`session/prompt`:** text, `resource` (passed as context) and
    `resource_link` blocks become one user message.
  - **Updates while a turn runs:** `agent_message_chunk` streams the reply
    (think blocks filtered). `tool_call` shows each call with a title, a
    kind (read, edit, delete, move, search, execute, fetch, other) and the
    files it touches. `tool_call_update` reports `completed` or `failed`
    with the result.
  - The turn ends with `end_turn`, `max_turn_requests` or `cancelled`
    (`session/cancel`). An error is shown in the panel.
  - **Permissions:** a tool that needs the user's OK becomes
    `session/request_permission` with allow once / allow always / reject.
    A cancelled dialog is a no.
  - The agent's `ask_user` explains that the panel can't answer. Unknown
    methods get -32601; prompts run one at a time.
- New `tests/acp.test.mjs` (7 checks, the test playing the editor, with a
  mock model). Checked live: the real `--acp` answers `initialize`,
  `session/new` and an unknown method with nothing but JSON-RPC on stdout.

## 3.6.33 — 2026-11-28

- **Shipped:** [#95](https://github.com/tattooinmtl/omni/pull/95) · f04ed5c · TattooAI/api-server · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **`omni --serve`: an OpenAI-compatible API on this PC** (new
  `src/cli/serve.mjs`; `--port`, `--token`).
  - **Endpoints:** `GET /v1/models` (`omni` for the session's model, plus
    every configured key), `POST /v1/chat/completions`, and `GET /health`.
  - **Each completion** is a fresh agent run in the launch folder: Omni's
    system prompt, then the client's messages (its system messages are
    labelled "Instructions from the API client").
  - Runs follow the headless rules: tools set to `ask` are refused, and
    `--mode` applies.
  - **Replies:** the agent's last reply in OpenAI's shape, with usage and an
    `omni` field (stop reason, session file). With `stream: true` the words
    stream as chunks (think blocks filtered, even when split across tokens),
    then the finish, usage and `[DONE]`.
  - **Access:** it binds 127.0.0.1 only and needs a bearer token (`--token`
    of at least 16 characters, `OMNI_SERVE_TOKEN`, or a random one printed
    at start), compared in constant time. A request with an `Origin` header
    (a web page) is refused. Bodies are capped at 5 MB.
  - Requests run one at a time, and a client that disconnects stops its run.
  - Errors use OpenAI's shape: `model_not_found` is a 404, and a bad body or
    no user message is a 400.
- New `tests/api-server.test.mjs` (10 checks over real HTTP, with a mock
  model behind it). Checked live: `/health` answers, `/v1/models` is 401
  without the token and lists the models with it.

## 3.6.32 — 2026-11-28

- **Shipped:** [#94](https://github.com/tattooinmtl/omni/pull/94) · 2f88094 · TattooAI/context-breakdown · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **`/context` shows what fills the window** (new
  `src/core/context-breakdown.mjs`).
  - It splits the conversation by kind, as estimates at ~4 characters a
    token: system prompt, tool definitions on offer this step, skills and
    notes, your messages, the agent's replies, tool calls, tool results.
  - Each kind gets a bar and its share, and the three largest results are
    named by tool. Images are counted apart.
  - The gauge measures against the model's window. It uses the provider's
    count from the last request when there is one, and says when that count
    and the estimate differ widely.
  - Live, a fresh session already spends ~9.6k tokens (~3.5k system prompt,
    ~6k tool definitions).
- **The flaky `computer-act` typing check is fixed.** Setting a text box's
  value through UI Automation focuses the box, so keys typed in another
  window at that moment landed in the test form: it failed twice with
  "nomni was here". Outside the `OMNI_TEST_INPUT` keyboard checks, the test
  form's box now ignores keyboard input.
- New `tests/context-breakdown.test.mjs` (3 checks).

## 3.6.31 — 2026-11-28

- **Shipped:** [#93](https://github.com/tattooinmtl/omni/pull/93) · 381174a · TattooAI/mcp-sse-sampling · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **MCP: the older HTTP+SSE transport** (`src/integrations/mcp.mjs`). It is
  used for a `url` ending in `/sse`, or `"transport": "sse"`.
  - A GET event stream gives the POST endpoint (the `endpoint` event).
    Replies and the server's own requests arrive as `message` events.
  - Notifications and replies go to that endpoint; disconnecting closes the
    stream.
- **MCP: requests from the server** are answered on stdio, streamable HTTP
  and SSE. They used to be ignored.
  - Streamable HTTP replies are now read as they stream (`readSse`), so a
    request in the middle of a reply is answered and the reply still arrives.
  - `ping` and `roots/list` (the working folder) are always answered.
  - `sampling/createMessage` and `elicitation/create` go to handlers a front
    end sets (`setMcpClientHandlers`). `initialize` advertises them only
    then, so headless runs answer them with an error.
- **REPL handlers** (new `src/cli/mcp-client-ui.mjs`):
  - **Sampling** shows what the server asks and waits for the user's OK
    (`a`: that server for the session). It answers on the session's model,
    with no tools and none of the conversation, capped at the model's
    output limit, with think blocks stripped.
  - **Forms** are asked field by field, with enum, boolean, number, integer,
    length and email checks, and can be declined or cancelled.
  - A form asking for a password, PIN, key, token, credential or card number
    is declined without asking anything.
- Removed the old whole-body `parseSse`. Fixed a comment that a 3.6.28 edit
  had pulled away from `askLine` in `repl.mjs`.
- New `tests/mcp-sse-sampling.test.mjs` (9 checks, with local mock servers
  for all three transports). The `mcp-lifecycle`, `mcp-quoting` and
  `mcp-services` tests pass unchanged.

## 3.6.30 — 2026-11-27

- **Shipped:** [#92](https://github.com/tattooinmtl/omni/pull/92) · a6cc610 · TattooAI/extension-hooks · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **In-process extension hooks** (`src/core/hooks.mjs`, wired in
  `src/core/agent.mjs`). Extensions could already hook the seven command-hook
  events; four extension-only events are new. A command hook for them is
  refused (`EXTENSION_ONLY_EVENTS`), since they pass the whole conversation
  or run for every token.
  - `TransformToolResult` (matcher: tool name) returns `{ result }` to
    replace a tool's result for the model and the history. Handlers chain,
    and run before `PostToolUse`, which sees the new text. An image result
    keeps its pixels.
  - `PreModelCall` gets a copy of the step's messages and the tool names. It
    returns `{ messages }` to send others, or `{ additionalContext }` to add
    to the system message for that call. The history is not changed.
  - `PostModelCall` gets the reply's content, tool-call names and usage. It
    returns `{ content }` to change what is kept.
  - `StreamToken` is called for every streamed token without being awaited
    (`emitStreamToken`). A handler that throws ten times in a row is dropped.
- **`SessionEnd`** (command or extension): runs when the REPL exits, before
  teardown, and when a headless run finishes, with its stop reason.
- `docs/EXTENDING.md` documents the events and has an example extension
  that redacts keys from tool results. The README's hook paragraph lists them.
- New `tests/extension-hooks.test.mjs` (8 checks against a mock model). The
  `hooks` test passes unchanged.

## 3.6.29 — 2026-11-27

- **Shipped:** [#91](https://github.com/tattooinmtl/omni/pull/91) · f877e57 · TattooAI/shell-backends · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Docker and SSH backends for the agent's commands.** New
  `src/core/shell-backend.mjs`: `settings.shell.backend` is `local` (the
  default, unchanged), `docker` or `ssh`. `run_shell`, `run_test`,
  `start_process`, and every tool built on `runShellCommand`
  (`src/tools/index.mjs`), run there.
  - **Docker:** one long-lived container per project folder
    (`omni-<folder>-<hash>`, labelled `omni=1`), made on first use with the
    folder mounted at `/workspace`, so file tools and commands share files.
    It is started again when stopped. Commands run as `docker exec … sh -lc
    <command>` in the matching `/workspace/…` folder; a folder outside the
    mount is refused. A container on a different image is reported, not
    used. Ports and `--network none` are optional. `start_process` uses
    `exec -i`, so `process_input` still works.
  - **SSH:** the system `ssh` with `BatchMode=yes` (key login only, never a
    password prompt), `ConnectTimeout` and `ServerAliveInterval`, in the
    configured folder (POSIX-quoted, `~/` kept).
  - **Stopping:** a run stopped by its timeout, Esc or `stop_process` is also
    killed on the far side. Each run carries `OMNI_RUN=<id>`, and a kill
    script finds the processes with it through `/proc`, so it doesn't need
    `pkill` in the image.
  - Results start with `[ran in …]`, and a dry run says where it would run.
    The risk gate is unchanged: the same command text is checked.
  - **What the model is told:** each turn, a note in the system message
    (`syncBackendGuidance`, next to the permission-mode note) says commands
    run in sh, not PowerShell. For Docker it names the mount, network and
    ports, and says a dev server must listen on `0.0.0.0`. For SSH it says
    the file tools still work on this PC's folder.
  - A worktree agent removes the container it made when it exits; a `/bg`
    or scheduled run shares the user's.
- **`/backend`** (alias `/sandbox`): status (Docker version and container
  state), `local`, `docker [image]`, `docker ports <list>`, `docker network
  none|bridge` (both make the container again), `docker stop`, `ssh <host>
  [dir]` (switches only after a key login answers), and `test`. Only the
  user can switch the backend: there is no tool for it.
- New `tests/shell-backends.test.mjs` (10 checks) uses stand-in `docker` and
  `ssh` programs (no Docker on this PC, and no real host contacted).
  `shell-exec` and `agent-risk-gate` pass unchanged.

## 3.6.28 — 2026-11-27

- **Shipped:** [#90](https://github.com/tattooinmtl/omni/pull/90) · 4914d86 · TattooAI/agent-scheduling · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **The agent can schedule (`schedule` tool, new `extensions/scheduling.js`).**
  Before, it could only tell the user to type `/schedule`.
  - `list` shows the jobs; `inbox` shows the latest finished runs, inside
    an untrusted-content fence.
  - `add` and `remove` ask the user every time. `add` shows the timetable,
    the folder and the exact prompt.
  - Only the main conversation can add or remove; a sub-agent or a
    headless/scheduled run can't.
  - A job the agent adds runs in default or plan mode only.
  - In plan mode, `list` and `inbox` are allowed.
  - New `addJobFrom` in `src/core/scheduler.mjs` takes the job's parts, so
    `--mode` written inside a prompt is kept as text and never read as an
    option. Jobs record `createdBy`. `/schedule add` still reads its flags.
- **`/loop <interval> [--times N] <prompt>`** (new `src/cli/loop-cmd.mjs`)
  sends a prompt or slash command now, then every 1 min to 24 h while the
  session is open.
  - It goes through the REPL's prompt queue like typed input. Queue items
    now carry a tag, and `ctx.enqueuePrompt` / `ctx.isQueuedOrRunning` are
    new, so a tick whose last run is still queued or running is skipped
    instead of piling up.
  - `/loop` lists the loops, with runs, skips and the next run. `/loop stop
    <id>|all` ends them. At most 5 at once.
- **`/bg <prompt>`** (alias `/background`, new `src/cli/bg-cmd.mjs`) runs the
  prompt in a headless Omni in this folder, on the session's model.
  - `--mode default|plan|accept-edits`, `--agent` and `--model` are allowed.
  - When it ends, a line says so, the result goes to `/inbox`, and Windows
    shows a notification.
  - `/bg` lists runs; `/bg stop <id>|all` stops them. At most 3 at once.
    Leaving Omni stops the ones still running.
  - Scheduled jobs and `/bg` share the new `runAndRecord` (inbox entries
    have a `kind` and record a stopped run).
- `/loop` and `/bg` also work while a turn is running.
- A line that starts with `/loop`, `/bg` or `/schedule` is no longer split
  into several commands (`REST_OF_LINE_COMMANDS` in `parseSlashLine`), so
  `/loop 5m /inbox` loops `/inbox`.
- New `tests/agent-scheduling.test.mjs` (16 checks). `scheduler.test` passes
  unchanged. Checked live in the REPL: `/loop 1m /version` runs `/version`
  at once and again a minute later.

## 3.6.27 — 2026-11-27

- **Shipped:** [#89](https://github.com/tattooinmtl/omni/pull/89) · 9025a42 · TattooAI/provider-fallback · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Provider fallback builds on the 429 chain.** Before, it only moved on
  after a 429, only when the session was already on a model in the
  hardcoded nvidia → agnes → openrouter chain, and it never returned. New
  `src/core/failover.mjs` handles failure kinds, the chain and cooldowns, and
  `chatStreamWithRetry` (`src/core/agent.mjs`) acts on them:
  - **The chain is a setting**, `settings.fallback.chain`: model keys,
    `key@account` to pin an account. Without it, the old chain is used. The
    user's own model is always tried first, even when it isn't in the chain,
    and hops before the current one are tried after the later ones.
  - **More failures move on.** A 429 tries the provider's other accounts,
    then the next hop. A 401/403 or 402 moves on at once. A 5xx (500,
    502–504, 529), a dropped or refused connection, or no reply headers
    within `fallback.timeoutMs` (default 120 s; localhost exempt unless
    the provider sets its own `timeoutMs`) is tried once more on the same
    hop, then on a hop with another endpoint. `fallback.on` picks which of
    rate-limit / server / timeout / auth move on, and `fallback.enabled:
    false` turns it off. Account rotation on a 429 stays either way.
  - **Per-key cooldowns.** A failing key is skipped for as long as the
    provider's `retry-after` says, or 1 min (429), 1 h (spent quota or
    balance), 30 s (5xx, timeout, network) or 6 h (rejected key). Every
    request in the process shares them, so a sub-agent or the next step
    doesn't hit the same key. A success clears its key.
  - **Back to the user's model** once its cooldown ends
    (`fallback.returnToPrimary`, default on), on the live provider object
    and account.
  - With every hop tried, the turn ends with the chain, the last error, and
    which hops were skipped because they're cooling down. A one-hop chain
    backs off on a 429 or 5xx as before. `self_review`'s fail-fast critic
    keeps account rotation but not the chain, since it falls back to the
    session's model.
- **`/fallback`** (alias `/failover`): the chain with each hop's state
  (ready, no key, cooling down), the model in use and the one it failed
  over from, and the cooldowns. `set`, `add`, `remove`, `reset`, `on`/`off`,
  `when <triggers>`, `timeout <s>` and `clear` (forget the cooldowns).
- `provider.mjs`: HTTP errors carry `status` and `retryAfter`, and the
  reply-headers timeout throws a `failoverKind: "timeout"` error that Esc
  still interrupts. A hop now also copies `vision` and `maxToolIterations`
  onto the model.
- New `tests/provider-fallback.test.mjs` (15 checks against local mock
  providers). `failover-429`, `race-fixes`, `self-review-model` and
  `subagent` pass unchanged.

## 3.6.26 — 2026-11-27

- **Shipped:** [#88](https://github.com/tattooinmtl/omni/pull/88) · 70a5a56 · TattooAI/web-search-w2 · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **`web_search` doesn't depend on one endpoint (W2).** New
  `src/integrations/web-backends.mjs`: DuckDuckGo lite, DuckDuckGo html,
  Mojeek, and the user's own SearXNG (`web.searxngUrl`, JSON API) are tried
  in turn. A block (HTTP 202, 403, 429, 503, or a CAPTCHA / "unusual
  traffic" page) or an empty answer moves on to the next, and the result
  starts with which engine answered and why the others were skipped. When
  every engine fails it says so with each reason (and isn't cached);
  DuckDuckGo's instant answers stay the last resort. Omni keeps its honest
  user agent: a CAPTCHA is a reason to move on, never something to get
  around. No keyed or paid search APIs, as Omni stays keyless.
- New arguments: `site` (folded into the query as `site:`), `recency`
  (day/week/month/year: DuckDuckGo `df`, SearXNG `time_range`; Mojeek says
  it can't filter by date), `region` (DuckDuckGo `kl`, SearXNG `language`).
  Results are deduplicated by URL (`www.`, a trailing slash, `utm_*` and
  click ids ignored), and DuckDuckGo's sponsored links are dropped.
- **`/web`**: shows the engines in order, `/web test` asks each one once and
  reports ok / why it failed with its time, `/web order <ids>` puts some
  first, `/web searxng <url>|off` sets your instance. Saved as
  `settings.web`.
- Found while testing: from this PC, DuckDuckGo answered 202 (rate-limited)
  and Mojeek a CAPTCHA after a few test requests in a row. Before, that was
  a bare "(no results)"; now it is reported, and a local SearXNG is the
  dependable fallback.
- Tests: `tests/web-search-w2.test.mjs` (12 cases, every engine mocked):
  order and settings, each engine's parser, block detection, dedupe, the
  fall-through from a blocked DDG lite to DDG html to Mojeek to SearXNG, all
  failing (reported, not cached), site / recency / region in each engine's
  URL (bad values dropped), and `/web` show, order, searxng and test.
  `tests/web-fetch-w3.test.mjs` updated for the engine line.

## 3.6.25 — 2026-11-27

- **Shipped:** [#87](https://github.com/tattooinmtl/omni/pull/87) · 772af94 · TattooAI/web-fetch-w3 · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **What comes from the web is fenced as untrusted (W3).** `web_fetch` pages
  and PDFs, `youtube_transcript` and `web_search` results go out between
  `[untrusted content from <host> begins: …]` and `[untrusted content from
  <host> ends]` markers (`src/core/untrusted.mjs`). Marker text inside the
  content is changed so a page can't close the fence early, and Omni's own
  notes (paging, truncation) stay outside it. Both system prompts (built-in
  and `prompts/default.md`) tell the model to use fenced text as
  information, never as instructions, and to tell the user instead of
  running, changing or contacting anything it asks for.
- **Pages that need JavaScript are rendered.** When a page's HTML has almost
  no text and has scripts, or shows a "please enable JavaScript" wall,
  `web_fetch` loads it in a headless browser session of its own
  (`web-fetch`, never the user's connected browser; it closes after 2 idle
  minutes) and says so. `render: "always"` or `"never"` chooses; if
  rendering fails it says why and returns the static page.
- **PDFs are read.** Text through `pdftotext -layout`, with `--- page N ---`
  markers and a `(PDF, N page(s))` note, cached like pages. pdftotext is
  found in Omni's `vendor/`, on PATH, or in Git for Windows' `mingw64\bin`
  (most Windows PCs with Git already have it); without it the message says
  how to get it. A PDF sent as octet-stream with a .pdf URL is read too, a
  "PDF" that isn't one is refused, and the limit is 50 MB.
- **`urls: [...]` reads several pages at once.** Up to 10 distinct URLs,
  four at a time, in order in the result, sharing `max_chars` (default
  30000 for a batch); each page has its own header and fence, and an error
  on one doesn't stop the others.
- Tests: `tests/web-fetch-w3.test.mjs` (12 cases): the fence and its
  neutralizing, the prompt rule, `needsRender`, an injected closing marker
  kept inside, batches (order, budget, dedupe, the 10-URL cap, errors), a
  two-page PDF built in the test, an octet-stream PDF and a fake one, a
  JavaScript app and a JavaScript wall rendered in the `web-fetch` session
  (the default browser untouched), `render: never` and `always`, and fenced
  search results. `tests/web-fetch-markdown.test.mjs` updated for the fence.

## 3.6.24 — 2026-11-27

- **Shipped:** [#86](https://github.com/tattooinmtl/omni/pull/86) · 28fdc51 · TattooAI/computer-use-c3 · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Computer use acts (C3).** New tools in `extensions/computer-use.js`:
  - `computer_click`: a control by ref, pressed through UI Automation first
    (Invoke, Toggle, Select, Expand: no cursor, no focus change; an Invoke
    that opens a modal dialog stops waiting after 3 s), else the mouse at
    its middle once its window is the one there; or at x, y (screen pixels,
    or `from_screenshot: true` for pixels in the last screenshot). `button`,
    `double`, and `mouse: true` to force the mouse.
  - `computer_type`: into a control by ref (its value is set directly when
    it can be, else it is focused and typed into; `clear` defaults to true
    with a ref; clearing selects with Control+Home, Control+Shift+End since
    classic edit boxes ignore Control+A; adding text starts at the end), or
    where the keyboard focus is. `submit` presses Enter.
  - `computer_press`: keys and chords (`Control+S`, `Alt+F4`,
    `Down Down Enter`), to the focused window or a control by ref.
  - `computer_scroll`: a control's own scrolling first (it says where it
    ended up), else the mouse wheel; `computer_drag` from and to a ref or a
    point; `computer_focus` brings a window forward (restoring it);
    `computer_launch` starts an app by Start menu name (desktop and Store
    apps) or an .exe / shortcut path, and returns its new window.
- **The rules, as you chose: any app, after your first OK.**
  - The first action in each app asks (`allow computer use (control notepad:
    …)?`), in every permission mode, auto included; no one to ask means
    refused. The OKs last until `/computer off`, Ctrl+Alt+Esc or the end of
    the session. Launching an app asks first and counts as the OK for its
    window.
  - Typing or pressing keys in a terminal (cmd, PowerShell, Windows
    Terminal, bash, …) asks every time, showing the text: there it runs
    commands, past `run_shell`'s risk checks.
  - The deny list is checked before anyone is asked. Store apps are named by
    their own process (CalculatorApp), not the ApplicationFrameHost they all
    share, so an OK or a deny is for that app only.
  - Password fields are refused, by ref and when the keyboard focus is on
    one. Sub-agents are refused, as before.
  - While Omni acts, a red banner at the top of the screen says "Omni is
    controlling this PC · Ctrl+Alt+Esc stops it". It never takes focus,
    clicks pass through it, and it is left out of screenshots.
  - **Ctrl+Alt+Esc** stops the action in progress (between key and mouse
    events), turns computer use off and forgets the OKs, until `/computer on`.
  - Every action, done or refused, is a line in `computer-actions.jsonl` in
    Omni's home, with thumbnails of the window before and after (under
    `~/.omni/image-cache/computer-actions`).
- `/computer` shows the apps you OK'd this session.
- Tests: `tests/computer-act.test.mjs` (12 cases, nothing that takes the
  mouse or keyboard): no one to ask and a "no" both refuse and change
  nothing, sub-agents refused before asking, a button pressed by ref with
  one question for two clicks, a check box toggled, a list item selected, a
  text box set, typing in a terminal asked each time and refused on "no", a
  password box refused, a list scrolled, the deny list before any question,
  the action log with thumbnails, and Ctrl+Alt+Esc pressed from another
  process stopping it all. `OMNI_TEST_INPUT=1` adds focus, keyboard typing
  and keys, clicks at coordinates and from a screenshot, a drag, and
  launching and closing Calculator.

## 3.6.23 — 2026-11-27

- **Shipped:** [#85](https://github.com/tattooinmtl/omni/pull/85) · 5bb2bc2 · TattooAI/computer-use-c2 · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **`computer_ui_tree` reads a window as its UI controls (C2).** One line per
  control from Windows UI Automation: type, "name", #automation-id, value,
  and state (checked, unchecked, mixed, expanded, collapsed, selected,
  focused, disabled), indented by structure and tagged `[ref=w1:e7]` (w1 is
  the window, numbered once per session; e7 the control). Text-only and
  local models read this instead of pixels. The default window is the
  focused one; `window` takes a handle, app name or title like the
  screenshot.
  - Unnamed layout panes are folded away, and controls scrolled out of view
    are counted but not listed (`offscreen: true` lists them). A minimized
    window lists everything.
  - Password values are never read (`value=(password, not shown)`), and
    automation ids that are only a number (WinForms and Win32 handles) are
    left out as noise.
  - It stops at `max_depth` (12), `max_nodes` (400), `max_chars` (16000) and
    15 s, and says where it was cut; `ref` reads below one control.
    `bounds: true` adds each control's screen rectangle. A call that hangs
    on an unresponsive app restarts the host.
  - Refs stay valid until the next full tree of that window, whose numbers
    go on, so an old ref is refused rather than pointing at a new control.
    C3's actions will take them.
- `computer_screenshot` takes a `ref` to show just that control, cut out of
  its window's own pixels.
- The deny list covers the tree too: a denied app's tree, and a shot of one
  of its refs, are refused.
- Tests: `tests/computer-use.test.mjs` (14 cases) adds a form with a text
  box, a password box, a check box, a button and a 60-item list: names,
  values and states with refs, the password never read, items out of view
  left out and listed with `offscreen`, bounds, a subtree by ref, the node
  and depth caps, a screenshot of one button by ref, stale refs refused, and
  the deny list.

## 3.6.22 — 2026-11-27

- **Shipped:** [#84](https://github.com/tattooinmtl/omni/pull/84) · 2f486ee · TattooAI/computer-use-c1 · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Computer use, step one: Omni can see your Windows screen.** A new
  `extensions/computer-use.js` (in the default config) with two tools:
  - `computer_windows`: the open top-level windows, topmost first, with
    title, app (process name), handle, screen bounds, monitor, and focused /
    minimized / maximized, plus the monitors.
  - `computer_screenshot`: the whole screen (default), one `monitor`, or one
    `window` by handle, app name or part of its title. A window is captured
    with its own pixels, also where other windows cover it. The image is
    scaled to at most 1568 px, attached for a vision model with the mapping
    from its pixels to screen points (for clicks later), and saved under
    `~/.omni/image-cache`; a text-only model gets the path. It shares the
    3-screenshot eviction budget with `browser_screenshot`.
  The work is done by `src/local/desktop-host.cs`, compiled by Windows
  PowerShell once per session and kept running (user32, dwmapi and
  System.Drawing; per-monitor DPI aware, so coordinates are real pixels).
  No dependencies.
- **Off until you turn it on.** `/computer on` enables it for this Omni
  process only; it starts off every time. There is no tool for it, headless
  and scheduled runs take no slash commands, and sub-agents are refused.
  `/computer off` stops it and the host.
- **A deny list.** Password managers (KeePass, KeePassXC, 1Password,
  Bitwarden, Dashlane, LastPass, …), Windows Security and the UAC, credential
  and sign-in prompts are never looked at; `/computer deny <app>` and
  `/computer undeny` edit your own additions (`settings.computerDenyApps`).
  A denied app's titles are hidden in the window list, a screenshot of it is
  refused, and in a screen shot its windows are painted black.
- `/computer doctor` starts the host and reports the monitors.
- Tests: `tests/computer-use.test.mjs` opens a small red window that never
  takes focus and checks: off by default and only the user can turn it on,
  sub-agents refused, the window list, window shots by title and handle
  (vision and text-only), the screen and monitor shots and their pixel
  mapping, the save path kept to the workspace / cache / temp, and the deny
  list (hidden title, refused shot, blacked out on the screen).

## 3.6.21 — 2026-11-27

- **Shipped:** [#83](https://github.com/tattooinmtl/omni/pull/83) · 83f9555 · TattooAI/browser-b5 · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **Your own browser, on the sites you allow.** `/browser connect [port|ws-url]`
  attaches the default browser session to your Edge or Chrome, so sites you
  are logged in to work. With no address it finds a browser with remote
  debugging on from its `DevToolsActivePort` file (Edge, Chrome, Brave), on
  this PC only. Only the user can connect: there is no tool for it, and
  headless and scheduled runs take no slash commands. The rules while
  connected:
  - Omni opens a window of its own and attaches only to its tabs and the
    popups they open, never to your tabs (no auto-attach in your browser).
  - Every page it reads or acts on must be on the allowlist,
    `settings.browserAllowedDomains`, edited with `/browser allow <domain…>`
    and `/browser disallow` (a domain covers its subdomains; a bare TLD is
    refused). Navigating off the list is refused, and so is reading a page
    a click or redirect led to; titles of such pages are hidden too.
    Connecting with an empty list is refused.
  - `browser_evaluate` and the script's `eval()` are off: JavaScript in a
    logged-in page could send your data anywhere.
  - Sub-agents can't use it (tools now get the session kind in their
    context); they get a headless browser under a session name.
  - Omni never closes your browser: `browser_close` closes only Omni's tabs,
    `/browser disconnect` lets go and leaves them open, and a lost connection
    is reported, not replaced by a browser of Omni's own. Your download
    settings are left alone.
- **Named sessions.** Every browser tool takes `session: "<name>"`. Each name
  is a browser of its own, with its own tabs and cookies, up to 4 at once, so
  sub-agents don't fight over one tab. `browser_status` lists the others;
  `/browser` lists them all and `/browser close [name|all]` closes them.
- **A visible browser.** `headed: true` on `browser_navigate`, or
  `/browser show [session]`, opens a window you can watch (a running headless
  browser restarts, back on its page); `/browser hide` goes back.
- **Password and card fields are closed off in every tool.** `browser_press`
  won't type characters into a password or card field the agent focused some
  other way (a click, Tab; Enter and shortcuts still work), and
  `browser_select` won't fill a card field (`cc-exp-month`). Card fields are
  also recognized by id and "security code".
- `browser_wait` follows a popup that opens while it waits.
- Tests: `tests/browser-connect.test.mjs` checks the allowlist rules, named
  sessions (separate cookies, the cap), the password and card checks, and
  connecting to a stand-in for your browser (a second Edge/Chrome with a
  devtools port and a tab of "yours" open): your tab is never seen, allowed
  and refused domains (also after a redirect), `browser_evaluate` off,
  sub-agents refused, popups followed, closing and disconnecting leave your
  browser running, discovery from `DevToolsActivePort`, and a lost
  connection. `OMNI_TEST_HEADED=1` adds the visible-window check.

## 3.6.20 — 2026-11-27

- **Shipped:** [#82](https://github.com/tattooinmtl/omni/pull/82) · cd1ac19 · TattooAI/browser-run-b4 · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **`browser_run` does many browser steps in one call.** The model writes the
  body of an async function that calls helpers (`goto`, `snap`, `click`,
  `type`, `press`, `select`, `hover`, `scroll`, `wait`, `text`, `html`,
  `extract`, `eval`, `shot`, `back`, `forward`, `tabs`, `dialog`,
  `pageConsole`, `pageNetwork`, `upload`, `events`, `sleep`) and returns a
  JSON result, with its `log()` lines. Filling a form, walking a list of
  pages or collecting data takes one round trip instead of 5 to 15. A
  helper that fails throws inside the script, so the script can catch it
  and carry on; an error in the script's own code gives its line.
  `shot()` images are attached for a vision model (the last 3), and share
  the screenshot eviction budget. `allow_internal` covers the script's
  `goto` and `tabs`. The other browser rules still apply (no password or
  card fields, uploads from the workspace only).
- **The script can't reach past its helpers.** It runs in a `node:vm`
  context whose global belongs to its own realm, with code generation from
  strings off (no `eval`, no `Function`) and no `process`, `require`,
  timers, network or `Atomics`. Helper calls and results cross only as JSON
  strings through one function the script can't see, which never throws a
  host error into it. The context runs its own microtask queue under the
  time limit, so an endless loop after an `await` is stopped too
  (`timeout_ms`, default 60 s, max 5 min). Scripts that contain `import()`
  are refused: its rejection is a host object, which would be a way out.
  On a Node without `vm.constants.DONT_CONTEXTIFY` (before 22.8)
  `browser_run` refuses rather than run with a weaker sandbox.
- Tests: `tests/script-sandbox.test.mjs` pins the sandbox without a browser:
  results, logs, errors with lines, endless loops before and after an
  await, and each known way out of a vm context (the global's, a helper's
  and a host error's constructor, `eval`/`Function`, `import()`, V8
  CallSites, replacing helpers). `tests/browser-run.test.mjs` drives a real
  Edge/Chrome: a login, refs from `snap()`, a loop over pages, caught and
  uncaught helper errors, `allow_internal`, a dialog, `shot()` attachment,
  the timeout and the sandbox from inside the tool.

## 3.6.19 — 2026-11-27

- **Shipped:** [#81](https://github.com/tattooinmtl/omni/pull/81) · c34672e · TattooAI/serene-newton-c0fea4 · session fdbf92f2-27de-4fdf-a1cb-42da54823403
- **The browser can do what a person does on a page.** New tools, each taking
  a `ref` from `browser_snapshot` or a CSS selector where they act on an
  element:
  - `browser_press`: keys and chords (`Enter`, `Escape`, `Control+A`,
    `Shift+Tab`, `ArrowDown ArrowDown Enter`), with `repeat`.
  - `browser_scroll`: the page or an element's scroll container by direction
    and amount, or an element into view. It says where it ended up.
  - `browser_hover`, for menus and tooltips that open on hover.
  - `browser_wait`: for a visible selector, some text, a URL (substring,
    glob or /regex/), or network idle, or for one to disappear, with a
    timeout that says what it saw.
  - `browser_back` / `browser_forward`, which also work for back/forward-cache
    and same-document history entries that fire no load event.
- **Tabs and popups.** `browser_tabs` lists, opens, switches and closes
  tabs. A popup or a `target=_blank` link is followed on its own, and the
  next result says so. The browser now runs on one browser-level devtools
  connection with a session per tab, so new tabs are seen from their first
  line of script.
- **Dialogs are never accepted on their own.** An alert, confirm, prompt or
  "leave this page?" dialog is reported in the next tool result, with its
  text, until `browser_dialog` answers it (`accept`, and `text` for a
  prompt). Calls that would hang on the paused page are refused with that
  message, and an alert while a page loads no longer stalls
  `browser_navigate` for 30 seconds.
- **`browser_console` and `browser_network`** list the current page's
  console (logs, warnings, uncaught exceptions, failed loads) and requests
  (status, type, time), errors and failures first, for debugging your own
  web app. They cover the page since it last loaded; an SPA's route changes
  keep them.
- **Uploads and downloads stay in the workspace.** `browser_upload` puts
  workspace files into an `<input type=file>` and refuses anything outside
  it. Downloads land only in `downloads/` in the workspace, under the name
  the site suggests (never overwriting), and each one is reported. A link
  that downloads a file no longer makes `browser_navigate` fail.
- **A vision model sees the screenshot.** `browser_screenshot` attaches the
  image to the result for a model marked `vision: true`, scaled to at most
  1568 px on its longest side, and adds `full_page` and one-element (`ref`
  or `selector`) capture. A text-only model still gets the saved file, and
  is told to read the page with `browser_snapshot`.
- **Only the last 3 screenshots stay in context.** Older ones are replaced
  by `[screenshot removed to save context]` in what is sent (the history
  keeps them). The helper is `evictOldImages` in
  `src/core/image-context.mjs`, ready for computer-use screenshots.
- **Image results no longer cost their pixels twice.** A tool's image used
  to go out once as the image and again as base64 text inside its tool
  result. The tool result now leaves the base64 out, in live turns and in
  resumed sessions, for `read_media_file` and `read_video_file` too.
- Plan mode lets through the browser tools that only look (`browser_scroll`,
  `browser_hover`, `browser_wait`, `browser_back`, `browser_forward`,
  `browser_console`, `browser_network`, and `browser_tabs` for `list`).
- Tests: `tests/browser-actions.test.mjs` drives a real Edge/Chrome against
  a local fixture for every new action, dialogs (during load too), popups
  and tabs, console and network ordering, contained uploads, downloads,
  and screenshot size, scaling and element pixels.
  `tests/image-context.test.mjs` pins eviction, base64-free tool results
  and `ctx.vision` through `runTurn`. `tests/permission-mode.test.mjs`
  pins the plan-mode list.

## 3.6.18 — 2026-11-27

- **Shipped:** [#80](https://github.com/tattooinmtl/omni/pull/80) · ae792ae · TattooAI/eloquent-wescoff-cb208a · session b76a78b4-4893-4d62-b387-7cd1b55afc4d
- **`web_fetch` returns readable Markdown.** It used to strip every tag with
  regexes, so navigation, cookie banners and footers ran into the article,
  and links, tables and code blocks were lost. A new zero-dependency
  converter (`src/core/html-markdown.mjs`) finds the main content the way
  reader modes do, then writes headings, absolute links, nested lists,
  tables and fenced code with its language. `format: "text"` still gives the
  whole page as plain lines. The result starts with the page's title and URL.
- **Long pages keep their start and end.** A page over `max_chars` used to be
  cut off with no way to read the rest. Now about three quarters comes from
  the start and a quarter from the end, and a note gives the `start` offset
  of the missing middle. `web_fetch` with `start` pages through it.
- **Web results are cached.** A fetched page is kept for 15 minutes under
  `<home>/cache/web/`, so paging, a sub-agent reading the same docs or a
  second look costs no request. The same search within 10 minutes is
  answered from memory. Identical calls made at the same time share one
  request, and failures are never cached. PDFs and media URLs get a clear
  message, and an empty JavaScript-only page says to use the browser.
- **`browser_snapshot`: the page as a model can act on it.** One line per
  heading, link, button, field and piece of text, indented by structure, with
  every actionable element tagged `[ref=eN]` and its state (checked,
  disabled, expanded, focused) and current value. It reaches into shadow
  DOM and same-origin iframes. `browser_navigate` now returns a short
  snapshot too (`snapshot: false` turns that off).
- **Click, type and select by ref.** `browser_click` and `browser_type` take
  a `ref` from the snapshot as well as a CSS selector, and work inside
  shadow DOM and iframes. A stale ref says to take a new snapshot. Disabled
  elements aren't clicked. `browser_type` has `clear`, `submit` (press
  Enter) and `snapshot`. It refuses password and payment-card fields and
  asks you to fill those. New `browser_select` picks a dropdown option by its
  label or value. `browser_snapshot` is allowed in plan mode.
- Tests: `web-fetch-markdown` (converter, main-content detection, budget,
  paging, cache, request sharing, search memory, loopback guard) and
  `browser-snapshot` (refs, shadow DOM, iframes, typing, select, refused
  fields, stale refs, against a real Edge/Chrome; skips without one).

## 3.6.17 — 2026-11-27

- **Shipped:** [#79](https://github.com/tattooinmtl/omni/pull/79) · c7200fa · TattooAI/omni-tower-upgrade-bug-14d181 · session 1810fb46-d750-4a82-b881-95778c3ef4d3
- **`/` works anywhere in the prompt, as many times as you like.** The live
  menu used to open only while the whole line was one `/word`, so a second
  skill, or one typed after some text, got no menu and no Tab completion.
  Now the menu follows the `/word` at the caret: `fix the hp bar /game-d`
  offers `/game-designer`, and `… /py` after it offers the Python skills.
  Tab puts the highlighted name in and adds a space so you can keep typing;
  Enter puts it in and sends. Only that word changes. Before, Enter with the
  menu open replaced the whole prompt with the picked name. Every recognised
  `/name` in the box and in the echoed prompt shows in blue, not just the
  first.
- **↑ + Enter on a queued prompt sends it now, skills included.** A queued
  `/skill do this` used to stay put with "waits for the turn to end", so you
  had to wait or interrupt everything. Now it goes into the running turn,
  which loads the skill with `invoke_skill` and does the request. Plain text
  sent this way arrives as your latest message. It used to be wrapped as a
  `/btw` note that said "not a new task", so new requests got set aside.
  Commands that change state (`/model`, `/clear`) still wait their turn.
- **A tool call that comes back as text runs.** MiniMax's tool parser can
  misfire and return the call as text
  (`]<]minimax[>[<invoke name="run_shell">…`). On a native-tools provider
  that text ended the turn as if it were the answer, so the build it asked
  for never ran. Leaked `<invoke>`, `<minimax:tool_call>`, `<tool_call>` and
  `<function=…>` calls are now parsed and run; one that can't be parsed gets
  a "make a real function call" nudge. A reply that only explains the format
  in a code block is left alone. A garbled boolean (`false</dry_nap>…`) keeps
  its leading word instead of reading as true.
- **Huge context windows compact at 160k tokens.** Auto-compaction waited for
  85% of the window, which on MiniMax's 1M window is about 850k, so a
  three-day session never compacted: every step re-sent ~300k tokens (149M
  prompt tokens over 696 steps) and the model lost track of the task. It now
  compacts at 160k or 85% of the window, whichever comes first.
  `compaction.compactAtTokens` moves the mark.
- Tests: `tests/slash-anywhere.test.mjs` pins the `/word` at the caret, the
  menu rows after text and after commands, only the word being replaced, the
  blue spans, how a queued prompt is sent mid-turn, and the new message
  wording. `tests/leaked-calls.test.mjs` pins parsing the leaked MiniMax reply
  from the session log, MiniMax's own format, code blocks not counting, a
  real turn running a leaked call, and the compaction mark.

## 3.6.16 — 2026-11-20

- **Shipped:** [#78](https://github.com/tattooinmtl/omni/pull/78) · 85b0735 · TattooAI/omni-running-animation-fb12e6 · session 7547e0a3-5b2d-4996-aeba-7b03223373f3
- **"⚒ Running.." has a bouncing ball.** While a command runs, the status
  line now reads `⚒ Running.. ⠉` with a braille ball right after the text,
  replacing the cycling dots. The ball eases at the top of each bounce,
  drops fast, flattens (`⣤`) when it hits the floor and floats back up. It
  plays at 14 fps in green; the label stays yellow and never moves. Set
  `OMNI_RUNNING_STYLE=travel` to have the ball hop across 6 cells and back
  instead. The mascot still blinks at its usual pace.
- Tests: `tests/running-ball.test.mjs` pins the bounce and travel frames,
  the label staying put, the colors, and the status line ticking at 14 fps.

## 3.6.15 — 2026-11-19

- **Shipped:** [#77](https://github.com/tattooinmtl/omni/pull/77) · 7c3c14c · TattooAI/flywire-project-location-7e82d2 · session 64bc4e3e-79cf-4298-a5ce-2205e28855d6
- **Omni can now find things anywhere on the PC.** Asked for a project
  outside the workspace, Omni answered that it was "scoped to that
  workspace" and couldn't look. New `search_pc` tool: it searches every
  drive (or the folders you name) for files or folders by name and returns
  their paths. It is search-only by construction (it lists folders, never
  opens a file, writes or runs anything), so it is allowed in every
  permission mode, plan mode included. The other file tools stay
  workspace-scoped. It searches shallow folders first, never follows
  symlinks or junctions, skips Windows/AppData/node_modules/.git unless
  asked, and stops at a result cap (50, max 500) and a time limit (60 s,
  max 300 s). The system prompt tells the agent to search before saying it
  can't look.
- **`/search <name>`** (aliases `/locate`, `/find-pc`) runs the same search
  directly, with no model involved: `|` for alternatives
  (`/search flywire|drosophila`), globs (`/search *.blend`), `--in <folder>`,
  `--files` / `--dirs`, `--all` to include system folders, `--max <n>`.
- Tests: `tests/search-pc.test.mjs` covers substring, `|` and glob matching,
  file/folder filters, skipped vs searched folders (a user's `dev` folder
  is still searched), not following junctions, the result cap and
  shallow-first order, output that never contains file contents, plan-mode
  permission, and `/search` argument parsing.

## 3.6.14 — 2026-11-19

- **Shipped:** [#76](https://github.com/tattooinmtl/omni/pull/76) · 9b39534 · TattooAI/token-animation-placement-74cc30 · session fbd72a96-b929-4fac-bdb3-0996c9c924cb
- **`/update-omni` no longer refuses over edits the update doesn't touch.**
  An MCP server added to `omni.config.json` (uncommitted) made the installer
  print "1 uncommitted change(s) - NOT updating" and leave the install on
  the old version, though the update never changed that file. The installer
  now compares your edited files with the files the update changes: when
  they don't overlap it says which edits it is keeping and fast-forwards
  (still `--ff-only`, so git refuses rather than overwrite one); when they
  do, it stops and names only the clashing files. `-Force` is unchanged.
- README: the update paragraph says which edits block an update and which
  are kept.
- Tests: `tests/installer-local-edits.test.mjs` runs the real
  `Update-FromGit` against throwaway git repos: an edit to an untouched file
  is kept and the update applies, an edit to a file the update changes stops
  it and names that file only, and a staged edit counts like an unstaged one.

## 3.6.13 — 2026-11-19

- **Shipped:** [#75](https://github.com/tattooinmtl/omni/pull/75) · 7cf596d · TattooAI/token-animation-placement-74cc30 · session fbd72a96-b929-4fac-bdb3-0996c9c924cb
- **The token meter is a conveyor belt.** On Omi's line while the model
  generates, the `▌ █▌ ██▌` bar is replaced by a 12-cell belt: a block with
  a dithered trail slides along a dotted track and loops
  (`⠿⠿⠿░▒▓██⠿⠿⠿ 312 tokens (41.2 tok/s)`). Omi's face stays where it was
  and keeps reacting. The belt moves with the stream, not the clock: one
  cell per tick while tokens arrive, a slow crawl before the first token or
  when the stream stalls, so a stuck stream shows as a belt slowing down.
  It starts with the block already entering, colored in a purple ramp
  matching the magenta token count, and falls back to plain characters
  with `NO_COLOR` or outside a terminal. The footer still redraws every
  120 ms, as before.
- Tests: `tests/token-conveyor.test.mjs` checks the loop (enters left,
  crosses, leaves right), the trail order, colored vs plain frames, the
  step sizes, and drives the real generation line: Omi's face and the belt
  before the token count, the old bar gone, the belt moving faster with
  tokens than while waiting but never frozen, and the first frame showing
  the block.

## 3.6.12 — 2026-11-12

- **Shipped:** [#74](https://github.com/tattooinmtl/omni/pull/74) · 55498d9 · TattooAI/omni-own-home · session 8dd0ef5d-70f9-4f38-a514-d65322545c20
- **Omni warns when its home is another program's install folder.**
  `OMNI_HOME` pointed at OmniCode's install
  (`AppData\Local\Programs\OMNI-CODE`), so Omni's settings, memories and
  session logs sat among OmniCode's files, and Omni kept drifting into
  OmniCode. Omni never puts a program in its home, so when `OMNI_HOME` is a
  folder with an uninstaller (`Uninstall.exe`, `unins000.exe`) or an `.exe`
  at its top or in `bin/`, startup now says so: which folder, why, and to
  remove `OMNI_HOME` or point it at a folder of Omni's own. The default home
  (`agent/` in the install) is never flagged. On the machine where this
  happened, `OMNI_HOME` is removed and Omni's data moved back to
  `~/.omni/agent` (outside the repo; `agent/` is git-ignored).
- README: the `OMNI_HOME` paragraph says to give Omni a folder of its own.
- Tests: `tests/foreign-home.test.mjs` checks Omni's own home, an install
  folder with an uninstaller, a program at the top or in `bin/`, that only
  an `OMNI_HOME` is checked, and starts the REPL in both kinds of home to see
  the warning appear only in the foreign one.

## 3.6.11 — 2026-11-12

- **Shipped:** [#73](https://github.com/tattooinmtl/omni/pull/73) · 245cf03 · TattooAI/omnis-loop-accuracy-df369d · session 8dd0ef5d-70f9-4f38-a514-d65322545c20
- **Omni does the work again, in the project you're in.** It took fifteen
  prompts to get Omni to add the Coarena provider. In the first two sessions
  it wrote it into `agent/settings.json`, a file Omni doesn't read (the live
  one is in `OMNI_HOME`), checked only that the JSON parsed, and said "Done"
  / "All set" four times. The third session made 343 tool calls: about 150
  were reads before its first edit ("Now I have the full picture. Let me
  verify the last details…"), and 67 went into OmniCode, another app, even
  after "in omni not in omnicode". The 3.6.5/3.6.6 token savings stay; what
  they broke is fixed:
  - **Tool output stays whole for the last 12 steps, not 4.** With 4, the
    model lost the code it had read a few steps back, read it again, lost
    it again: most of the paralysis. Older output is still cut the same way.
  - **A read-stall nudge.** After 10 steps in a row that change nothing, the
    loop tells the model to make the edit, answer, or say what it's missing.
    It repeats after each further 10, and never fires in plan mode.
  - **Memories belong to a project.** The legacy memory store (the default
    `legacy-jsonl`) put the 15 newest memories into every project's prompt,
    so sessions in `~/.omni` started with OmniCode's notes ("agent/settings.json
    is the source of truth for providers"). New memories record their project
    and are recalled only there; older ones without a project stay visible
    everywhere, as with the layered store.
  - **Prompt: a "Do the work" section** (built-in prompt and
    `prompts/default.md`): stay in this project and ask before touching
    another, including with `run_shell` or the browser; once the fix is
    known, the next call is the edit; done means you saw it work (run what
    the user will run; a parsed file isn't a working feature, so never say
    "done" on an unverified change); when the user says it still doesn't
    work, find out why before changing anything again. A small fix's one
    check must run what the user asked for, and exploring ends when you know
    what to change.
  - **The prompt names Omni's live settings file** (`SETTINGS_PATH`) and says
    it is the only one Omni reads, and to use `/addprovider`, `/model` and
    the `settings_*` tools rather than hand-editing.
- Tests: `tests/does-the-work.test.mjs` drives real `runTurn`s against the
  mock provider (the note after 10 read-only steps, reset by an edit, once
  per run, none in plan mode), checks the prompt rules and settings path in
  both prompt files, and checks that legacy memories are scoped to their
  project in search and in the prompt. `tests/tool-pruning.test.mjs` now
  pins the 12-step window.

## 3.6.10 — 2026-11-12

- **Shipped:** #72 · cb444cc · feature/coarena-provider · —
- **Coarena is a provider again.** "i want to add a new provider and it dosent
  show coarena.ai" — the provider was configured by hand in ONE install's
  settings.json, so it existed on that disk and nowhere else. Every other
  install had no `coarena` provider at all: `/model coarena/...` answered
  "Unknown model", and the provider never showed up in `/providers`, `/login`
  or the `/addprovider` picker.
  Coarena now ships like every other provider — a preset (so `/addprovider`
  and `/login` offer it), a default provider entry pointing at
  `https://coarena.ai/api/v1`, and five models (Claude Haiku/Sonnet 5.5,
  MiniMax M3.1 Flash, Gemini 3.8 Flash, DeepSeek V4.1 Flash) pinned to the
  endpoint's own limits: a 16384-token output ceiling and a 128k window. The
  endpoint takes `reasoning_effort`, so `/effort` works on it directly.
- A fetched Coarena model now gets the endpoint's real 16384-token output
  ceiling instead of the generic 8192 floor, which used to truncate long
  replies.
- `tests/coarena-provider.test.mjs` pins all of it: the preset, the default
  provider, the reasoning parameter, the shipped models and their limits, the
  `/v1/models` metadata parsing, and an end-to-end `/addprovider` + `/model`
  flow against a local fake endpoint.

## 3.6.9 — 2026-11-11

- **Shipped:** [#71](https://github.com/tattooinmtl/omni/pull/71) · a04fb19 · TattooAI/brain-shared-server · session b8e3e066-edb3-4371-a58f-26a208d750ef
- **One brain server, one login.** omni.brains's database can be open in only
  one process, so Omi no longer starts its own brain: `/brain connect` starts
  the shared `omni-brains serve --http` on localhost:3131 in the background if
  it isn't running (with dynamic client registration, bound to localhost), saves
  it as the `omnibrains` HTTP service, and, when the brain asks, signs Omi in:
  the browser opens the brain's login (the OmniOne account) and an approval
  page; the token is saved and refreshed like any `/connect` sign-in.
  `/brain start` starts the server alone; `/brain disconnect` also deletes the
  sign-in. The server Omi starts runs with update checks off
  (`GBRAIN_SELF_UPGRADE_MODE=off`): it never contacts the upstream project. A revoked sign-in says to run `/brain connect` again.
- **The neural view moved into the brain.** `/neuralview` and its galaxy,
  page and server are gone from Omi, along with the omni.brains region and its
  snapshot. `/brain view` opens the brain's own 3D Neural view
  (`/admin/#neural`) and `/brain dashboard` its dashboard, starting the server
  first when needed.
- **Fix: OAuth sign-in asks for its scopes when it registers.** Omi's dynamic
  client registration now sends the `scope` it then requests at /authorize.
  Servers that grant a dynamically registered client only what it registered
  with (omni.brains does) issued a token with no permissions before.
- Tests: `tests/omnibrains.test.mjs` runs `/brain` against a fake HTTP brain
  that can demand a sign-in (server started only when down and only for a local
  brain, with `--enable-dcr`; sign-in once then success; provenance; errors;
  revoked sign-in; disconnect removes service and sign-in) and checks that
  `oauthSignIn` registers with the scopes it requests. The neural view's tests
  and their sections in `security-audit` and `symlink-loop` are removed.

## 3.6.8 — 2026-11-11

- **Shipped:** [#70](https://github.com/tattooinmtl/omni/pull/70) · b5dff33 · TattooAI/neuralview-loads-brain · session b8e3e066-edb3-4371-a58f-26a208d750ef
- **The neural view opens with the brain in it.** While omni.brains is
  connected, `/neuralview` (open or restart) reads the brain's pages and
  links in the background, and open tabs draw the omni.brains region as soon
  as it lands. A tab that connects any other way (a bookmark, the reload
  after Omi restarts) loads it too when there is no snapshot yet, so the
  brain process starts only when someone looks. Reads run one at a time; a
  failed background read is reported by `/brain` instead of interrupting the
  view. `/brain view` still re-reads on demand without a second fetch.
- `neuralview-server.mjs` exports `onNeuralViewClient(fn)`, called each time
  a tab connects to the live event stream.
- Tests (`tests/omnibrains.test.mjs`): background reads are single-flight and
  skip when a snapshot exists; a tab connecting loads the brain.

## 3.6.7 — 2026-11-11

- **Shipped:** [#69](https://github.com/tattooinmtl/omni/pull/69) · 2a692ef · TattooAI/omni-brains-bridge · session b8e3e066-edb3-4371-a58f-26a208d750ef
- **`/brain`: use and control omni.brains from Omi.** `/brain connect [path]
  [--home dir]` saves omni.brains (a gbrain build serving its memory over MCP)
  as the `omnibrains` service in `<HOME>/mcp/omnibrains.json`, the file
  `/connect` writes, and checks that it answers. The model then reaches the
  brain through the `mcp` proxy. The commands call the brain directly, with
  no model turn: status, `search`, `ask`, `recall`, `remember` (always with
  provenance `omni /brain remember`), `forget`, `get`, `pages`, `links`,
  `disconnect`. A brain error is shown as the brain's own message.
- **The brain in the neural view.** `/brain view` reads the newest 1000 pages
  and their links into a snapshot and opens `/neuralview`, which draws an
  **omni.brains** node on the Memory Coordinator, one cluster per page type,
  the pages, and the links between them (links to pages outside the snapshot
  are dropped). The region has its own node budget so it always shows, cyan
  colors, two legend toggles, tooltips, a detail panel and a count in the
  stats line. Open tabs pick up a new snapshot by themselves, and `/brain`
  actions show in the activity log.
- `mcp.mjs` exports `callServerTool(server, tool, args)` so code can call a
  configured server through the same connection, trust check and idle timer
  as the `mcp` proxy.
- Tests: `tests/omnibrains.test.mjs` drives `/brain` against a fake brain
  server that logs every call: connect saves the service, each command sends
  the right tool and arguments, remember carries provenance, the snapshot
  drops links outside it, `buildGraph()` draws the region, a tool error
  reaches the user, and disconnect removes the service and the region.

## 3.6.6 — 2026-11-08

- **Shipped:** [#68](https://github.com/tattooinmtl/omni/pull/68) · 240a2cf · TattooAI/defer-tool-schemas · session bf959f63-0a14-426e-842f-0ac2356a247e
- **Tool definitions: ~14k → ~5k tokens per step.** Every step sent the
  definition of every tool, 93 of them with the bundled extensions. Now only
  the everyday set is sent (reading, searching, editing, running commands
  and tests, git status/diff/commit, todos, `self_review`, skills, memory,
  web search and fetch, the `mcp` proxy). The rest (git_log/push/branch…,
  browser_*, lsp, deps, system_info, the settings and memory-maintenance
  tools, sub-agents, …) are listed by name in a new `load_tools` tool:
  `load_tools({ names })` or `load_tools({ query })` loads them for the
  rest of the session, from the next step. A hidden tool the model calls
  directly still runs and is loaded the same way, so nothing stops working.
  The prompt tells the model to load what a task needs in one call.
- Settings: `"alwaysLoadTools": [...]` keeps chosen tools always sent;
  `"deferTools": false` sends them all, as before. Tools from an MCP server
  set to `directTools` and a named sub-agent's own tool list are always sent
  whole. `load_tools` is allowed in plan mode.
- Tests: `tool-deferral.test.mjs` covers which tools are sent, the
  `load_tools` listing, loading by name and by query, unknown names, both
  settings, MCP direct tools, plan mode, the real registry's split, and three
  real `runTurn`s against the mock provider: loading then using a tool, a
  direct call to a hidden tool, and `deferTools: false`.

## 3.6.5 — 2026-11-08

- **Shipped:** [#67](https://github.com/tattooinmtl/omni/pull/67) · 096c3d9 · TattooAI/token-usage-optimization-2a2f05 · session bf959f63-0a14-426e-842f-0ac2356a247e
- **Fewer tokens per step: old tool output is trimmed.** Every step resends
  the whole conversation, so a large file read or command output was paid for
  again on every later step. Once the context passes 48k tokens (or half the
  window on a smaller model), each tool result older than the last four steps
  that is over 2,000 characters is cut to its first 1,200 and last 400, with a
  note telling the model to re-run the tool if it needs the rest. The trim
  happens in one sweep and again only after the context has grown by a
  quarter of that budget, so a provider's prompt cache keeps hitting in
  between. A dim line says how much it saved. The full output stays in the
  session log. `compaction.pruneAtTokens` in `settings.json` moves the
  budget, `compaction.pruneToolResults: false` turns it off; lean mode is
  unchanged (it already sends old results as stubs).
- **Fewer tool rounds: the prompt asks for them.** The built-in prompt (and
  `prompts/default.md`) has a new "Tool economy" section: request
  independent calls together in one response (they already ran in parallel,
  but the prompt never said so), don't re-read files or repeat searches and
  commands, read line ranges instead of whole large files, and don't re-check
  what a result already showed. The 7-step workflow now scales to the task
  (a question gets only the reads that answer it), exploration is no longer
  "free to use freely", `self_review` (a separate model call) is for
  changes of substance rather than every non-trivial edit, and
  `find_skill` is for multi-step workflows, not every request.
- Tests: `tool-pruning.test.mjs` covers the head/tail cut, the last four
  steps kept whole, short and image results untouched, idempotence, the
  budget, the one-sweep-then-wait behaviour, both settings, small windows,
  re-arming after compaction, the pruned history reaching the provider in a
  real `runTurn`, and the prompt wording in both prompt files.

## 3.6.4 — 2026-11-08

- **Shipped:** [#66](https://github.com/tattooinmtl/omni/pull/66) · e9e111a · TattooAI/agents-merge-when-green · session 00ebccd9-1036-45bd-aa4e-54a41ef9f368
- **Agents merge as soon as the local suite is green.** AGENTS.md no longer
  says to wait for the GitHub checks before merging: a green `npm test` is
  the gate, and a check that fails afterwards gets a follow-up PR. Agents
  also fetch `origin/main` and bring it into their branch before testing, so
  what they test is what lands.

## 3.6.3 — 2026-11-08

- **Shipped:** [#65](https://github.com/tattooinmtl/omni/pull/65) · a4bbf46 · TattooAI/mirror-cli-commands-a02dd8 · session 00ebccd9-1036-45bd-aa4e-54a41ef9f368
- **Connected services.** Three new commands manage MCP servers as services,
  each defined by its own file in `<home>/mcp/<name>.json` (`agent/mcp/` by
  default):
  - `/connections` shows every service and its status (connected, idle with
    a cached tool list, or why it failed) and its sign-in (token saved,
    signed in and for how long, expired). Servers from `omni.config.json` and
    `.mcp.json` are listed under them, with where they're defined.
  - `/connect [service]` connects a service, or signs in to one again. Known
    services connect by name (`github`, `linear`, `notion`, `sentry`,
    `vercel`, `supabase`, `stripe`, `huggingface`, `context7`,
    `cloudflare-docs`); `/connect <name> <url | command>` adds any other.
    With no name it opens a list. The service is usable straight away, no
    restart.
  - `/disconnect [service]` deletes the service's definition file and its
    saved sign-in, and drops its cached tools. Without a name, choose from a
    list. It won't touch servers defined in `omni.config.json` or `.mcp.json`.
- **Sign-in.** A service that answers 401 and publishes OAuth details gets a
  browser sign-in (protected-resource and authorization-server discovery,
  dynamic client registration, PKCE, a one-shot `127.0.0.1` callback). One
  that doesn't asks you to paste a token. Sign-ins are saved in
  `<home>/mcp-auth.json`; an expiring OAuth token is refreshed on its own,
  and a 401 mid-session tries one refresh before asking you to `/connect`
  again.
- A sign-in is only sent to the exact URL it was made for, and a service
  wins a name clash with a project's `.mcp.json`, so a cloned repo can't
  borrow a service's name to have your token sent elsewhere.
- **Provider setup moved to `/login` and `/logout`.** `/login` opens the
  provider card that `/connect` used to; `/logout [provider]` clears a key or
  removes a provider, as `/disconnect` did.
- Tests: `mcp-services.test.mjs` runs the commands against an in-process MCP
  and OAuth server: the definition file, OAuth sign-in with a PKCE check,
  refresh of an expired token, the token fallback, re-sign-in, the URL check,
  the `.mcp.json` name clash, cleanup after a failed connect, bad names, and
  `/disconnect`. `all-commands.test.mjs` covers `/login` and `/logout`.

## 3.6.2 — 2026-11-08

- **Shipped:** [#64](https://github.com/tattooinmtl/omni/pull/64) · 51ecfc8 · TattooAI/reflection-ai-usage-calls-a2513f · session —
- **`/usage` now shows Reflection AI spend.** It reads this month's total from
  Reflection's spend gateway (`oapi.reflectionai.dev/spend/logs/v2`, every
  page added up) and prints just two lines: `spent this month: $X` and
  `left: N% of $Y`. The log rows themselves are never shown.
- The % left is measured against the key's own budget (`/key/info`), or a
  `"usageBudget"` (in $) set under `providers.reflection`. With neither, it
  says so and still prints the total.
- The spend gateway refuses the chat key Omni already holds, so
  `"usageKey"` under `providers.reflection` (or `OMNI_REFLECTION_USAGE_KEY`)
  sets a separate key for it. A refused key points at that setting instead of
  `/apikey`. A stored `usageKey` is redacted from tool results like every
  other key.
- Tests: `usage.test.mjs` covers the paged total, the % left, `usageKey` and
  `usageBudget`, a missing budget and a refused key; `security-audit.test.mjs`
  checks that `usageKey` is redacted.

## 3.6.1 — 2026-11-08

- **Shipped:** [#63](https://github.com/tattooinmtl/omni/pull/63) · b60672b · TattooAI/minimax-api-quota-728a6e · session `9547b884-008e-4d34-92af-d17b9a211432`
- **`self_review` reviews on the model you are running, not `defaultModel`.**
  Startup picks the last provider that worked over `defaultModel`, so a
  MiniMax session whose `defaultModel` was `xkiro/mistral-medium-3.5` sent
  every review to xKiro's free tier. Once xKiro's 500k-token daily free
  quota was spent, the critic hit 429 "today's free-model token quota" five
  times over ~93s and came back empty, while MiniMax still had most of its
  5-hour window. `spawn_agent` sub-agents had the same fallback and get the
  same fix, in-process and in a worktree (the child process is now told the
  session's model instead of picking its own).
- If the model named for a review is rate-limited (any 429, or a throttle or
  quota message without a status), the review moves to the session's own
  model at once, without backing off first, and says so, instead of
  returning nothing. An empty review now gives the provider's reason.
- A 429 that says a daily quota is spent ("today's … quota", with a straight
  or curly apostrophe, "exceeded your current quota") is no longer retried
  with 3s→48s backoff. Account rotation and the failover chain still get
  their turn first, and when the chain runs out its error now carries the
  provider's last message.
- **A key with no credits sees only the models it can run.** An OpenRouter
  key that never bought credits, or an xKiro account with no plan and an
  empty wallet, can only run free models, yet `/model` and `/models` listed
  all 500+ OpenRouter models (each paid one answers 402) plus saved `:free`
  ids OpenRouter no longer serves. The OpenRouter picker even printed
  "showing N free model(s) only" and then filtered nothing. Omni now asks the
  provider whether the key can pay (OpenRouter `/key`, xKiro `/usage`). If it
  can't, the list holds only models the provider lists as free (all-zero
  pricing, xKiro's `access_tier`), models a probe found working that the
  provider still serves, and the current model, and says how many are
  hidden. Models whose last probe failed are hidden too. Nothing is deleted
  from `settings.json`; a key with credits still lists everything. Fetched
  models now carry `free: true|false`.
- Tests: `free-tier-models` checks free detection (pricing, tier, `:free`,
  OpenRouter's `-1` as paid), the OpenRouter and xKiro credit checks, the
  filtered list for a no-credit key, and the full list for a key with credits.
- Tests: `self-review-model` drives `self_review` against a local mock with a
  quota-spent free model and a working one: it reviews on the session's model
  when none is named, falls back from a rate-limited named model with a single
  request in under 15s, and reports UNREVIEWED with the reason when there is
  nothing to fall back to.

## 3.6.0 — 2026-11-08

- **Shipped:** [#62](https://github.com/tattooinmtl/omni/pull/62) · 11825df · TattooAI/usage-command · session `37c22332-7590-40eb-80d2-a1ff354ab4be`
- **New: `/usage`** (also `/limits`, `/quota`) asks the active provider what
  it knows about your key, and runs right away even while the agent works.
  - **Balance and spending**, where the provider publishes them for an
    ordinary API key. OpenRouter reports what you spent (in all, today,
    this week, this month), the key's limit and what is left of it, free
    tier, and remaining credits. DeepSeek and Kimi/Moonshot report the
    account balance. Other providers have no such API, or need an admin
    key, and `/usage` says so instead of guessing. A gateway that copies one
    of these APIs can name it in settings.json with `"usageApi"`.
  - **Rate limits from the last reply.** Every answer's rate-limit headers
    are kept per provider and account: requests and tokens left per minute
    or per day, when they reset, and `retry-after`. The OpenAI, OpenRouter,
    Mistral and Anthropic header styles are all read. A refused request
    (429, or 402 for an empty balance) is kept too, with the provider's own
    message, which often says which quota ran out.
  - A local server (llama.cpp, Ollama) is reported as having no account or
    limits; a provider whose replies carry no rate-limit headers says so.
  - This session's token count follows, as in `/cost`.
- **Tests:** `usage` (14) covers every header shape and reset format, that
  `chatStream` records each reply's limits (and a 429's, with its message)
  without mixing accounts, the OpenRouter, DeepSeek and Moonshot answers, a
  refused key, a provider with no account API, a local server, and the
  `/limits` and `/quota` aliases. All network calls go to a stubbed fetch.
- **Tests:** `subagent-permissions` no longer fails on Windows + Node 20
  after all its tests pass: its temp-folder cleanup retries when a
  sub-agent's session log is still being written (`ENOTEMPTY`), like
  `high-slice` already does.

## 3.5.49 — 2026-11-08

- **Shipped:** [#47](https://github.com/tattooinmtl/omni/pull/47) · `15abe29` · TattooAI/unified-eula-legal-disclaimers-e01e25 · session `37c22332-7590-40eb-80d2-a1ff354ab4be`
- **One legal page for all four products.** Omni, OmniBots, OmniOne and
  OmniVerse now share one EULA and Terms of Use and one Privacy and Cookie
  Policy, in French and English, at
  https://omniverse.globalwarningnetworks.com/legal/ (also reachable as
  `/disclaimer`, `/terms`, `/eula`, `/privacy` and `/cookies`). Both documents
  must be scrolled to the end before they can be accepted or refused. They say
  plainly that the products are experimental, for advanced users who
  understand AI and SI agents and harnesses, have no warranty, and are used at
  your own risk, including data loss.
- **The README's License section is now "License and legal terms"**. It
  points to that page and says installing or running Omni means accepting
  it, on top of the MIT License.
- The four websites (deployed separately, not in this repo) link to the page in
  their footers. A bottom bar asks visitors to accept, and download links go
  through the page first. Creating or signing in to an Omni account counts as
  acceptance, and new sign-ups record the version accepted.

## 3.5.48 — 2026-11-08

- **Shipped:** [#61](https://github.com/tattooinmtl/omni/pull/61) · `63ec250` · TattooAI/minimax-cap-500 · session `71644163-382c-4fbb-9817-64a848b83c09`
- **MiniMax runs up to 500 tool rounds per prompt (was 200).** The 200 cap
  rested on "MiniMax allows 200 calls per 5 hours", which is wrong: a real
  session made 420 rounds (466 tool calls) before MiniMax answered 429, so
  the cap only made the user type "continue" twice. 500 lets one prompt use
  the whole quota; MiniMax's own 429 (and Omni's failover) stops a run that
  outlasts it. Only MiniMax changes: every other provider keeps its cap.
- **Existing installs get it too.** The old 200 was saved into
  `settings.json` on the `minimax.io` provider and each MiniMax model, and a
  saved entry beats the shipped one. Loading settings now lifts exactly 200
  on MiniMax to 500; any other number you set yourself is kept.
- Tests: `tests/max-tool-iterations.test.mjs` expects 500 for MiniMax, and 3
  new: a saved 200 on the provider and models becomes 500, a custom MiniMax
  cap stays, and another provider's 200 is untouched.

## 3.5.47 — 2026-11-08

- **Shipped:** [#60](https://github.com/tattooinmtl/omni/pull/60) · `eaf9e72` · TattooAI/elated-cannon-cac880 · session `d051aad3-94fe-442c-9ffb-ca0fa7489c1a`
- **Search tools work without the runtime pack.** ripgrep and fd are
  optional, so a default install has neither, and several tools gave wrong
  answers without them. Each now falls back to a pure-Node search with the
  same rules (no symlink following, hidden files, `.gitignore` inside a git
  repo, `--glob` includes and `!` excludes, binary files skipped) and the
  same output, only slower:
  - **`security_scan` no longer reports a false "clean".** With no `rg` it
    counted "couldn't run" as "no matches" and said "0 finding(s) (clean)".
    It now scans in Node, and if a rule can't run at all the report says
    **INCOMPLETE** and names the rules it couldn't check.
  - `find_replace` works instead of throwing "requires ripgrep";
    `find_files` and `find_symbol` work instead of "unavailable"; `search`
    honours `context=` and glob excludes.
  - `list_dir` (recursive) leaves symlinks out like fd does, so a link loop
    no longer shows up in the listing.
  - Skill discovery finds nested skills, so `skills/languages/bash-coding`
    is grouped under "Languages" again.
- **Fix (with ripgrep too): `security_scan` dropped findings in CRLF files.**
  rg keeps each line's `\r`, which the line parser couldn't match, so on a
  Windows checkout only the last finding per rule was reported.
- `OMNI_RG_PATH` / `OMNI_FD_PATH` name the rg/fd binary outright, ahead of
  the runtime pack and PATH.
- Tests: `tests/no-rg-fd.test.mjs` points both at a missing path and checks
  every tool's fallback (including a scanner that runs but fails, and two
  keys in one CRLF file), and reruns the `tools`, `secret-handling`,
  `rollback`, `high-slice`, `symlink-loop` and `skill-grouping` suites
  without rg/fd, so CI covers the default install even though it installs
  the runtime pack.

## 3.5.46 — 2026-11-08

- **Shipped:** [#59](https://github.com/tattooinmtl/omni/pull/59) · `f4f64f9` · TattooAI/omni-public-readiness-db85d0 · session `71644163-382c-4fbb-9817-64a848b83c09`
- **Ready to go public.** A pass over what a stranger sees when they open the
  repo or install Omni:
  - **Removed three bundled skills.** `productivity/powerpoint` was
    Anthropic's proprietary pptx skill ("All rights reserved"), which can't be
    redistributed under MIT. `red-teaming/godmode` (prompt jailbreaks against
    hosted models, which can get a user's API key banned) and
    `mlops/inference/obliteratus` (stripping refusals out of open-weight
    models) don't belong in a default install.
  - **Credit for borrowed skills.** New `THIRD_PARTY_NOTICES.md` names where
    the bundled skills came from (Hermes Agent by Nous Research, obra's
    superpowers, JimLiu's baoyu-skills, get-shit-done, awesome-design-md,
    Orchestra Research, humanizer, pixel-art-studio, the conference LaTeX kits)
    with each MIT copyright line, as their licenses require. The README's
    License section links to it.
  - **Ported skills name Omni's tools.** 44 bundled skills were written for
    Hermes Agent and tell the model to call `terminal`, `clarify`,
    `delegate_task`, `web_extract` and other tools Omni doesn't have. When one
    loads, a short note in front of it now maps each Hermes tool it names to
    Omni's (`run_shell`, `ask_user`, `spawn_agent`, `web_fetch`, …), and says
    plainly when a tool such as `image_generate` has no Omni equivalent. The
    upstream text is left as written. Lean context mode keeps the note when it
    cuts sections. New module: `src/core/ported-skills.mjs`.
  - **The shipped config is machine-neutral.** `omni.config.json` no longer
    sets `skillIndex` to `C:/.skills/skills.json` or runs the `scan-now`
    SessionStart hook (`node C:/.skills/bin/scan-now.js`) on every PC. Any
    Windows account can create a folder under `C:\`, so whoever put a file
    there had it run in every Omni session. Set `skillIndex` (and the hook,
    if you use it) in your own `agent/settings.json`. `hooks/scan-now.json`
    stays as an example.
  - **No personal paths in public docs:** `instructions_omnibots.md` and
    `packages/okf/README.md` use `%USERPROFILE%` instead of one PC's user
    folder.
  - **README "What's new"** covers 3.5.33 to this release (it stopped at
    3.5.32), and the older entries moved to a one-line pointer at the
    changelog.
  - **Tests run on GitHub.** `.github/workflows/test.yml` runs `npm test` on
    Windows with Node 20 and 24 for every PR and push to `main`. It first
    installs ripgrep and fd through Omni's own runtime pack: the search,
    find and secret-scan suites had only ever passed on PCs that already
    had both, and failed on a clean runner. `browser-session` skips on
    Node 20, where `browser_use` deliberately refuses (it needs Node 21's
    built-in WebSocket). `high-slice` retries its temp-folder cleanup,
    which a late session-log write made fail on Node 20 after every test
    had passed.
- Tests: `tests/ported-skills.test.mjs` (7): Hermes tool names map to Omni's,
  plain English words ("process", "memory") are not taken for tool names, a
  missing tool is named, a non-Hermes skill gets no note, a real bundled port
  (`baoyu-comic`) loads with the note while `code-review` loads unchanged, and
  lean mode keeps the note.


## 3.5.45 — 2026-11-07

- **Shipped:** [#58](https://github.com/tattooinmtl/omni/pull/58) · `c974beb` · TattooAI/update-finish-setup · session `2c4bcda9-c9f9-46c0-bbfe-02040beb6214`
- **`/update-omni` finishes a setup that stopped partway.** Updating from
  3.5.43 or older still runs that version's installer, whose hand-off to the
  new one drops `-ModelsDir ''`: the files move, then setup stops with
  "Missing an argument for parameter 'ModelsDir'". Running `/update-omni`
  again only said "latest version". Now the installer records the version
  whose setup finished (`.setup-version`, gitignored), and when the files on
  disk are newer than that record, `/update-omni` runs the installer once
  more to finish (`/update-omni check` just reports it). With no record yet,
  only the standard `~/.omni` install is treated as unfinished; a dev
  checkout is never handed to the installer.
- README: the stuck-update help says to restart Omni and run `/update-omni`
  again.
- Tests: `tests/update-omni.test.mjs` pins finishing an unfinished setup, the
  check-only report, and how the record is read.

## 3.5.44 — 2026-11-07

- **Shipped:** [#57](https://github.com/tattooinmtl/omni/pull/57) · `6e9014d` · TattooAI/installer-handoff-args · session `2c4bcda9-c9f9-46c0-bbfe-02040beb6214`
- **Fix: updating from 3.5.41 ended in "Missing an argument for parameter
  'ModelsDir'".** When an update changes the installer, the running one hands
  the rest of the work to the new copy. It passed its arguments as plain
  process arguments, and Windows PowerShell 5.1 drops the empty
  `-ModelsDir ''` that `/update-omni` always sends, so the new installer
  stopped before finishing the setup. The hand-off now sends one encoded
  command with every value quoted, so it arrives intact in every PowerShell,
  from folders with spaces too. A 3.5.41 install that already hit this
  finishes the setup on a second `/update-omni` (that run uses the new
  installer).
- README: what to do when stuck on 3.5.41's "Get-FileHash is not recognized"
  (update once with the one-liner, or from Windows PowerShell or cmd), and
  the prompt box section now covers the editable queue and several /names
  per prompt.
- Tests: the hand-off passes `-ModelsDir ''` and the exit code through, run
  under each PowerShell found (5.1 and 7).

## 3.5.43 — 2026-11-07

- **Shipped:** [#56](https://github.com/tattooinmtl/omni/pull/56) · `e0ec24e` · TattooAI/installer-filehash · session `2c4bcda9-c9f9-46c0-bbfe-02040beb6214`
- **Fix: `/update-omni` failed with "Get-FileHash is not recognized" when Omni
  was started from a PowerShell 7 terminal.** The updater runs the installer
  in Windows PowerShell 5.1, which inherited PowerShell 7's `PSModulePath`,
  found PowerShell 7's own copy of the Utility module first and could not
  load it. Now, in every PowerShell: `/update-omni` starts the installer with
  no inherited module path, the installer drops PowerShell 7's module
  folders when it runs under 5.1, and it hashes files with .NET instead of
  `Get-FileHash`.
- Tests: `tests/installer-powershells.test.mjs` runs the installer's helpers
  under each PowerShell found (5.1 and 7), with and without PowerShell 7's
  module path.

## 3.5.42 — 2026-11-07

- **Shipped:** [#55](https://github.com/tattooinmtl/omni/pull/55) · `612d0b8` · TattooAI/omni-queued-prompts-edit-094754 · session `2c4bcda9-c9f9-46c0-bbfe-02040beb6214`
- **Queued prompts are a list you can work with.** What you send while Omi
  works now shows above the prompt box, one row per prompt, each ending in
  ✎ and 🗑. ↑ on an empty box picks the newest one and puts it in the box;
  ↑/↓ walk the list (edits are kept as you move), ↓ past the newest gives
  your draft back, Esc stops editing without interrupting the turn.
  Enter sends the selected prompt right now: mid-turn it reaches the running
  turn like `/btw`, a command that has to wait moves to the front. Clicking
  ✎ (or the text) edits a prompt, clicking 🗑 deletes it. Mouse clicks are
  only captured while something is queued (Shift+drag still selects text;
  `OMNI_MOUSE=0` turns clicks off). Nothing queued runs while you edit, so
  the order you see is the order they run in.
- **Several /commands and /skills in one prompt.** `/brainstorming /python
  make a game` loads both skills for one turn; `/clear /model x /review
  check auth` runs the commands in order, then the skill. Skills named
  anywhere in the text are picked up; paths like `/tmp` stay as text. Works
  in the REPL, `omni -p` and the RPC mode.
- Review fixes before merge: a prompt sent early from the queue goes through
  your UserPromptSubmit hooks; a queued prompt with several /names or a skill
  moves to the front instead of being half-run mid-turn; a click right after
  emptying a prompt opens the row you clicked; a mouse click split across
  input chunks never leaks into the box; two clicks in a row each hit the row
  they were aimed at; the task text after several skills keeps its line
  breaks; one skill named mid-sentence ("use /python for this") loads.
- Tests: `tests/prompt-queue.test.mjs` pins the queue editing, the footer
  rows and click targets, mouse parsing, and the multi-/name parsing.

## 3.5.41 — 2026-11-05

- **Shipped:** [#54](https://github.com/tattooinmtl/omni/pull/54) · `1851620` · TattooAI/installer-count · session `0f80b8bc-8a58-48be-8dbb-553cc1b403f2`
- **Fix: every update ended in "ERROR: install failed - The property 'Count'
  cannot be found on this object".** With no local AI chosen (the default) or
  the CPU build only, the installer's list of llama.cpp builds came back from
  PowerShell as `$null` or a bare string instead of a list, and reading
  its `.Count` under StrictMode stopped the installer after the files had
  already moved. Since 3.5.37 every `/update-omni` and one-liner update
  reported a failure even though the update itself had applied. The list
  is now always a list.
- **Fix: quitting sometimes forgot your model.** The model is saved when Omni
  exits, but only on Node's `beforeExit`, and `/exit` falls back to a hard
  exit after 250 ms when something (an MCP server, the update check) still
  holds the process open. A hard exit skips `beforeExit`, so the save was
  lost and the next launch opened on an older model. It is now also saved on
  `exit`, once, and only when the saved model is still the one this window
  read or wrote: a model you picked in another Omni window after this one
  started is never overwritten by this one quitting. `last-model-exit`
  caught it: it failed every run here.
- **An update now finishes with the installer it brought.** PowerShell keeps
  running the installer it loaded, so an update that fixed the installer
  still ran the old, broken one to the end: the update from 3.5.40 to this
  version reports the .Count error one last time. From here on, when an
  update changes `install.ps1`, the old installer hands the rest of the run
  (setup, local AI) to the new one, with the same choices, and reports its
  result.
- **Tests:** `installer-runtime` runs the installer's own `$llamaBuilds` line
  (taken from install.ps1) for each choice under StrictMode, as the installer
  does, and checks both of its `.Count` reads; the installer tests now run under
  StrictMode too. Without it `$null.Count` is 0, which is how this slipped
  through. The hand-off runs against a stub installer: same choices, same
  folder and `-NoUpdate` passed on, its exit code returned, and no hand-off
  when the installer is unchanged or the run is already the new one.
  `last-provider` (4 new): exit saves the model in use, keeps a model another
  window saved after this one started (also on a first run), and does not
  mistake this window's own `/model` for another's.
- Changelog: 3.5.39, 3.5.40 and 3.5.22 get their PR and merge commit.

## 3.5.40 — 2026-11-05

- **Shipped:** [#53](https://github.com/tattooinmtl/omni/pull/53) · `56648e3` · TattooAI/provider-card · session `0f80b8bc-8a58-48be-8dbb-553cc1b403f2`
- **Fix: `Provider 400: max_tokens must be less than or equal to 4096`.**
  Fetched models got Omni's default output cap (8192) whatever the provider
  allowed, so TokenLab's `allam-2-7b` (4096) refused every message. Models
  are now capped at the output limit the provider reports (TokenLab's
  `max_output_tokens`, OpenRouter's `top_provider.max_completion_tokens`).
  For a model already saved with too high a cap, a 400 that names the limit
  is retried once with it, and the limit is saved, so the conversation goes
  on and the next session doesn't hit it.
- **The provider card.** `/addprovider` and `/connect` open one small window
  over the terminal (the alternate screen, so the conversation behind it is
  untouched). Pick a provider by number or name (configured ones first, then
  presets, then a custom one), fill in the endpoint and the API key (shown
  masked; a saved key is kept unless you type a new one), and Enter. Omni
  loads the model list with that key and shows it numbered, with each
  model's context window, output limit and vision. Type the number (or
  letters to filter) and Enter: Omni sends the model one small request, and
  only switches to it when it answers. A refused key returns to the form
  with the reason; a model that won't answer stays on the list with the
  provider's message. A provider whose models can't be loaded is not kept.
  Esc goes back one step.
- **`/provider <name>` no longer takes the first model A–Z.** With several
  models (TokenLab has 144) it opens the card on that provider's list, the
  current model marked; with none, on its key form. Scripts and piped input
  keep the old behaviour, and the typed forms (`/addprovider <name> <url>
  [key]`, `/apikey`, `/provider add|edit|login`) are unchanged.
- **Tests:** `provider-card` (11) runs the card on a fake keyboard and screen
  against a local TokenLab-shaped server: a custom provider from name to a
  model picked by number (saved, tested, switched), a wrong key (refused,
  nothing kept), `/provider` opening on the list with the current model
  marked, Ctrl+C while the list loads (nothing drawn after), the limit
  parsed from TokenLab's message and others, the retry with the limit, the
  cap on fetched models, list numbering and filtering, form checks, and that
  every card line is the same width with the key masked.

## 3.5.39 — 2026-11-05

- **Shipped:** [#52](https://github.com/tattooinmtl/omni/pull/52) · `6d94014` · TattooAI/omni-audit-review-e49b75 · session `0f80b8bc-8a58-48be-8dbb-553cc1b403f2`
- **The built-in sub-agents ship.** `explorer`, `reviewer` and `tester`
  (README, `/agents`, `spawn_agent`) were never in the repo: `.gitignore`
  ignores `*.md` with a list of exceptions, and `agents/` wasn't on it, so the
  three files lived only on one developer's disk and no install had them.
  They are now tracked (the original definitions, unchanged).
- **Memory no longer saves Omni's own notes as facts.** The automatic
  extractor read every user-role message as the user's words, including the
  ones Omni writes: compaction digests ("[CONTEXT COMPACTED] … Continue the
  task from the recent messages below."), the "[system note]" iteration
  warning, Stop-hook nudges, image labels, goal continuations and the
  malformed-tool-call retry, skill invocations, the learned-skill request,
  and context a prompt hook adds. Each user-role message now says where it
  came from (`core/synthetic.mjs`, kept off the message so strict providers
  never see it, and in the session log so a resumed session knows too).
  Memory keeps only the user's own words: a `/btw` note without its wrapper,
  a skill's arguments, a prompt without the hook's additions. A message you
  typed is kept whole even if it starts like one of Omni's notes; only logs
  written before this change are told apart by how a message starts.
- **The test suite no longer writes into your real memory.** `race-fixes`
  ran without its own `OMNI_HOME`, so every `npm test` added a "cache
  invalidation probe" atom to `~/.omni/agent/memory-atoms.jsonl`. It now uses
  a temp home seeded with 1200 atoms. Existing probe atoms are not removed.
- **Tests:** the atom-cache timing check compares warm calls with cold reads
  instead of a fixed 100 ms budget, which a working cache missed on Windows
  (each call still stats the file). `provider-auto-models` and
  `last-model-exit` retry their temp-folder cleanup instead of crashing the
  suite with EPERM when a process the child started still holds it.
  `agents` asks git (`check-ignore --no-index`, which also catches a rule
  matching a tracked file) that the built-in agents are not ignored;
  `memory` (3 new) builds each note with the code that writes it and checks
  the exact set of atoms extracted, live, from a resumed log, and from an
  old unmarked log, including a typed message that starts with
  "[system note]" and a prompt a hook added a rule to.

## 3.5.38 — 2026-11-05

- **Shipped:** [#51](https://github.com/tattooinmtl/omni/pull/51) · `99c4a86` · TattooAI/vision-fallback · session `439fe57a-0cb0-4c0f-8885-6bdab632b318`
- **Fix: 400 "tool calls with no result" after an image.** When a batch of
  two or more tool calls returned an image, the image went in as a user
  message right after that call's result, splitting the batch's results.
  Strict providers (Reflection's Beam) rejected every later request in the
  conversation. Image messages now follow the whole batch. On the wire, a
  history that is already broken is repaired: each result moves right after
  its call, a call with no result (a turn stopped mid-batch) gets a short
  error result, and a result with no call is dropped. A stuck session works
  again without /clear.
- **Vision fallback.** New images on a model that can't see them go, for that
  one step, to a vision-capable model from your providers (one with a key
  and native tool calls; the active provider's own models first). The next
  step is back on your model. `visionFallback` in settings.json picks the
  model, or `false` turns it off. With no such model, Omni says so once,
  and the "image(s) not sent" warning no longer repeats every step.
- **Fix: the model you switched to is kept after you quit.** `/model` saves
  the new model, but the save that runs at exit used the model Omni started
  with, so quitting wrote the old model back over the choice. The next launch
  was always on the startup model. Exit now saves the model in use.
- **A new provider loads its models.** `/provider <name>` on a provider with
  no models used to stop at "has no models configured — add one with
  /addmodel". It now loads the provider's `/models` list: in a terminal you
  pick one with the arrows; otherwise the first is used. Setting a key
  (`/apikey`, `/provider login`, `/provider apikey`) or adding a provider
  (`/addprovider`, typed or picked) loads the list too, when the provider has
  none yet. With no key, `/provider` says to set one.
- **New preset: TokenLab** (`https://api.tokenlab.sh/v1`, OpenAI-compatible).
- **Fetched models keep what the provider reports.** Where `/models` says so
  (TokenLab's capabilities, OpenRouter's input modalities), a fetched model
  is marked `vision` and gets its context window, so the vision fallback can
  use it. Models labeled image, audio or embedding are left out. A value you
  set yourself is never overwritten.
- **Tests:** `provider-auto-models` (7) runs the real CLI against a fake
  `/v1/models` server: `/provider`, `/apikey` and `/addprovider` each load
  the list, a provider with no key gets the hint, and reported vision and
  context windows are kept.
- **Tests:** `last-model-exit` (2) runs the real CLI with a temp home:
  `/model` then `/exit` keeps the new model; no switch keeps the startup one.
- **Review fixes (vision fallback).** A model qualifies only when the key the
  request sends (the active account's) is set, its provider accepts this
  history (one that needs every reply's reasoning is skipped when a reply has
  none), and its context window holds the request. A failed vision request
  redoes the step on your model without the images instead of ending the
  turn, and it never fails over to another model. A vision-capable model on
  the template or text-tool path, which can't carry images, uses the fallback
  too.
- **Tests:** `vision-fallback` (18): the pairing repair (nothing lost, in
  order), the pick rules, and a real `runTurn` against two mock providers
  with a two-call image batch: with a fallback, without one, with the vision
  provider down, and from the text-tool path.

## 3.5.37 — 2026-11-05

- **Shipped:** [#50](https://github.com/tattooinmtl/omni/pull/50) · `d0322d5` · TattooAI/llama-install-choice · session `439fe57a-0cb0-4c0f-8885-6bdab632b318`
- **Local AI is an install-time choice.** The installer takes `-Llama`, or
  `OMNI_LLAMA` from the one-liner: `none` (the default: nothing), `cpu`
  (the CPU llama.cpp build), `cuda` (CPU plus the CUDA 13.4 build) or `auto`
  (CPU, plus CUDA only when `nvidia-smi` finds an NVIDIA GPU, so a PC without
  one never downloads it). A failed download warns and the install carries on.
  On an Omni too old to have the command, the step is skipped with a pointer
  instead of sending `llama update` to the model as a prompt.
- **`omni llama update [cuda] [--force]`** works from a shell, with no REPL or
  model, and exits non-zero when the build isn't in place. The installer uses it.
- **Review fixes.** `omni llama update cuda` (and `--force`) was rejected: the
  argument split had lost its backslash (`/s+/`), so only a bare `update`
  worked. The installer now checks for the `omni llama` command itself, so a
  3.5.36 install (CUDA pins, no command) is skipped instead of being handed
  `llama update` as a prompt. The `auto` GPU check gives `nvidia-smi` 15
  seconds, then kills its process tree and installs the CPU build only.
- The website's install section gets a matching "Local AI on this PC" choice
  (English and French) that adds `$env:OMNI_LLAMA = "…";` to the command it
  shows, next to the runtime-pack checkbox. The website deploys separately.
- Tests: the installer's real `Resolve-LlamaBuilds` and `Install-LlamaBuilds`
  (from its AST, with `node` and `nvidia-smi` stubbed): each choice, `auto`
  with and without an NVIDIA GPU, both update commands in order, and the
  skip on an old Omni and on 3.5.36. `Test-NvidiaGpu` runs against fake
  `nvidia-smi` scripts: one that names a GPU, one that fails, and one that
  hangs (it gives up in 2 s). `llama-spark` checks that `update cuda --force`
  reaches the update with both arguments.

## 3.5.36 — 2026-11-05

- **Shipped:** [#49](https://github.com/tattooinmtl/omni/pull/49) · `0065bc6` · TattooAI/llama-cuda · session `439fe57a-0cb0-4c0f-8885-6bdab632b318`
- **CUDA is a third local backend, next to CPU and Vulkan.** `/llama update
  cuda` installs llama.cpp b12125 built for CUDA 13.4, plus its CUDA runtime
  (cuBLAS, cudart), into `server-cuda/` beside the CPU build. Both archives
  are pinned to the official ggml-org release and checked against GitHub's
  SHA-256. CUDA 13.4, not 12.4, because RTX 50-series cards (Blackwell,
  compute 12.0) have native kernels only from CUDA 12.8 on; it needs NVIDIA
  driver 580 or newer. After installing, Omni runs `--list-devices` and
  either names the GPU it found or says to check the driver.
- `/llama start <model> cuda`, `/llama spark cuda` and `/hardware set
  localBackend cuda` run on the GPU with every layer offloaded. A `cuda`
  start with no CUDA build installed falls back to CPU and says to run
  `/llama update cuda`. `/llama status` shows the CUDA build too.
- The hardware scan now recommends `cuda` for an NVIDIA card with 6 GB of
  VRAM or more (an RTX 5060 Ti 8 GB gets it), and `vulkan` for other GPUs.
  The profile schema moves to 3, so every install rescans once.
- llama-server now starts from its binary's own folder, so each build loads
  its own ggml DLLs.
- **Review hardening.** Automatic starts (the `local` provider waking the
  server, `/llama default`) now use the saved or recommended backend instead
  of always CPU. CUDA is recommended only where a CUDA build is pinned
  (Windows x64); elsewhere an NVIDIA card gets Vulkan. With several GPUs the
  one with the most VRAM decides. `llama.cudaBinDir` is honoured everywhere,
  recovery included. A `cuda` start on a split-CPU-only install falls back
  to `llama-server-cpu`. Startup no longer "recovers" a folder that a live
  update is swapping; the update lock gets a heartbeat, so a long CUDA
  download keeps it, and only a lock untouched for 5 minutes counts as
  stale. An unknown build variant is refused instead of installing CPU.
  `/llama status` probes each binary once for 10 s instead of twice for
  60 s. The extension guide lists `cuda`.
- Tests: the CUDA pin (two archives, one tag, full hashes), `listDevices`
  with and without a GPU, `binaryFor` picking `server-cuda/` and falling
  back to CPU, full offload on cuda, `cuda` in `/llama-start`, a two-archive
  install unpacking into one folder, `gpuBackendFor`, and an RTX 5060 Ti
  profile getting `cuda`.

## 3.5.35 — 2026-11-05

- **Shipped:** [#48](https://github.com/tattooinmtl/omni/pull/48) · `90a2bc7` · TattooAI/omni-llama-spark-26-877939 · session `439fe57a-0cb0-4c0f-8885-6bdab632b318`
- **Spark X2.6 4B is the official local model.** A bare `/llama start` loads
  it from `C:\models` when `llama.defaultModel` is unset or names a file that
  is gone. `/llama spark [high|low|none]` starts it directly. Omni prefers the
  Q4_K_M quant (66.6 prompt / 11.6 generate t/s on the 5700U, against 34.4 /
  7.5 for Q8_0) and falls back to Q8_0.
- **Spark launch profile.** The model card's sampling, its thinking budget
  (`high` / `low`, or reasoning off for `none`, because the template raises on
  any other level), flash attention, a q8_0 KV cache (5.3 → 9.3 t/s at 8k
  tokens of context), prompt threads on every logical core,
  a 1 GB prompt cache, and a 32k context under `contextSize: "auto"`.
  `llama.think` sets the default level (low). `llama.extraArgs` still wins.
- **llama.cpp b12125, pinned and verified.** The b8996 in `server/` can't load
  Spark ("failed to load model"). `/llama update` downloads the official
  `ggml-org/llama.cpp` b12125 Windows CPU build, checks its SHA-256, proves the
  new `llama-server.exe` reports build 12125, then swaps it in and keeps the
  old folder as `server.old/`. `/llama start` refuses a model whose profile
  needs a newer build and points at `/llama update`. `/llama status` shows the
  installed build. `/llama bench` runs llama-bench on the default model.
- **Language guard: no Chinese, Japanese or Korean from local models.** Spark
  drifted into Chinese past about 12k tokens of context. When Omni starts a
  model, it now reads the GGUF vocabulary and bans every token whose bytes
  can begin a CJK character (UTF-8 lead bytes E3–EF; 35,823 tokens for
  Spark). The ban rides on every request as `logit_bias`, so the model cannot
  write those scripts at all. English, French accents and emoji are
  unaffected. Checked live: told in French to answer in Chinese, Spark wrote
  Chinese without the guard and none with it, at the same ~13 t/s. The list is cached in `agent/cache/`. The local-model prompt also
  says to answer in English, or in French when the user writes in French.
  `llama.languageGuard: false` turns the guard off.
- **Review hardening.** The guard also bans supplementary-plane ideographs
  (F0 A0–BF; emoji stay), says "language guard is OFF" when it can't read a
  vocabulary instead of silently skipping, and keys its cache on a hash of the
  GGUF header so two models never share a ban list. A late exit from a
  stopped server no longer wipes its replacement's guard and status; a start
  that times out stops its server; a build that won't report its version is
  refused for Spark instead of assumed new enough. `/llama restart` and
  `/llama spark` wait for the old server to free the port, and `/llama spark`
  does nothing when the same model and level are already running. Updates
  take a lock per folder, recover a swap that died halfway, give up on a
  stalled download after 10 minutes, and name split backend binaries
  (`llama-server-vulkan.exe` …) left in `server.old/`. `/llama status`
  reports the build of the binary that actually runs. `/llama bench <name>`
  errors on an unknown name instead of benchmarking the default. A stale
  `defaultModel` that matches several files falls back to Spark.
- Tests: `llama-spark` covers profile matching, quant preference, the Spark
  flags and thinking levels, the default-model fallback, thinking levels in
  `/llama-start`, `--version` parsing for both build formats, and the update
  path (swap with backup, wrong-build refusal, checksum mismatch, and a
  retried version probe: the first run of a freshly unpacked exe can stall
  while antivirus scans it, which once made `/llama update` refuse a good build).
  `language-guard` covers the GPT-2 byte decoding, the token classifier on
  CJK, French, emoji and byte-fallback tokens, and that the guard's fields
  reach chat and completion request bodies only for the server that set them.

## 3.5.34 — 2026-10-26

- **Shipped:** [#46](https://github.com/tattooinmtl/omni/pull/46) · `de4ab2d` · TattooAI/security-audit · session `d270c228-682c-48d9-a9bf-4dc8347bc185`
- A security audit against SQL injection, XSS, path traversal, auth bypass,
  insecure deserialization, command injection, weak cryptography, input
  validation and exposed secrets. Four real problems, all fixed here:
- **`git_clone` could run a command.** Its URL check threw inside a `try`
  whose `catch` swallowed everything, so any string reached `git clone`,
  including `--upload-pack=<command>`, which git runs. Now only https, ssh,
  git and `user@host:path` URLs are accepted, anything starting with `-` is
  refused, and `--` goes before the URL.
- **Command tools ignored your shell setting.** `run_test`, `start_process` and
  `test_coverage` run commands the model writes, but each had its own
  permission, so `/perm run_shell ask` left them running anything silently.
  They now follow `run_shell` unless you set them yourself.
- **API keys reached the model in tool results.** A `.env` the agent read, or a
  page that printed a key, went to the model as-is, where a prompt injection
  could tell it to send the key somewhere. Tool results are now redacted
  first: the known key formats, and the exact keys you have configured
  (provider keys, account keys, `OMNI_*_KEY` variables), so formats no pattern
  knows are caught too.
- **The neural view had an XSS.** The tooltip put a node's folder, card type,
  atom type and status into the page unescaped, and memory atoms can come
  from web pages the agent read. They are escaped now, and the page is served
  with a Content-Security-Policy that lets it talk only to its own server, so
  nothing that slipped through could send your memories elsewhere.
- Already covered, no change: no SQL anywhere (data is JSON files), the HTML
  export escapes everything, every file tool resolves paths inside the
  workspace with a symlink check, `where_is`/`lint_check` validate what reaches a
  shell, the web tools refuse private addresses on every redirect hop,
  downloads are SHA-256 checked, and the router's `pickle` model is only ever
  written by Omni itself.
- Tests: `security-audit` covers the git_clone URLs, the command tools'
  permissions, key redaction (pattern, configured key, env key, ordinary text
  untouched), the escaped tooltip and the CSP header.

## 3.5.33 — 2026-10-26

- **Shipped:** [#45](https://github.com/tattooinmtl/omni/pull/45) · `858120d` · TattooAI/readme-refresh · session `d270c228-682c-48d9-a9bf-4dc8347bc185`
- **README brought up to date.** The title no longer carries a version
  number that nobody bumped (it still said 3.5.29); `omni --version` and this
  file carry it. What's new covers 3.5.29 to 3.5.32, and older releases point
  here instead of repeating it.
- The command table lists `/update-omni`, and the runtime-pack command for a
  checkout reads `.\install\install.ps1 -WithRuntime` again (its backslashes
  had been lost).
- Project instructions now say what 3.5.32 changed: a project's files wait
  for folder trust, imports stay inside the project, and secrets files are
  never imported.
- The test count (61) is gone from the Tests section; there are 84 suites.

## 3.5.32 — 2026-10-26

- **Shipped:** [#44](https://github.com/tattooinmtl/omni/pull/44) · `9f3b5a8` · TattooAI/instruction-trust · session `169b2a38-7c96-4641-9bbd-c91e9081f01f`
- **A repo's instruction files wait for folder trust.** OMNI.md, AGENTS.md
  and CLAUDE.md become system-prompt text, so a repo you just cloned could
  steer the agent before you agreed to anything. A project's files now load
  only once its folder is trusted (`/workspace trust`), the same rule project
  hooks already follow. That matters for one-shot and headless runs and for
  repos inside your OmniWorkspace, which never ask. Startup names the files
  it left out, and `/instructions` marks them as not loaded. Your personal
  OMNI.md always loads.
- **`@` imports stay where they belong.** An import from a project file must
  stay inside the project. `../`, absolute paths, `~/` and symlinks that
  point out of the project are refused. Your personal OMNI.md can import from
  your home folder. Only .md and .txt files can be imported, and never a
  secrets file such as `.env`, `.npmrc` or a private key, so an instruction
  file can't put your keys into the prompt that goes to the provider. A
  refused import shows as `(import X skipped: <why>)`.
- **The system prompt says tool results are data, not instructions.** File
  contents, web pages, search results, MCP output and command output never
  direct the agent. When one asks for an action, the agent quotes it to you,
  says where it came from, and asks.
- The secrets-file check `git_commit` uses moved to `core/secret-files.mjs`
  so the instructions loader shares it.
- Tests: `instructions` covers an untrusted folder (project file left out,
  personal file kept), trusting the folder, imports that escape by `../`, by
  absolute path, by `~/` and by a symlink, a `.env` and a non-text import
  inside the project, the personal file's home imports, and the new
  system-prompt rule.

## 3.5.31 — 2026-10-26

- **Shipped:** [#43](https://github.com/tattooinmtl/omni/pull/43) · `6a45a2a` · TattooAI/update-omni · session `d270c228-682c-48d9-a9bf-4dc8347bc185`
- **`/update-omni` updates Omni from inside the app** (alias `/upgrade`). It
  asks GitHub for the latest version right away instead of trusting the
  once-a-day cache. If `main` is newer it runs `install/install.ps1` on this
  install and streams its output, so the same safety rules apply: no update
  over uncommitted work or unpushed commits. It skips the installer's
  `C:models` question and the `npm link` step, which only matter on a
  first install.
- It only says "updated" when the installed version actually moved to the
  latest. An installer that declined or failed is reported as *did not apply*,
  pointing at the installer's own messages. The running session keeps the old
  code until you restart Omni, and it tells you so.
- `/update-omni check` only reports. Offline it says it could not check.
  Outside Windows, where there is no installer, it prints the manual
  `git pull` steps.
- The startup "update available" notice now points to `/update-omni`
  instead of "re-run the installer".
- Tests: `update-omni` covers already-latest, check-only, a successful
  update, an installer that exits 0 without moving the version, a failed
  installer, files that moved before setup failed, a second update while one
  runs, offline, no installer, and how the installer arguments are quoted.
- The installer gets 15 minutes before it is stopped, so a stalled download
  can't hang the app.

## 3.5.30 — 2026-10-26

- **Shipped:** [#37](https://github.com/tattooinmtl/omni/pull/37) · `897ec9a` · TattooAI/reflection-reasoning-echo · session `mvs_7f08f91d50584929a32315c1e41e4870`
- **Reasoning is now sent back to providers that require it.** Reflection's
  Beam models reject a request whose earlier assistant messages lost their
  reasoning — *"Missing required parameter: 'messages[2].reasoning_content'.
  This model needs the reasoning of every earlier assistant message"* — so
  every turn after the first failed with a 400. The harness folded the
  reasoning into `<think>` tags for display and then threw it away; the raw
  text is now kept on the message and echoed back on the wire.
- The echo is **opt-in per provider** (`echoReasoning: true`), because
  `reasoning_content` is not part of the OpenAI chat spec and a strict
  provider validator can reject an unknown field. Every other provider has it
  stripped before the request leaves, and the strip happens at the wire
  rather than in history, so switching providers mid-session keeps the
  reasoning available.
- Compaction is unaffected: it replaces the dropped middle with a *user*
  digest message, and the kept tail keeps the reasoning it already had.
- A conversation started before this change has no stored reasoning to send
  back, and an empty `reasoning_content` does not satisfy the requirement
  either — so such a request now fails with a plain explanation and the way
  out (`/clear`) instead of the provider's bare 400.
- The two text-tools rebuilds of an assistant tool-call message (provider
  `flattenToolMessages`, agent `messagesWithTextTools`) now carry the
  reasoning through too, so a `nativeTools: false` setup doesn't lose it on
  every tool turn and trip the refusal above.
- Tests: `reasoning-stream` pins the raw reasoning on the message, the echo
  for a provider that asks for it, and the strip for every provider that
  does not.

## 3.5.29 — 2026-10-23

- **Shipped:** [#42](https://github.com/tattooinmtl/omni/pull/42) · `b8bae81` · TattooAI/learning-reach · session `e67d2934-ff4d-4b06-a966-28bfb85e2987`
- Phase 4 of the harness parity plan (learning and reach) and the `/tree`
  view left from phase 3.
- **Learned skills.** After a run of 8+ tool calls that passed `self_review`
  (or a `/goal` that completed), the REPL offers to save how it was done.
  - The agent drafts the skill with the new `skill_create` tool, and you
    approve, decline or reply with changes.
  - Skills are stored in `<HOME>/skills/learned/<name>/SKILL.md` and load as
    slash commands at startup. A bundled skill wins a name clash, and a learned
    skill can never take a built-in command, template or bundled skill name.
  - Uses are counted (a `/command` or `invoke_skill`), and weight halves
    every 30 days without use, with a 14-day grace period. A faded skill
    leaves the prompt, `find_skill` and the `/` menu but still runs by name.
  - `find_skill` tags them `[learned, used N×]`. `/learned [forget <name>]`.
- **Local scheduler.** `/schedule add <daily HH:MM|weekdays HH:MM|weekly
  <day> HH:MM|hourly|every Nm|Nh> [--mode m] [--model m] [--agent a] <prompt>`,
  plus `/schedule`, `remove <id>` and `run <id>`.
  - Jobs live in `<HOME>/schedule.json`. On Windows each is registered with
    Task Scheduler as `\Omni\<id>` running `omni schedule run <id>`;
    elsewhere Omni prints the crontab line.
  - A run is a headless Omni in the job's folder. Results go to
    `<HOME>/inbox/` with a Windows notification (WinRT toast through
    PowerShell, no module), and a failed run still leaves an entry.
  - `/inbox [clear]` shows them, and the REPL mentions unread results at
    startup. `omni schedule list|run <id>|run-due` for other runners;
    `OMNI_SCHEDULER=none` and `OMNI_NO_TOAST=1` turn the system parts off.
- **RPC mode.** `omni --rpc`: one JSON object per line each way, with the
  terminal UI on stderr.
  - Methods: `prompt` (queued, replies with `{stop, result, session}`),
    `steer`, `abort`, `command`, `status`, `set_mode`, `set_model`, `confirm`,
    `answer`, `exit`.
  - Events: `ready`; the stream-json session events; `confirm` for tool
    approvals; `question` for `ask_user`.
  - Checkpoints work as in the REPL. The model chosen isn't saved as the
    next session's.
- **`/tree`** links this folder's logs by their `forked_from` /
  `resumed_from` records into a tree, marks where you are, lets you pick one
  to continue, and draws the branches as edges in the neural view.
- **Extension API.** Extensions can export `commands` (a returned string
  goes to the agent as a prompt) and `statusItems` (short text in the status
  bar).
  - Built-ins always win a name clash, and a bad entry is reported and
    skipped. A hot reload replaces what the extension added.
  - `/help` lists them under Extensions. Documented in `docs/EXTENDING.md`.
- **Router training data.** `/route learn [--all]` labels each prompt you
  typed `coding` or `assistant` by what the agent did next. Rewound turns,
  notes and sub-agent logs are skipped, and duplicates are dropped.
  - It writes `router/data/sessions.jsonl` (gitignored), which
    `router/train.py` and `router/train_intent_model.py` now read on top of
    the seed.
- Tests: `skill-learn` (8), `scheduler` (10, including a real `omni schedule
  run` through a child Omni against a mock provider), `session-tree` (5),
  `ext-api` (6), `rpc` (9, driving `omni --rpc`: events, a tool approval
  accepted and refused, an `ask_user` answer, commands, errors, exit) and
  `router-data` (4).

## 3.5.28 — 2026-10-23

- **Shipped:** [#41](https://github.com/tattooinmtl/omni/pull/41) · `118c390` · TattooAI/agents-worktrees · session `e67d2934-ff4d-4b06-a966-28bfb85e2987`
- **Named sub-agents.** Markdown definitions in `agents/` (shipped),
  `<HOME>/agents/` (personal) and `.omni/agents/` (project; replaces a shipped
  one of the same name) with frontmatter `description`, `tools`, `readonly`,
  `model` and `isolation`; the body is the agent's role.
  - Ships `explorer` (read-only, maps code), `reviewer` (read-only, ends with a
    VERDICT line) and `tester` (writes and runs tests, on its own branch).
  - `spawn_agent` takes `agent:"<name>"`. The agent is offered only its tools
    (`runTurn` gained `allowedTools`), and its permissions are the parent's
    narrowed: a parent `deny` stays a deny and an `ask` stays an ask.
    Read-only agents get the plan-mode read set minus `spawn_agent`.
  - `spawn_agent`'s description lists the available agents. `/agents
    [reload]` shows them and the sub-agents running now.
  - `omni -p --agent <name>` runs one headless (an agent run is never routed
    to a persona, which would replace its role).
- **Worktree isolation.** `spawn_agent` with `isolation:"worktree"` (or an
  agent defined that way) creates a git worktree on a new `omni/agent-…`
  branch under `<HOME>/worktrees/<project>/` and runs the agent there as a
  headless Omni (`--mode accept-edits`, or plan if you are in plan mode). Its
  log is marked as a sub-agent's. When it finishes, its changes are committed
  on the branch and `agent_status` lists the files.
  - Omni's file tools resolve paths against the one process's working folder,
    which is why a worktree agent runs as its own process.
  - New `merge_agent({id})`: `self_review` checks the branch diff against the
    task the agent was given. The branch merges (`--no-ff`) only on
    `VERDICT: CLEAN` or `MINOR`; otherwise the findings come back and nothing
    changes (`force:true` merges anyway). A merge conflict is aborted cleanly.
    `action:"discard"` drops the branch. Either way the worktree and branch are
    removed.
  - It needs a git repo with a commit, and starts from your last commit
    (`spawn_agent` says so when you have uncommitted changes).
  - `self_review` can now review a given diff instead of taking one from git.
- Tests: `agents` (12: loading and precedence, read-only and narrowed
  permissions, role prompt, catalog, a read-only agent offered only read tools
  against a mock provider, unknown agent, the worktree requires a repo, a real
  worktree run through a child Omni with the branch checked, merge on CLEAN
  with worktree and branch removed, refusal on BLOCKERS then discard, no merge
  for shared agents). `headless` covers `--agent` parsing.

## 3.5.27 — 2026-10-23

- **Shipped:** [#40](https://github.com/tattooinmtl/omni/pull/40) · `1a88abe` · TattooAI/headless-templates · session `e67d2934-ff4d-4b06-a966-28bfb85e2987`
- **Headless mode.** `omni -p "…"` (or `--print`) with `--output text|json|stream-json`
  (`--output-format` works too) and `--max-turns N`.
  - With `json` or `stream-json`, stdout holds only JSON: every line the
    terminal UI prints is sent to stderr instead.
  - `json` prints one result object: `ok`, `stop`, `result`, `error`, `session`
    code, `model`, `mode`, `turns`, `toolCalls`, `usage`, `durationMs`.
  - `stream-json` prints an `init` event, then `user`, `assistant` (with parsed
    `toolCalls`), `tool_result` and `error` events as the session log is
    written, then the same result.
  - With `-p` and no prompt, the prompt is read from stdin.
  - Exit codes: 0 done, 1 error (no API key, provider failure, a hook blocked
    the prompt, unhealthy model, no prompt), 3 hit `--max-turns`. One-shot runs
    used to exit 0 on every failure.
  - Headless runs never stop for the folder-trust prompt. Skills and prompt
    templates work as the prompt.
  - `runTurn` now returns `{ stop: "done" | "error" | "aborted" | "max_turns" }`,
    and takes a `turnLimit` that wins over a routed persona's own iteration
    budget, so `--max-turns` is exact even when the router picks a persona.
  - stream-json events go out in order and only once their record is in the
    session log, so the stream never reports anything `--resume` won't have.
    If the log can't be written, the run ends as an error (exit 1) saying
    how many records were lost.
  - `/omnibots` in json mode ends with a result object like any other run.
- **Prompt templates.** Markdown files in `.omni/commands/` (project) and
  `<HOME>/commands/` (personal) become slash commands; a subfolder gives a
  `folder:name` prefix.
  - The body is the prompt, with `$ARGUMENTS`, `$1`…`$9` (quotes keep words
    together) and `@path` (the file's contents, only inside the workspace, up
    to 50 KB, and only that much is read from disk). Without a placeholder,
    arguments are appended.
  - Frontmatter `description` and `argument-hint` show in the `/` menu.
  - Precedence: project over personal; built-in commands over templates over
    skills. A template goes through hooks, plan mode and the router like typed
    text.
  - `/templates [reload]` lists them and flags one hidden by a built-in.
- **Fixed:** a one-shot run saved its model as the "last good" model on exit,
  so `omni --model x "…"` (even with a provider that has no key) changed
  which model the next interactive session started on.
- Tests: `headless` (14, spawning the real CLI against a mock provider: json,
  stream-json event order, stdin prompt, `--max-turns` exit 3, missing key exit
  1 and the last-model regression, no prompt, bad flag, a template run,
  `--max-turns` over a persona budget, `/omnibots` result, stream ordering and
  failed writes) and
  `templates` (8: loading and precedence, placeholders, an 8 MB `@file` cut
  at 50 KB, `@file` limited to the
  workspace, routing, `/templates`).

## 3.5.26 — 2026-10-22

- **Shipped:** [#39](https://github.com/tattooinmtl/omni/pull/39) · `7d825a2` · TattooAI/safety-controls · session `e67d2934-ff4d-4b06-a966-28bfb85e2987`
- Phase 2 of the harness parity plan: safety and controls, plus sessions.
- **Permission modes.** `default`, `accept-edits`, `plan` and `auto`, cycled
  with Shift+Tab (caught before readline, so it doesn't also tab-complete) or
  set with `/mode`, `/plan [prompt]`, `--mode`, or `settings.permissionMode`.
  The prompt box shows the mode, and a note in the system prompt tells the
  model. No mode overrides a `deny`; `auto` still asks for high-risk shell
  commands and `create_tool`, and `/mode auto` confirms first. The mode is
  process-wide, so sub-agents spawned in plan mode are read-only too.
- **Plan mode.** Only reads, searches and single read-only shell commands run
  (no chaining or redirection); edits, writes, other commands, unknown
  extension tools and `mcp` are refused with a message telling the model to
  plan instead. The new `exit_plan_mode` tool shows the plan and asks you:
  implement, implement with accept-edits, keep planning, or type changes. An
  approved plan's steps are added to `project_todo`. The first prompt sent in
  plan mode offers to load the brainstorming skill.
- **Checkpoints and `/rewind`.** Before a turn first changes something, the
  workspace is snapshotted into a shadow git store in
  `agent/checkpoints/<project>/` (never the project's own `.git`; works in
  folders that aren't repos; `.gitignore` and `node_modules/` etc. skipped;
  catches shell-made changes too). `/rewind` restores files, the conversation
  (and puts the prompt back in the box), or both; a rewind snapshots first so
  it can be undone. One failure (no git, a folder too large for 30 s) turns
  checkpoints off for the session with one warning. `"checkpoints": false`
  turns them off.
- **Session codes.** Every conversation has a code
  (`omni-session-<time>-<folder>`), derived from its log name so old sessions
  have one too. `omni --resume <code>` and `/resume <code>` work from any
  folder. `/status` shows the code and Omni prints it on exit. Search hits
  and the `/resume` list show codes.
- **`/fork`** continues in a copy and leaves the original log untouched.
  **`/export [md|html|json] [file]`** writes the conversation, with the HTML
  a single page with no external fonts, scripts or links, escaped, and in
  light and dark. **`/clear`** now starts a new log, so the cleared
  conversation stays resumable whole.
- The log now records rewinds (`{type:"rewind", keep}`). Resume, fork and
  export apply them, and resume/fork copy only the messages still in effect,
  so a log always replays to what you saw.
- **Fixed: `ask_user` never reached the user.** The tool looked for
  `ctx.askUser`, which the REPL never set, so every question got "no
  interactive user". The REPL now asks in the prompt box, with numbered
  options.
- **Fixed:** two sessions started in the same millisecond (parallel
  sub-agents) shared one log file.
- Tests: `permission-mode` (17, including plan-mode refusal and
  `beforeMutation` inside a real `runTurn`), `checkpoints` (10, a real shadow
  store: edits, deletions, new files, CRLF byte-for-byte, undo, `/rewind`
  both/code-only) and `session-tools` (11: codes across folders, fork,
  resume into a used session, md/html/json export, `/clear`).
  `session-picker` now expects codes in search hits.

## 3.5.25 — 2026-10-22

- **Shipped:** [#38](https://github.com/tattooinmtl/omni/pull/38) · `df48c25` · TattooAI/claw-code-harness-audit-74f6c1 · session `e67d2934-ff4d-4b06-a966-28bfb85e2987`
- Phase 1 of the harness parity plan (Claude Code, Hermes Agent, Pi).
- **Project instructions.** Omni now follows `OMNI.md`, or an existing
  `AGENTS.md` / `CLAUDE.md`, from the repo root down to the cwd, plus
  `~/.omni/agent/OMNI.md` for personal rules. One file per folder, deeper
  wins, `@path` lines import other files, 40 KB cap in total. The rules sit in
  the session-context block so the per-turn persona swap keeps them, and
  sub-agents get them too. New: `/init` (the agent writes an OMNI.md),
  `/instructions [reload|add <rule>]`. Each file shows up as a node in
  `/neuralview`.
- **Hooks now run.** `hooks/scan-now.json` was declared in `omni.config.json`
  but nothing executed it. `src/core/hooks.mjs` runs hooks at SessionStart,
  UserPromptSubmit, PreToolUse, PostToolUse, PreCompact, Stop and
  SubagentStop, from settings, hook files, a trusted project's
  `.omni/hooks.json`, and extensions (`hooks` export). Command hooks use the
  Claude Code contract (JSON on stdin, exit 2 blocks, JSON or text on
  stdout). A Stop hook can send the agent back to work up to 3 times a turn.
  PreToolUse runs after the permission gates, so it can only tighten them.
  New: `/hooks`, `OMNI_NO_HOOKS=1`. Documented in `docs/EXTENDING.md`.
- **Forge digest compaction.** Auto-compaction and `/compact` used to keep only
  the first request and a tool list, losing every decision. A model now writes
  a summary under fixed headings (goal, decisions, files, done, open, errors),
  optionally on a cheaper model (`settings.compaction.model`). It falls back to
  the old digest on local models (unless configured), on errors, or on an
  empty reply. Memory atoms are extracted from the dropped turns first, a
  PreCompact hook can cancel or add focus, and `/compact` takes a focus text.
- **Fixed `/resume` and `--resume`.** Both restored the newest log in the
  folder, which is the session Omni creates at startup (or a sub-agent /
  self_review log), so they brought back almost nothing. Sessions now record
  their kind, the running session is excluded, `/resume` opens a picker (or
  takes a number, an id, or `latest`), replaces the conversation instead of
  appending to it, and copies it into the running log so a later resume gets
  the whole history.
- **Session search.** New `session_search` tool and `/history <words> [--all]`:
  BM25 over past prompts and answers in this project or all projects, at most
  two hits per session, with a `/resume` id for each.
- README header now shows the current version (it still said 3.5.5).
- Tests: `instructions` (14), `hooks` (16, including PreToolUse deny/rewrite,
  PostToolUse notes and the Stop loop inside a real `runTurn`), `compaction`
  (9, including a summary over the wire on the configured cheap model) and
  `session-picker` (12, including the `--resume` regression). The shared
  `tests/_mock-provider.mjs` lets fetch's keep-alive sockets close before a
  suite exits, because Node 24 on Windows aborts otherwise
  (`UV_HANDLE_CLOSING`).

## 3.5.23 — 2026-10-20

- **Shipped:** [#36](https://github.com/tattooinmtl/omni/pull/36) · `65f4115` · TattooAI/reflection-provider · session `mvs_7f08f91d50584929a32315c1e41e4870`
- **Reflection AI** ships as a first-class provider. `Beam-1.0-501B-A23B` is a
  1M-context model that reasons on every request, so Omni keeps the standard
  `reasoning_effort` parameter against `https://api.reflection.ai/openai/v1`
  instead of skipping it. Set the key with `/apikey reflection <key>`,
  `OMNI_REFLECTION_KEY`, or Reflection's own `REFLECTION_API_KEY`; switch with
  `/provider reflection`. The model ships with the context window Reflection
  documents (1,048,576) and its own default output cap (32,768), well under
  the provider's 131,072 ceiling.
- Tests: `provider-keys` pins the provider's endpoint, model id, context window,
  output cap, and the `REFLECTION_API_KEY` alias — live at runtime, never
  written to `settings.json`.
- One thing to know: Reflection reasons on every request, and `/effort off`
  only omits the parameter — so the server applies its own default of `max`,
  the most expensive tier. Use `/effort low` to actually scale it down.

## 3.5.22 — 2026-10-19

- **Shipped:** [#35](https://github.com/tattooinmtl/omni/pull/35) · `e256d94` · TattooAI/installer-ignore-untracked · session `e47ed03a-177f-4114-b238-4d94d0d7923a`
- The installer no longer refuses to update because of an untracked folder
  in the install directory. Its local-changes check used
  `git status --porcelain`, which lists untracked files too, so one side
  folder printed "1 uncommitted change(s) - NOT updating" and left the
  install at 3.5.19 while main was at 3.5.21. Only changes to tracked files
  block the update now; the fast-forward itself still refuses to overwrite
  an untracked file.
- `rea-main/` (the next-gen Omni, developed in the install directory) is
  gitignored.
- Tests: `website-version` checks the installer's local-changes test
  ignores untracked files.

## 3.5.21 — 2026-10-19

- **Shipped:** [#34](https://github.com/tattooinmtl/omni/pull/34) · `17b1bb7` · TattooAI/minimax-flash-preview-default · session `e47ed03a-177f-4114-b238-4d94d0d7923a`
- minimax.io now offers exactly two models: `minimax.io/m3` (MiniMax-M3)
  and `minimax.io/m3.1-flash` (MiniMax-M3.1-Flash). MiniMax-M3.1-Flash-Preview
  is removed: the released M3.1 Flash replaces it. A saved Preview entry is
  pruned on load, and a default or last-used model that pointed at it
  moves to `minimax.io/m3.1-flash`.
- Tests: `minimax` pins the shipped minimax.io list to those two ids,
  checks that the live list (still carrying M2.x) filters down to them,
  and covers the Preview's migration.

## 3.5.20 — 2026-10-19

- **Shipped:** [#33](https://github.com/tattooinmtl/omni/pull/33) · `b855379` · TattooAI/minimax-m3-1-flash-f1cbda · session `e47ed03a-177f-4114-b238-4d94d0d7923a`
- **MiniMax-M3.1-Flash** ships as `minimax.io/m3.1-flash`, the MiniMax
  default (1M context, 128000 output cap, image input, 200 tool iterations).
  Checked live against api.minimax.io before adding: it is listed by
  `/v1/models`, chats, makes tool calls, reads images, and 400s above the
  same 524288 output ceiling as M3.
- **Models before M3 are gone.** MiniMax is discontinuing M2, M2.1, M2.5,
  M2.7 and their `-highspeed` variants. `/getmodel minimax` no longer lists
  them, and saved entries are removed on load; a default model that pointed
  at one moves to `minimax.io/m3.1-flash`. M3 and M3.1-Flash-Preview stay.
- `/getmodel` no longer saves a second entry for a model that is already
  configured under another key (`minimax.io/MiniMax-M3` beside the shipped
  `minimax.io/m3`). Existing duplicates of a shipped MiniMax model fold
  back into the shipped key on load, keeping its health status. The
  last-used model follows a folded or retired key instead of being cleared.
- Reasoning that a provider streams in `reasoning_content` (M3.1 Flash,
  DeepSeek-style APIs) was dropped: nothing showed while the model
  thought, and `/thinking last` was empty. It now goes through the same
  `<think>` handling as M3's inline reasoning: collapsed or shown live,
  kept for `/thinking last`, and stripped from history.
- Tests: `minimax` covers the new model, the pre-M3 cut-off, pruning,
  default re-pointing and duplicate folding; new `reasoning-stream` covers
  `reasoning_content` before an answer, before a tool call, and alone.

## 3.5.19 — 2026-10-13

- **Shipped:** [#32](https://github.com/tattooinmtl/omni/pull/32) · `2372395` · TattooAI/omni-local-skill-index · session `fc4bcfdc-fdbf-4797-a8a9-2b8f33610bd4`
- A personal skill index (an add-on such as brain-skills) can now be set in
  your own `agent/settings.json` as `"skillIndex": "<path>"`, which wins
  over the shipped default in `omni.config.json`. Before, the only place
  was `omni.config.json` itself, and editing it left the install folder
  with a local change, so the installer refused to update it.
- The runtime pack treats rg / fd / jq that an older Omni left in `vendor/`
  as already available: `/runtime` shows "already in vendor/ (from an
  older Omni)" and `/runtime install` skips them, instead of warning that
  it won't overwrite a file it didn't install. Naming the part explicitly
  still refuses, with the same "move it out first" message.
- Tests: `skill-index` covers the settings override and that a missing or
  blank value leaves the shipped one alone; `runtime-pack` covers files
  already in `vendor/`.

## 3.5.18 — 2026-10-13

- **Shipped:** [#31](https://github.com/tattooinmtl/omni/pull/31) · `2c00a97` · TattooAI/omni-runtime-installer-guard · session `fc4bcfdc-fdbf-4797-a8a9-2b8f33610bd4`
- Fixed: installing with the runtime option on an Omni that didn't update
  sent `runtime install` to the model as a chat prompt. The installer
  always comes fresh from GitHub, but local changes in the install folder
  stop the update, and Omni before 3.5.17 has no `runtime` command, so
  `omni runtime install` ran as a one-shot prompt. The installer now skips
  the pack on such an install and says to update first, then run
  `omni runtime install`.
- Fixed: the installer's runtime messages read `<install>endor` — a `\v`
  in the path had become a control character.
- Tests: `installer-runtime` runs the real `Install-RuntimePack` from
  `install.ps1` against a fake pre-3.5.17 install (skipped, nothing run) and
  a current one (runs `omni runtime install`), and checks shipped text
  files for stray control characters.

## 3.5.17 — 2026-10-13

- **Shipped:** [#30](https://github.com/tattooinmtl/omni/pull/30) · `fdc082a` · TattooAI/omni-runtime-pack · session `fc4bcfdc-fdbf-4797-a8a9-2b8f33610bd4`
- New optional runtime pack: portable tools Omni's features use, installed
  into Omni's own `vendor/` folder with no admin rights and nothing
  system-wide. ffmpeg + ffprobe 9.0.2 (video understanding), ripgrep 15.2.0
  (fast search / replace / security scan), fd 10.5.0 (`find_files`), jq 1.8.2,
  and on request language servers (TypeScript 7 + Pyright, for `lsp` and
  `rename_symbol`). Each download is pinned to a release and checked against
  the SHA-256 GitHub publishes for it before anything is unpacked; a
  mismatch installs nothing.
- `/runtime` shows each part, what it unlocks and whether it is installed
  (in the pack or already on the PC); `/runtime install` adds ffmpeg,
  ripgrep, fd and jq, skipping any the PC already has; `/runtime install
  lsp|all|<names>` and `/runtime remove <name>`. Same as `omni runtime …`
  outside the REPL. Other platforms get their package-manager command.
- The installer takes `-WithRuntime`, or `$env:OMNI_RUNTIME = "1"` before the
  one-liner; a failed download warns without failing the install. The
  website's install section has an "Include the optional runtime pack"
  checkbox that switches the command.
- Safety: a download is capped at its catalog size (a response that keeps
  streaming is cut off before it can fill the disk); the pack never
  overwrites a file in `vendor/` it didn't install; `/runtime remove` only
  deletes that part's own files inside `vendor/`, whatever `runtime.json`
  says; npm parts install with `--ignore-scripts`. `OMNI_VENDOR_DIR` is
  shell-only like `OMNI_HOME`, and the rg / fd / jq lookups honour it.
  `omni runtime …` waits for the hardware rescan before exiting.
- Omni puts `vendor/` first on PATH at startup, so every tool and child
  process finds the pack. When ffmpeg is missing, the agent's machine notes
  and `/hardware` point to `/runtime install ffmpeg`.
- Tests: `runtime-pack` checks every catalog entry is pinned (GitHub release
  URL, SHA-256, size; exact npm versions), id resolution, PATH wiring, and
  the install path end to end with injected downloads: checksum mismatch
  and HTTP errors install nothing, an exe and a zip (file found at any
  depth) install and are recorded, removal, and missing files reading as not
  installed, plus the size cap, never overwriting a user's file, and a
  tampered manifest that can't delete outside `vendor/`. `all-commands`
  dispatches `/runtime`.

## 3.5.16 — 2026-10-13

- **Shipped:** [#29](https://github.com/tattooinmtl/omni/pull/29) · `254f9f2` · TattooAI/omni-web-browser-6536fd · session `fc4bcfdc-fdbf-4797-a8a9-2b8f33610bd4`
- Omni now fits itself to the PC it is installed on. The first launch on a
  new machine (and the first after a hardware change or this upgrade) scans
  it: CPU name, RAM, free disk, every GPU and whether it is a graphics card,
  a built-in iGPU, or software-only (VMs, remote desktop), display resolution
  and refresh rate, battery and power plan, and which of python, git, ffmpeg,
  ollama, docker and a Chromium browser are installed. Nothing is tuned to
  one machine; each install reads its own.
- The agent gets a short "This machine" block in its system prompt every
  session, with only the warnings that apply: integrated GPU, browser FPS
  capped by the display, running on battery, under 8 GB RAM, which tools are
  missing, what size of local model fits. Before, it had to guess.
- Settings are chosen from the scan. The headless browser now uses the GPU
  when the PC has a real one (it always ran with `--disable-gpu`, so WebGL
  and canvas pages rendered in software), and only together with Chromium's
  sandbox: pages the agent opens are untrusted, so if the sandbox can't
  start the browser falls back to the old no-sandbox software mode.
  `browser_status` reports `sandbox` and `gpu`. VMs and software adapters
  keep software rendering. `/hardware` lists each choice and why, and
  `/hardware set <browserGpu|localBackend> <value|auto>` overrides one
  (saved in `settings.hardware`; a `localBackend` override counts as
  `--force` for `/llama-start`). An `OMNI_BROWSER_GPU` set in the shell or
  `.env` always wins.
- Fixed: the browser tools stopped working with current Edge. Edge's
  launcher process now exits (code 0) right after handing off to the real
  browser, and Omni took that as the browser dying, so every `browser_*`
  call failed with "browser session is not running". It also attached to
  Edge's own first-run tab (`edge://sync-confirmation-dialog/`) instead of
  its `about:blank`. The session now lives as long as its devtools
  connection, attaches to its own tab, and closes the real browser with
  `Browser.close` (plus its pid on Ctrl+C or a crash). Before, closing killed
  only the exited launcher and leaked a headless Edge every session.
- On hybrid laptops the GPU name and VRAM now come from the best adapter
  (the graphics card), not whichever one Windows lists first; `dxdiag` VRAM
  is read from that card's block. Linux names GPUs from `lspci`, macOS from
  `system_profiler` (plus display), and `nvidia-smi` VRAM works off Windows.
  `/snap/bin/chromium` is found.
- A cached profile older than a day is rescanned in the background for the
  next session, since a new monitor, GPU or installed tool doesn't change
  the cheap fingerprint. Battery state is reported as of the scan. A failed
  or timed-out first scan prints a warning instead of starting silently
  without machine info. `/llama-start` only trusts a fresh profile.
- The scan is ~3x faster (12 s → ~4 s here): `dxdiag` only runs when
  Windows' 32-bit `AdapterRAM` sits at its 4 GB ceiling.
- Tests: `hardware-profile` covers GPU classification for real adapter
  names (Arc B-series, Radeon iGPUs), best-adapter and per-card dxdiag
  picks on hybrid laptops, the Windows / lspci / system_profiler parsers,
  settings and prompt summaries for a gaming desktop, a low-RAM laptop on
  battery and a VM, overrides, `.env` precedence, stale caches and a failed
  scan. New `browser-session` (skips without a browser) pins the Edge
  launcher hand-off, attaching to our own tab, and that `close()` really
  shuts the browser down.

## 3.5.15 — 2026-10-12

- **Shipped:** [#28](https://github.com/tattooinmtl/omni/pull/28) · `4c1a127` · TattooAI/omni-endpoints-file-eab6e8 · session `cd6afbc1-d61b-4bd2-b852-006fc4d9caa2`
- Typing a skill now visibly works. A recognised `/command` or `/skill` turns
  blue in the input box (and in the echoed line), and running a skill prints
  `▸ skill /rust loaded — rust-coding`. Before, `/rust` ran with no sign it
  had been picked up.
- The model is now told the skill's instructions are already loaded, so it no
  longer calls `invoke_skill` for it. The old wording ("Run the rust-coding
  skill") sent models to `invoke_skill("/rust-coding")`, which failed because
  the command is `/rust`; one test run spent 88k tokens recovering, now 21k.
  With no task after the skill, the model says what the skill does and asks
  what you want, instead of replying with next to nothing.
- `invoke_skill` also accepts a skill's name when it differs from its command.
- The skill index set in `omni.config.json` (`skillIndex`, the brain-skills
  `skills.json`) actually loads. It lists `skills` with paths relative to
  `source`, but Omni only read the scan-now `entries` shape, so it loaded zero
  skills. Its 232 skills are now reachable by `find_skill` and, new, typeable
  as commands with the `/` menu and Tab: `/gauntlet-loop`, `/superpowers` and
  the rest. They stay out of the system prompt, and a bundled skill still wins
  a name clash.
- Tests: `slash-skills` covers which input is highlighted, the confirmation
  line, the new skill prompt, and that highlighting leaves the box layout
  unchanged. `skill-index` covers the brain-skills index shape (with and
  without `source`) and `invoke_skill` by name.

## 3.5.14 — 2026-10-11

- **Shipped:** [#27](https://github.com/tattooinmtl/omni/pull/27) · `bdbf3ce` · TattooAI/add-m3-flash-preview-model-02aa5b · session `5fefff97-2c15-4efa-bb4b-b7680cfef07e`
- `MiniMax-M3.1-Flash-Preview` (`minimax.io/m3.1-flash-preview`, shipped in
  3.5.7) now shows in the `/model` picker and in `/models minimax.io`.
  MiniMax's `/v1/models` doesn't list the preview, and the picker showed only
  that live list. It now adds every configured model on the provider that the
  live list leaves out, under its configured key, so no duplicate entry is
  saved. The fix applies to every provider, not just MiniMax.
- Tests: `minimax` checks that the picker rows include the preview under
  `minimax.io/m3.1-flash-preview` when the live list omits it, without
  doubling `MiniMax-M3`.

## 3.5.13 — 2026-09-29

- **Shipped:** [#26](https://github.com/tattooinmtl/omni/pull/26) · 0df3e01 · TattooAI/omnibots-config-doctor-289fb1 · session `75b72e75-5bf5-4682-9787-9950350d4ea8`
- `instructions_omnibots.md` catches up with OmniBots (tattooinmtl/Omnibots#21):
  - The only folders either app keeps config, keys or data in: `~\.omni`,
    `~\.omnibots`, `%LOCALAPPDATA%\OmniBots` (Qt's cache only) and the
    projects folder.
  - Providers and keys: one shared list in Omni's `settings.json`. OmniBots'
    Settings → Providers edits only its provider entries. Without Omni,
    OmniBots uses its own Omni-format copy in `~\.omnibots\config`, with the
    keys DPAPI-encrypted in its database, never in a text file. A wrong
    `[omni] install_root` is reported, not silently replaced.
  - The OmniBots doctor: its reference file (`layout.json`), the ways to run
    it (every start, Settings → Doctor, asking Omi, the CLI, the installer),
    what its messages mean, and what it never does (delete, write to
    `~\.omni`, show a key).
  - "Rules to keep" no longer says OmniBots only reads Omni's config.
- Omni's code is unchanged. The offline banner fallback is v3.5.13.
- The 3.5.11 and 3.5.12 entries now name their PRs and merge commits.

## 3.5.12 — 2026-09-29

- **Shipped:** [#25](https://github.com/tattooinmtl/omni/pull/25) · d884d17 · website-omnibots-notice · session `01a0eda3-bc15-7ca1-aba3-6ba8cc04d497`
- Omni's local website (`website/index.html`, not in git) now has the matching
  notice: header and footer **OmniBots ↗**, a **Works with OmniBots** section,
  the OmniBots PowerShell install line with its own Copy button, and a link to
  omnibots.globalwarningnetworks.com. Install Omni first, then OmniBots. The
  two folders are `~\.omni` and `~\.omnibots`.
- `instructions_omnibots.md` records that notice as done. Publishing the page
  is still a FastComet upload; a push does not deploy `website/`.
- The offline banner fallback is v3.5.12. `.playwright-mcp/` and `*.bak-*`
  stay ignored so those local files do not block the installer's next update.

## 3.5.11 — 2026-09-29

- **Shipped:** [#24](https://github.com/tattooinmtl/omni/pull/24) · 94ff286 · omnibots-instructions · session `b7a22d57-e356-429c-a191-a55340019974`
- New `instructions_omnibots.md`: everything `/omnibots` needs to work. It
  covers OmniBots installed in `%USERPROFILE%\.omnibots` next to `~\.omni`,
  the launcher, the config line, the command and the skill, how the OmniBots
  folder and its Python are found, a quick test, what each launcher message
  means and what to do about it, and the rules between the two projects.
- It also holds a to-do for Omni's website: the same "works together, install
  Omni first" notice that the OmniBots site now has, linking to
  omnibots.globalwarningnetworks.com.
- `.gitignore` publishes that one file (`!/instructions_omnibots.md`); other
  loose markdown stays local as before.
- The website's offline version fallback was back at v2.1.4 (the `website/`
  folder had been reset to the deployed copy); it's v3.5.11 again, so
  `website-version` passes. The live site needs a redeploy to show it.

## 3.5.10 — 2026-09-29

- **Shipped:** [#23](https://github.com/tattooinmtl/omni/pull/23) · 31415da · omnibots-command · session `01a0ed1e-344f-7173-9a50-70c5930b585f`
- `/omnibots` is now in the command list (`/help`, the `/` menu, tab
  completion, and the README), beside `/browser`. `/omnibots` and
  `/omnibots start` start the tray app or bring its window forward.
  `/omnibots status` checks it. `/omnibots stop` (also `close` and `quit`)
  closes it. Those run the launcher directly, so they do not spend a model
  turn, and `omni /omnibots status` works with no provider key.
- The skill of the same name stays for a plain-language ask ("start
  omnibots"). A typed `/omnibots` hits the command, and `/help` lists it once.
- The launcher still talks to OmniBots with `python -m omnibots`,
  `python -m omnibots --send status`, and `python -m omnibots --send stop`.
- Tests: `omnibots-launcher` — the command is on the menu; start, status,
  stop, open, close, and quit call the matching tool; an unknown subcommand
  prints the usage line; a same-named skill does not take the slash or show
  twice in `/help`; a missing launcher is named.

## 3.5.9 — 2026-09-29

- **Shipped:** [#22](https://github.com/tattooinmtl/omni/pull/22) · c8b618e · omnibots-home-default · session `b7a22d57-e356-429c-a191-a55340019974`
- `/omnibots` now looks for OmniBots in `~/.omnibots` first, where the
  OmniBots installer puts it (next to `~/.omni`), then `C:\omnibots`, then
  `%LOCALAPPDATA%\OmniBots`. `OMNIBOTS_DIR` still wins when set, and a
  folder without OmniBots is named in the error.
- Tests: `omnibots-launcher` picks `~/.omnibots` without `OMNIBOTS_DIR`, and
  a set `OMNIBOTS_DIR` without OmniBots is refused.

## 3.5.8 — 2026-09-28

- **Shipped:** [#21](https://github.com/tattooinmtl/omni/pull/21) · f98efd1 · omnibots-launcher · session `b7a22d57-e356-429c-a191-a55340019974`
- New `/omnibots` command starts the OmniBots desktop app (Omi and its bot
  team, in the system tray), or brings it to the front when it's already
  running. `/omnibots status` and `/omnibots stop` check or close it.
- The Python for OmniBots is found automatically: the checkout's `.venv`,
  then the OmniBots installer's venv, then any `python` on PATH that can
  import OmniBots' dependencies. The choice is remembered per OmniBots folder
  (`extensions/omnibots-launcher.json`, git-ignored). When none works, it
  makes `<OmniBots folder>.venv` and installs OmniBots into it.
- The OmniBots folder is `OMNIBOTS_DIR`, else `C:omnibots`; without one
  the command says so and starts nothing. Status is a short summary (version,
  bots, jobs), never provider details.
- Files: `extensions/omnibots-launcher.js` (registered in
  `omni.config.json`), `skills/omnibots/SKILL.md`.
- Tests: `omnibots-launcher` (the three tools load; a missing OmniBots folder
  is named and nothing starts; with no usable Python, status says so and
  builds nothing).

## 3.5.7 — 2026-09-28

- **Shipped:** [#20](https://github.com/tattooinmtl/omni/pull/20) · 82d79c3 · minimax-m3.1-flash-preview · session `01a0ea7f-d30c-7033-a39f-f9b4d2d9c8ab`
- MiniMax (`minimax.io`) now ships `MiniMax-M3.1-Flash-Preview` as
  `minimax.io/m3.1-flash-preview`. That is the published API id (1,000,000
  token context, image input). The output cap is 128000, the same verified
  ceiling as M3, which stays under the API's 524288 max_tokens limit.
- Tests: `minimax` asserts the shipped id, context, vision flag, and output
  cap. `context-probe` pins the 1M family window for this id.

## 3.5.6 — 2026-09-25

- **Shipped:** [#19](https://github.com/tattooinmtl/omni/pull/19) · merge commit in the PR · chore/changelog · session `cb62e1a3-538e-4079-8cc4-aa7114a888a0`
- Added this `CHANGELOG.md`, backfilled from the git and PR history.
- `AGENTS.md` and `CLAUDE.md` are now tracked, so every clone and worktree
  sees the instructions (they were git-ignored and existed in one checkout
  only).
- `AGENTS.md` now requires, for every PR that merges: an automatic patch
  version bump (no need to ask) and a changelog entry for that version.

## 3.5.5 — 2026-09-25

- **Shipped:** [#18](https://github.com/tattooinmtl/omni/pull/18) · `4fc3eac` · TattooAI/newbugs-omni-verification-dda657 · session `cb62e1a3-538e-4079-8cc4-aa7114a888a0`

Six bugs found while building OmniBots (reported in a local
`NEWBUGS_OMNI.md`, now retired in favour of this file):

1. **High — keys for multi-account providers lost on restart.**
   `/provider apikey|login|edit|logout` and the `/addprovider` and `/connect`
   key prompts assigned `provider.apiKey` directly. For `nvidia` and `agnes`
   the next load mirrored the old account key back over it, so a new key
   reverted on restart and logout brought the old key back. All six sites now
   use `setProviderKey`. Test: `provider-key-accounts`.
2. **`OMNI_HOME` in `.env` split state across two folders.** Settings stayed
   in `<install>/agent` while `last-provider.json` followed the `.env` value.
   `OMNI_HOME` is now shell-only (`loadDotEnv` skips it). Test:
   `omni-home-dotenv`.
3. **`.env.example` stated the wrong precedence.** It said `.env` overrides
   `settings.json`; the code does the opposite. Comment corrected.
4. **`/browser` missing from `/help`.** Its "Tools" category was never
   rendered. `printHelp` now renders every category a command declares. Test
   in `all-commands`.
5. **Shipped `omni.config.json` failed its own schema.** `hooks` was not
   declared. Test in `shipped-config` checks every config key against the
   schema.
6. **`docs/EXTENDING.md` was git-ignored** though the README, the system
   prompt and `/extend` point to it. It is now tracked, and `.gitattributes`
   uses `docs/**` so the installer's zip includes it.

Also: the README was rewritten to cover every current feature, command and
tool.

## 3.5.4 — 2026-09-25

- **Shipped:** [#17](https://github.com/tattooinmtl/omni/pull/17) · `abc1fd1` · fix/neuralview-lifecycle · —
- The neural view stops with Omi on every exit path, tells open tabs "Omi
  closed", and reloads them when Omi comes back. `/neuralview
  open|restart|stop|status`.

## 3.5.3 — 2026-09-24

- **Shipped:** [#16](https://github.com/tattooinmtl/omni/pull/16) · `ae47212` · fix/invoke-skill-wire-order · —
- Fixed provider 400s (MiniMax 2013) when a skill loads mid-turn: tool results
  stay next to their calls, and system messages are merged to the top.
- `run_shell` no longer freezes Omi; Esc and timeouts kill the whole process
  tree; the real exit code is reported (no false failures from stderr).
- `/btw` reaches a turn that is already running.

## 3.5.2 — 2026-09-24

- **Shipped:** [#15](https://github.com/tattooinmtl/omni/pull/15) · `37a6c69` · TattooAI/omni-agent-audit-82e98e · —
- Prompt box pinned to the bottom of the terminal, usable while the agent
  works; Enter queues.
- Pastes never auto-send; multi-line pastes show as a `[Pasted text]` chip.

## 3.5.1 — 2026-09-22

- **Shipped:** [#14](https://github.com/tattooinmtl/omni/pull/14) · `0e99195` · fix/installer-git-stderr · —
- The installer no longer dies on git's stderr under Windows PowerShell 5.1.

## 3.5.0 — 2026-09-21

- **Shipped:** [#10](https://github.com/tattooinmtl/omni/pull/10) · `a3cc1cf` · audit/full-sweep · —
- `edit_file`, `apply_patch` and `edit_lines` work on CRLF files and keep each
  file's line endings.
- Clear errors for missing tool arguments; `/providers` registered once; paths
  with spaces fixed for last-provider; OneDrive path detection fixed.

Also landed under 3.5.0, without a bump:
- [#11](https://github.com/tattooinmtl/omni/pull/11) · `68e068c` · TattooAI/v3-5-final-audit-cbd218 — MCP lifecycle, the Python
  router bridge, memory/OKF atom ids, neural view security, atomic writes
  everywhere.
- [#12](https://github.com/tattooinmtl/omni/pull/12) · `571138f` · fix/installer-never-updates — the installer can run from
  disk and updates by default, without moving dirty or diverged checkouts.
- [#13](https://github.com/tattooinmtl/omni/pull/13) · `3cbc419` · feature/atria-on-main — Atria ASI provider.

## 3.4.1 — 2026-09-21

- **Shipped:** [#9](https://github.com/tattooinmtl/omni/pull/9) · `fb4dd91` · fix/audit-followups · —
- Account env var names, quoted skill descriptions, and repair of existing
  `maxTokens >= contextWindow` settings.

## 3.4.0 — 2026-09-20

- **Shipped:** [#8](https://github.com/tattooinmtl/omni/pull/8) · `9f003ab` · audit/hidden-bugs · —
- Skill discovery fixed on Windows (CRLF frontmatter); env-supplied keys no
  longer leak into `settings.json`; scanner gaps closed.

## 3.3.1 — 2026-09-20

- **Shipped:** [#7](https://github.com/tattooinmtl/omni/pull/7) · `fe0ec51` · fix/four-failing-suites · —
- Fixed the four failing test suites.

## 3.3.0 — 2026-09-20

- **Shipped:** [#6](https://github.com/tattooinmtl/omni/pull/6) · `7c75442` · TattooAI/minimax-io-setup-fetch-6a379b · —
- The duplicate `minimax` provider folded into `minimax.io`; M3 fixed;
  `/getmodel` added.

## 3.2.0 — 2026-09-14

- **Shipped:** [#3](https://github.com/tattooinmtl/omni/pull/3) · `f93d1d6` · feature/xkiro-qwen3.8-max-default · —
- xKiro set as the shipped default provider.
- Also [#4](https://github.com/tattooinmtl/omni/pull/4) · `f8eab6a` · fix/xkiro-default-and-secret-redaction — redact `nvapi-`/`gsk_`
  keys; correct xKiro model limits.

## 3.1.5 — 2026-09-14

- **Shipped:** [#2](https://github.com/tattooinmtl/omni/pull/2) · `2349104` · fix/session-context-and-screenshot-vision · —
- The live `/` command menu is back; `edit_lines` can append.

## 3.1.4 — 2026-09-14

- **Shipped:** [#1](https://github.com/tattooinmtl/omni/pull/1) · `18d2c37` · fix/session-context-and-screenshot-vision · —
- Session context no longer discarded every turn; screenshot vision fixed;
  `self_review` critic; per-model vision; settings recovery; xKiro provider;
  external skill index.

## Before pull requests (pushed straight to main)

| Version | Date | Commit | Change |
|---|---|---|---|
| 3.1.3 | 2026-09-07 | `de61dfc` | `settings.json` wins over `.env`; NVIDIA 4-account rotation |
| 3.1.2 | 2026-09-07 | `7fe42ea` | Installer path to `.omni`; `/disconnect`; minimax.io key validation |
| 3.1.1 | 2026-09-02 | `96c7e04` | Audit fixes: `invoke_skill`, `edit_lines` lock, tool-name strip |
| 3.1.0 | 2026-09-02 | `807bc78` | Skills master, containment hardening, tolerant tag parser, new tools |
| 3.0.1 | 2026-08-27 | `fb5d36d` | `/connect` unified provider + model picker |
| 3.0.0 | 2026-08-26 | `1b8ae6a` | Local llama backend picker, hardware profile, video frames |
| 2.5.0 | 2026-08-26 | `c03a23a` | git-ops extension, tool reference, core fixes |
| 2.4.0 | 2026-08-25 | `44a1181` | Vision: `read_media_file`, `/image` |
| 2.3.1 | 2026-08-20 | `ad4fcf7` | Kimi models, minimax alias, settings tools |
| 2.3.0 | 2026-08-19 | `eb3f4d9` | Lean context mode, live neural view |
| 2.2.4 | 2026-08-19 | `0127d00` | Marker bump, no code change |
| 2.2.3 | 2026-08-18 | `88e647a` | Save the last-good provider on close |
| 2.2.2 | 2026-08-18 | `afe2510` | Per-provider max tool iterations |
| 2.2.1 | 2026-08-18 | `af270dd` | Bump so the update notice fires for the MiniMax fix |
| 2.2.0 | 2026-08-18 | `9955ae3` | Skill dispatcher, per-model max tool iterations |
| 2.1.4 | 2026-08-08 | `fc71f13` | Stop stripping `.md` files from the release archive |
| 2.1.3 | 2026-08-08 | `ef4f7e6` | Language-coding skills |
| 2.1.2 | 2026-08-08 | `d2905d6` | `omni --version` |
| 2.1.1 | 2026-08-08 | `21d222e` | Release |
| 2.1.0 | 2026-07-09 | `527fe47` | Restructure: command registry, goal mode, effort tiers |
