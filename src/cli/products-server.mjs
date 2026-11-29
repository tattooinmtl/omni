// src/cli/products-server.mjs — the Omni products dashboard, served by Omi.
//
//   /dashboard (or /products) in a session, or `omni dashboard` on its own.
//
//   GET  /<token>/              the page (products-page.mjs, everything inline)
//   GET  /<token>/api/status    { products, links, jobs }
//   POST /<token>/api/action    { action, id, to?, path? } → { job }
//        install|start <id>, link|unlink <app> → <brain>,
//        use <app> → <brain|none> (switch the app's brain), vault <path>
//
// It listens on 127.0.0.1 only (port 3140, or any free one when that's
// taken). Every path starts with a token made at start, so only the URL Omi
// opens works. A request whose Host isn't this server (DNS rebinding) or a
// POST from another origin is refused, so a web page can't drive installs.
//
// Actions run as jobs: install opens a PowerShell window and returns, but
// linking omni.brains waits for the user to approve Omi in the brain's own
// sign-in page, so the page polls the job instead of holding a request open.

import http from "node:http";
import crypto from "node:crypto";
import { productsStatus, installProduct, startProduct, linkProducts, unlinkProducts, useBrain, setObsidianVault, defaultEnv } from "../integrations/products.mjs";
import { productsPage } from "./products-page.mjs";

export const DEFAULT_PORT = 3140;
const MAX_BODY = 16 * 1024;
const JOB_KEEP = 40;

let current = null; // the server this Omi is running, if any

export function runningProductsServer() {
  return current;
}

function send(res, code, body, type = "application/json; charset=utf-8") {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    // Inline script and style only: the page loads nothing from anywhere.
    "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("request too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => { server.off("listening", onOk); reject(e); };
    const onOk = () => { server.off("error", onError); resolve(server.address().port); };
    server.once("error", onError);
    server.once("listening", onOk);
    server.listen(port, "127.0.0.1");
  });
}

export async function startProductsServer({ port = DEFAULT_PORT, env = defaultEnv(), token = crypto.randomBytes(18).toString("base64url") } = {}) {
  const jobs = new Map();
  let seq = 0;
  let boundPort = 0;
  const allowedHosts = () => new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]);

  function runJob(kind, id, to, fn) {
    // One job at a time per product and action: a second click joins it.
    for (const j of jobs.values()) {
      if (j.state === "running" && j.kind === kind && j.id === id && j.to === to) return j;
    }
    const job = { job: String(++seq), kind, id, to: to || null, state: "running", message: "", log: [], startedAt: new Date().toISOString() };
    jobs.set(job.job, job);
    while (jobs.size > JOB_KEEP) jobs.delete(jobs.keys().next().value);
    const log = (line) => { job.log.push(String(line)); if (job.log.length > 50) job.log.shift(); };
    Promise.resolve()
      .then(() => fn(log))
      .then((msg) => { job.state = "done"; job.message = String(msg || "done"); })
      .catch((e) => { job.state = "failed"; job.message = e?.message || String(e); })
      .finally(() => { job.endedAt = new Date().toISOString(); });
    return job;
  }

  async function action(body) {
    const { action: kind, id, to } = body || {};
    const name = String(id || "");
    switch (kind) {
      case "install": return runJob(kind, name, null, () => installProduct(name, env));
      case "start": return runJob(kind, name, null, () => startProduct(name, env));
      case "link": return runJob(kind, name, String(to || ""), (log) => linkProducts(name, String(to || ""), env, { log }));
      case "unlink": return runJob(kind, name, String(to || ""), () => unlinkProducts(name, String(to || ""), env));
      case "use": return runJob(kind, name, String(to || ""), (log) => useBrain(name, String(to || ""), env, { log }));
      case "vault": return runJob(kind, "obsidian", null, () => setObsidianVault(String(body.path || ""), env));
      default: throw Object.assign(new Error(`unknown action "${kind}"`), { status: 400 });
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowedHosts().has(String(req.headers.host || "").toLowerCase())) return send(res, 403, { error: "wrong host" });
      const url = new URL(req.url, `http://${req.headers.host}`);
      const prefix = `/${token}`;
      if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) {
        return send(res, 404, "Open the Omni products dashboard from Omi: /dashboard", "text/plain; charset=utf-8");
      }
      const route = url.pathname.slice(prefix.length) || "/";
      if (req.method === "GET" && route === "/") return send(res, 200, productsPage(), "text/html; charset=utf-8");
      if (req.method === "GET" && route === "/api/status") {
        const status = await productsStatus(env);
        return send(res, 200, { ...status, jobs: [...jobs.values()].reverse() });
      }
      if (req.method === "POST" && route === "/api/action") {
        const origin = req.headers.origin;
        if (origin && !allowedHosts().has(origin.replace(/^https?:\/\//i, "").toLowerCase())) return send(res, 403, { error: "cross-origin request refused" });
        if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) return send(res, 415, { error: "send JSON" });
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: "bad JSON" }); }
        try {
          return send(res, 202, await action(body));
        } catch (e) {
          return send(res, e.status || 500, { error: e.message });
        }
      }
      return send(res, 404, { error: "not found" });
    } catch (e) {
      try { send(res, 500, { error: e.message || String(e) }); } catch { /* response already gone */ }
    }
  });

  try {
    boundPort = await listen(server, port);
  } catch (e) {
    if (e.code !== "EADDRINUSE" || port === 0) throw e;
    boundPort = await listen(server, 0);
  }
  server.unref?.();
  const handle = {
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}/${token}/`,
    jobs,
    close: () => new Promise((r) => { if (current === handle) current = null; server.close(() => r()); server.closeAllConnections?.(); }),
    server,
  };
  current = handle;
  return handle;
}
