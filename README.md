# OMNI-AGENT

Omni-present harness for agents

A from-scratch terminal coding agent for Windows. It talks to any
**OpenAI-compatible** provider (NVIDIA NIM, xKiro, MiniMax, Agnes, Atria,
Reflection, OpenRouter, local llama.cpp, Ollama, …) and runs a tool-calling agent loop with
per-tool permissions, sub-agents, self-review, layered memory, goal mode and a
live neural view. It has **zero npm dependencies**: pure Node ≥ 20 and the
built-in `fetch`.

```
 ██████╗ ███╗   ███╗███╗   ██╗██╗      █████╗  ██████╗ ███████╗███╗   ██╗████████╗
██╔═══██╗████╗ ████║████╗  ██║██║     ██╔══██╗██╔════╝ ██╔════╝████╗  ██║╚══██╔══╝
██║   ██║██╔████╔██║██╔██╗ ██║██║████╗███████║██║  ███╗█████╗  ██╔██╗ ██║   ██║
██║   ██║██║╚██╔╝██║██║╚██╗██║██║╚═══╝██╔══██║██║   ██║██╔══╝  ██║╚██╗██║   ██║
╚██████╔╝██║ ╚═╝ ██║██║ ╚████║██║     ██║  ██║╚██████╔╝███████╗██║ ╚████║   ██║
 ╚═════╝ ╚═╝     ╚═╝╚═╝  ╚═══╝╚═╝     ╚═╝  ╚═╝ ╚═════╝ ╚══════╝╚═╝  ╚═══╝   ╚═╝
                        Omni-present harness for agents
```

