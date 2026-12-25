// Plain-node test runner — zero dependencies.
// Runs every *.test.mjs in this directory; *.live.mjs suites (need live
// services like the Python sidecar) run only with RUN_LIVE=1.
// The run cleans up after itself: temp folders and forgotten servers (_run-temp.mjs).

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startRunTemp } from "./_run-temp.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const live = process.env.RUN_LIVE === "1";
const suites = readdirSync(here)
  .filter((f) => f.endsWith(".test.mjs") || (live && f.endsWith(".live.mjs")))
  .sort();

const temp = startRunTemp();
const failedSuites = [];
for (const suite of suites) {
  console.log(`\n== ${suite} ==`);
  const own = temp.suite();
  const r = spawnSync(process.execPath, [path.join(here, suite)], {
    stdio: "inherit",
    cwd: path.join(here, ".."),
    // Keys saved by `opencode auth login` on this machine must not reach the
    // suites (core/opencode-auth.mjs); opencode.test.mjs points this at its own file.
    env: { ...process.env, ...own.env, OMNI_OPENCODE_AUTH: process.env.OMNI_OPENCODE_AUTH || "off" },
  });
  own.done();
  if (r.status !== 0) failedSuites.push(suite);
}

const { gone, stopped } = temp.end();
for (const p of stopped) console.log(`\nstopped a program a suite left running: ${p.pid} ${p.line.slice(0, 160)}`);
if (!gone) console.log(`\ncould not erase ${temp.dir}; the next run tries again`);

const failed = failedSuites.length;
// Name them, so a red run can't be read as "just one flaky suite" and merged.
if (failed) console.log(`\nFAILED:\n${failedSuites.map((s) => `  ${s}`).join("\n")}`);
console.log(`\n${suites.length} suite(s), ${failed} failed${live ? "" : " (live suites skipped — set RUN_LIVE=1)"}`);
process.exit(failed ? 1 : 0);
