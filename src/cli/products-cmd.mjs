// src/cli/products-cmd.mjs — `/dashboard` (alias /products) and `omni dashboard`.
//
//   /dashboard              open the dashboard in the browser (starts it the first time)
//   /dashboard status       the same picture as text, here
//   /dashboard install|start <product>
//   /dashboard link|unlink <app> <brain>
//   /dashboard use <app> <brain|none>   switch the app's brain (omnibrains, globalbrain, obsidian)
//   /dashboard vault <folder>           the folder the Obsidian vault brain serves
//   /dashboard stop         close the dashboard
//
//   omni dashboard [--port N] [--no-open]   the dashboard on its own, until Ctrl+C
//   omni dashboard status                   print the picture and exit

import { infoLine, errorLine, c } from "../ui.mjs";
import { productsStatus, installProduct, startProduct, linkProducts, unlinkProducts, useBrain, setObsidianVault, defaultEnv, PRODUCTS } from "../integrations/products.mjs";

export const PRODUCTS_USAGE = "/dashboard [status | install <product> | start <product> | use <app> <brain|none> | vault <folder> | link <app> <brain> | unlink <app> <brain> | stop]";

const IDS = PRODUCTS.map((p) => p.id).join(", ");

export function formatStatus(status, color = c) {
  const lines = [];
  const width = Math.max(...status.products.map((p) => p.label.length));
  for (const p of status.products) {
    const inst = p.installed ? color.green("installed") : color.dim("not installed");
    const run = p.problem ? color.red("problem") : p.running ? color.green("running") : color.dim("stopped");
    const ver = p.version ? color.dim(` v${p.version}`) : "";
    lines.push(`${p.label.padEnd(width)}  ${inst}  ${run}${ver}${p.detail ? color.dim(`  ${p.detail}`) : ""}`);
    if (p.problem) lines.push(`${" ".repeat(width)}  ${color.red(p.problem)}`);
  }
  const label = Object.fromEntries(status.products.map((p) => [p.id, p.label]));
  lines.push("");
  for (const app of status.apps || []) {
    const now = app.brains.length ? app.brains.map((b) => label[b] || b).join(" + ") : "no brain";
    const can = app.options.length ? color.dim(`  (can use: ${app.options.map((b) => label[b] || b).join(", ")})`) : color.dim("  (no brain setting)");
    lines.push(`${app.label} uses ${app.brains.length ? color.green(now) : color.dim(now)}${can}`);
  }
  lines.push("");
  for (const l of status.links) {
    const mark = l.linked ? color.green("linked") : l.canLink ? (l.problem ? color.yellow("needs fixing") : color.dim("not linked")) : color.dim("n/a");
    lines.push(`${label[l.from] || l.from} → ${label[l.to] || l.to}: ${mark}${l.note ? color.dim(`  ${l.note}`) : ""}`);
  }
  return lines.join("\n");
}

async function openDashboard({ port, open = true, selfIsSession = true } = {}) {
  const { startProductsServer, runningProductsServer } = await import("./products-server.mjs");
  let srv = runningProductsServer();
  if (!srv) srv = await startProductsServer({ ...(port != null ? { port } : {}), env: defaultEnv({ selfIsSession }) });
  if (open) {
    const { openUrlInBrowser } = await import("../integrations/mcp-auth.mjs");
    openUrlInBrowser(srv.url);
  }
  return srv;
}

export async function runProductsCommand(_ctx, arg) {
  const [sub = "", a, b] = String(arg || "").trim().split(/\s+/).filter(Boolean).map((s, i) => (i === 0 ? s.toLowerCase() : s));
  const env = defaultEnv({ selfIsSession: true });
  try {
    switch (sub) {
      case "": case "open": case "dashboard": {
        const srv = await openDashboard();
        return infoLine(`products dashboard: ${srv.url}`);
      }
      case "status": case "list":
        console.log(formatStatus(await productsStatus(env)).split("\n").map((l) => `  ${l}`).join("\n"));
        return;
      case "install":
        if (!a) return errorLine(`usage: /dashboard install <${IDS}>`);
        return infoLine(await installProduct(a, env));
      case "start":
        if (!a) return errorLine(`usage: /dashboard start <${IDS}>`);
        return infoLine(await startProduct(a, env));
      case "link":
        if (!a || !b) return errorLine("usage: /dashboard link <app> <brain>   e.g. /dashboard link omni globalbrain");
        return infoLine(await linkProducts(a, b, env, { log: (m) => infoLine(m) }));
      case "unlink":
        if (!a || !b) return errorLine("usage: /dashboard unlink <app> <brain>");
        return infoLine(await unlinkProducts(a, b, env));
      case "use": case "switch":
        if (!a || !b) return errorLine("usage: /dashboard use <app> <brain|none>   e.g. /dashboard use omni omnibrains");
        return infoLine(await useBrain(a, b, env, { log: (m) => infoLine(m) }));
      case "vault": {
        const folder = String(arg || "").trim().slice(sub.length).trim();
        if (!folder) return errorLine("usage: /dashboard vault <folder>");
        return infoLine(await setObsidianVault(folder, env));
      }
      case "stop": case "close": {
        const { runningProductsServer } = await import("./products-server.mjs");
        const srv = runningProductsServer();
        if (!srv) return infoLine("the products dashboard isn't running");
        await srv.close();
        return infoLine("closed the products dashboard");
      }
      default:
        return errorLine(`usage: ${PRODUCTS_USAGE}`);
    }
  } catch (e) {
    errorLine(`products: ${e.message || e}`);
  }
}

// `omni dashboard …` from a shell: no session, no model.
export async function productsHeadless(args) {
  if (args[0] === "status") {
    console.log(formatStatus(await productsStatus(defaultEnv())));
    return true;
  }
  let port;
  const i = args.indexOf("--port");
  if (i !== -1) {
    port = Number(args[i + 1]);
    if (!Number.isInteger(port) || port < 0 || port > 65535) { errorLine("--port takes a number from 0 to 65535"); return false; }
  }
  const srv = await openDashboard({ port, open: !args.includes("--no-open"), selfIsSession: false });
  srv.server.ref?.();
  infoLine(`products dashboard: ${srv.url}`);
  infoLine("Ctrl+C to stop");
  await new Promise((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  await srv.close();
  return true;
}
