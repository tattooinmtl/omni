// One temp folder per session (core/session-temp.mjs) and /clean. Real
// programs are started and killed: what is still used must never be erased.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "omni-stemp-")));
const url = (p) => pathToFileURL(path.join(repo, p)).href;
const env = { ...process.env, TEMP: base, TMP: base, TMPDIR: base, OMNI_CODING_AGENT_DIR: path.join(base, "home"), OMNI_SESSION_TEMP: "", OMNI_SYSTEM_TEMP: "" };
Object.assign(process.env, env);
const root = path.join(base, "omni-temp");
const { inUse, surveySessionTemps, sweepSessionTemps, listProcesses, sessionTempEnv, systemTemp } = await import(url("src/core/session-temp.mjs"));

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 40_000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(150)) if (await fn()) return true; return false; };
const entries = () => { try { return fs.readdirSync(root); } catch { return []; } };
const run = (code) => spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: base, env, encoding: "utf8", timeout: 60_000 });
const shellUrl = url("src/tools/index.mjs");
const win = process.platform === "win32";
const left = [];
const killAll = () => { for (const p of left.splice(0)) try { process.kill(p); } catch { /* gone */ } };

const T = Date.now();
const owner = { pid: 100, started: T - 60_000 };
const seen = (extra, procs, opts = {}) => inUse({ name: "100-aaaaaa", owner, touched: T, ...extra }, { processes: procs, alive: (p) => (procs || []).some((x) => x.pid === p), now: T, boot: T - 86_400_000, ...opts });

await test("a running session's folder is in use, and a reused number isn't that session", () => {
  assert.equal(seen({}, [{ pid: 100, ppid: 1, started: T - 60_000 }]), "a running session");
  assert.equal(seen({}, [{ pid: 100, ppid: 1, started: T - 1000 }]), null);
  assert.equal(seen({}, []), null);
});
await test("a program the session left running keeps the folder, also as a child of a dead shell", () => {
  const ran = [{ pid: 200, at: T - 30_000 }];
  assert.equal(seen({ ran }, [{ pid: 200, ppid: 100, started: T - 30_000 }]), "a program it started");
  assert.equal(seen({ ran }, [{ pid: 300, ppid: 200, started: T - 29_000 }]), "a program it started");
  assert.equal(seen({ ran }, [{ pid: 300, ppid: 999, started: T - 29_000 }]), null);
  assert.equal(seen({ ran }, [{ pid: 300, ppid: 1, started: null, temp: "/tmp/omni-temp/100-aaaaaa" }]), "a program it started");
});
await test("what can't be checked is kept; what is older than the PC's last start is not in use", () => {
  assert.equal(seen({ ran: [{ pid: 200, at: T }] }, null), "its programs couldn't be checked");
  assert.equal(seen({ owner: null }, []), "unknown owner");
  assert.equal(seen({ ran: [{ pid: 200, at: T - 50_000 }], touched: T - 50_000 }, null, { boot: T + 120_000 }), null);
});
await test("the process list holds this process and its parent", async () => {
  const me = (await listProcesses()).find((p) => p.pid === process.pid);
  assert.equal(me.ppid, process.ppid);
  if (win) assert.ok(Math.abs(me.started - (Date.now() - process.uptime() * 1000)) < 5000, `started ${me.started}`);
});

await test("a command gets the session's folder, and it is gone after the session, files and all", async () => {
  const cmd = win ? "Set-Content -Path (Join-Path $env:TEMP 'junk.txt') -Value hi; Write-Output \"T=$env:TEMP\"" : "echo hi > \"$TMPDIR/junk.txt\"; echo T=$TMPDIR";
  const r = run(`const { runTool } = await import(${JSON.stringify(shellUrl)}); const fs = await import("node:fs");
    const out = String(await runTool("run_shell", { command: ${JSON.stringify(cmd)} })); const dir = /T=(.*)/.exec(out)[1].trim();
    console.log(JSON.stringify({ dir, junk: fs.existsSync(dir + "/junk.txt") }));`);
  const got = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.equal(path.dirname(got.dir), root, r.stdout + r.stderr);
  assert.ok(got.junk);
  assert.ok(await until(() => !entries().length), `left: ${entries()}`);
});

