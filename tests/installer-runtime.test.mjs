// install/install.ps1's runtime-pack step.
//
// The installer is always fetched fresh from GitHub, but the Omni it runs
// against may not have updated (local changes block the update). On an Omni
// older than 3.5.17, `node bin/omni.mjs runtime install` is not a command —
// it became a one-shot prompt sent to the model. Install-RuntimePack must
// skip such an install. Runs the real function, extracted from the script's
// AST, against a fake old install. Skips where PowerShell isn't available.
//
// Also guards against control characters in shipped text files: a "\v" in a
// generated edit turned "$Root\vendor" into "$Root<VT>endor".
//
// Run: node tests/installer-runtime.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

let pass = 0, fail = 0;
async function ok(label, fn) {
  try { await fn(); console.log(`  ✓ ${label}`); pass++; }
  catch (e) { console.log(`  ✗ ${label}\n    ${e.message}`); fail++; }
}

const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const script = path.join(root, "install", "install.ps1");

await ok("shipped text files contain no stray control characters", () => {
  const files = ["install/install.ps1", "install/web-install.ps1", "README.md", "CHANGELOG.md", "docs/EXTENDING.md",
    "src/local/runtime-pack.mjs", "src/cli/runtime-cmd.mjs", "src/local/hardware-profile.mjs", "extensions/browser-use.js"];
  const bad = [];
  for (const f of files) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(line)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});

