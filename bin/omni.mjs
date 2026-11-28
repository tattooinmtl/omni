#!/usr/bin/env node
// Omni CLI launcher — all logic lives in src/cli/.
//
// --profile <name> is read here, before any of Omni loads: every module
// resolves the Omni home once, at import (src/core/profiles.mjs).
import { applyProfileArg, profileCli } from "../src/core/profiles.mjs";

const argv = process.argv.slice(2);
try {
  applyProfileArg(argv);
} catch (e) {
  console.error(`omni: ${e.message}`);
  process.exit(1);
}
if (argv[0] === "profile") process.exit(profileCli(argv.slice(1)));

const { main } = await import("../src/cli/main.mjs");
main(argv).catch((e) => {
  console.error(e?.stack || String(e));
  process.exit(1);
});