await test("a program left running keeps its session's folder; once it stops, the folder goes", async () => {
  const pidFile = path.join(base, "server.pid");
  const js = path.join(base, "server.mjs");
  fs.writeFileSync(js, `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
  const cmd = win ? `Start-Process -WindowStyle Hidden -FilePath '${process.execPath}' -ArgumentList '"${js}"'` : `nohup '${process.execPath}' '${js}' >/dev/null 2>&1 &`;
  run(`const { runTool } = await import(${JSON.stringify(shellUrl)}); await runTool("run_shell", { command: ${JSON.stringify(cmd)} }); while (!(await import("node:fs")).existsSync(${JSON.stringify(pidFile)})) await new Promise((r) => setTimeout(r, 50));`);
  left.push(Number(fs.readFileSync(pidFile, "utf8")));
  if (win || process.platform === "linux") { // on a Mac a dead shell's children can't be told apart
    const [e] = await surveySessionTemps();
    assert.equal(e?.keep, "a program it started");
    assert.equal((await sweepSessionTemps()).erased, 0);
    await sleep(3000); // the exit helper has looked by now too
    assert.ok(fs.existsSync(e.dir));
  }
  const pid = left[0]; killAll();
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
  await sweepSessionTemps();
  assert.deepEqual(entries(), []);
});

await test("a crashed session's folder is erased, a running one's is not", async () => {
  const hold = `const m = await import(${JSON.stringify(url("src/core/session-temp.mjs"))}); (await import("node:fs")).writeFileSync(m.sessionTempDir() + "/big.bin", Buffer.alloc(100000)); console.log(m.sessionTempDir()); setInterval(() => {}, 1000);`;
  const start = async () => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", hold], { cwd: base, env });
    left.push(p.pid);
    const dir = await new Promise((r) => p.stdout.once("data", (d) => r(String(d).trim())));
    return { p, dir };
  };
  const [dead, live] = [await start(), await start()];
  dead.p.kill("SIGKILL");
  await new Promise((r) => dead.p.once("exit", r));
  assert.ok(fs.existsSync(dead.dir), "nobody has cleaned yet");
  const cli = (...a) => spawnSync(process.execPath, [path.join(repo, "bin", "omni.mjs"), ...a], { cwd: base, env, encoding: "utf8", timeout: 60_000 });
  const shown = cli("clean");
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /a running session/);
  assert.ok(shown.stdout.includes(dead.dir) && shown.stdout.includes(live.dir), shown.stdout);
  assert.ok(fs.existsSync(dead.dir), "listing erases nothing");
  const done = cli("clean", "yes");
  assert.match(done.stdout, /erased 1 item/);
  assert.ok(!fs.existsSync(dead.dir));
  assert.ok(fs.existsSync(path.join(live.dir, "big.bin")));
  live.p.kill("SIGKILL");
  await new Promise((r) => live.p.once("exit", r));
  await sweepSessionTemps();
});

await test("Omni's older leftovers: only its own names, never a day old or less, never a live pid's", async () => {
  const old = (name) => { const f = path.join(base, name); fs.mkdirSync(f); fs.utimesSync(f, new Date(T - 3 * 86_400_000), new Date(T - 3 * 86_400_000)); };
  old("omni-code-AbC123"); old(`omni-video-${process.pid}-deadbeef`); old("omni-project-of-mine"); old("omni-browser-99999-1-a");
  fs.mkdirSync(path.join(base, "omni-pkg-ZZZ999"));
  const found = await surveySessionTemps({ old: true });
  assert.deepEqual(found.filter((e) => !e.keep).map((e) => e.name), ["omni-code-AbC123"]);
  assert.deepEqual(found.filter((e) => e.keep).map((e) => e.name).sort(), ["omni-pkg-ZZZ999", `omni-video-${process.pid}-deadbeef`]);
});

await test("an Omni started by an Omni gets a folder beside it, not inside", () => {
  const e = sessionTempEnv();
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(url("src/core/session-temp.mjs"))}); console.log(m.sessionTempDir());`], { env: e, encoding: "utf8" });
  assert.equal(path.dirname(r.stdout.trim()), root);
  assert.notEqual(r.stdout.trim(), e.TEMP);
  assert.equal(systemTemp(), base);
});