const ps = ["pwsh", "powershell"].find((exe) => !spawnSync(exe, ["-NoProfile", "-Command", "1"], { encoding: "utf8" }).error);
if (!ps) {
  console.log("  SKIP Install-RuntimePack (no PowerShell)");
} else {
  // Define Info, Get-LocalVersion and Install-RuntimePack from the real
  // script without running its main block, then call the function.
  const run = (fakeRoot) => {
    const cmd = [
      // The installer runs under StrictMode Latest (install.ps1), so the tests do too.
      "Set-StrictMode -Version Latest",
      `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${script.replace(/'/g, "''")}', [ref]$null, [ref]$null)`,
      `$fns = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in @('Info','Get-LocalVersion','Install-RuntimePack') }, $true)`,
      `foreach ($f in $fns) { . ([ScriptBlock]::Create($f.Extent.Text)) }`,
      `function node { Write-Output "NODE-RAN $args"; $global:LASTEXITCODE = 0 }`,
      `Install-RuntimePack '${fakeRoot.replace(/'/g, "''")}' 3>&1`,
    ].join("; ");
    return spawnSync(ps, ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8" });
  };

  await ok("-NoUpdate is honoured by the zip install, which still does a first install", () => {
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), "omni-zip-"));
    const zip = (noUpdate) => {
      const cmd = [
        "Set-StrictMode -Version Latest", "$ErrorActionPreference = 'Stop'",
        `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${script.replace(/'/g, "''")}', [ref]$null, [ref]$null)`,
        `$fns = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in @('Info','Get-LocalVersion','Update-FromZip') }, $true)`,
        `foreach ($f in $fns) { . ([ScriptBlock]::Create($f.Extent.Text)) }`,
        `function Get-LatestVersion { '9.9.9' }`, `function Invoke-WebRequest { throw 'DOWNLOADING' }`,
        `$RepoOwner = 'o'; $RepoName = 'r'; $Branch = 'main'; $Force = $false; $NoUpdate = $${noUpdate}`,
        `Update-FromZip '${fake.replace(/'/g, "''")}' 3>&1`,
      ].join("; ");
      const r = spawnSync(ps, ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8" });
      return (r.stdout || "") + (r.stderr || "");
    };
    assert.match(zip(true), /DOWNLOADING/, "nothing installed yet: -NoUpdate has nothing to keep");
    fs.writeFileSync(path.join(fake, "package.json"), JSON.stringify({ version: "3.5.15" }));
    const kept = zip(true);
    assert.doesNotMatch(kept, /DOWNLOADING/, kept);
    assert.match(kept.replace(/\s+/g, " "), /Update available: v3\.5\.15 -> v9\.9\.9 \(-NoUpdate, not applying\)/, kept);
    assert.match(zip(false), /DOWNLOADING/);
    fs.rmSync(fake, { recursive: true, force: true });
  });

  await ok("an Omni without the runtime command is skipped, never handed `runtime install`", () => {
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), "omni-old-"));
    fs.writeFileSync(path.join(fake, "package.json"), JSON.stringify({ version: "3.5.15" }));
    const r = run(fake);
    const out = (r.stdout || "") + (r.stderr || "");
    assert.doesNotMatch(out, /NODE-RAN/, out);
    assert.match(out, /Skipping the runtime pack: this Omni \(3\.5\.15\) predates it/, out);
    fs.rmSync(fake, { recursive: true, force: true });
  });

  // A zip update copied the shipped omni.config.json over the user's, so every
  // package they had installed stopped loading. The real Update-FromZip runs
  // here against a made-up release: only the download and unzip are stand-ins.
  const zipUpdate = (mine) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-zip-"));
    const put = (rel, text) => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof text === "string" ? text : JSON.stringify(text)); };
    put("inst/package.json", { version: "1.0.0" });
    for (const f of ["kept", "removed", "mine"]) put(`inst/extensions/${f}.js`, "old");
    if (mine !== null) put("inst/omni.config.json", mine);
    put("rel/omni-main/package.json", { version: "1.1.0" });
    for (const f of ["kept", "removed", "brandnew"]) put(`rel/omni-main/extensions/${f}.js`, "new");
    put("rel/omni-main/omni.config.json", { theme: "shipped", newSetting: 1, extensions: ["extensions/kept.js", "extensions/removed.js", "extensions/brandnew.js"], mcpServers: { okf: {} } });
    fs.mkdirSync(path.join(tmp, "rel/omni-main/install"));
    fs.copyFileSync(path.join(root, "install/merge-config.mjs"), path.join(tmp, "rel/omni-main/install/merge-config.mjs"));
    // A release's files never carry the installed ones' time. Written here in the
    // same clock tick they could, and robocopy skips a file whose size and time match.
    const older = new Date(Date.now() - 60_000);
    for (const f of ["package.json", "extensions/kept.js", "extensions/removed.js"]) fs.utimesSync(path.join(tmp, "inst", f), older, older);
    const q = (s) => `'${s.replace(/'/g, "''")}'`;
    const r = spawnSync(ps, ["-NoProfile", "-NonInteractive", "-Command", [
      "Set-StrictMode -Version Latest", "$ErrorActionPreference = 'Stop'", "$Force = $false; $NoUpdate = $false; $RepoOwner = 'x'; $RepoName = 'x'; $Branch = 'main'",
      `$ast = [System.Management.Automation.Language.Parser]::ParseFile(${q(script)}, [ref]$null, [ref]$null)`,
      `$fns = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in @('Info','Get-LocalVersion','Update-FromZip','Invoke-External') }, $true)`,
      `foreach ($f in $fns) { . ([ScriptBlock]::Create($f.Extent.Text)) }`,
      "function Get-LatestVersion { '1.1.0' }", "function Invoke-WebRequest { }",
      `function Expand-Archive($Path, $DestinationPath, [switch]$Force) { Copy-Item -Recurse ${q(path.join(tmp, "rel", "omni-main"))} $DestinationPath }`,
      `Update-FromZip ${q(path.join(tmp, "inst"))} 3>&1`,
    ].join("; ")], { encoding: "utf8" });
    const text = fs.readFileSync(path.join(tmp, "inst/omni.config.json"), "utf8");
    const version = JSON.parse(fs.readFileSync(path.join(tmp, "inst/package.json"), "utf8")).version;
    const code = fs.readFileSync(path.join(tmp, "inst/extensions/kept.js"), "utf8");
    fs.rmSync(tmp, { recursive: true, force: true });
    return { out: r.stdout + r.stderr, text, version, code };
  };

  if (process.platform === "win32") {
    await ok("a zip update keeps the user's omni.config.json and adds only what is new", () => {
      const r = zipUpdate({ theme: "mine", extensions: ["extensions/kept.js", "extensions/mine.js"], mcpServers: { okf: {}, installed: { command: "x" } } });
      assert.equal(r.version, "1.1.0", r.out);
      assert.equal(r.code, "new", "the program itself is updated");
      assert.deepEqual(JSON.parse(r.text), {
        theme: "mine", newSetting: 1,
        extensions: ["extensions/kept.js", "extensions/mine.js", "extensions/brandnew.js"], // removed.js stays removed
        mcpServers: { okf: {}, installed: { command: "x" } },
      }, r.out);
    });
    await ok("a zip update leaves a broken omni.config.json alone and says so; a first install gets the shipped one", () => {
      const r = zipUpdate("{ my edit, half done");
      assert.equal(r.text, "{ my edit, half done", r.out);
      assert.equal(r.version, "1.1.0", r.out);
      assert.match(r.out, /omni\.config\.json could not be merged/);
      assert.equal(JSON.parse(zipUpdate(null).text).theme, "shipped");
    });
  }

  await ok("an Omni with the runtime command runs `omni runtime install`", () => {
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), "omni-new-"));
    fs.mkdirSync(path.join(fake, "src", "cli"), { recursive: true });
    fs.writeFileSync(path.join(fake, "src", "cli", "runtime-cmd.mjs"), "");
    const r = run(fake);
    const out = (r.stdout || "") + (r.stderr || "");
    assert.match(out, /NODE-RAN \.\/bin\/omni\.mjs runtime install/, out);
    assert.match(out, /into .*\\vendor/, out);
    fs.rmSync(fake, { recursive: true, force: true });
  });

  // ── local AI option (-Llama / OMNI_LLAMA) ──────────────────────────────
  // Runs the real Resolve-LlamaBuilds / Install-LlamaBuilds with `node` and
  // `nvidia-smi` stubbed, so "a PC with / without an NVIDIA GPU" is testable.
  // `nvidia`: true/false stubs Test-NvidiaGpu; undefined keeps the real one
  // (the timeout tests drive it with fake nvidia-smi scripts on PATH).
  const runLlama = (body, { nvidia, pathPrefix } = {}) => {
    const fns = ["Info", "Get-LocalVersion", "Resolve-LlamaBuilds", "Install-LlamaBuilds", "Test-NvidiaGpu", "Get-HandoffArgs", "Get-HandoffCommand", "ConvertTo-PsLiteral", "Test-InstallerChanged", "Invoke-NewInstaller", "Get-Sha256"];
    const cmd = [
      // Like install.ps1 itself: without it, $null.Count is 0 and the bug hides.
      "Set-StrictMode -Version Latest",
      `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${script.replace(/'/g, "''")}', [ref]$null, [ref]$null)`,
      `$fns = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in @('${fns.join("','")}') }, $true)`,
      `foreach ($f in $fns) { . ([ScriptBlock]::Create($f.Extent.Text)) }`,
      `function node { Write-Output "NODE-RAN $args"; $global:LASTEXITCODE = 0 }`,
      nvidia === undefined ? "" : `function Test-NvidiaGpu { return ${nvidia ? "$true" : "$false"} }`,
      body,
    ].filter(Boolean).join("; ");
    const env = { ...process.env };
    if (pathPrefix) {
      const key = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
      env[key] = `${pathPrefix};${env[key]}`;
    }
    const r = spawnSync(ps, ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8", env });
    return (r.stdout || "") + (r.stderr || "");
  };

  // A directory holding a fake nvidia-smi.cmd with the given body.
  const fakeSmi = (body) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-smi-"));
    fs.writeFileSync(path.join(dir, "nvidia-smi.cmd"), `@echo off\r\n${body}\r\n`);
    return dir;
  };

  await ok("local AI choices: none installs nothing, cpu the CPU build, cuda both", () => {
    assert.match(runLlama("'[' + ((Resolve-LlamaBuilds 'none') -join ',') + ']'"), /\[\]/);
    assert.match(runLlama("'[' + ((Resolve-LlamaBuilds 'cpu') -join ',') + ']'"), /\[cpu\]/);
    assert.match(runLlama("'[' + ((Resolve-LlamaBuilds 'cuda') -join ',') + ']'"), /\[cpu,cuda\]/);
  });

  // Reported on /update-omni 3.5.38 -> 3.5.40: "ERROR: install failed - The
  // property 'Count' cannot be found on this object". With no local AI
  // chosen the function returned @(), which PowerShell hands back as $null,
  // and the installer read $llamaBuilds.Count under StrictMode. The -join
  // checks above can't see that: $null joins to "" just like @() does.
  // The installer's own line that sets $llamaBuilds, taken from install.ps1,
  // run for each choice, then both of the installer's .Count reads.
  await ok("the installer's $llamaBuilds line gives a list whose .Count works under StrictMode", () => {
    const line = fs.readFileSync(script, "utf8").split(/\r?\n/).map((l) => l.trim())
      .find((l) => /^\$llamaBuilds\s*=.*Resolve-LlamaBuilds\s+\$llamaChoice/.test(l));
    assert.ok(line, "install.ps1 sets $llamaBuilds from Resolve-LlamaBuilds $llamaChoice");
    const probe = (choice, opts) => runLlama(
      `$llamaChoice = '${choice}'; ${line}; ` +
      `'COUNT=' + $llamaBuilds.Count + ' BUILDS=[' + ($llamaBuilds -join ',') + '] ' + $(if ($llamaBuilds.Count) { 'INSTALL' } else { 'SKIP' }) + ' ' + $(if (-not $llamaBuilds.Count) { 'HINT' } else { 'NOHINT' })`,
      opts,
    );
    const expect = { none: "COUNT=0 BUILDS=[] SKIP HINT", cpu: "COUNT=1 BUILDS=[cpu] INSTALL NOHINT", cuda: "COUNT=2 BUILDS=[cpu,cuda] INSTALL NOHINT" };
    for (const [choice, want] of Object.entries(expect)) {
      const out = probe(choice);
      assert.ok(out.includes(want), `${choice}: ${out}`);
    }
    const auto = probe("auto", { nvidia: false });
    assert.ok(auto.includes("COUNT=1 BUILDS=[cpu] INSTALL"), auto);
  });

  await ok("auto adds CUDA only when nvidia-smi finds an NVIDIA GPU", () => {
    assert.match(runLlama("'[' + ((Resolve-LlamaBuilds 'auto') -join ',') + ']'", { nvidia: true }), /\[cpu,cuda\]/);
    assert.match(runLlama("'[' + ((Resolve-LlamaBuilds 'auto') -join ',') + ']'", { nvidia: false }), /\[cpu\]/);
  });

  await ok("Test-NvidiaGpu: yes when nvidia-smi names a GPU, no when it names none", () => {
    const yes = fakeSmi("echo NVIDIA GeForce RTX 5060 Ti");
    assert.match(runLlama("'GPU=' + (Test-NvidiaGpu)", { pathPrefix: yes }), /GPU=True/);
    const none = fakeSmi("exit /b 9");
    assert.match(runLlama("'GPU=' + (Test-NvidiaGpu)", { pathPrefix: none }), /GPU=False/);
  });

  await ok("Test-NvidiaGpu gives up on a hung nvidia-smi instead of stalling the install", () => {
    const hang = fakeSmi("ping -n 30 127.0.0.1 >nul");
    const t0 = Date.now();
    const out = runLlama("'GPU=' + (Test-NvidiaGpu -TimeoutSec 2) 3>&1", { pathPrefix: hang });
    assert.match(out, /GPU=False/, out);
    assert.match(out, /did not answer within 2 s/, out);
    assert.ok(Date.now() - t0 < 20000, `took ${Date.now() - t0} ms`);
  });

  // ── hand-off to the updated installer ──────────────────────────────────
  // PowerShell keeps running the installer it loaded, so an update that
  // fixes the installer used to run the old, broken one to the end anyway
  // (3.5.40's .Count failure outlived its fix by one update). After the
  // update, a changed install\install.ps1 now takes over. A stub stands in
  // for it here: it prints what it was given and exits with 7.
  const stubRoot = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-handoff-"));
    fs.mkdirSync(path.join(dir, "install"));
    fs.writeFileSync(path.join(dir, "install", "install.ps1"), '"NEW-INSTALLER handoff=$env:OMNI_INSTALLER_HANDOFF args=$($args -join \' \')"\r\nexit 7\r\n');
    return dir;
  };

  await ok("the new installer gets the same choices, the same folder and -NoUpdate", () => {
    const out = runLlama("$b = [ordered]@{ Llama = 'cpu'; SkipLink = [switch]$true; Force = [switch]$false; NoUpdate = [switch]$true; InstallDir = 'X' }; 'ARGS=' + ((Get-HandoffArgs $b 'C:\\omni') -join '|')");
    assert.match(out, /ARGS=-Llama\|'cpu'\|-SkipLink\|-InstallDir\|'C:\\omni'\|-NoUpdate/, out);
  });

  await ok("an empty -ModelsDir '' (what /update-omni passes) reaches the new installer intact", () => {
    // A stub with the real installer's kind of param block: 5.1 used to drop
    // the empty value and the binder stopped on "Missing an argument".
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni handoff-"));
    fs.mkdirSync(path.join(dir, "install"));
    fs.writeFileSync(path.join(dir, "install", "install.ps1"),
      "param([string]$InstallDir, [string]$ModelsDir = 'C:\\models', [switch]$SkipLink, [switch]$NoUpdate)\r\n" +
      "\"BOUND models=[$ModelsDir] skip=$SkipLink noupdate=$NoUpdate dir=[$InstallDir]\"\r\nexit 3\r\n");
    const out = runLlama(`$script:StartHash = 'OLD'; $r = Invoke-NewInstaller '${dir}' ([ordered]@{ ModelsDir = ''; SkipLink = [switch]$true }); 'RESULT=' + $r`);
    assert.ok(out.includes(`BOUND models=[] skip=True noupdate=True dir=[${dir}]`), out);
    assert.match(out, /RESULT=3/, out);
    assert.doesNotMatch(out, /Missing an argument/, out);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await ok("a changed installer takes over after the update, and its exit code is the result", () => {
    const dir = stubRoot();
    const out = runLlama(`$script:StartHash = 'OLD'; $r = Invoke-NewInstaller '${dir}' @{ Llama = 'cpu' }; 'RESULT=' + $r + ' ENV-AFTER=[' + [string]$env:OMNI_INSTALLER_HANDOFF + ']'`);
    assert.ok(out.includes(`NEW-INSTALLER handoff=1 args=-Llama cpu -InstallDir ${dir} -NoUpdate`), out);
    assert.match(out, /RESULT=7 ENV-AFTER=\[\]/, out);
  });

  await ok("no hand-off when the installer is unchanged, or when this run is already the new one", () => {
    const dir = stubRoot();
    const stub = path.join(dir, "install", "install.ps1");
    const same = runLlama(`$script:StartHash = Get-Sha256 '${stub}'; $r = Invoke-NewInstaller '${dir}' @{}; 'RESULT=[' + $r + ']'`);
    assert.match(same, /RESULT=\[\]/, same);
    assert.doesNotMatch(same, /NEW-INSTALLER/, same);
    const again = runLlama(`$env:OMNI_INSTALLER_HANDOFF = '1'; $script:StartHash = 'OLD'; $r = Invoke-NewInstaller '${dir}' @{}; 'RESULT=[' + $r + ']'`);
    assert.match(again, /RESULT=\[\]/, again);
    assert.doesNotMatch(again, /NEW-INSTALLER/, again);
  });

  await ok("a 3.5.36 install (CUDA pins, no `omni llama` command) is skipped", () => {
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), "omni-3536-"));
    fs.writeFileSync(path.join(fake, "package.json"), JSON.stringify({ version: "3.5.36" }));
    fs.mkdirSync(path.join(fake, "src", "local"), { recursive: true });
    fs.mkdirSync(path.join(fake, "src", "cli"), { recursive: true });
    fs.writeFileSync(path.join(fake, "src", "local", "llama-build.mjs"), "export const LLAMA_BUILD = { cudaBuilds: {} };");
    fs.writeFileSync(path.join(fake, "src", "cli", "main.mjs"), 'if (args[0] === "runtime") {}');
    const out = runLlama(`Install-LlamaBuilds '${fake.replace(/'/g, "''")}' @('cpu') 3>&1`);
    assert.doesNotMatch(out, /NODE-RAN/, out);
    assert.match(out, /Skipping local AI: this Omni \(3\.5\.36\) predates it/, out);
    fs.rmSync(fake, { recursive: true, force: true });
  });

  await ok("Install-LlamaBuilds runs `omni llama update` then `… update cuda` on a new Omni", () => {
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), "omni-llama-"));
    fs.mkdirSync(path.join(fake, "src", "cli"), { recursive: true });
    fs.writeFileSync(path.join(fake, "src", "cli", "main.mjs"), 'if (args[0] === "llama") {}');
    const out = runLlama(`Install-LlamaBuilds '${fake.replace(/'/g, "''")}' @('cpu','cuda') 3>&1`);
    assert.match(out, /NODE-RAN \.\/bin\/omni\.mjs llama update\r?\n/, out);
    assert.match(out, /NODE-RAN \.\/bin\/omni\.mjs llama update cuda/, out);
    fs.rmSync(fake, { recursive: true, force: true });
  });

  await ok("an Omni without `omni llama` is skipped, never handed `llama update` as a prompt", () => {
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), "omni-oldllama-"));
    fs.writeFileSync(path.join(fake, "package.json"), JSON.stringify({ version: "3.5.34" }));
    const out = runLlama(`Install-LlamaBuilds '${fake.replace(/'/g, "''")}' @('cpu') 3>&1`);
    assert.doesNotMatch(out, /NODE-RAN/, out);
    assert.match(out, /Skipping local AI: this Omni \(3\.5\.34\) predates it/, out);
    fs.rmSync(fake, { recursive: true, force: true });
  });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
