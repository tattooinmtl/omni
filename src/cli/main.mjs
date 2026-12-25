// CLI entry: startup wiring, non-interactive flags, package subcommands,
// one-shot mode, and hand-off to the interactive REPL.

import { recordFor, promptMessage } from "../core/synthetic.mjs";
import { c, infoLine, warnLine, errorLine, costLine, shutdown } from "../ui.mjs";
import {
  loadSettings, saveSettings, resolveModel, setProviderKey, Session, turnMaxIterations,
  foreignHomeWarning,
} from "../core/config.mjs";
import { runTurn } from "../core/agent.mjs";
import { registerExtensions, memoryPreamble, setSessionCtx, refreshAgentCatalog } from "../tools/index.mjs";
import {
  loadProjectConfig, loadSkills, buildSystemPrompt, INSTALL_ROOT, loadMcpConfig,
} from "../integrations/extras.mjs";
import {
  installPackage, uninstallPackage, listInstalled, searchRegistry, DEFAULT_REGISTRY,
} from "../integrations/registry.mjs";
import { registerMcpProxy, disconnectAll as disconnectMcpServers } from "../integrations/mcp.mjs";
import { registerNimToolsProxy, disconnectBridge } from "../integrations/bridge.mjs";
import { classifyIntent, warmSidecar, killSidecar } from "../integrations/router.mjs";
import { shutdownAll as shutdownLspServers } from "../integrations/lsp.mjs";
import { applySkill, applySkills, resumeSessionInto, resumeTarget, reportMissingKey, reportInsecureEndpoint, maskKey, evictEphemeralSkillMessages } from "./helpers.mjs";
import { activeModelBlockedByHealth } from "./models.mjs";
import { registerGoalTool } from "./goal.mjs";
import { initWorkspace } from "../core/workspace.mjs";
import { startRepl } from "./repl.mjs";
import { readContextMode } from "../core/context-mode.mjs";
import { loadMachineContext, applyMachineEnv } from "../local/hardware-profile.mjs";
import { addVendorToPath } from "../local/runtime-pack.mjs";
import { currentVersion } from "../integrations/update-check.mjs";
import { dispatchCommand, findCommand, skillLoadedLine, slashKind, parseSlashLine } from "./commands.mjs";
import { loadScannedSkills, applySkillIndexSetting } from "../core/skill-index.mjs";
import { loadInstructions } from "../core/instructions.mjs";
import { loadHooks, runHooks, submitPromptHooks, submitSkillHooks } from "../core/hooks.mjs";
import { setPermissionMode, getPermissionMode } from "../core/permission-mode.mjs";
import { parseHeadlessFlags, isPackageCommand, captureStdout, streamSessionEvents, buildResult, readStdin, logFailure, EXIT } from "./headless.mjs";
import { loadTemplates, expandTemplate } from "../core/templates.mjs";
import { loadAgents, agentSystemPrompt, agentPermissions, agentAllowedTools } from "../core/agents.mjs";
import { loadLearnedSkills } from "../core/skill-learn.mjs";
import { isSessionCode } from "../core/config.mjs";
import { isFolderTrusted, untrustedProjectFiles, TRUST_HINT } from "../core/workspace.mjs";
import { publishActivity } from "../local/activity-bus.mjs";
import { canAskInTerminal, oneShotAsker } from "./oneshot-ask.mjs";

// Every child process the CLI may have started. Safe to call more than once
// and safe when nothing was ever started — each teardown is a no-op then.
function stopBackgroundChildren() {
  try { disconnectMcpServers(); } catch { /* best effort */ }
  try { disconnectBridge(); } catch { /* best effort */ }
  try { killSidecar(); } catch { /* best effort */ }
  try { shutdownLspServers(); } catch { /* best effort */ }
}