**[omni.globalwarningnetworks.com](https://omni.globalwarningnetworks.com/)**

## What's new

The full record of every release is in [CHANGELOG.md](CHANGELOG.md).
`omni --version` tells you which one you have.

**3.6.88 – 3.6.90**
- **A full audit, fixed:** every file was read, and the errors found were
  repaired: work that could be lost, questions that hid part of what you
  approve, text from web pages that could pass for instructions, and many
  smaller ones.

**3.6.72 – 3.6.87**
- **Risky commands always ask:** auto mode (`/yolo`) asks before every
  high-risk command, git commands that throw away work included.
- **Replies that stop or come back empty are noticed:** they time out or are
  retried instead of ending the turn in silence.
- **Current MCP protocol**, and `/cost` counts sub-agents too.

**3.6.62 – 3.6.71**
- **Omni has its own brain:** `/brain` searches it, `/brain view` shows it live
  in 3D on a local page, and `/brain sync` (off by default) shares it with
  omni.brains.
- **`/gguf-scan`** checks model files for hidden malware.

**3.6.50 – 3.6.61**
- **Termux, Linux and macOS installers** that install what they need.
- **`/yolo`, `/feedback` and `/auto-compact`**, and /commands you can type
  while Omi works.

**3.6.49**
- **Pick each app's brain:** the `/dashboard` Brains table has a picker per
  app: omni.brains, the Global Brain, an Obsidian vault, or none. Switch
  links the new brain first and removes the old one only once that worked.
  The Obsidian vault brain is any folder of Markdown notes (pick it on the
  dashboard); Omi serves it itself, with no Obsidian app or download needed.

**3.6.48**
- **One dashboard for the Omni line:** `/dashboard` (or `omni dashboard`)
  opens a local page that shows which Omni products are installed and
  running, installs or starts the missing ones, and links Omi and OmniOne
  to omni.brains and the Global Brain.

**3.6.9**
- **One brain server, one login:** `/brain connect` starts omni.brains's
  shared server and signs Omi in with your OmniOne account. `/brain view`
  opens the brain's own 3D Neural view. Omi's `/neuralview` is gone.

**3.6.8**
- **The brain opens with the neural view:** while omni.brains is connected,
  `/neuralview` (or any tab opening the view) loads the brain's pages and
  links into the galaxy by itself. `/brain view` is no longer needed first.

**3.6.7**
- **omni.brains:** `/brain` connects Omi to omni.brains, the shared memory
  brain for the Omni line, and drives it without a model turn (search, ask,
  recall, remember, forget, pages, links). `/brain view` draws the brain's
  pages and links in the `/neuralview` galaxy. See [omni.brains](#omnibrains).

**3.6.3**
- **Connected services:** `/connections`, `/connect [service]` and
  `/disconnect [service]` add MCP servers as services with a saved sign-in
  (browser OAuth or a pasted token). Provider setup moved to `/login` and
  `/logout`.

**3.5.46**
- **Ready to share:** the bundled skills that came from other projects are
  credited in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), and a skill
  written for Hermes Agent now tells the model which Omni tool replaces each
  Hermes tool it names. Three skills that didn't belong in a public install
  are gone, and the shipped config no longer runs a startup hook from a fixed
  folder on `C:\`.

**3.5.42 – 3.5.45**
- **Queued prompts you can edit:** what you send while Omni works shows above
  the prompt box. ↑/↓ picks one to edit, send right away or delete.
- **Several /commands and /skills in one prompt:** `/brainstorming /python
  make a game` loads both skills.
- **Updating just works:** `/update-omni` runs from any PowerShell, and an
  update that stopped partway finishes on the next run.

**3.5.38 – 3.5.41**
- **Provider card:** `/addprovider` and `/connect` open one small window to
  pick a provider, paste a key and choose a model by number. Omni checks that
  the model answers before switching. New preset: TokenLab.
- **Vision fallback:** images sent to a model that can't see them go to one
  that can, for that step.
- **Built-in sub-agents** (`explorer`, `reviewer`, `tester`) ship, and the
  model you picked is kept after you quit.

**3.5.34 – 3.5.37**
- **Local AI is an install choice:** none, CPU, auto or CUDA, with Spark X2.6
  4B as the default local model (`/llama start`).
- **Security fixes:** a command injection through `git_clone`, API keys
  reaching the model in tool results, and an XSS in the neural view.

**3.5.32**
- **Safer with repos you just cloned:** a project's `OMNI.md`, `AGENTS.md` or
  `CLAUDE.md` loads only once you trust its folder, its `@` imports can't
  reach outside the project or pull in a secrets file like `.env`, and the
  agent treats file contents, web pages and tool output as data, never as
  instructions.

Earlier releases (plan mode and `/rewind`, headless `omni -p`, hooks,
prompt templates, named sub-agents on their own git branch, scheduled runs,
`/update-omni`, the installer that never moves a dirty checkout, local
llama.cpp, video understanding) are in [CHANGELOG.md](CHANGELOG.md).

## Install

One line, straight from here. It checks the latest version, downloads it, and
wires up the `omni` command:

```powershell
irm https://omni.globalwarningnetworks.com/install.ps1 | iex
```

Or clone it yourself:

```powershell
# Requires Git and Node.js 20+
# Clone straight into ~/.omni so it matches the one-liner's default install dir
git clone https://github.com/tattooinmtl/omni.git $HOME\.omni
cd $HOME\.omni
.\install\install.ps1
omni
```

Both routes run the same script, [`install/install.ps1`](install/install.ps1).
The public URL serves a small shim that fetches that file from this repo, so the
installer is always whatever is on `main`. The install dir is `~/.omni`; pass
`-InstallDir <path>` for a development checkout. A git checkout updates with a
fast-forward, anything else resyncs from the branch zip. Re-running is always
safe: your `.env` and `agent/settings.json` are never overwritten.

```powershell
.\install\install.ps1              # update in place (the default)
.\install\install.ps1 -NoUpdate    # only report whether an update exists
.\install\install.ps1 -Force       # resync every file from GitHub
```

**Linux and macOS.** [`install/install.sh`](install/install.sh) does the same
with bash, and installs what is missing first:

```sh
curl -fsSL https://raw.githubusercontent.com/tattooinmtl/omni/main/install/install.sh | bash
~/.omni/install/install.sh             # later: update in place (--no-update, --force as above)
```

It installs to `~/.omni` (`--dir` to change it) and puts an `omni` launcher in
`~/.local/bin` (`--bin-dir`), with no `sudo` and no `npm link`; it says so if
that folder isn't on your `PATH`. Without git it syncs the branch archive and
keeps `agent/`, `.env` and `vendor/`.

Dependencies come before anything else. git, curl and tar, then ripgrep, fd,
jq and ffmpeg, come from your package manager (apt, dnf, yum, pacman, zypper,
apk or Homebrew), with `sudo` only for what is missing. If Node.js is missing
or older than 20, Node 24 LTS comes from nodejs.org into
`~/.local/share/omni/node`, checksum-verified and without `sudo`. Your system
Node is left alone and the `omni` launcher uses this one. `--no-tools` skips
the four optional tools, `--no-deps` skips the whole step, and `--deps-only`
installs the dependencies and stops. The runtime pack and llama.cpp downloads
are Windows-only, so on Linux and macOS install llama.cpp yourself.

The installer refuses to move a checkout with uncommitted changes to files the
update also changes, or one with commits that exist nowhere on the remote. It
names them and stops rather than losing work. Edits to files the update leaves
alone (your own MCP server in `omni.config.json`, say) are kept and the update
goes ahead.

From inside Omni, `/update-omni` does the same thing: it asks GitHub for the
latest version right away and, if `main` is newer, runs this installer and
streams its output. `/update-omni check` only reports. Restart Omni afterwards
to load the new code. Omni also checks once a day by itself and says so at
startup when an update is waiting.

**Stuck on 3.5.41 with "Get-FileHash is not recognized"?** That version's
updater fails when Omni was started from a PowerShell 7 (`pwsh`) terminal, and
since it is the copy you have, `/update-omni` can't fix itself. Update once by
hand, from any terminal:

```powershell
irm https://omni.globalwarningnetworks.com/install.ps1 | iex
```

or start Omni from Windows PowerShell or cmd and run `/update-omni` there.
From 3.5.43 on, updating works from every PowerShell. If an update from
3.5.43 or older says the files moved but the installer then failed, restart
Omni and run `/update-omni` again: from 3.5.45 on it notices a setup that
didn't finish and runs the installer to finish it.

### Optional runtime pack

Portable tools Omni uses when they are there, installed into Omni's own
`vendor/` folder: no admin rights, nothing system-wide, and every download is
checked against the SHA-256 its GitHub release publishes before it is
unpacked. Omni puts `vendor/` first on PATH at startup.

| Part | Unlocks | Download |
|---|---|---|
| `ffmpeg` + `ffprobe` 9.0.2 | video understanding (`read_video_file`) | 115 MB |
| `ripgrep` 15.2.0 | fast `search`, `search_replace`, `security_scan` | 2 MB |
| `fd` 10.5.0 | fast `find_files` | 2 MB |
| `jq` 1.8.2 | the `jq` tool | 1 MB |
| `lsp`: TypeScript 7 + Pyright (npm) | `lsp` and `rename_symbol` for JS/TS/Python | ~60 MB |

```powershell
$env:OMNI_RUNTIME = "1"; irm https://omni.globalwarningnetworks.com/install.ps1 | iex   # with the install
.\install\install.ps1 -WithRuntime                                                     # from a checkout
```

Or later, from Omni: `/runtime` shows what is installed and what each part
unlocks, `/runtime install` adds the first four (skipping any the PC
already has), `/runtime install lsp` the language servers, `/runtime install
all` everything, `/runtime remove <name>` takes one out. Outside the REPL:
`omni runtime install`. Downloads are Windows x64; elsewhere `/runtime` prints
the package-manager command instead.

### Optional local AI (llama.cpp)

Nothing for local models is installed unless you ask. Pick it on the website
before copying the command, or set `OMNI_LLAMA` (`-Llama` from a checkout):

| Choice | Installs |
|---|---|
| `none` (default) | nothing; add it later with `/llama update` |
| `cpu` | the CPU build, about 25 MB, any PC |
| `auto` | the CPU build, plus CUDA only if `nvidia-smi` finds an NVIDIA GPU |
| `cuda` | the CPU build plus the CUDA 13.4 build, about 620 MB in all, for NVIDIA cards with driver 580+ |

```powershell
$env:OMNI_LLAMA = "auto"; irm https://omni.globalwarningnetworks.com/install.ps1 | iex   # with the install
.\install\install.ps1 -Llama cuda                                                       # from a checkout
```

A PC with no NVIDIA card never downloads CUDA under `auto`. A failed download
warns but does not fail the install. Later, from Omni: `/llama update` and
`/llama update cuda`; outside the REPL: `omni llama update [cuda]`.

## API keys

Omni ships **with no API keys**; supply your own. The first run writes a clean
`settings.json` into `agent/` (git-ignored).

```powershell
node bin\omni.mjs --set-key nvidia nvapi-xxxxxxxx   # save a key, then exit
# …or inside the REPL:  /apikey nvidia nvapi-xxxxxxxx
# …or /addprovider (or /login): endpoint, key, then pick a model by number
```

Keys can also come from environment variables or a `.env` file
(`OMNI_<PROVIDER>_KEY`, see [`.env.example`](.env.example)). **A non-empty key
in `settings.json` wins**; env keys only fill providers whose saved key is
empty. A real shell variable beats `.env`.

**Multiple accounts.** NVIDIA and Agnes support several accounts. When one key
gets rate-limited (429), Omni fails over to the next one instead of waiting:

```powershell
# .env (or in the REPL: /apikey nvidia1 <key>  /apikey nvidia2 <key>)
OMNI_NVIDIA1_KEY=nvapi-xxxxxxxx
OMNI_NVIDIA2_KEY=nvapi-yyyyyyyy
# switch manually any time:  /switch-provider nvidia2   (alias /swp)
```

**Provider fallback.** When a provider fails, the request goes to the next
hop of a fallback chain instead of ending the turn. Your own model is always
tried first, whether or not it is in the chain. What happens next depends on
the failure:

- **Rate limit (429):** the provider's other accounts are tried first, then the
  next hop.
- **Rejected key (401/403) or empty balance (402):** moves on at once.
- **Server error (5xx), no reply, or dropped connection:** tried once more on
  the same hop, then on a hop with a different endpoint.

With the built-in chain, Omni asks before the first switch to another
provider, because that provider then gets the conversation. `y` allows it for
this session, `a` always. A chain you set yourself, auto mode, and runs with
nobody to ask switch without asking, and say so.

A key that failed is left alone for a while: as long as the provider's
`retry-after` says, or 1 minute after a 429, 1 hour after a spent quota, and
6 hours after a rejected key. Later steps and sub-agents skip it too. Once
your own model's wait is over, the next request goes back to it.

A provider that sends no reply within 45 s counts as down. Local servers
(`localhost`) are exempt, unless that provider sets its own `timeoutMs`.

```powershell
/fallback                                    # the chain, each hop's state, what is cooling down
/fallback set openrouter/llama-3-8b agnes/agnes-2.5-flash@agnes1   # hop = model key, @account pins one
/fallback add <hop>    /fallback remove <n>    /fallback reset      # reset = the built-in chain
/fallback when rate-limit server timeout auth    # which failures move on
/fallback timeout 60   /fallback off   /fallback clear              # clear = forget the cooldowns
```

**Secrets policy.** The repo contains no keys and no user data, only
[`settings.example.json`](settings.example.json) and
[`.env.example`](.env.example) with empty placeholders. `agent/`, `.env` and
`vendor/` are git-ignored. Env-supplied keys are stripped before
`settings.json` is written, and key-shaped strings are redacted from session
logs.

**Profiles.** A profile is a separate Omni home on the same PC, for example
one for work and one for your own projects. Each has its own settings and
keys, memory, sessions, schedule and inbox:

```powershell
omni --profile work                        # run with the "work" profile (made on first use)
omni profile list                          # the profiles, and which one is in use
omni profile create work --copy-settings   # start from a copy of your settings and keys
omni profile delete work --yes             # remove it for good
```

A profile lives in `<home>/profiles/<name>`. `/profile` shows which one a
session uses. A job you `/schedule` under a profile runs under it.

## Providers

Shipped presets: `xkiro` (default), `nvidia`, `minimax.io`, `agnes`, `atria`,
`reflection`, `openai`, `openrouter`, `groq`, `deepseek`, `google`, `xai`,
`grok`, `mistral`, `kimi`, `claude`, `cursor`, `together`, `fireworks`, `tokenlab`,
`ollama` and `local`.

**Three wire formats.** Most providers speak OpenAI chat completions. Two
others are spoken natively, set with `"api"` on the provider in
`settings.json`:
- **`"api": "anthropic"`** is Anthropic's Messages API (`/v1/messages`, an
  `x-api-key` header). The `claude` preset uses it, so `/apikey claude
  <key>` and `/provider claude` work directly. It also works for any host
  that copies that API.
- **`"api": "openai-responses"`** is OpenAI's Responses API (`/v1/responses`),
  which some newer models are only served on. Nothing is stored on OpenAI's
  side.

Tool calls, tool results, images, streaming, usage, reasoning (shown as
think blocks) and the fallback chain work the same on all three.

Any other OpenAI-compatible endpoint works through `/addprovider`, which opens
the **provider card**: a small window over the terminal where you pick a
provider by number or name, fill in its endpoint and API key, and Enter. Omni
loads the model list with that key and shows it numbered, with each model's
context window, output limit and vision support; type the number and Enter.
The chosen model gets one small test request before Omni switches to it, so a
bad key or a model the provider won't serve shows up there, not mid-task.
`/provider <name>` opens the same list for a provider with several models.
Each model's output limit comes from the provider's list, and a provider that
refuses `max_tokens` and names its limit is retried with it.

```text
/addprovider                  the provider card: endpoint + key → numbered model list
/login                        the same card
/model                        arrow-key model picker
/getmodel minimax             fetch a provider's live model list and save it
/addprovider myhost https://api.example.com/v1 sk-xxxx
/addmodel mykey myhost some-model-id 32768
/doctor                       probe the active model and save its health
/probe-contexts               detect every model's real context window
/logout nvidia                clear a key so you can log in with another
/usage                        the active provider's usage, balance and rate limits
```

The last model you used is restored on the next launch.

**`/usage`** (also `/limits`, `/quota`) asks the active provider what it
knows about your key. It shows two kinds of information:

- **Balance and spending**, from providers that publish them for an ordinary
  API key. OpenRouter reports what you spent (today, this week, this month),
  the key's limit and what is left of it, free tier, and remaining credits.
  DeepSeek and Kimi/Moonshot report the account balance. Other providers have
  no such API (or need an admin key), and `/usage` says so. A gateway that
  copies one of these APIs can name it in settings.json with
  `"usageApi": "openrouter"`, `"deepseek"` or `"moonshot"`.
- **Rate limits**, from the last reply. Most providers send what is left of
  their per-minute or per-day request and token limits, and when they reset,
  with every answer. Omni keeps the latest per provider and account, so
  `/usage` shows them after your first message.

## Usage

```powershell
omni                                   # interactive REPL
omni --version                         # installed version + install path (also -V)
node bin\omni.mjs "fix the bug"        # one-shot mode (asks in the terminal when it needs your OK)
node bin\omni.mjs --model local/coder --resume
node bin\omni.mjs install <pkg>        # package manager (install|uninstall|list|search)
```

`omni --version` answers before any config is read, so it still works when
`settings.json` is broken. Inside the REPL, `/version` reports the same thing.
Omni checks for a newer version in the background (cached, never on the hot
path) and tells you when one exists; `/update-omni` installs it.

### Headless (scripts and CI)

```powershell
omni -p "fix the failing test" --output json          # one JSON object on stdout
omni -p "review src/" --output stream-json            # one JSON event per line, live
"summarize the repo" | omni -p --output json          # the prompt from stdin
omni -p "plan the migration" --mode plan --max-turns 10
omni -p "/review src/app.js" --output json            # templates and skills work too
```

With `json` or `stream-json`, stdout holds only JSON; everything Omni would
print in the terminal goes to stderr, so `| ConvertFrom-Json` or `| jq` just
work. The result object has `ok`, `stop` (`done`, `error`, `max_turns`),
`result` (the final answer), `error`, `session` (the code to `--resume` it),
`model`, `mode`, `turns`, `toolCalls`, `usage` and `durationMs`. The stream
starts with an `init` event and then emits `user`, `assistant` (with its
`toolCalls`), `tool_result` and `error` events as they happen, ending with the
same `result`.

Exit codes: `0` the agent finished, `1` an error (no API key, provider failure,
a hook blocked the prompt), `3` it reached `--max-turns` first. Headless runs
never stop to ask: tools set to `ask` are refused, and a `--model` given to a
script doesn't become your next session's model.

### RPC (drive Omni from another program)

`omni --rpc` keeps a whole conversation open over stdio, one JSON object per
line each way, for an editor, the OmniBots tray or a script. Everything the
terminal would show goes to stderr.

```jsonc
// you send                                              // Omni sends
{"id":1,"method":"prompt","params":{"text":"fix the test"}}
                                                         {"type":"user", …}
                                                         {"type":"confirm","requestId":1,"tool":"write_file", …}
{"id":2,"method":"confirm","params":{"requestId":1,"answer":"y"}}
                                                         {"type":"assistant","text":"Fixed it.", …}
                                                         {"id":1,"result":{"stop":"done","result":"Fixed it.", …}}
```

Methods: `prompt` (queued, replies when the turn ends), `steer`, `abort`,
`command` (any slash command, e.g. `/mode plan`), `status`, `set_mode`,
`set_model`, `confirm` (answer a tool approval: `y`, `n` or `a`), `answer`
(answer the agent's question) and `exit`. Events: `ready`, then `user`,
`assistant`, `tool_result` and `error` as they happen (the same shapes as
`--output stream-json`), `confirm` when a tool needs your OK, and `question`
when the agent asks you something.

### Omni as an API for other apps

`omni --serve` starts an OpenAI-compatible API on this PC. An app that can
talk to OpenAI can talk to Omni, as an agent with its tools:

```powershell
omni --serve --port 8765        # prints the token it made for this run
```

```
GET  http://127.0.0.1:8765/v1/models             "omni" (the session's model) and every model key
POST http://127.0.0.1:8765/v1/chat/completions   { "model": "omni", "messages": [...], "stream": true }
```

- **Each request** is a fresh agent run in the folder Omni was started in.
  The answer is the agent's last reply; with `"stream": true` its words
  arrive as it writes them, without think blocks.
- **Permissions:** runs follow the headless rules, so tools set to `ask`
  are refused and `--mode` picks the permission mode.
- **Access:** it listens on `127.0.0.1` only, and every request needs
  `Authorization: Bearer <token>` (`--token`, `OMNI_SERVE_TOKEN`, or the
  one it prints). A request from a web page (it carries an `Origin`
  header) is refused, so a site open in your browser can't drive the agent.
- Requests run one at a time.

### Omni in your editor (ACP)

`omni --acp` speaks the Agent Client Protocol on stdio, so an editor with an
agent panel can run Omni there: Zed directly, VS Code and JetBrains through
an ACP plugin. In Zed's `settings.json`:

```json
"agent_servers": {
  "Omni": { "command": "node", "args": ["C:/Users/<you>/.omni/bin/omni.mjs", "--acp"] }
}
```

- Omni's replies stream into the panel, without think blocks.
- Each tool call shows with its kind (read, edit, execute, …), the file it
  touches, and its result.
- A tool that needs your OK opens the editor's permission dialog: allow
  once, allow for the session, or reject.
- Files and folders you attach are passed to Omni as context.
- Omni uses its own MCP servers, not the editor's list.

### Scheduled runs

```
/schedule add daily 09:00 run the tests and tell me what fails
/schedule add weekdays 18:30 --agent reviewer review today's commits
/schedule add every 2h --mode plan check the build and report
/schedule                     list jobs, when they last ran and how it went
/schedule run <id>            run one now, in the background
/schedule remove <id>
/inbox [clear]                results, newest first
```

Timetables: `daily HH:MM`, `weekdays HH:MM`, `weekly mon HH:MM`, `hourly`,
`every 30m`, `every 2h`. On Windows each job is registered with Task
Scheduler as `\Omni\<id>`, so it runs whether or not Omni is open; elsewhere
`/schedule add` prints the crontab line to add. A run is a headless Omni in
the folder you added the job from (`--mode` and `--agent` apply). The result
goes to `/inbox` with a Windows notification, and Omni tells you at startup
when there are results you haven't seen. Unattended runs never stop to ask,
so tools set to `ask` are refused. `omni schedule list | run <id> | run-due`
work from outside Omni too.

**The agent can schedule too.** Ask it to "check the build every weekday at
6 pm" and it uses its `schedule` tool. It can also list your jobs and read
the inbox (`schedule` list and inbox), for example to tell you what last
night's run found. Before it adds or removes a job, Omni shows you the
timetable and the exact prompt and asks. A job the agent adds runs in
default or plan mode only. A sub-agent or a scheduled run can't add jobs.

### The task board

Each project has a Kanban board: cards in todo, doing, review, done and
blocked. The agent plans a big task on it with its `board` tool, and can
hand independent cards to sub-agents that work in parallel. You see and
change the same board:

```
/board                                   the board (/board full adds details, notes, results)
/board add Fix the /api route -- it 500s on empty bodies
/board move K3 done      /board note K3 checked on staging
/board run K3 tester --worktree          hand K3 to a sub-agent (a named agent, its own branch)
/board show K3    /board rm K3    /board clear      (clear removes the done cards)
```

- **Running a card:** it moves to doing, and a sub-agent gets the card's
  title, details and notes as its task. When the sub-agent ends, the card
  moves by itself to review with the agent's report, or to blocked with what
  went wrong.
- **Worktree cards:** a card run in its own worktree says how to merge its
  branch (`merge_agent`).
- **Limits:** up to four cards run at once, and only the main conversation
  can run one.
- **Plan mode:** everything on the board but `run` is allowed.
- **Where it lives:** in Omni's home (`boards/`), not in your repo.

### Loops and background runs

```
/loop 10m check the build and fix what broke    now, then every 10 minutes
/loop 1h --times 3 summarize the new issues     three runs, an hour apart
/loop 5m /inbox                                 a slash command works too
/loop                                           the loops running here
/loop stop <id>|all

/bg run the full test suite and list what fails
/bg --mode plan --agent reviewer review the last three commits
/bg                                             running and finished runs
/bg stop <id>|all
```

A `/loop` run is an ordinary prompt in this conversation. It waits in the
queue behind a turn that is still going, like something you typed. If the
last run is still waiting or running when the next one is due, that one is
skipped instead of piling up. Loops last as long as the session; use
`/schedule` for something that should run when Omni is closed.

`/bg` runs the prompt in a session of its own (a headless Omni in this
folder, on the model you're using) while you keep working here. It can't
ask you anything, so tools set to `ask` are refused; whatever your settings
allow, it does in this folder. When it ends, a line here says so, the result
goes to `/inbox`, and Windows shows a notification. Up to three run at once,
and leaving Omni stops the ones still running.

### Where commands run: this PC, Docker or SSH

`run_shell`, `run_test`, `start_process` and the tools built on them
normally run PowerShell on this PC. `/backend` sends them somewhere else:

```
/backend                              which one, and whether it answers
/backend docker [image]               a container for this project (default node:22-bookworm)
/backend docker ports 3000,5173       publish ports to this PC
/backend docker network none          no network in the container
/backend docker stop                  remove this project's container
/backend ssh <host> [dir]             a Host from ~/.ssh/config, or user@host
/backend test                         run uname -a; pwd there
/backend local                        back to this PC
```

- **Docker** keeps one container per project folder, named
  `omni-<folder>-<hash>`, and mounts the folder at `/workspace`. The agent's
  file edits and its commands see the same files. What a command installs
  stays in the container until `/backend docker stop`. The first command
  makes the container (the first image pull can take a few minutes). A dev
  server has to listen on `0.0.0.0` to be reachable on a published port.
  Docker Desktop has to be installed and running.
- **SSH** uses the system `ssh` client with key login only: Omni never asks
  for or types a password. `/backend ssh` checks that the key works before
  it switches. The agent's file tools still work on this PC's folder, so on
  the host it reads and changes files with commands.
- Commands use `sh` there, not PowerShell, and each turn the agent is told
  where its commands run. Every result starts with `[ran in …]`.
- A command stopped by its timeout or by Esc is also killed on the far side.
- Only you can switch the backend. The choice is saved and applies to every
  session until you change it.

### OpenCode: free Zen models and your OpenCode logins

If [OpenCode](https://opencode.ai) is installed, Omni uses it in two ways:

- **Keys from `opencode auth login`.** Omni reads OpenCode's
  `~/.local/share/opencode/auth.json` and uses each saved API key for the
  provider of the same name (OpenCode's `minimax` is Omni's `minimax.io`,
  `anthropic` is `claude`). A key only fills a provider that has none: a key
  set in Omni wins. These keys are never written into Omni's settings.json.
  `/opencode auth off` (or `OMNI_OPENCODE_AUTH=off`) stops it.
- **Zen's free models, through OpenCode.** OpenCode Zen's free models only
  answer OpenCode itself, so Omni hands the work to your OpenCode: the agent's
  `opencode` tool, or `/opencode <task>` yourself. OpenCode does the task in
  this folder with its own tools and reports what it did and which files it
  changed. The tool follows your `run_shell` permission, and plan mode refuses
  it.

```
/opencode                 OpenCode install, default model, which logins Omni uses
/opencode models          Zen's free models right now
/opencode model <id>      default model (built-in: opencode/big-pickle)
/opencode auth on|off     use OpenCode's saved keys, or not
/opencode <task>          run a task through OpenCode
```

Zen's paid models are also a normal provider, `opencode` (`/model
opencode/kimi-k3`). They need a Zen key with credit or an OpenCode Go plan:
`opencode auth login` → OpenCode Zen, `/apikey opencode <key>`, or
`OPENCODE_API_KEY`.

## Commands

Typing `/` opens a live menu, at the start of the prompt or after any space,
as many times as you like; `Enter` or `Tab` chooses the highlighted command or
skill and adds a space (closing the menu without sending), and pressing `Enter`
again sends the prompt. `/help` lists everything with usage strings. Unknown commands get a nearest-match suggestion.

| Category | Commands |
|---|---|
| Session | `/help` `/image` `/status` `/clear` `/compact [now] [focus]` `/auto-compact (<80>%)` `/resume` `/history` `/fork` `/tree` `/export` `/rewind` `/cost` `/usage` `/cwd` `/config` `/version` `/exit` `/personality` `/compare-personality` `/expand-skill` `/expand` |
| Agent | `/goal` `/effort` `/thinking` `/route` `/btw` `/diff` `/mode` `/plan` `/instructions` `/init` `/templates` `/agents` `/learned` `/schedule` `/loop` `/bg` `/board` `/inbox` `/hooks` `/memory` `/brain` `/rag` `/tools` `/perm` `/workspace` |
| Models & Providers | `/model` `/models` `/getmodel` `/context` `/probe-contexts` `/default` `/doctor` `/addmodel` `/providers` `/provider` `/switch-provider` `/fallback` `/apikey` `/login` `/logout` `/addprovider` `/llama` `/llama-start` `/llama-stop` `/llama-restart` `/hardware` |
| Tools | `/browser` `/computer` `/web` `/github` `/media` `/backend` `/runtime` `/update-omni` `/omnibots` `/dashboard` |
| Packages & Integrations | `/packages` `/install` `/uninstall` `/mcp` `/connections` `/connect` `/disconnect` `/bridge` |

Every installed skill is also a `/slash-command`.

### The prompt box

The input box is pinned to the bottom of the terminal, with Omi's status line
above it and the context/model bar below. Output scrolls above the box, and the
box stays usable while the agent works:

- **Enter while the agent works** queues your message; it runs as soon as
  the current turn ends. Queued prompts are listed above the box, each with
  ✓ (send it now), ✎ (edit) and 🗑 (delete) you can click.
- **A /command or /skill doesn't wait behind the turn.** `/yolo`, `/mode`,
  a bare `/plan` and read-only commands run right away; `/python fix the
  parser` goes into the running turn, which loads the skill at its next
  step. Commands that change the conversation (`/model`, `/clear`,
  `/compact`…) are queued and say so. This works at a permission question
  too: typing `/yolo` at `allow run_shell? [y/N/a]` turns auto mode on and
  answers it, instead of being read as "no".
- **↑ on an empty box** opens the newest queued prompt for editing; ↑/↓ walk
  the queue (edits are kept), ↓ past the newest gives your draft back.
  **Enter** sends the open prompt right now: the running turn reads it as
  your latest message, and a `/skill` in it is loaded there and then.
  Commands that change state (`/model`, `/clear`) still wait. **Esc** stops
  editing. Clicks are captured only while something is
  queued; Shift+drag still selects text, `OMNI_MOUSE=0` turns clicks off.
- **Several /commands and /skills in one prompt:** `/brainstorming /python
  make a game`, `/python /auto-compact 80 /compact make a game`, and `make a
  game with /brainstorming` run every `/command` in order, load every
  `/skill`, and send the remaining prompt text for one turn. Skills and
  commands that only show something (`/status`, `/diff`…) work anywhere. A
  command that changes something runs only at the start, before any text, so
  `explain what /clear does` clears nothing. Names inside a multi-line paste
  never run. Each name that will run shows in blue.
- **`/btw <note>` while the agent works** goes straight into the running turn.
  The agent reads it at its next step and adjusts without stopping.
- **Esc** interrupts the turn, including a running shell command. Arrow keys
  don't interrupt; they edit and recall history.
- **Pasting never sends.** A one-line paste lands in the box as text. A
  multi-line paste shows as `[Pasted text #1 +14 lines]` and is sent in full
  when you press Enter.
- **Ctrl-C** clears the box; with the box empty, press it twice to exit.
- **Multi-line input:** end a line with `\`.

Set `OMNI_SIMPLE_PROMPT=1` for the plain one-line prompt instead. That's also
what you get when the terminal has fewer than 12 rows or isn't interactive.
`OMNI_BRACKET_PASTE=0` turns bracketed paste off.

### Goal mode

```
/goal migrate every fetch() call to the new client --tokens 200k
/goal pause | resume | edit <objective> | clear | status
```

Sets an objective the agent keeps working toward **across turns
automatically**. When a turn ends without the objective met, Omni queues a
continuation until the model calls `goal_complete` with a verified summary,
the iteration cap is hit, or the token budget runs out.

### Effort and thinking

```
/effort off|low|medium|high|xhigh     reasoning-effort tier (persisted)
/thinking on|off|last                 show live <think> reasoning, or reprint the last turn's
```

`xhigh` is sent as `high` to OpenAI-compatible APIs.

### Personas and context modes

- **`/route coding|assistant|auto`** pins a persona, or lets the router pick
  one per message.
- **`/personality classic|lean`** switches the context mode. Lean mode uses
  distilled skills, rolling compaction and shrunk tool results to save tokens.
  `/expand-skill` and `/expand <hash>` bring back a full body when needed, and
  `/compare-personality` shows the average token cost of each mode. An
  `omni.config.json` in the project folder can set the mode per project.
- **`/context`** shows what fills the context window, by kind: system
  prompt, tool definitions, skills and notes, your messages, the agent's
  replies, tool calls and tool results. It names the largest tool results,
  with a gauge of how much of the window is used. The numbers are estimates,
  next to the provider's own count when it sent one. `/context 200k`
  overrides a model's context window; `/context auto` goes back to the
  detected value.

### Project instructions (OMNI.md)

Omni reads one instruction file per folder, from the repo root (the nearest
parent with `.git`) down to the folder you launched in: `OMNI.md` if there is
one, otherwise `AGENTS.md`, otherwise `CLAUDE.md`. Your personal rules for
every project go in `~/.omni/agent/OMNI.md`, which is read first. A deeper
file wins where two disagree. A line holding only `@docs/style.md` pulls that
file in. Sub-agents follow the same rules.

A project's files load only once you trust its folder (`/workspace trust`),
because they go straight into the agent's instructions. Startup names any it
left out. Your personal file always loads. An import from a project file must
stay inside the project, only `.md`, `.markdown` and `.txt` files can be imported, and a
secrets file such as `.env` never is; a refused one shows as
`(import X skipped: <why>)`.

```
/init                         have the agent study the project and write OMNI.md
/instructions                 which files are loaded, and their size
/instructions add <rule>      append a rule to ./OMNI.md
/instructions reload          re-read them after editing
```

### Compaction

When the conversation nears the model's context window, or passes 160k
tokens on a model with a bigger window (or on `/compact`),
the older turns are replaced by a summary a model writes under fixed
headings: goal, decisions, files touched, what's done, what's open, errors.
`/compact now` keeps only the last two messages; anything after it is a
focus, as in `/compact keep the API shapes`. Durable facts are saved to
memory first. In `agent/settings.json`:

```json
"compaction": { "model": "agnes/agnes-2.5-flash" }
```

runs the summary on a cheaper model so it doesn't spend the main one's rate
limit. `/auto-compact 80` (or `/auto-compact 60` — just the percentage number,
no `%` needed; `/auto-compact off` disables it) sets when auto-compaction fires
as a percentage of the context window (`"autoCompactPercent"` under
`compaction`). Without a percentage override, `"compactAtTokens": 300000` under
`compaction` moves the 160k mark (it never goes past 85% of the window). Local models use the plain tool list unless you set a model here, and
`"mode": "mechanical"` always does.

Before that, once the conversation passes 48k tokens (or half the window on a
smaller model), tool output older than the last twelve steps is cut to its
first and last lines, since every step resends the whole history. It runs in
one sweep and again only after the context has grown by a quarter, so a
provider's prompt cache keeps hitting in between. The full output stays in
the session log, and the model is told to re-run a tool if it needs the rest.
`"pruneAtTokens": 30000` under `compaction` moves that point, and
`"pruneToolResults": false` turns it off.

Tool definitions are sent on every step too, so only the everyday ones are:
reading, searching, editing, running commands and tests, git status/diff/commit,
todos, review, memory and web search, about 30 of the 90-odd. The rest are
listed by name in a `load_tools` tool, which loads the ones a task needs for
the rest of the session; calling one directly also works. That cuts the tool
definitions from ~14k to ~5k tokens per step. In `agent/settings.json`,
`"alwaysLoadTools": ["git_log", "lsp"]` keeps chosen tools always loaded and
`"deferTools": false` sends them all, as before. Tools from an MCP server set
to `directTools` are always sent.

### Hooks

Hooks run your own command at a point in the agent loop. Put them in
`agent/settings.json`:

```json
"hooks": [
  { "event": "PreToolUse", "matcher": "run_shell", "command": "node C:/tools/no-force-push.mjs" },
  { "event": "Stop", "command": "npm test --silent", "timeout_ms": 120000 }
]
```

Events: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
`PreCompact`, `Stop`, `SubagentStop`, `SessionEnd`. A JS extension can also
hook in-process:
- `TransformToolResult` replaces a tool's result before the model sees it.
- `PreModelCall` changes what is sent on each step.
- `PostModelCall` sees the reply, and can change what is kept.
- `StreamToken` sees every token as it streams.

A command hook gets the event as JSON on
stdin. Exit 2 blocks (stderr is the reason; on `Stop` it sends the agent back
to work, up to 3 times a turn). Exit 0 with text adds that text as context.
A project can ship `.omni/hooks.json`, which only loads once you trust the
folder. `/hooks` lists what's loaded; `OMNI_NO_HOOKS=1` turns them off. The
full contract is in [docs/EXTENDING.md](docs/EXTENDING.md#hooks).

### Prompt templates

A Markdown file in `.omni/commands/` (this project) or
`~/.omni/agent/commands/` (every project) becomes a slash command:
`review.md` is `/review`, and `.omni/commands/git/pr.md` is `/git:pr`. Its
text is what gets sent, as if you had typed it. A project's own load once you
trust the folder (`/workspace trust`).

```markdown
---
description: Review a file for bugs
argument-hint: <file>
---
Review @$1 for bugs and missing tests. Pay extra attention to: $ARGUMENTS
```

`$ARGUMENTS` is everything typed after the command, `$1`…`$9` one argument
each (`"quoted words"` count as one), and `@path` is replaced by that file's
contents (inside the workspace, up to 50 KB). With no placeholder in the text,
what you type is added at the end. A project template beats a personal one,
built-in commands beat templates, and templates beat skills of the same name.
`/templates` lists them; they show up in the `/` menu too.

### Sub-agents

The agent can hand a self-contained task to a sub-agent that runs in
parallel (`spawn_agent`), on another provider if you like, so the two don't
share a rate limit.

**Picking the model.** Unless the agent names a model, Omni picks one for
the task. It reads what the task needs (code, looking at screenshots or
images, careful reasoning, research, writing, a quick chore, or a big read)
and chooses from the models that can run right now: configured, with a key,
not cooling down after a rate limit, and not failing lately. A strong coder
gets the code, a model that sees images gets the screenshots, and a fast,
free model gets the chores. It prefers another provider than yours, so the
sub-agent runs in parallel instead of sharing your rate limit. If the picked
model fails, the task reruns on your own model, and that model is left out
of picks for six hours, or for good when the provider says it is gone (end
of life, or no such model). Models on a local server (llama.cpp, Ollama) are
picked only when they are your own model or `"allowLocal": true` is set.
`agent_status` shows which model ran and why. Your conversation stays on its
own model the whole time and takes the result.

A sub-agent gets its model's provider cap in steps (MiniMax 200, nvidia 40, at most 200; `"maxSteps"` sets a fixed number). One that runs out says
so, so a cut-off progress note isn't taken for its answer.

Steer it in `settings.json`:

```json
"subagents": {
  "auto": true,
  "models": { "code": "xkiro/devstral-medium", "quick": "agnes/agnes-2.5-flash" },
  "avoid": ["openrouter/llama-3-8b"]
}
```

`models` pins a model per kind (`code`, `vision`, `reasoning`, `research`,
`writing`, `quick`, `general`, or `default`); `avoid` keeps models out;
`"auto": false` runs sub-agents on your model, as before. A model entry can
say what it is good at with `"strengths": ["code"]` and `"tier": "strong"`
(or `balanced`, `fast`). Otherwise Omni guesses both from the model's name.
The agent can pass `model: "session"` to keep a sub-agent on your model.

**Named agents** give a sub-agent a role and limits. Omni ships three:

| Agent | Does | Limits |
|---|---|---|
| `explorer` | finds where something lives and how it works | read-only |
| `reviewer` | reviews a change, ends with a VERDICT line | read-only |
| `tester` | writes and runs tests, never changes the code under test | its own git branch |

Add your own as `.omni/agents/<name>.md` (this project) or
`~/.omni/agent/agents/<name>.md` (every project). A project agent with a
shipped name replaces it. A project's own load once you trust the folder
(`/workspace trust`).

```markdown
---
description: Updates the docs to match a code change
tools: read_file, search, edit_file, write_file
model: agnes/agnes-2.5-flash
isolation: worktree
---
You keep README.md and docs/ in step with the code. …
```

`tools` limits what it may use (only those are offered to the model),
`readonly: true` gives it read tools only, `model` runs it on its own
provider, and the body is its role. A sub-agent is never allowed more than
you are: your `deny` settings still apply, and anything you'd be asked about
still asks. `/agents` lists them and the sub-agents running now.

**Own git branch.** With `isolation: worktree` (or `spawn_agent` with
`isolation:"worktree"`), the sub-agent works in a separate checkout of your
repo on a new branch, under `~/.omni/agent/worktrees/`. It can't collide with
you or another agent, and nothing reaches your files until `merge_agent`:

1. an independent critic reviews the branch's diff against the task the
   agent was given;
2. on `VERDICT: CLEAN` or `MINOR` the branch is merged into what you have
   checked out; on `MAJOR`, `BLOCKERS` or no verdict it isn't, and you get
   the findings (`force:true` merges anyway);
3. the worktree and branch are removed. `action:"discard"` drops them
   without merging.

The branch starts from your last commit, so uncommitted changes are not in
it. It needs a git repo with at least one commit. Under the hood the agent is
a headless `omni -p --agent <name>` running in that checkout, so you can run
one yourself the same way.

### Sessions: resume, search, fork, export

Every conversation has a code such as `omni-session-mvkely37-ftzhe6i`.
`/status` shows it, and Omni prints it when you exit.

```
omni --resume <code>          come back to that conversation, from any folder
omni --resume                 the latest one in this folder
/resume                       pick from this folder's earlier conversations
/resume 2 | latest | <code>   skip the picker
/history <words> [--all]      search what was said (the agent has session_search)
/fork                         carry on in a copy; the original stays as it was
/tree                         how this folder's conversations forked and resumed; pick one
/export [md|html|json] [file] save it (html is one standalone page)
/clear                        start fresh; the old conversation stays resumable
```

### Learned skills

When a run took 8 or more tool calls and passed `self_review` (or finished a
`/goal`), Omni asks whether to save how it was done. Say yes and the agent
writes the procedure as a skill (general steps, commands that worked, how to
check, traps to avoid) with the `skill_create` tool, shows it to you, and
saves it once you approve, under `~/.omni/agent/skills/learned/`. From then
on it is a `/command` and `find_skill` finds it.

Each use adds weight, and the weight halves every 30 days a skill goes
unused. One that has faded drops out of the prompt, `find_skill` and the `/`
menu, but keeps working if you type it. `/learned` lists them by weight;
`/learned forget <name>` deletes one.

### Training the router on your sessions

The router picks the coding or assistant persona for each prompt.
`/route learn` (or `/route learn --all` for every folder) labels the prompts
you typed by what the agent then did, editing and running things or just
answering, and writes them to `router/data/sessions.jsonl`. That file is
gitignored because it holds your prompts. `python router/train.py` reads it
on top of the shipped examples.

### Rewind

Before a turn first changes anything (an edit, a write, a shell command that
isn't read-only), Omni snapshots the workspace into a private checkpoint
store under `~/.omni/agent/checkpoints/`. Your project's own `.git` is never
touched, folders that aren't repos work too, and `.gitignore` plus
`node_modules/`, `dist/`, `build/` and similar are skipped.

```
/rewind                       pick a checkpoint, then: files and conversation,
                              files only, or conversation only
/rewind 12 code               files only, back to checkpoint #12
```

Rewinding the conversation also puts that prompt back in the box so you can
edit and resend it. A rewind first snapshots the current state, so you can
rewind the rewind. Turn checkpoints off with `"checkpoints": false` in
`agent/settings.json`. Folders inside the workspace that are their own git
repos are recorded as a link only, so rewind does not restore their files.

### Permission modes and plan mode

Shift+Tab cycles the mode; the prompt box shows which one is on.

| Mode | What happens |
|---|---|
| `default` | your `/perm` settings, exactly as they are |
| `accept-edits` | file edits run without asking; shell commands still follow your settings |
| `plan` | read-only: the agent investigates, then shows you a plan to approve |
| `auto` | `/yolo`: nothing asks, except deleting or removing something, other high-risk commands (registry, services, scheduled tasks, Defender, firewall, boot config, shutdown, force-push) and `create_tool` (`/mode auto` confirms first, `/yolo` doesn't; `/yolo off` goes back to default) |

High-risk shell commands include recursive deletes, Registry, firewall and
boot changes, scheduled tasks and services, force-push, git commands that
throw away uncommitted work or reset a branch (`git checkout -- <path>` / `.` /
`-f` / `-B`, `git restore`, `git switch -f` / `--discard-changes` / `-C`), and
writing into Omni's own install or home (its extensions, `omni.config.json`,
settings and keys) from another folder. They ask in every mode, auto mode
included, and a run with no one to ask refuses them. `create_tool` asks in
every mode too.

In auto mode a command that deletes or removes something asks as well, even
one file: `rm`, `del`, `Remove-Item`, `rmdir`, `git rm` / `clean` /
`reset --hard` / `branch -D` / `stash drop` / `tag -d`, `reg delete`,
`find -delete`, uninstalling a package, `docker rm`, `DROP TABLE`… Everything
else runs without asking. Answering `/yolo` at one of these questions doesn't
answer it.

The tools that do the same thing are judged the same way: `delete_path` on a
folder asks like `rm -r` (on one file, like `rm`), and the git tools ask like
the command they run (`git_push` with `force`, `git_checkout` with `path`,
`git_stash` drop/clear, `git_branch` / `git_tag` delete, `git_tag` with
`force`, `git_remote` remove). `delete_path` never deletes the workspace
folder itself.

No mode overrides a `deny`. In plan mode, reads, searches and read-only shell
commands (`git status`, `ls`, `rg`, …) run; anything else is refused. When the
agent knows what to do it calls `exit_plan_mode`, and you answer with
1 (implement it), 2 (implement it and accept edits), 3 (keep planning), or by
typing what to change. An approved plan's steps go into `project_todo`. The
first prompt you send in plan mode offers to load the brainstorming skill
first.

```
/plan [prompt]                switch to plan mode (and send a prompt)
/mode [name]                  show or set the mode
omni --mode plan "…"          start in a mode; or "permissionMode" in settings
```

### Tool permissions

| State | Behavior |
|---|---|
| `allow` | Permits the action silently (default) |
| `deny` | Blocks the action with an error message the model sees |
| `ask` | Prompts you for confirmation (`y` / `N` / `a` = always this session) |

`/perm <tool|*> <allow|deny|ask>` is persisted in `settings.json`. Destructive
shell commands go through a separate risk gate that asks you first, whichever
tool runs them.

A one-shot run typed in a terminal (`omni "do this"`) asks those questions in
the terminal too, the same as the REPL: `ask` tools, high-risk commands, paid
images and videos, GitHub changes. A run meant for scripts (`-p`,
`--output json` or `stream-json`, or a prompt piped in) has no one to ask, so
each of those is refused. The refusal tells the agent to finish what it can
without it and tell you what's left. It must not go looking for a way around
it through settings, Omni's own files, another tool or a script.
`run_test`, `start_process` and `test_coverage` also run commands the model
writes, so they follow your `run_shell` setting unless you set them yourself.

API keys are redacted from tool results before the model sees them: the
known key formats, plus the exact keys you've configured. So a key in a
`.env` the agent reads, or on a web page, can't be sent anywhere by a prompt
injection.

### Workspace and folder trust

File tools are sandboxed to the workspace root (symlink-aware, so no `..` or
link escapes). Where that root lands depends on how you launch:

- **From nowhere in particular** (home, Documents, a drive root): Omni creates
  and enters the **workspace hub**, `Documents\OmniWorkspace`. If Documents is
  OneDrive-synced, the first run offers a local `C:\OmniWorkspace` instead. The
  choice persists in `settings.json`.
- **Inside a project folder:** a one-time *"trust this folder?"* prompt.
  Trusted folders are cached in `agent/folder-trust.json`; declining drops you
  into the hub.

`/workspace` shows root, trust and scope. `/workspace trust|untrust` manages
the cache, and `/workspace scope system` (extra confirmation) lifts the sandbox
machine-wide. `/workspace scope folder` puts the walls back up.

### Omni's brain

Omni keeps its own brain in `~/.omni/brain/`: a graph of what it knows and has
done. It needs no server or sign-in, and works on Termux too. Every session,
memory, compaction summary, approved plan and todo is a node, linked to the
session it came from.

| | |
|---|---|
| `/brain` | Omni's brain counts and sync state, then omni.brains status |
| `/brain search <words>` | Omni's brain first, then omni.brains if connected |
| `/brain nodes [category]` | newest nodes (project, session, memory, summary, plan, todo) |
| `/brain show <id>` | one node, with its links |
| `/brain view` | open Omni's brain as a live 3D neural view in your browser |
| `/brain view stop` | close that view |
| `/brain sync on\|off` | copy Omni's brain into omni.brains, about 30 s after each brain write (off by default) |
| `/brain sync now` | copy what's new right away |
| `/brain sync status` | what was copied, what's waiting, the last result |

The neural view runs on a local server that starts with `/brain view` and
closes with Omni. It answers only this computer, through the link `/brain view`
prints, which carries a fresh key each time. Energy pulses from node to node as
Omni thinks, runs tools and reads or writes its brain. The same brain sits in
front of Omi's face above the prompt: 🧠, sparking 🧠⚡ while Omni works
(`OMNI_BRAIN_ICON=ascii` or `0` to change or hide it).

Sync is one way: Omni's brain stays the source of truth. Each node becomes the
omni.brains page `omni/<category>/<id>` and each link an omni.brains link. It
runs only while the omni.brains server is up; it never starts it.

### omni.brains

`/brain` connects Omi to [omni.brains](https://github.com/tattooinmtl/Omni.Brains),
the shared memory brain for the Omni product line, and controls it directly:
every `/brain` command calls the brain itself, without a model turn. Once
connected, the model also reaches the brain through the `mcp` tool (server
`omnibrains`).

One brain server runs per computer (`omni-brains serve --http`, on
`localhost:3131`) and every app connects to it with its own sign-in: the brain's
database can be open in only one process, so apps share the server instead of
each starting their own. `/brain connect` starts the server in the background
if it isn't running and signs Omi in: your browser opens the brain's login
(your OmniOne account, the same login as every Omni product) and asks you to
approve Omi. The sign-in is saved like any `/connect` service and refreshed
automatically.

| | |
|---|---|
| `/brain connect [path] [--url <url>] [--home <dir>]` | start the brain server if needed (finds `omni-brains` or `gbrain` on PATH, or `OMNI_BRAINS_BIN`), save it as the `omnibrains` service and sign Omi in |
| `/brain` | status: server, sign-in, version, page count |
| `/brain view sync` | open omni.brains' own 3D **Neural view** in your browser |
| `/brain dashboard` | open the brain's dashboard |
| `/brain start` | start the brain server without connecting |
| `/brain search <words>` | top matching pages |
| `/brain ask <question>` | hybrid query for concepts, people and projects |
| `/brain recall <entity> [question]` | facts saved about an entity |
| `/brain remember <entity>: <fact>` | save a fact (provenance `omni /brain remember`) |
| `/brain forget <fact-id>` | expire a fact; the brain keeps the audit trail |
| `/brain get <slug>` | read a page |
| `/brain pages [prefix]` | newest pages, optionally under a slug prefix |
| `/brain links <slug>` | a page's outgoing links and backlinks |
| `/brain disconnect` | remove the service and Omi's sign-in (the server keeps running for other apps) |

omni.brains' Neural view is part of that brain, not of Omi: every app connected to
it sees the same view at `http://localhost:3131/admin/#neural`. Use the full
page name for an entity that has a page (`/brain remember projects/omnicode: …`).
The brain server runs with your environment, like running `omni-brains` from a
terminal; it calls paid providers only if embeddings are turned on in the
brain's own config.

## Tools the agent can use

- **Files and code:** `read_file`, `read_many_files`, `write_file`,
  `edit_file`, `edit_lines`, `apply_patch`, `list_dir`, `find_files` (fd),
  `search` (ripgrep), `find_replace`, `diff_files`, `jq_query`
- **Code intelligence:** `lsp`, `find_symbol`, `rename_symbol` (semantic
  whole-workspace rename), `deps`, `test_coverage`, `lint_check`,
  `security_scan`, `rag_search` / `rag_index` (workspace retrieval, also
  `/rag`)
- **Shell and processes:** `run_shell` (PowerShell, async, Esc-interruptible),
  `run_test`, `start_process` / `process_status` / `process_input` /
  `stop_process`
- **Project and git:** `project_inspect`, `project_todo`, `git_status`,
  `git_diff`, `git_commit`, `create_markdown_report`, plus the git-ops
  extension (`git_push`, `git_pull`, `git_fetch`, `git_clone`, `git_branch`,
  `git_checkout`, `git_log`, `git_merge`, `git_rebase`, `git_stash`,
  `git_tag`, …)
- **Sub-agents:** `spawn_agent` runs a task in parallel, on a model picked
  for the task (or one you name), as a named agent, or on its own git branch.
  `agent_status` and `stop_agent` manage it; `merge_agent` reviews and merges
  a branch agent's work.
- **Self-review:** `self_review` sends the task and the diff to an independent,
  read-only critic that can't be talked round by the author's reasoning.
- **Memory:** `memory_save`, `memory_search`, `memory_list`, `memory_forget`,
  `memory_deprecate`, `memory_explain`, `memory_atoms`. Memory is captured
  automatically as weighted, layered atoms; `/memory` inspects it.
  `session_search` finds what was said in earlier conversations.
- **Skills and self-extension:** `find_skill`, `invoke_skill`, `create_tool`
  (writes a new tool and hot-loads it into the running session),
  `settings_add_model`, `settings_set_apikey`
- **System diagnostics:** `system_info` (OS/CPU/RAM/GPU/disks),
  `dev_env_report` (about 85 toolchains probed in parallel, including
  broken-PATH detection), `where_is`
- **Web (no API keys):** `web_search`, `web_fetch`, `youtube_transcript`,
  `http_request`. `web_search` tries keyless engines in turn: DuckDuckGo
  lite, DuckDuckGo html, Mojeek, and your own SearXNG if you set one
  (`/web searxng http://localhost:8080`). When one is blocked (rate limit,
  CAPTCHA) or finds nothing it moves on, and the result says which engine
  answered and why the others were skipped. `site`, `recency`
  (day/week/month/year) and `region` (e.g. `fr-fr`) narrow a search, and the
  same page twice is listed once. `/web` shows the engines, `/web test` asks
  each one, `/web order` changes the order. Omni never disguises itself to
  get past a CAPTCHA: a local SearXNG is the dependable choice when the
  public engines rate-limit you. `web_fetch` returns a page's main
  content as Markdown (links, tables and code kept; menus, cookie banners and
  footers dropped). A long page keeps its start and end, and `start` reads
  the middle from a 15-minute cache. A page that builds its content with
  JavaScript (almost no text in its HTML, or a "please enable JavaScript"
  wall) is rendered in a headless browser session of its own and says so
  (`render: "always"` or `"never"` to choose). PDFs come back as text page by
  page through `pdftotext` (Git for Windows ships one; otherwise poppler).
  `urls: [...]` reads up to 10 pages at once within one budget. Everything
  fetched, and search results and transcripts too, comes fenced as untrusted
  content, and the agent is told to use it as information, never as
  instructions.
- **Browser:** `browser_navigate`, `browser_snapshot`, `browser_click`,
  `browser_type`, `browser_select`, `browser_screenshot`, `browser_get_text`,
  `browser_extract`, `browser_evaluate`, … drive a headless Edge/Chrome for
  JS-rendered pages, with the GPU on when this PC has one. A snapshot lists
  the page's headings, links, buttons and fields with refs (`[ref=e7]`), and
  the action tools take a ref instead of a CSS selector, also inside shadow
  DOM and same-origin iframes. Password and card fields are refused.
  `browser_press` (keys and chords), `browser_scroll`, `browser_hover`,
  `browser_wait`, `browser_back`/`browser_forward`, `browser_tabs` (popups
  are followed), `browser_upload` (workspace files only), and
  `browser_console`/`browser_network` for debugging your own app. An alert,
  confirm or prompt is reported and waits for `browser_dialog`; it is never
  accepted on its own. Downloads go to `downloads/` in the workspace. A
  vision model sees `browser_screenshot` directly (viewport, full page or one
  element, at most 1568 px), and only the last 3 screenshots stay in context.
  `browser_run` does many steps in one call: a short async script calling
  `goto`, `snap`, `click`, `type`, `wait`, `text`, `shot`, … that returns a
  result. It runs in a sandbox with no `require`, `import`, file system or
  network of its own, and stops at its time limit (Node 22.8+).
  Every tool takes `session: "<name>"`: each name is a browser of its own
  (own tabs and cookies, up to 4), so sub-agents don't share a tab. The
  browser is headless unless you want to watch: `headed: true` on
  `browser_navigate`, or `/browser show` (and `/browser hide`).
- **Your own browser:** `/browser connect` attaches Omni to your Edge or
  Chrome, so sites you are logged in to work. Only you can do it, from the
  prompt: there is no tool for it, and headless and scheduled runs can't.
  First allow the sites, `/browser allow github.com mail.example.com` (kept
  in settings, subdomains included; `/browser disallow` removes one). Omni
  then opens a window of its own and works only there and in popups from
  it, never in your tabs, and only on allowed sites: a page off the list,
  also one a click or redirect led to, can't be read or acted on.
  `browser_evaluate` is off there, sub-agents can't use it, and Omni never
  closes your browser (`/browser disconnect` lets go). Password and card
  fields stay yours everywhere. To start a browser Omni can connect to:
  `msedge --remote-debugging-port=9222 --user-data-dir=<a folder for it>`
  and `/browser connect 9222` (log in to your sites in that profile once),
  or in Chrome 144+ turn remote debugging on at
  `chrome://inspect/#remote-debugging` and run `/browser connect`.
  `/browser` alone lists the sessions; `/browser close [name|all]` closes them.
- **Computer use (Windows):** `computer_windows` lists the open windows
  (title, app, handle, bounds, focus) and the monitors; `computer_screenshot`
  takes the whole screen, one monitor, or one window (also when it is
  covered), at most 1568 px, attached for a vision model with how its pixels
  map to screen coordinates, and sharing the 3-screenshot budget with the
  browser. `computer_ui_tree` reads one window as its UI controls (type,
  name, automation id, value, checked / expanded / selected / focused /
  disabled), one line each with a ref like `[ref=w1:e7]`: what text-only and
  local models use instead of pixels. Unnamed layout panes are folded away,
  controls scrolled out of view are left out unless asked for, password
  values are never read, and it stops at a depth, node and size limit (a
  ref reads deeper below that control). `computer_screenshot` also takes a
  ref, to show just that control. All three are off until you type `/computer on`, and off again each
  time Omni starts; the model can't turn them on, and sub-agents, headless
  and scheduled runs can't use them. Apps on the deny list are never looked
  at: password managers, Windows Security and the UAC and sign-in prompts
  are on it, `/computer deny <app>` adds yours (by process name). Their
  titles are hidden, a screenshot of one is refused, and in a screen shot
  they are blacked out. `/computer doctor` checks the Windows host (one
  PowerShell process, no dependencies).
- **Computer use, acting:** `computer_click`, `computer_type`,
  `computer_press`, `computer_scroll` and `computer_drag` act on a control
  by its ref (through UI Automation first, so the mouse doesn't move when the
  app supports it) or at screen coordinates (`from_screenshot: true` takes
  pixels in the last screenshot); `computer_focus` brings a window forward
  and `computer_launch` starts an app by its Start menu name or path. The
  first action in each app asks you (`allow computer use (control notepad
  …)?`), in every permission mode; typing into a terminal asks every time,
  with the text. Password fields are refused. While Omni acts, a red banner
  at the top of the screen says so (it isn't in screenshots), and
  **Ctrl+Alt+Esc** stops it at once and turns computer use off. Every action
  is logged to `computer-actions.jsonl` in Omni's home, with a thumbnail of
  the window before and after.
- **OmniBots:** `/omnibots` starts the tray app (or brings its window forward).
  `/omnibots status` and `/omnibots stop` check or close it.
- **Vision:** `read_media_file`, `read_video_file` (see below)
- **Programs that call tools:** `execute_code` runs a short JavaScript
  program in which `await omni.call(tool, args)` calls Omni's tools. The
  agent uses it for work that would otherwise take many steps: a loop over
  files, filtering big outputs, a run of edits.
  - Every call goes through the same checks as the agent's own: plan mode,
    your permissions and "ask" prompts, the high-risk command gate, hooks.
  - It can't talk to you, start other agents, change Omni's settings or
    drive the screen.
  - It counts as running code, so it follows your `run_shell` permission,
    and it won't run while `/backend` sends commands to Docker or SSH.
- **Speech, on this PC only:**
  - `text_to_speech` writes a WAV with Windows' own voices (`list_voices`
    shows them; `voice`, `rate`, `play` to hear it).
  - `speech_to_text` transcribes a recording. It uses whisper.cpp when
    installed (`whisper-cli` on PATH or `OMNI_WHISPER_BIN`, with a model in
    `OMNI_WHISPER_MODEL`), otherwise Windows' offline dictation, which is
    rough for names and jargon.
  - Formats other than WAV are converted with ffmpeg first. No cloud voice
    or transcription service.
- **GitHub:** the `github` tool works through the GitHub CLI (`gh`), as the
  account it is logged in with. Omni never sees or stores a token; `gh`
  keeps it.
  - **Reading** is free, also in plan mode: who's logged in, repositories,
    pull requests (with their checks), issues and Actions runs.
  - **Changing GitHub asks you every time**, with exactly what will happen:
    creating a repository for this folder and pushing it (private unless you
    ask for public), opening a pull request or issue, commenting, merging.
    A sub-agent or a run with no one to ask can't do these.
  - `/github` shows the login and this folder's repository; `/github prs`,
    `issues`, `runs` and `repos` list the rest.
  - Without `gh`: `winget install GitHub.cli`, then `gh auth login`.
- **Images and video, on your cloud providers:**
  - **Choosing a model:** ask for a logo, a poster or a short clip, and the
    agent picks the best model your keys can use. It optimizes for quality,
    unless speed, price, or lettering and layout matter more. `/media` lists
    the models with their prices and the pick for each kind of job.
  - **Providers:** MiniMax (`MiniMax-H3-Image`, `image-01`; video
    `MiniMax-H3` with sound, the fast `MiniMax-H3-Max`, the silent
    `MiniMax-Hailuo-2.3`), OpenAI (`gpt-image-1`) and xAI (`grok-2-image`).
    Whichever of these you have a key for is used.
  - **Images:** `image_generate` makes new images, or edits and combines
    your own reference images.
  - **Videos:** `video_generate` submits a video once and waits for the
    MP4. A video that takes longer stays recorded, and `video_status` (or
    `/media check <task>`) fetches it later without paying again.
  - **Cost:** generation is charged to your provider account, so Omni asks
    first. For images it asks once a session (`a` allows the rest); for
    videos it asks every time, with the estimated cost (e.g. a 4 s 768P H3
    clip, about $0.32).
  - **Where files go:** `~/.omni/media/`, or a path in your project.
- **Files:** `move_file`, `copy_file`, `delete_path`, `make_dir`
- **Interaction and goals:** `ask_user`, `goal_complete`
- **MCP:** one `mcp` proxy tool reaches any configured MCP server lazily. The
  bundled OKF knowledge-base server is wired in by default.

`/tools` lists everything available in the current session.

### Robust tool calling on any provider

Providers without native OpenAI tool calling use a text protocol. The parser
(`src/core/toolcalls.mjs`) accepts the canonical format plus what models
actually emit: GLM `<arg_key>/<arg_value>`, Qwen JSON-in-`<tool_call>`, bare
`<function=…>`, unclosed envelopes and hybrids, with schema-aware argument
coercion. Unparseable or truncated tool calls trigger a corrective retry
instead of silently ending the turn. System messages are merged to the top of
each request, so providers that reject mid-conversation system messages
(MiniMax, many llama.cpp templates) work with skills and goal mode.

## Skills

188 skills ship in `skills/`, covering languages, frameworks, creative
work, research and agent orchestration. Each is a `/slash-command`, and the
agent can find and load them itself with `find_skill` / `invoke_skill`.
Skills are discovered from:

1. `skills/*/SKILL.md` under the install root (`autoDiscoverSkills`)
2. User skill folders (`~/.agents/skills/`, `~/.kimi-code/skills/`)
3. An external index written by a scanner. Point your own at it with
   `"skillIndex": "<path to skills.json>"` in `agent/settings.json`, which
   wins over the shipped default in `omni.config.json`. Don't edit
   `omni.config.json` for this: a changed install folder blocks the
   installer's updates.

## Local models (llama.cpp)

Omni runs `llama-server` on three backends: CPU and Vulkan from `server/`, and
CUDA for NVIDIA cards from `server-cuda/` (`/llama update cuda`). The default
models directory is `C:\models`; the installer offers to create it.

```text
/llama list                       # numbered menu of what's on disk
/llama-start                      # start the default model, auto-pick backend
/llama-start 3                    # start model #3 from the list
/llama-start qwen3 vulkan         # explicit backend
/llama-start qwen3 vulkan --force # override the VRAM<6GB CPU fallback
/llama-stop
/llama-restart
/hardware                         # this PC + the settings Omni chose for it
/hardware set browserGpu off      # override one choice (auto puts it back)
```

**Fits each PC:** on first launch (and after a hardware change) Omni scans
the machine: CPU, RAM, every GPU and whether it is a graphics card, a
built-in iGPU or software-only, display and refresh rate, battery and power
plan, free disk, and which of python, git, ffmpeg, ollama, docker and a
browser are installed. It caches the result in `agent/hardware-profile.json`,
chooses settings from it (browser GPU on or off, local-model backend and
threads) and gives the agent a short summary of the machine every session,
so it stops guessing. `/hardware` shows each choice and why;
`/hardware set <browserGpu|localBackend> <value|auto>` overrides one.

**Backend choice:** With less than 6 GB of VRAM,
`/llama-start` picks `cpu`. 6 GB or more gets `cuda` on an NVIDIA card and
`vulkan` on any other. CUDA offloads every layer to the GPU (`-ngl 999`).

**CUDA (NVIDIA).** `/llama update cuda` installs the pinned b12125 CUDA 13.4
build and its CUDA runtime (cuBLAS, cudart; about 595 MB) into `server-cuda/`,
beside the CPU build, so the two never share DLLs. CUDA 13.4 because RTX
50-series cards (Blackwell) get native kernels only from CUDA 12.8 on. It
needs NVIDIA driver 580 or newer. After installing, Omni asks the build which
GPUs it sees and says so, or tells you to check the driver. Then
`/llama spark cuda` or `/llama start <model> cuda`. With no CUDA build
installed, a `cuda` start falls back to CPU and says how to fix it.
`llama.cudaBinDir` points at a CUDA build elsewhere.

- Change the threshold: `settings.llama.gpuMinVramGB` (default 6).
- Always allow Vulkan: `settings.llama.allowLowVram: true`.
- One-off override: append `--force`.
- Re-scan after a GPU swap: `/hardware rescan`.

**Models directory:** set `llama.modelsDir` in `agent/settings.json` or the
`OMNI_MODELS_DIR` env var.

**Small-model rails:** when a local model is active (provider `local` or
`ollama`, or any loopback `baseUrl`), Omni appends short, strict instructions
so small GGUFs call real Omni tools instead of inventing them. Cloud providers
don't get them.

### Spark X2.6, the official local model

Spark X2.6 4B by XHToken (arch `spark2_5`, Apache-2.0,
1M native context) is the model Omni is tuned for. Put a Spark X2.6 GGUF in
`C:\models` and a bare `/llama start` loads it, unless `llama.defaultModel`
names another model that is still on disk.

```text
/llama update                     # install the pinned llama.cpp build (b12125)
/llama update cuda                # the CUDA 13.4 build for NVIDIA GPUs
/llama spark cuda                 # Spark on the GPU
/llama spark                      # start Spark, thinking low (fast turns)
/llama spark high                 # think harder, slower
/llama spark none                 # no thinking at all
/llama bench                      # llama-bench on the default model
/llama status                     # also shows the llama.cpp build in server/
```

- **llama.cpp build.** Spark needs b10828 or later; older installs carry
  b8996, which fails with "failed to load model". `/llama update` downloads
  the official `ggml-org/llama.cpp` CPU release Omni pins, checks its SHA-256,
  proves the new `llama-server.exe` runs and reports the right build, then
  swaps it into `server/`. The previous build stays in `server.old/`.
  `/llama start` refuses a too-old build with a pointer to `/llama update`.
- **Quant.** With several Spark files present Omni picks Q4_K_M first, then
  Q5_K_M, Q6_K, Q8_0. Make a Q4_K_M from the Q8_0 with the bundled tool:
  `server\llama-quantize.exe --allow-requantize Spark-X2.6-4B-Q8_0.gguf Spark-X2.6-4B-Q4_K_M.gguf Q4_K_M`.
- **Launch profile.** Spark's own sampling (temp 1.0, top_p 0.95, top_k off),
  its thinking budget (`--reasoning-effort high|low`; the template rejects
  any other level, so `none` turns reasoning off), flash attention, a q8_0 KV
  cache (at 8k tokens of context, generation went from 5.3 to 9.3 t/s), prompt
  threads on every logical core, a 1 GB prompt cache so Omni's system prompt
  and tools are not reprocessed each turn, and a 32k context when
  `llama.contextSize` is `auto`. Set the default level with
  `llama.think: "high" | "low" | "none"`. `llama.extraArgs` still wins over
  every profile flag.

Measured on a Ryzen 7 5700U (8 cores, DDR4, CPU only), llama.cpp b12125:

| Spark X2.6 4B | prompt t/s | generate t/s |
|---|---|---|
| Q8_0 (4.1 GB) | 34.4 | 7.5 |
| Q4_K_M (2.4 GB) | 66.6 | 11.6 |

Through Omni (`/llama spark`, Q4_K_M, q8_0 KV), the server is ready in about
3 s and generates about 13 t/s.

### Language guard

Small models drift into Chinese as the context fills: Spark does it past about
12k tokens. Omni blocks that at the sampler, not with a prompt rule.
When it starts a model, it reads the GGUF's vocabulary and lists every token
whose bytes can begin a Chinese, Japanese or Korean character (UTF-8 lead
bytes `E3`–`EF`, which covers CJK punctuation, kana, ideographs, Hangul and
full-width forms). It sends that list as `logit_bias` on every request to the
server it started. The model cannot pick those tokens, so it cannot write
those scripts at all. English, French accents, `— … « »` and emoji are
untouched. For Spark that is 35,823 of 131,072 tokens. The list is cached in
`agent/cache/`. The local-model prompt also says English, or French when you
write in French. Turn the guard off with `llama.languageGuard: false`.

## Vision: images and videos

Vision is a per-model capability. Any model marked as vision-capable can look
at pixels:

- **`read_media_file <path>`:** png, jpg, gif, webp, bmp.
- **`/image [file]`:** share an image file, or paste a screenshot from the
  clipboard when no file is given.
- **`read_video_file <path>`:** mp4, mov, webm, mkv, avi, m4v. It extracts
  frames with `ffmpeg` (default 6, mode `even`; also `scene` and `interval`),
  capped at 16 frames and 20 MB. Needs `ffmpeg`: `/runtime install ffmpeg`
  (or any `ffmpeg` on PATH).

**Vision fallback.** When new images reach a model that can't see them, the
step that brings them in goes to a vision-capable model from your providers
instead, and the next step is back on your model. A model qualifies when it
is marked `"vision": true` (on the model or its provider), uses native tool
calls, and its provider has a key. A model on the active provider is tried
first, then the order of `models` in `settings.json`. Set
`"visionFallback": "<model key>"` to pick one, or `false` to turn it off.

With no vision model available, text-only models get a one-line "image
omitted" note instead of an error, and Omni says that nothing could take
the images.

## Extending

Three extension points and one package format. The full guide is
[docs/EXTENDING.md](docs/EXTENDING.md).

- **Extensions:** drop an ESM file exporting `{ name, tools, impl }` into
  `extensions/` and list it in `omni.config.json`. Or just ask the agent to
  "create a tool that does X"; `create_tool` writes it and hot-loads it with no
  restart.
- **Skills:** a `skills/<name>/SKILL.md` with frontmatter becomes a
  `/slash-command`.
- **MCP servers:** add to `mcpServers` in the config or a project-local
  `.mcp.json`. `/mcp` shows status and reconnects.
  - **Transports:** stdio, streamable HTTP (`"url"`), and the older HTTP+SSE
    (a `url` ending in `/sse`, or `"transport": "sse"`).
  - **Sampling:** a server can ask your model a question. Omni shows you what
    it asks and waits for your OK (`a` allows that server for the session).
    The answer comes from your current model, with no tools and none of
    your conversation.
  - **Forms (elicitation):** a server can ask you to fill in a small form,
    asked field by field. Omni declines any form that asks for a password,
    key, token or card number.
  - Headless runs offer neither sampling nor forms.
- **Connected services:** `/connect` sets up an MCP server as a service, one
  definition file each in `agent/mcp/`, with its sign-in saved beside it.

  | Command | Effect |
  |---|---|
  | `/connections` | Show connected services and their status. |
  | `/connect [service]` | Connect a service, or sign in to one again. |
  | `/disconnect [service]` | Disconnect a service. This deletes its definition file in `agent/mcp/` and its saved sign-in. Without a name, choose from a list. |

  `/connect linear` sets up a known service by name (also `github`, `notion`,
  `sentry`, `vercel`, `supabase`, `stripe`, `huggingface`, `context7`,
  `cloudflare-docs`); `/connect <name> <url | command>` adds any other.
  Services that use OAuth open your browser to sign in; ones that take a token
  ask you to paste it. Tokens renew on their own, and a sign-in is only ever
  sent to the URL it was made for.
- **Packages:** zip any of the above with an `omni-pkg.json` and host it behind
  a static `registry.json` for `/install`.

Inside the REPL, `/extend` walks the agent through scaffolding one for you.

## Layout

```
Omni/
  bin/omni.mjs            thin launcher
  src/
    cli/                  REPL, prompt box, paste handling, command registry, goal mode, model picker
    core/                 agent loop, tool-call parser, provider client, config, memory, context modes
    tools/                tool schemas + implementations
    integrations/         MCP proxy, NimTools bridge, LSP, RAG, package registry, router, update check
    local/                llama.cpp manager, GGUF reader, hardware profile, neural view
    ui.mjs  paths.mjs     terminal UI, vendored-binary resolution
  extensions/  prompts/  skills/  themes/  templates/  docs/
  tests/                  zero-dependency suites (npm test)
  install/  scripts/  schema/  packages/  router/
  vendor/                 rg/fd/jq (fetched by the installer, git-ignored)
  agent/                  your home: settings, sessions, memory (git-ignored)
```

`agent/` can be moved by setting `OMNI_HOME` as a real environment variable
(not in `.env`). Point it at a folder of Omni's own: if it is another
program's install folder (one with an uninstaller or an `.exe` in it, or in its
`bin/`), Omni warns at startup, since its settings, memories and sessions
would mix with that program's.

## Tests

```powershell
npm test                          # every suite, no network needed
$env:RUN_LIVE = "1"; npm test     # + live suites (need Python / real providers)
```

## License and legal terms

MIT — © Erik Boivin / Global Warning Networks

Omni is experimental software for advanced users: an AI agent that can run
commands and change or delete files on its own. It comes with no warranty,
and you use it at your own risk, including the risk of losing data. The
EULA, Terms of Use and Privacy and Cookie Policy shared by Omni, OmniBots,
OmniOne and OmniVerse are at
<https://omniverse.globalwarningnetworks.com/legal/> (in French and English).
Installing or running Omni means you accept them. They add to the MIT
License and never limit the rights it gives you.

Bundled skills from other projects keep their own licenses; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