// The real program with a model that writes a temp file and a project file.
await test("omni itself: temp files in its own folder, a summary beside the log, /clean spares it, nothing left after exit", async () => {
  const { startMockProvider } = await import(url("tests/_mock-provider.mjs"));
  const mock = await startMockProvider();
  const [h, work] = ["e2e-home", "e2e-work"].map((d) => { const p = path.join(base, d); fs.mkdirSync(p); return p; });
  fs.writeFileSync(path.join(h, "settings.json"), JSON.stringify({
    defaultModel: "mock/main", permissions: { "*": "allow" }, router: { enabled: false }, checkpoints: false,
    providers: { mock: { baseUrl: mock.baseUrl, apiKey: "k" } },
    models: { "mock/main": { provider: "mock", id: "m", maxTokens: 256, contextWindow: 200000 } },
  }));
  const child = spawn(process.execPath, [path.join(repo, "bin", "omni.mjs"), "--rpc", "--mode", "auto"], { cwd: work, env: { ...env, OMNI_HOME: h, OMNI_NO_HOOKS: "1" }, stdio: ["pipe", "pipe", "pipe"] });
  try {
    const seen = [];
    let said = ""; // a command's own output goes to stderr: stdout is the protocol
    child.stderr.on("data", (d) => { said += d; });
    let rest = "";
    child.stdout.on("data", (d) => { rest += d; const ls = rest.split("\n"); rest = ls.pop(); for (const l of ls) try { seen.push(JSON.parse(l)); } catch { /* not JSON */ } });
    let id = 0;
    const send = async (method, params) => {
      const i = ++id;
      child.stdin.write(JSON.stringify({ id: i, method, params }) + "\n");
      assert.ok(await until(() => seen.some((m) => m.id === i)), "no answer: " + JSON.stringify(seen.slice(-2)).slice(0, 400));
      return seen.find((m) => m.id === i);
    };
    await until(() => seen.some((m) => m.type === "ready"));
    const cmd = win ? "Set-Content (Join-Path $env:TEMP 'scratch.txt') hi" : "echo hi > \"$TMPDIR/scratch.txt\"";
    mock.push({ tool: "run_shell", args: { command: cmd } }, { tool: "write_file", args: { path: "page.html", content: "<p>hi</p>" } }, "The page is ready.");
    await send("prompt", { text: "make the page" });
    const [name] = entries().filter((n) => fs.existsSync(path.join(root, n, "scratch.txt")));
    assert.ok(name?.startsWith(child.pid + "-"), "in " + entries());
    const md = fs.readdirSync(path.join(h, "sessions"), { recursive: true }).map(String).find((p) => p.endsWith("summary.md"));
    const text = fs.readFileSync(path.join(h, "sessions", md), "utf8");
    assert.match(text, /\*\*make the page\*\* → The page is ready\./);
    assert.match(text, /- page\.html/);
    assert.ok((await send("command", { line: "/clean yes" })).result?.ok);
    assert.match(said, /something still uses them[\s\S]*this session/);
    assert.ok(fs.existsSync(path.join(root, name, "scratch.txt")), "/clean must not touch the running session");
    child.stdin.end();
    assert.ok(await until(() => child.exitCode !== null), "still running");
    assert.ok(await until(() => !fs.existsSync(path.join(root, name))), "left: " + entries());
  } finally { child.kill(); mock.close?.(); }
});

killAll();
process.on("exit", () => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }); } catch { /* temp */ } });
console.log(`\n${n} passed`);