export async function main(args) {
  // The terminal can go away without a SIGHUP (a console host that exits, a
  // closed pipe): the next write fails with EPIPE or EIO, and with no handler
  // that error crashed Omni without its cleanup. Same cleanup as SIGHUP,
  // without writing to the terminal again. Any other stream error is left
  // alone, as before. Registered before Omni's first write (the hardware
  // scan notice, a warning): set up later, that first write's EPIPE escaped
  // and Omni exited 1. saveOnExit is defined further down and plugged in then.
  let saveOnTerminalGone = () => {};
  const terminalGone = (e) => {
    if (e?.code !== "EPIPE" && e?.code !== "EIO") throw e;
    saveOnTerminalGone();
    stopBackgroundChildren();
    process.exit(129);
  };
  process.stdout.on("error", terminalGone);
  process.stderr.on("error", terminalGone);

  // Runtime-pack tools (vendor/: ffmpeg, rg, fd, jq, language servers) win
  // over PATH, for Omni's own lookups and every child process it starts.
  addVendorToPath();

  // `omni runtime …` manages that pack and exits; it needs no settings,
  // workspace or model. The installer calls it for the runtime option.
  if (args[0] === "runtime") {
    const { runtimeCommand } = await import("./runtime-cmd.mjs");
    process.exit((await runtimeCommand(null, args.slice(1).join(" "))) ? 0 : 1);
  }

  // `omni llama update [cuda]` installs a pinned llama.cpp build and exits.
  // The installer calls it for its local-AI option (OMNI_LLAMA).
  if (args[0] === "llama") {
    const { llamaHeadless } = await import("./llama-cmd.mjs");
    process.exit((await llamaHeadless(args.slice(1).join(" "))) ? 0 : 1);
  }

  // `omni dashboard [status]` (or `omni products`): the Omni products
  // dashboard (products-cmd.mjs), with no session or model.
  if (args[0] === "dashboard" || args[0] === "products") {
    const { productsHeadless } = await import("./products-cmd.mjs");
    process.exit((await productsHeadless(args.slice(1))) ? 0 : 1);
  }

  // `omni schedule run <id>` is what Task Scheduler starts; `list` and
  // `run-due` are for you or another runner. No REPL, no model of its own:
  // a run is a headless child Omni (core/scheduler.mjs).
  if (args[0] === "schedule") {
    const sched = await import("../core/scheduler.mjs");
    const [, sub, id] = args;
    if (sub === "run" && id) {
      const entry = await sched.runJob(id);
      console.log(`${id}: ${entry.ok ? "done" : entry.stop}${entry.error ? ` — ${entry.error}` : ""}`);
      process.exit(entry.ok ? 0 : 1);
    }
    if (sub === "run-due") {
      const ran = await sched.runDue();
      console.log(ran.length ? ran.map((e) => `${e.job}: ${e.ok ? "done" : e.stop}`).join("\n") : "nothing due");
      process.exit(ran.every((e) => e.ok) ? 0 : 1);
    }
    for (const j of sched.loadJobs()) console.log(`${j.id}  ${sched.describeWhen(j.when)}  ${j.cwd}  ${j.prompt.slice(0, 60)}`);
    process.exit(0);
  }

  // `omni clean [yes]`: list the temp files Omni left, then erase the ones no
  // session needs. Only this exact form; "omni clean up the readme" is a prompt.
  if (args[0] === "clean" && (args.length === 1 || (args.length === 2 && /^(--)?yes$/i.test(args[1])))) {
    const { cleanCommand } = await import("./clean-cmd.mjs");
    process.exit((await cleanCommand(null, args[1] || "")) ? 0 : 1);
  }

  // --version / -V before anything else: no settings load, no workspace
  // prompt, no network. "What version am I on?" has to be answerable even
  // when the install is half-broken — that's usually when you're asking.
  if (args.includes("--version") || args.includes("-V")) {
    console.log(`omni ${currentVersion()}`);
    console.log(`install: ${INSTALL_ROOT}`);
    process.exit(0);
  }

  // Headless flags (-p, --output, --max-turns; see headless.mjs). Parsed
  // before anything prints: with json output every later line of UI text has
  // to go to stderr, or it would corrupt the JSON on stdout.
  let headless;
  try {
    headless = parseHeadlessFlags(args);
  } catch (e) {
    errorLine(e.message);
    process.exit(1);
  }
  // --rpc: JSON lines over stdio (rpc.mjs). Like json output, it needs stdout
  // to itself, so the terminal UI goes to stderr.
  const rpcIdx = args.indexOf("--rpc");
  const rpcFlag = rpcIdx !== -1;
  if (rpcFlag) args.splice(rpcIdx, 1);
  // --acp: the Agent Client Protocol over stdio, for editors (acp.mjs). Like
  // --rpc it owns stdout, so it shares the RPC setup below.
  const acpIdx = args.indexOf("--acp");
  const acpMode = acpIdx !== -1;
  if (acpMode) args.splice(acpIdx, 1);
  const rpcMode = rpcFlag || acpMode;
  const rpcOut = rpcMode ? captureStdout() : null;
  // --serve [--port n] [--token t]: an OpenAI-compatible API on 127.0.0.1 (serve.mjs).
  const serveIdx = args.indexOf("--serve");
  const serveMode = serveIdx !== -1;
  let serveOpt = null;
  if (serveMode) {
    args.splice(serveIdx, 1);
    try { serveOpt = (await import("./serve.mjs")).parseServeArgs(args); } catch (e) { errorLine(e.message); process.exit(1); }
  }
  const jsonOut = rpcMode || headless.output === "text" ? null : captureStdout();

  const settings = await loadSettings();

  // Workspace selection (core/workspace.mjs) must precede anything that reads
  // the cwd — .mcp.json discovery, session slugs, project detection — because
  // it may chdir into the workflow hub or ask to trust the launch folder.
  // Package/key subcommands never touch the workspace, so they skip it.
  const isPkgCmd = isPackageCommand(args);
  if (!isPkgCmd && !args.includes("--set-key")) {
    await initWorkspace({
      settings,
      // A headless run must never stop to ask which folder to trust.
      interactive: !rpcMode && !headless.print && headless.output === "text" && Boolean(process.stdin.isTTY && process.stdout.isTTY),
    });
  }

  // Project config: extensions + skills + prompt (omni.config.json).
  const project = loadProjectConfig();
  applySkillIndexSetting(project, settings);
  const loadedExtensions = await registerExtensions(INSTALL_ROOT, project.extensions || []);
  refreshAgentCatalog();
  // After extensions, which may register in-process hooks of their own.
  const hookLoad = loadHooks({
    installRoot: INSTALL_ROOT, files: project.hooks, settingsHooks: settings.hooks,
    projectTrusted: isFolderTrusted(process.cwd()),
  });
  for (const err of hookLoad.errors) warnLine(`hooks: ${err}`);
  const skills = loadSkills(project);
  // Skills Omni learned in earlier sessions (core/skill-learn.mjs). A bundled
  // skill wins a name clash. Faded ones stay typeable but aren't offered.
  const bundledCommands = new Set(skills.map((s) => s.command));
  const learned = loadLearnedSkills().filter((s) => !bundledCommands.has(s.command));
  skills.push(...learned.filter((s) => !s.faded));
  // Skills from the external index (omni.config.json `skillIndex`) are
  // typeable too — /gauntlet-loop, /superpowers. They stay out of `skills`
  // (and so out of the system prompt); loadScannedSkills already drops any
  // whose command a bundled skill owns, so bundled still wins a clash.
  const slashSkills = [...skills, ...loadScannedSkills(project, skills)];
  const skillByCommand = new Map(slashSkills.map((s) => [s.command, s]));
  for (const s of learned) if (s.faded) skillByCommand.set(s.command, s);

  // MCP: register the single `mcp` proxy tool. Connections are lazy.
  const mcpInfo = registerMcpProxy(loadMcpConfig(project));

  // NimTools bridge (gated on bridge.enabled).
  const bridgeCfg = settings.bridge || project.bridge || {};
  if (bridgeCfg.enabled) registerNimToolsProxy(bridgeCfg);

  // Intent router sidecar (gated on router.enabled).
  const routerCfg = settings.router || project.router || {};
  if (routerCfg.enabled) warmSidecar(settings);

  // Package-management subcommands run once and exit (no model/API key needed):
  //   omni install <name> | uninstall <name> | list | search <query>
  if (isPkgCmd) {
    const [sub, ...rest] = args;
    const baseUrl = process.env.OMNI_REGISTRY || project.registry || DEFAULT_REGISTRY;
    try {
      if (sub === "install") {
        const name = rest[0];
        if (!name) throw new Error("usage: omni install <package-name>");
        infoLine(`installing ${name} from ${baseUrl} …`);
        const { manifest, installedPaths, needsRestart } = await installPackage(name, { baseUrl });
        infoLine(`installed ${manifest.name}@${manifest.version || "?"} (${manifest.type}) → ${installedPaths.join(", ")}`);
        if (needsRestart) infoLine("restart Omni Agent to load it.");
        else infoLine(manifest.command ? `use it with ${manifest.command}` : "ready to use.");
      } else if (sub === "uninstall" || sub === "remove") {
        const name = rest[0];
        if (!name) throw new Error("usage: omni uninstall <package-name>");
        const rec = uninstallPackage(name);
        infoLine(`uninstalled ${rec.name} (${rec.type}) — removed ${(rec.installedPaths || []).join(", ")}`);
      } else if (sub === "list") {
        const installed = listInstalled();
        if (!installed.length) infoLine("no packages installed. Browse: " + baseUrl);
        else for (const p of installed) console.log(`  ${p.name.padEnd(24)} ${c.dim(`${p.type} ${p.version}`)}  ${p.description || ""}`);
      } else if (sub === "search") {
        const results = await searchRegistry(rest.join(" "), { baseUrl });
        if (!results.length) infoLine("no matching packages.");
        else for (const p of results) console.log(`  ${p.name.padEnd(24)} ${c.dim(`${p.type} ${p.version || ""}`)}  ${p.description || ""}\n    ${c.dim("omni install " + p.name)}`);
      }
      process.exit(0);
    } catch (e) {
      errorLine(e.message);
      process.exit(1);
    }
  }

  // --set-key <provider> <key> : persist an API key, then exit.
  const ski = args.indexOf("--set-key");
  if (ski !== -1) {
    const prov = args[ski + 1];
    const key = args[ski + 2];
    if (!prov || !key) {
      errorLine("usage: omni --set-key <provider> <apiKey>");
      process.exit(1);
    }
    if (!settings.providers[prov]) {
      settings.providers[prov] = { baseUrl: "", apiKey: "" };
      warnLine(`provider "${prov}" was not configured; created it (set its baseUrl in settings.json)`);
    }
    setProviderKey(settings.providers[prov], key);
    await saveSettings(settings);
    infoLine(`saved API key for ${prov}: ${maskKey(key)}`);
    process.exit(0);
  }

  // --model <key> flag
  let modelKey = settings.defaultModel;
  const mi = args.indexOf("--model");
  if (mi !== -1 && args[mi + 1]) {
    modelKey = args.splice(mi, 2)[1];
  }

  // "Last good provider" reload (TODO #v2.2.3). If the user has a
  // saved last-good model from a previous session and it still resolves
  // in the current settings, use it as the default for THIS session.
  // Order: explicit --model flag > last-good > settings.defaultModel.
  // The --model flag is checked first; if not present, last-good wins.
  if (mi === -1) {
    const { resolveLastProvider } = await import("../core/last-provider.mjs");
    const lastGood = resolveLastProvider(settings);
    if (lastGood) {
      modelKey = lastGood;
      // Note: we don't persist this back to settings.defaultModel. The
      // user's saved default is their preferred long-term default; the
      // last-good is a per-launch override only.
    }
  }

  // --resume [code]: continue the last session here, or the one with that
  // code (omni-session-…) from any folder.
  let resumeMode = false;
  const ri = args.indexOf("--resume");
  if (ri !== -1) {
    resumeMode = isSessionCode(args[ri + 1]) ? args[ri + 1].trim().toLowerCase() : true;
    args.splice(ri, resumeMode === true ? 1 : 2);
  }

  // --mode default|accept-edits|plan|auto, else settings.permissionMode.
  const modeIdx = args.indexOf("--mode");
  const modeArg = modeIdx !== -1 ? args.splice(modeIdx, 2)[1] : settings.permissionMode;
  if (modeArg) {
    try { setPermissionMode(modeArg); } catch (e) { warnLine(`${e.message}; starting in default mode`); }
  }

  let model;
  try {
    model = resolveModel(settings, modelKey);
  } catch (e) {
    errorLine(e.message);
    process.exit(1);
  }

  // Know the machine before the first turn: GPU, display, power, installed
  // tools. A cached profile costs <5ms; a new install (or changed hardware)
  // waits for one scan so the very first session already fits this PC.
  const machine = await loadMachineContext(settings.hardware, {
    onScan: () => infoLine("scanning this PC so Omni can fit its settings to it (one-time)…"),
    onFail: (why) => warnLine(`hardware scan ${why} — continuing without machine info; /hardware rescan retries`),
  });
  applyMachineEnv(machine.settings);

  const homeWarning = foreignHomeWarning();
  if (homeWarning) warnLine(homeWarning);

  // A worktree sub-agent runs as its own headless Omni; its log is a sub-agent's.
  const session = new Session({ kind: process.env.OMNI_SESSION_KIND === "subagent" ? "subagent" : "main" });
  // OMNI.md / AGENTS.md / CLAUDE.md from ~/.omni/agent and the repo root down
  // to the cwd. Each file also becomes a node under this project in /neuralview.
  const instructions = loadInstructions();
  if (instructions.untrusted.length) {
    const names = instructions.files.filter((f) => instructions.untrusted.includes(f.path)).map((f) => f.label);
    warnLine(`${names.join(", ")} ignored: this folder is not trusted (/workspace trust)`);
  }
  for (const f of instructions.files) {
    publishActivity({
      kind: "live_node", op: "add", nodeId: "instr-" + f.path.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(-60),
      parent: session._liveProjectId, label: f.label, detail: `Instructions (${f.scope}) — ${f.path}`,
      nodeKind: "file", meta: { path: f.path },
    });
  }
  const startHook = await runHooks("SessionStart", { sessionFile: session.file, model: model.key });
  for (const err of startHook.errors) warnLine(`hook ${err}`);
  const hookContext = startHook.context ? `# Session start notes (from hooks)\n${startHook.context}` : "";
  const preamble = [machine.summary, instructions.text, hookContext, memoryPreamble()].filter(Boolean).join("\n\n");
  const messages = [{ role: "system", content: buildSystemPrompt(project, skills, preamble) }];

  // Persist the current model as "last good" on every clean exit (Ctrl+C,
  // /exit, normal completion) so the next launch reloads it. Async save —
  // beforeExit gives us a chance to flush before the process tears down.
  // We do NOT save on every turn (noisy, races with /model), only on exit;
  // the in-session /model command already saves the new choice.
  // saveLastProviderOnExit leaves alone a model another Omni window saved
  // after this one started (last-provider.mjs).
  const { saveLastProviderOnExit } = await import("../core/last-provider.mjs");
  // Not from a one-shot or headless run: a script's `--model x` (which may
  // not even have a key) must not become the next interactive session's model.
  let persistModelOnExit = true;
  // The model in use at exit, not the one Omni started with: /model replaces
  // ctx.model, so saving the startup `model` here wrote the old model back
  // over the user's /model choice every time they closed the window.
  let modelAtExit = () => model;
  let savedOnExit = false;
  const saveOnExit = () => {
    if (!persistModelOnExit || savedOnExit) return;
    savedOnExit = true;
    try { saveLastProviderOnExit(modelAtExit()?.key); } catch {}
  };
  process.on("beforeExit", saveOnExit);
  // beforeExit alone missed it: /exit lets the event loop drain, with a 250 ms
  // fallback process.exit() (ui.mjs shutdown) for anything still holding it
  // open, such as an MCP server or the update check, and process.exit() skips
  // beforeExit. The save is a synchronous write, so it is safe on "exit" too.
  process.on("exit", saveOnExit);
  // These fire when stdin isn't a TTY (piped input, one-shot runs). In the
  // interactive REPL readline keeps stdin in raw mode, so Ctrl-C arrives as a
  // keypress and is handled there instead — these never pre-empt the REPL's
  // "abort the turn" behaviour. Kill the children before the hard exit.
  process.on("SIGINT", () => { saveOnExit(); stopBackgroundChildren(); process.exit(130); });
  process.on("SIGTERM", () => { saveOnExit(); stopBackgroundChildren(); process.exit(143); });
  // Windows raises SIGHUP when the terminal window is closed with its X
  // button; the OS kills the process a few seconds later regardless, so tear
  // down now (neural view, MCP servers, sidecars) instead of being cut off.
  process.on("SIGHUP", () => { saveOnExit(); stopBackgroundChildren(); process.exit(129); });
  // The terminal-gone handler (top of main) saves the model from here on.
  saveOnTerminalGone = saveOnExit;

  // The mutable CLI context shared by the REPL and every command handler.
  const ctx = {
    settings,
    project,
    skills,
    slashSkills,
    skillByCommand,
    loadedExtensions,
    mcpInfo,
    routerCfg,
    model,
    messages,
    session,
    diffPreview: settings.diffPreview ?? true,
    activePersona: null,
    routeMode: routerCfg.mode || "auto",
    routePinned: false,
    currentAbort: null,
    lastFetchedModels: [],
    goal: null,
    rl: null,
    canRaw: false,
    confirmToolUse: null,
    // Resolved once here and re-read by /personality so the user can flip
    // mode live without restarting. Every code path that gates on lean
    // behaviour reads ctx.contextMode — never settings.contextMode direct.
    contextMode: readContextMode(settings),
    instructionFiles: instructions.files,
    // Prompt templates (.omni/commands/*.md), reloaded by /templates reload.
    templates: loadTemplates(),
  };
  setSessionCtx(ctx);
  registerGoalTool(ctx);
  modelAtExit = () => ctx.model;

  // One-shot / headless: `omni "do this"`, `omni -p "do this" --output json`,
  // `omni /skill args`, `omni /template args`, or the prompt piped on stdin
  // with -p. Runs once and exits with a code scripts can act on (EXIT).
  // Every flag Omni knows was taken out of args above.
  const unknown = args.filter((a) => /^--./.test(a));
  if (unknown.length) warnLine(`ignored ${unknown.join(", ")}: not a flag Omni knows (put the prompt in quotes to keep it as text)`);
  let promptArg = args.filter((a) => !a.startsWith("--")).join(" ").trim();
  if (!promptArg && (headless.print || jsonOut)) promptArg = await readStdin();
  if (promptArg || headless.print || jsonOut) {
    persistModelOnExit = false;
    const startedAt = Date.now();
    // Every exit goes through here, so a JSON run always ends with a result.
    const finish = async (stop, error = null) => {
      // Every event goes out before the result does.
      await session.drainStream?.();
      // A run whose log lost records didn't finish cleanly, whatever the model did.
      const lost = logFailure(session);
      if (lost && stop === "done") { stop = "error"; error = lost; }
      if (error && !jsonOut) errorLine(error);
      if (jsonOut) jsonOut.emit(buildResult({ stop, error, messages, session, model: ctx.model, mode: getPermissionMode(), startedAt }));
      await runHooks("SessionEnd", { reason: stop, sessionFile: session.file, headless: true }).catch(() => {});
      stopBackgroundChildren();
      await shutdown(EXIT[stop] ?? 1);
    };
    if (!promptArg) return finish("error", "no prompt: pass one after -p, or pipe it on stdin");
    // Before the events are wired up: the old messages aren't this run's. A
    // script that asked for a conversation must not get an answer without it.
    if (resumeMode) {
      const { target, error } = resumeTarget(resumeMode, session.file);
      if (error) return finish("error", error);
      const n = await resumeSessionInto(ctx, target.file);
      infoLine(`resumed "${target.title || target.id}": ${n} message(s) · ${target.code}`);
    }
    if (jsonOut && headless.output === "stream-json") {
      jsonOut.emit({ type: "init", session: session.code, model: ctx.model.key, mode: getPermissionMode(), cwd: process.cwd() });
      streamSessionEvents(session, jsonOut.emit);
    }
    // /omnibots is a launcher, not a prompt. Run it before the model-key
    // check so `omni /omnibots status` works with no provider configured.
    const shotParts = promptArg.trim().split(/\s+/);
    const shotHead = shotParts[0] || "";
    if (shotHead.startsWith("/") && findCommand(shotHead.slice(1))?.name === "omnibots") {
      await dispatchCommand(ctx, shotHead.slice(1), shotParts.slice(1).join(" "), shotParts);
      return finish("done");
    }
    if (reportMissingKey(ctx.model)) return finish("error", `no API key for provider "${ctx.model.providerName}"`);
    reportInsecureEndpoint(ctx.model);
    const firstWord = promptArg.split(/\s+/)[0];
    const kind = slashKind(ctx, firstWord);
    const skill = kind === "skill" ? skillByCommand.get(firstWord) : null;
    // `omni -p "/a /b do X"`: run any /commands in order, load any /skills,
    // and hand remaining prompt text to the agent.
    const multi = parseSlashLine(ctx, promptArg);
    if (multi) {
      for (const cmd of multi.commands) {
        infoLine(`▸ /${cmd.name}${cmd.arg ? " " + cmd.arg : ""}`);
        const r = await dispatchCommand(ctx, cmd.name, cmd.arg, cmd.parts);
        if (r?.closed) return finish("done");
      }
      if (multi.skills.length) {
        const hooked = await submitSkillHooks(promptArg, multi.text);
        for (const err of hooked.errors) warnLine(`hook ${err}`);
        if (hooked.denied) return finish("error", `prompt blocked by hook ${hooked.by}: ${hooked.reason}`);
        for (const sk of multi.skills) infoLine(skillLoadedLine(sk));
        await applySkills(multi.skills, hooked.task, messages, session, { contextMode: ctx.contextMode });
      } else if (multi.text) {
        const hooked = await submitPromptHooks(multi.text);
        for (const err of hooked.errors) warnLine(`hook ${err}`);
        if (hooked.denied) return finish("error", `prompt blocked by hook ${hooked.by}: ${hooked.reason}`);
        const userMsg = promptMessage(multi.text, hooked.content);
        messages.push(userMsg);
        await session.append(recordFor(userMsg));
      } else {
        return finish("done");
      }
    } else if (skill) {
      const hooked = await submitSkillHooks(promptArg, promptArg.slice(firstWord.length).trim());
      for (const err of hooked.errors) warnLine(`hook ${err}`);
      if (hooked.denied) return finish("error", `prompt blocked by hook ${hooked.by}: ${hooked.reason}`);
      infoLine(skillLoadedLine(skill));
      await applySkill(skill, hooked.task, messages, session, { contextMode: ctx.contextMode });
    } else {
      if (kind === "unknown" && untrustedProjectFiles("commands")) warnLine(`${firstWord} is not a command here: ${TRUST_HINT}`);
      const text = kind === "template"
        ? expandTemplate(ctx.templates.get(firstWord.toLowerCase()), promptArg.slice(firstWord.length))
        : promptArg;
      const hooked = await submitPromptHooks(text);
      for (const err of hooked.errors) warnLine(`hook ${err}`);
      if (hooked.denied) return finish("error", `prompt blocked by hook ${hooked.by}: ${hooked.reason}`);
      const userMsg = promptMessage(text, hooked.content);
      messages.push(userMsg);
      await session.append(recordFor(userMsg));
    }
    // --agent <name>: run as a named agent (its role, tools and model). The
    // router's persona would replace the system prompt and drop the role, so
    // an agent run is never routed.
    let agent = null;
    if (headless.agent) {
      // A project agent spawned into its own worktree: the project is trusted,
      // the copy's folder is new.
      agent = loadAgents(process.env.OMNI_PROJECT_AGENT === headless.agent ? { projectTrusted: true } : {}).get(headless.agent) || null;
      if (!agent) return finish("error", `no agent named "${headless.agent}" (/agents lists them)${untrustedProjectFiles("agents") ? `; ${TRUST_HINT}` : ""}`);
      messages[0] = { ...messages[0], content: agentSystemPrompt(messages[0].content, agent) };
      if (agent.model && mi === -1) {
        try { ctx.model = resolveModel(settings, agent.model); } catch (e) { return finish("error", `agent ${agent.name}: ${e.message}`); }
      }
    } else if (routerCfg.enabled && !ctx.routePinned) {
      ctx.activePersona = await classifyIntent({ message: promptArg, settings });
    }
    if (activeModelBlockedByHealth(ctx)) return finish("error", `model ${ctx.model.key} is marked unhealthy (/doctor)`);
    // `omni "do this"` typed in a terminal asks there for anything that needs
    // the user's OK (oneshot-ask.mjs); -p and JSON runs still never ask.
    const asker = !rpcMode && canAskInTerminal({ print: headless.print, jsonOut: Boolean(jsonOut) }) ? oneShotAsker() : null;
    if (asker) {
      ctx.confirmToolUse = asker.confirmTool;
      ctx.askUser = asker.askUser;
    }
    ctx.currentAbort = new AbortController();
    const outcome = await runTurn({
      model: ctx.model,
      settings,
      messages,
      session,
      maxIterations: turnMaxIterations(ctx.model, ctx.settings),
      pauseOnToolLimit: true,
      // Wins over a routed persona's own budget (runTurn would replace maxIterations).
      turnLimit: headless.maxTurns,
      persona: ctx.activePersona,
      signal: ctx.currentAbort.signal,
      permissions: agent ? agentPermissions(agent, settings.permissions) : settings.permissions,
      confirmTool: asker?.confirmTool || null,
      allowedTools: agentAllowedTools(agent),
      showThinking: settings.showThinking,
      contextMode: ctx.contextMode,
    });
    ctx.currentAbort = null;
    // Same eviction the REPL runs after each turn — pointless in one-shot
    // (process exits) but keeps the semantics identical across entry points
    // so behavior differences never sneak in via an unrun helper.
    evictEphemeralSkillMessages(messages);
    if (!jsonOut) costLine(session);
    // The REPL tears these down in its rl 'close' handler; one-shot mode had
    // no equivalent, so `omni "…"` that touched an MCP server, the Python
    // router sidecar or an LSP left those child processes running after the
    // CLI exited (shutdown() force-exits after 250ms, orphaning them).
    // finish() does that, and errors were already printed by runTurn.
    return finish(outcome?.stop || "done", jsonOut ? outcome?.error || null : null);
  }

  if (serveMode) {
    persistModelOnExit = false;
    const { startServe } = await import("./serve.mjs");
    try { await startServe(ctx, serveOpt); } catch (e) { errorLine(`--serve: ${e.message}`); stopBackgroundChildren(); await shutdown(1); }
    return;
  }

  if (acpMode) {
    persistModelOnExit = false;
    const { startAcp } = await import("./acp.mjs");
    startAcp(ctx, { emit: rpcOut.emit, onExit: () => { stopBackgroundChildren(); shutdown(0); } });
    return;
  }

  if (rpcMode) {
    persistModelOnExit = false;
    const { startRpc } = await import("./rpc.mjs");
    await startRpc(ctx, { emit: rpcOut.emit, onExit: () => { stopBackgroundChildren(); shutdown(0); } });
    return;
  }
  await startRepl(ctx, { resumeMode });
}
