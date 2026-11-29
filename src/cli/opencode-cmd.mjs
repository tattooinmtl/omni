// src/cli/opencode-cmd.mjs — `/opencode`: OpenCode's logins and free models.
//
//   /opencode                 status: OpenCode install, default model, which
//                             `opencode auth login` keys Omni is using
//   /opencode models          OpenCode Zen's free models right now
//   /opencode model <id>      default model for the opencode tool and /opencode <task>
//   /opencode auth on|off     use the keys in OpenCode's auth.json, or not
//   /opencode <task>          run a task through OpenCode yourself (same as the tool)

import { spawnSync } from "node:child_process";
import { infoLine, warnLine, errorLine } from "../ui.mjs";
import { saveSettings } from "../core/config.mjs";
import { opencodeKeyReport } from "../core/opencode-auth.mjs";
import { findOpencode, freeZenModels, normalizeModel, runOpencode, formatRun, DEFAULT_FREE_MODEL } from "../integrations/opencode.mjs";

export const OPENCODE_USAGE = "/opencode [models | model <id> | auth on|off | <task>]";

function version(bin) {
  try {
    const r = spawnSync(bin, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 15_000 });
    return (r.stdout || "").trim() || null;
  } catch { return null; }
}

export async function runOpencodeCommand(ctx, arg, deps = {}) {
  const settings = ctx.settings;
  if (!settings) { errorLine("opencode: settings are not loaded"); return; }
  const text = String(arg || "").trim();
  const [first = "", ...rest] = text.split(/\s+/);
  const sub = first.toLowerCase();

  if (!text || sub === "status") {
    const bin = (deps.findOpencode || findOpencode)({ settings });
    infoLine(bin ? `OpenCode ${(deps.version || version)(bin) || "(version unknown)"} at ${bin}` : "OpenCode is not installed (or not on PATH): npm i -g opencode-ai");
    infoLine(`default model: ${normalizeModel(null, settings)}${settings.opencode?.model ? "" : " (built-in default)"} — change with /opencode model <id>`);
    const rep = opencodeKeyReport(Object.keys(settings.providers || {}), { settings });
    if (!rep.file) infoLine("OpenCode logins: off (OMNI_OPENCODE_AUTH=off)");
    else if (!rep.enabled) infoLine(`OpenCode logins: off (/opencode auth on to use ${rep.file})`);
    else if (!rep.used.length && !rep.unmatched.length) infoLine(`OpenCode logins: none found in ${rep.file} (add some with: opencode auth login)`);
    else {
      infoLine(`OpenCode logins from ${rep.file}:`);
      for (const u of rep.used) {
        const fromOc = settings._env?.savedKeys && u.provider in settings._env.savedKeys;
        infoLine(`  ${u.id} → ${u.provider}: ${fromOc ? "in use" : "not needed (Omni already has a key for it)"}`);
      }
      if (rep.unmatched.length) infoLine(`  no Omni provider for: ${rep.unmatched.join(", ")} (add one with /addprovider, same name)`);
    }
    infoLine("Zen's free models run through OpenCode itself: the opencode tool, or /opencode <task>. Paid Zen models: /model opencode/…");
    return;
  }

  if (sub === "models") {
    try {
      const ids = await (deps.freeZenModels || freeZenModels)();
      if (!ids.length) { warnLine("Zen lists no free models right now"); return; }
      infoLine(`OpenCode Zen free models (${ids.length}), used through OpenCode:`);
      for (const id of ids) infoLine(`  opencode/${id}${`opencode/${id}` === normalizeModel(null, settings) ? "  ← default" : ""}`);
      infoLine("pick one with /opencode model <id>");
    } catch (e) {
      errorLine(`opencode: could not read Zen's model list (${e.message})`);
    }
    return;
  }

  if (sub === "model") {
    const id = rest.join(" ").trim();
    if (!id) { infoLine(`default model: ${normalizeModel(null, settings)}`); return; }
    if (!/^[\w.\-]+(\/[\w.\-:@]+)?$/.test(id)) { errorLine(`opencode: "${id}" doesn't look like a model id (e.g. big-pickle or opencode/big-pickle)`); return; }
    const model = normalizeModel(id);
    settings.opencode = { ...(settings.opencode || {}), model: model === DEFAULT_FREE_MODEL ? undefined : model };
    if (!settings.opencode.model) delete settings.opencode.model;
    await (deps.saveSettings || saveSettings)(settings);
    infoLine(`opencode: default model is now ${model}`);
    return;
  }

  if (sub === "auth") {
    const v = (rest[0] || "").toLowerCase();
    if (v !== "on" && v !== "off") { errorLine("opencode: /opencode auth on|off"); return; }
    if (v === "off") settings.opencodeAuth = false;
    else delete settings.opencodeAuth;
    await (deps.saveSettings || saveSettings)(settings);
    infoLine(`opencode: ${v === "on" ? "using" : "not using"} the keys from \`opencode auth login\` — takes effect the next time Omni starts`);
    return;
  }

  const task = sub === "run" ? rest.join(" ").trim() : text;
  if (!task) { errorLine(`opencode: ${OPENCODE_USAGE}`); return; }
  infoLine(`opencode: running on ${normalizeModel(null, settings)} in ${process.cwd()} …`);
  const r = await (deps.runOpencode || runOpencode)({ task, settings, cwd: process.cwd() });
  (r.ok ? infoLine : errorLine)(formatRun(r));
}
