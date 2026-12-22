// Omni extension: extra filesystem tools (move, copy, delete, mkdir).
// Loaded via omni.config.json -> extensions. Contract:
//   export default { name, tools: [...], impl: { toolName: fn } }

import fs from "node:fs";
import path from "node:path";

// Two-layer containment check against one root: lexical (path.relative)
// first, then realpath — a symlink inside the workspace can point outside
// it, so resolve realpaths (walking up past any path segment that doesn't
// exist yet, e.g. a file about to be created) and check containment again
// against the real, symlink-resolved locations. Throws if `p` escapes.
function resolveUnder(root, p) {
  const full = path.resolve(root, p);
  const rel = path.relative(root, full);
  if (rel !== "" && (rel.startsWith("..") || path.isAbsolute(rel))) {
    throw new Error(`path escapes workspace: ${rel || full}`);
  }

  const realRoot = fs.realpathSync(root);
  let dir = full;
  let suffix = "";
  let realDir;
  for (;;) {
    try {
      realDir = fs.realpathSync(dir);
      break;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      const parent = path.dirname(dir);
      if (parent === dir) throw e; // reached filesystem root without finding anything real
      suffix = suffix ? path.join(path.basename(dir), suffix) : path.basename(dir);
      dir = parent;
    }
  }
  const realFull = suffix ? path.join(realDir, suffix) : realDir;
  const realRel = path.relative(realRoot, realFull);
  if (realRel !== "" && (realRel.startsWith("..") || path.isAbsolute(realRel))) {
    throw new Error(`path escapes workspace via a symlink: ${rel || full}`);
  }
  return full;
}

// Containment resolver shared with the other extensions (browser-use and
// git-ops import it). A path is accepted when it stays inside ANY of
// `roots` (default: just the workspace root) — e.g. browser_screenshot
// additionally allows os.tmpdir().
export function resolveContained(p, { roots = [process.cwd()] } = {}) {
  let lastErr;
  for (const root of roots) {
    try {
      return resolveUnder(path.resolve(root), p);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

function resolve(p) {
  return resolveContained(p);
}

export default {
  name: "file-tools",
  tools: [
    {
      type: "function",
      function: {
        name: "move_file",
        description: "Move or rename a file or directory. Refuses when `to` already exists, unless overwrite is true (files only).",
        parameters: {
          type: "object",
          properties: { from: { type: "string" }, to: { type: "string" }, overwrite: { type: "boolean", description: "Replace an existing file at `to` (default false)" } },
          required: ["from", "to"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "copy_file",
        description: "Copy a file or directory.",
        parameters: {
          type: "object",
          properties: { from: { type: "string" }, to: { type: "string" } },
          required: ["from", "to"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "delete_path",
        description: "Delete a file or directory (recursive).",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "make_dir",
        description: "Create a directory (and parents).",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
        },
      },
    },
  ],
  impl: {
    move_file({ from, to, overwrite = false }) {
      const src = resolve(from), dst = resolve(to);
      const there = fs.lstatSync(dst, { throwIfNoEntry: false });
      // On Windows, "readme.md" -> "README.md" finds the file itself.
      const itself = there && src.toLowerCase() === dst.toLowerCase() && fs.lstatSync(src, { throwIfNoEntry: false })?.ino === there.ino;
      if (there && !itself) {
        if (there.isDirectory()) throw new Error(`move_file: ${to} is a folder that already exists; give the full new path, e.g. ${to}/${path.basename(src)}`);
        if (overwrite !== true) throw new Error(`move_file: ${to} already exists; pass overwrite: true to replace it`);
      }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      try {
        fs.renameSync(src, dst);
      } catch (e) {
        if (e.code !== "EXDEV") throw e;
        // Another drive: copy it whole next to the target, then swap it in.
        const tmp = `${dst}.omni-move-${process.pid}`;
        try {
          fs.cpSync(src, tmp, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
          fs.renameSync(tmp, dst);
        } catch (err) {
          fs.rmSync(tmp, { recursive: true, force: true });
          throw err;
        }
        fs.rmSync(src, { recursive: true, force: true });
      }
      return `Moved ${from} -> ${to}`;
    },
    copy_file({ from, to }) {
      fs.mkdirSync(path.dirname(resolve(to)), { recursive: true });
      fs.cpSync(resolve(from), resolve(to), { recursive: true });
      return `Copied ${from} -> ${to}`;
    },
    delete_path({ path: p }) {
      const full = resolve(p);
      // "." (or "src/..") is inside the workspace by the containment check,
      // and deleting it wiped every file in the project.
      if (path.relative(path.resolve(process.cwd()), full) === "") {
        throw new Error("delete_path: refusing to delete the workspace folder itself; name what inside it to delete");
      }
      fs.rmSync(full, { recursive: true, force: true });
      return `Deleted ${p}`;
    },
    make_dir({ path: p }) {
      fs.mkdirSync(resolve(p), { recursive: true });
      return `Created directory ${p}`;
    },
  },
};
