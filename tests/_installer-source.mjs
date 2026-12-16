// Where an installer test clones Omni from: this checkout and its branch.
//
// install.sh / install.ps1 clone with `--branch <name>`, so they need a real
// branch. A CI pull-request checkout has none (HEAD is detached on the PR's
// merge commit, fetched shallow): `git rev-parse --abbrev-ref HEAD` says "HEAD", and the clone
// failed with "Remote branch HEAD not found". Then the current commit is
// copied into a throwaway repo under the test's own temp folder, on a named
// branch, and the installer clones from there. The checkout itself is never
// touched (no branch is created in it).
//
// Not a test suite: run-all.mjs only runs *.test.mjs.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// The branch the throwaway repo is given. Any name works; it only has to exist.
export const DETACHED_TEST_BRANCH = "omni-installer-test";

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout.trim();
}

// → { url, branch }: pass url as OMNI_REPO_URL and branch as OMNI_BRANCH.
// `tmpDir` is the test's own temp folder; the copy goes in a subfolder of it,
// so the test's cleanup removes it too. Made once per tmpDir.
export function installerSource(root, tmpDir) {
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], root);
  if (branch !== "HEAD") return { url: root, branch };
  const src = path.join(tmpDir, "installer-source");
  if (!fs.existsSync(path.join(src, ".git"))) {
    fs.mkdirSync(src, { recursive: true });
    git(["init", "--quiet"], src);
    // CI's checkout is also shallow. Without --update-shallow git prints
    // "rejected ... shallow roots are not allowed to be updated", creates no
    // branch, and still exits 0 — so the branch is checked for below.
    git(["fetch", "--quiet", "--update-shallow", root, `HEAD:refs/heads/${DETACHED_TEST_BRANCH}`], src);
    git(["rev-parse", "--verify", "--quiet", `refs/heads/${DETACHED_TEST_BRANCH}`], src);
  }
  return { url: src, branch: DETACHED_TEST_BRANCH };
}
