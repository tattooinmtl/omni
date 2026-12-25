// /clean and `omni clean`: the temp files Omni left on this PC. It shows them
// first, erases only what no session needs, and only on a yes. What counts as
// needed is decided in core/session-temp.mjs, again at the moment of erasing.

import { infoLine, warnLine, c } from "../ui.mjs";
import { surveySessionTemps, sweepSessionTemps, treeSize } from "../core/session-temp.mjs";
import { formatBytes } from "../core/checkpoints.mjs";

export const CLEAN_USAGE = "/clean [yes]";

// pick: asks yes or no in the REPL; without one the word "yes" is the answer.
export async function cleanCommand(ctx, arg = "", { pick = null, root } = {}) {
  const word = String(arg).trim().toLowerCase();
  if (word && !/^(--)?yes$|^-y$/.test(word)) { warnLine(`usage: ${CLEAN_USAGE}`); return false; }
  const how = ctx ? "/clean yes" : "omni clean yes";
  const opts = { old: true, ...(root ? { root } : {}) };
  const found = (await surveySessionTemps(opts)).map((e) => ({ ...e, ...treeSize(e.dir) }));
  const free = found.filter((e) => !e.keep);
  const kept = found.filter((e) => e.keep);
  if (!found.length) { infoLine("no Omni temp files on this PC"); return true; }
  const row = (e, why) => console.log(`    ${formatBytes(e.bytes).padStart(9)}  ${e.dir}  ${c.dim(`${e.files} file(s)${why ? ` · ${why}` : ""}`)}`);
  if (kept.length) {
    infoLine("kept, something still uses them:");
    for (const e of kept) row(e, e.keep);
  }
  if (!free.length) { infoLine("nothing to erase"); return true; }
  const total = `${free.length} item(s), ${formatBytes(free.reduce((n, e) => n + e.bytes, 0))}`;
  infoLine(`left by sessions that are gone (${total}):`);
  for (const e of free.sort((a, b) => b.bytes - a.bytes).slice(0, 20)) row(e, e.cwd);
  if (free.length > 20) console.log(`    … and ${free.length - 20} smaller`);
  if (!word) {
    if (!pick) { infoLine(`${how} erases them for good; conversations and checkpoints are not touched`); return true; }
    if (!(await pick(`Erase ${total}? It can't be undone.`))) { infoLine("nothing erased"); return true; }
  }
  const r = await sweepSessionTemps(opts);
  infoLine(`erased ${r.erased} item(s), ${formatBytes(r.bytes)}${r.kept ? ` · ${r.kept} kept` : ""}`);
  return true;
}
