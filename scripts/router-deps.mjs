// Installing the Python intent router's packages (setup --with-router).
//
// Each requirement is installed on its own, so one that can't install
// doesn't take the rest down with it. scikit-learn is optional: it powers
// only the router's ML tier, and the router falls back to its regex
// heuristics without it. It is installed from a prebuilt wheel only
// (--only-binary): where none exists (Termux on Android, some ARM boards)
// pip would otherwise try a long source build that usually fails, and
// setup would fail with it. jinja2 is required.

// Requirements the router runs without.
export const OPTIONAL_ROUTER_PKGS = ["scikit-learn"];

// The requirement lines of a requirements.txt: no comments, blanks or options.
export function parseRequirements(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+#.*$/, "").trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("-"));
}

export function requirementName(req) {
  return String(req).split(/[<>=!~;\[\s]/)[0].trim().toLowerCase();
}

// pip(args) → exit status (0 = ok). Returns { installed, skipped } or throws
// when a required package can't be installed.
export function installRouterRequirements(reqText, { pip, log = () => {}, warn = () => {} }) {
  const installed = [];
  const skipped = [];
  for (const req of parseRequirements(reqText)) {
    const optional = OPTIONAL_ROUTER_PKGS.includes(requirementName(req));
    const status = pip(["install", ...(optional ? ["--only-binary=:all:"] : []), req]);
    if (status === 0) { installed.push(req); continue; }
    if (!optional) throw new Error(`pip could not install ${req} (exit ${status})`);
    skipped.push(req);
    warn(`${req} has no prebuilt package for this system - the router will run on its heuristics only (no ML tier). ` +
      "Install it later from your package manager or with pip, if one becomes available.");
  }
  if (installed.length) log(`Router Python deps installed: ${installed.join(", ")}`);
  return { installed, skipped };
}
