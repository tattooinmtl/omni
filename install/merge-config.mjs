// Update an install's omni.config.json without losing what the user put in it.
//
// A zip update has no history to merge from (a git install does its own
// three-way merge), and it used to copy the shipped omni.config.json over the
// user's: every package they had installed (its extension, its MCP server) and
// every setting they had changed was gone. Here the user's values stay, and
// only what is new in this release is added:
//   - a top-level setting the user's file doesn't have
//   - an extension or skill whose files this install doesn't have yet. One it
//     has, but that isn't in the user's list, was removed by the user.
//
// Run it before the new files are copied in:
//   node merge-config.mjs <user's file> <shipped file> <install dir> <output file>
// Exits non-zero, writing nothing, when either file can't be read.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function mergeConfig(mine, shipped, isNew) {
  const out = { ...shipped, ...mine };
  for (const key of ["extensions", "skills"]) {
    if (!Array.isArray(mine[key]) || !Array.isArray(shipped[key])) continue;
    out[key] = [...mine[key], ...shipped[key].filter((e) => !mine[key].includes(e) && isNew(String(e)))];
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mineFile, shippedFile, root, outFile] = process.argv.slice(2);
  const read = (f) => {
    const v = JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not a JSON object");
    return v;
  };
  try {
    const merged = mergeConfig(read(mineFile), read(shippedFile), (e) => !fs.existsSync(path.join(root, e)));
    fs.writeFileSync(outFile, JSON.stringify(merged, null, 2) + "\n");
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
