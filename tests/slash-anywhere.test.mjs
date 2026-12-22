// "/" works anywhere in the prompt, as many times as you like, and a queued
// prompt with a skill can be sent into the running turn.
//
// The bugs this pins (2026-11-27): the live menu only opened while the WHOLE
// line was "/word", so a second skill, or one typed after some text, got no
// menu and no Tab completion; Enter with the menu open replaced the entire
// prompt with the picked name. And ↑ + Enter on a queued "/skill do this"
// mid-turn only said "waits for the turn to end", while plain text sent that
// way told the model it was "not a new task", so new requests were set aside.
//
// Run: node tests/slash-anywhere.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.OMNI_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "omni-slash-anywhere-"));

// Colours are fixed when ui.mjs first loads, so switch them on before any
// import (hence the dynamic imports): the blue spans are what is tested.
process.stdout.isTTY = true;
delete process.env.NO_COLOR;
const { slashTokenAt, slashMenuRows, acceptSlashRow, recognizedSlashRanges, parseSlashLine, commandMenu, dispatchCommand, keptAsTextNote, startsPasted } = await import("../src/cli/commands.mjs");
const { planSendNow, completeSlashAtCaret, isMenuAcceptKey, INSTANT_WHILE_BUSY } = await import("../src/cli/repl.mjs");
const { layoutFooter } = await import("../src/cli/footer.mjs");
const { steeringMessage, steeringText, autoCompactThreshold } = await import("../src/core/agent.mjs");
const { memorableText } = await import("../src/core/memory-provider.mjs");
const { syntheticUser } = await import("../src/core/synthetic.mjs");

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); pass++; }
  catch (e) { console.log(`  ✗ ${name}\n    ${e.message}`); fail++; }
}

const skill = (command) => ({ name: command.slice(1), command, description: `${command} skill`, body: `BODY ${command}` });
const skills = [skill("/game-designer"), skill("/python"), skill("/python-coding"), skill("/nodejs")];
const ctx = { skills, slashSkills: skills, skillByCommand: new Map(skills.map((s) => [s.command, s])), templates: new Map() };
const names = (rows) => rows.map((r) => r.usage.split(/\s+/)[0]);

console.log("\n[slash-anywhere] the /word at the caret");

await test("a /word after text, or a second one, is found at the caret", () => {
  assert.deepEqual(slashTokenAt("/game"), { start: 0, end: 5, word: "/game", prefix: "game" });
  const line = "/game-designer fix the hp bar /pyt";
  assert.equal(slashTokenAt(line).word, "/pyt");
  assert.equal(slashTokenAt(line).start, line.indexOf("/pyt"));
  assert.equal(slashTokenAt("make it /no").prefix, "no");
});

await test("the caret inside a word filters on what is before it", () => {
  const t = slashTokenAt("x /python y", 5);
  assert.equal(t.word, "/python");
  assert.equal(t.prefix, "py");
});

await test("no word: plain text, a space after it, a path, a/b", () => {
  assert.equal(slashTokenAt("fix the bug"), null);
  assert.equal(slashTokenAt("/python "), null, "a space ends the word");
  assert.equal(slashTokenAt("look in /src/app.js"), null, "a path is not a name");
  assert.equal(slashTokenAt("and/or"), null, "a / inside a word is text");
});

console.log("\n[slash-anywhere] the menu");

await test("the first word offers commands and skills", () => {
  const rows = names(slashMenuRows(ctx, "/"));
  assert.ok(rows.includes("/model") && rows.includes("/game-designer"));
});

await test("later words offer skills and the commands that run there", () => {
  assert.deepEqual(names(slashMenuRows(ctx, "fix the hp bar /py")), ["/python", "/python-coding"]);
  assert.deepEqual(names(slashMenuRows(ctx, "/game-designer fix it /no")), ["/nodejs"]);
  assert.ok(!names(slashMenuRows(ctx, "fix it /co")).includes("/compact"), "it would not run after text");
  assert.ok(names(slashMenuRows(ctx, "fix it /st")).includes("/status"), "a read-only command would");
  assert.ok(names(slashMenuRows(ctx, "/python /co")).includes("/compact"), "commands appear after a skill too");
  assert.ok(names(slashMenuRows(ctx, "/compact /au")).includes("/auto-compact"), "/auto-compact appears in chained commands");
});

await test("Enter and Tab choose the highlighted /command or /skill without submitting", () => {
  assert.ok(isMenuAcceptKey("\r") && isMenuAcceptKey("\n") && isMenuAcceptKey("\t"));
  assert.ok(!isMenuAcceptKey("a") && !isMenuAcceptKey(" "));

  // Typing "/co" and pressing Enter chooses "/compact " (with trailing space).
  const first = completeSlashAtCaret(ctx, "/co", 3);
  assert.deepEqual(first, { line: "/compact ", cursor: 9, name: "/compact" });
  // Once chosen (caret after the space), pressing Enter again returns null so readline submits.
  assert.equal(completeSlashAtCaret(ctx, first.line, first.cursor), null);

  // Typing a second "/au" in the same prompt and pressing Enter appends "/auto-compact ".
  const secondTyped = first.line + "/au";
  const second = completeSlashAtCaret(ctx, secondTyped, secondTyped.length);
  assert.deepEqual(second, { line: "/compact /auto-compact ", cursor: 23, name: "/auto-compact" });

  // Moving the arrow highlight picks the selected row even on a bare "/".
  const allRows = slashMenuRows(ctx, "/", 1);
  const autoIdx = allRows.findIndex((r) => r.usage.startsWith("/auto-compact"));
  assert.ok(autoIdx >= 0);
  const arrowPick = completeSlashAtCaret(ctx, "/", 1, { selected: autoIdx, moved: true });
  assert.deepEqual(arrowPick, { line: "/auto-compact ", cursor: 14, name: "/auto-compact" });
});

await test("picking a row changes only that word", () => {
  const line = "fix the hp bar /py and the tower";
  const tok = slashTokenAt(line, line.indexOf("/py") + 3);
  assert.deepEqual(acceptSlashRow(line, tok, "/python"), { line: "fix the hp bar /python and the tower", cursor: "fix the hp bar /python".length });
  const end = "make it /no";
  assert.deepEqual(acceptSlashRow(end, slashTokenAt(end), "/nodejs"), { line: "make it /nodejs ", cursor: 16 }, "Tab adds a space to keep typing");
  assert.equal(acceptSlashRow(end, slashTokenAt(end), "/nodejs", { space: false }).line, "make it /nodejs", "Enter adds none");
});

await test("two skills picked this way load together", () => {
  const p = parseSlashLine(ctx, "make it /game-designer and also /nodejs please");
  assert.deepEqual(p.skills.map((s) => s.command), ["/game-designer", "/nodejs"]);
  assert.equal(p.text, "make it and also please");
});

await test("multiple /commands and /skills work in any order without eating prompt text", () => {
  // Skill first, then /auto-compact 80 and /compact, then prompt text.
  const mixed = parseSlashLine(ctx, "/python /auto-compact 80 /compact build a snake game");
  assert.deepEqual(mixed.commands.map((c) => [c.name, c.arg]), [["auto-compact", "80"], ["compact", ""]]);
  assert.deepEqual(mixed.skills.map((s) => s.command), ["/python"]);
  assert.equal(mixed.text, "build a snake game");

  // Multiple commands + prompt text with NO skill.
  const cmdsAndText = parseSlashLine(ctx, "/auto-compact 60 /yolo refactor auth.mjs");
  assert.deepEqual(cmdsAndText.commands.map((c) => [c.name, c.arg]), [["auto-compact", "60"], ["yolo", ""]]);
  assert.deepEqual(cmdsAndText.skills, []);
  assert.equal(cmdsAndText.text, "refactor auth.mjs");

  // Prompt text first: only a command that changes nothing still runs.
  const trailingCmd = parseSlashLine(ctx, "refactor auth.mjs /status");
  assert.deepEqual(trailingCmd.commands.map((c) => [c.name, c.arg]), [["status", ""]]);
  assert.equal(trailingCmd.text, "refactor auth.mjs");

  // Chained commands with no prompt text.
  const twoCmds = parseSlashLine(ctx, "/auto-compact 80 /compact now");
  assert.deepEqual(twoCmds.commands.map((c) => [c.name, c.arg]), [["auto-compact", "80"], ["compact", "now"]]);
  assert.equal(twoCmds.text, "");
});

await test("a command that changes something, named after text, stays text", () => {
  assert.equal(parseSlashLine(ctx, "explain what /clear does"), null);
  assert.equal(parseSlashLine(ctx, "is /yolo safe, and /exit?"), null);
  const p = parseSlashLine(ctx, "/python why does /clear exist");
  assert.equal(p, null, "one skill at the start: the usual path, text whole");
  assert.match(keptAsTextNote(ctx, "explain what /clear does"), /^\/clear left as text/);
  assert.equal(keptAsTextNote(ctx, "/clear"), "");
  assert.equal(keptAsTextNote(ctx, "/loop 5m /clear"), "");
  // Mid-turn it is a message, not a mode switch.
  assert.deepEqual(planSendNow(ctx, "what does /yolo do"), { kind: "message", text: "what does /yolo do", skills: [] });
});

await test("nothing inside a multi-line paste runs", () => {
  const paste = "/clear\n/yolo on\nuse /python here";
  const pctx = { ...ctx, pastedTexts: new Set([paste]) };
  assert.equal(parseSlashLine(pctx, paste), null);
  assert.equal(startsPasted(pctx, paste), true);
  assert.equal(parseSlashLine(pctx, `/python ${paste}`), null, "the typed skill alone, at the start");
  assert.deepEqual(planSendNow(pctx, paste), { kind: "message", text: paste, skills: [] });
  assert.equal(startsPasted(pctx, "/clear"), false, "typed: a command");
});

console.log("\n[slash-anywhere] /auto-compact (<80>%)");

await test("/auto-compact (<80>%) appears in menu and sets percentage threshold without '%'", async () => {
  const row = commandMenu("auto-compact")[0];
  assert.ok(row, "expected auto-compact in commandMenu");
  assert.equal(row.usage, "/auto-compact (<80>%)");
  assert.ok(INSTANT_WHILE_BUSY.has("auto-compact"));

  const c = { model: { contextWindow: 1000000, maxTokens: 8192 }, settings: { providers: {}, models: {} } };
  await dispatchCommand(c, "auto-compact", "60", ["/auto-compact", "60"]);
  assert.equal(c.settings.compaction.autoCompactPercent, 60);
  assert.equal(autoCompactThreshold(c.model, c.settings), 600000);
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.OMNI_HOME, "settings.json"), "utf8")).compaction.autoCompactPercent, 60);

  await dispatchCommand(c, "auto-compact", "80", ["/auto-compact", "80"]);
  assert.equal(c.settings.compaction.autoCompactPercent, 80);
  assert.equal(autoCompactThreshold(c.model, c.settings), 800000);
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.OMNI_HOME, "settings.json"), "utf8")).compaction.autoCompactPercent, 80);

  await dispatchCommand(c, "auto-compact", "off", ["/auto-compact", "off"]);
  assert.equal(c.settings.compaction.enabled, false);
  assert.equal(autoCompactThreshold(c.model, c.settings), 0);

  await dispatchCommand(c, "auto-compact", "reset", ["/auto-compact", "reset"]);
  assert.equal(c.settings.compaction.autoCompactPercent, undefined);
  assert.equal(c.settings.compaction.enabled, true);
});

console.log("\n[slash-anywhere] every recognised /name is blue");

await test("ranges cover each skill and command anywhere in the line, never paths or typos", () => {
  const line = "/clear /model x fix /python and /compact /nope /src/a.js /nodejs";
  const spans = recognizedSlashRanges(ctx, line).map(([a, b]) => line.slice(a, b));
  assert.deepEqual(spans, ["/clear", "/model", "/python", "/nodejs"], "/compact comes after text");
  assert.deepEqual(recognizedSlashRanges(ctx, "plain text"), []);
});

await test("the box draws those spans blue, not only the first word", () => {
  const line = "fix /python now /nodejs";
  // Each blue character is drawn as ESC[34m… on its own.
  const blueChars = (hl, l = line) => layoutFooter({ cols: 80, line: l, cursor: l.length, highlight: hl }).lines.join("").split("\x1b[34m").length - 1;
  assert.equal(blueChars(recognizedSlashRanges(ctx, line)), "/python".length + "/nodejs".length);
  assert.equal(blueChars([]), 0);
  // The old numeric form (a count of leading chars) still works.
  assert.equal(blueChars(7, "/python x"), 7);
});

console.log("\n[slash-anywhere] ↑ + Enter on a queued prompt mid-turn");

await test("a queued skill prompt is sent now, with its skills, not held back", () => {
  assert.deepEqual(planSendNow(ctx, "/game-designer the hp bar has two colours"), { kind: "message", text: "the hp bar has two colours", skills: ["/game-designer"] });
  assert.deepEqual(planSendNow(ctx, "fix it with /python and /nodejs"), { kind: "message", text: "fix it with and", skills: ["/python", "/nodejs"] });
});

await test("plain text goes as a message; /btw as a note; read-only commands run now", () => {
  assert.deepEqual(planSendNow(ctx, "also fix the shadows"), { kind: "message", text: "also fix the shadows", skills: [] });
  assert.deepEqual(planSendNow(ctx, "/btw keep it fast"), { kind: "btw", note: "keep it fast" });
  assert.deepEqual(planSendNow(ctx, "/status"), { kind: "instant", cmdName: "status" });
  assert.equal(planSendNow(ctx, "   ").kind, "empty");
});

await test("commands that change state still wait for the turn to end", () => {
  assert.equal(planSendNow(ctx, "/model x").kind, "wait");
  assert.equal(planSendNow(ctx, "/clear /python go").kind, "wait");
  assert.equal(planSendNow(ctx, "/nosuchthing").kind, "wait", "a typo is handled when it runs, not sent as text");
});

await test("a sent-now message reads as the user's latest message, and asks for the skill", () => {
  const m = steeringMessage({ text: "the hp bar has two colours", skills: ["/game-designer"] });
  assert.match(m, /their latest message/);
  assert.match(m, /invoke_skill/);
  assert.match(m, /\/game-designer/);
  assert.doesNotMatch(m, /not a new task/);
  assert.match(m, /the hp bar has two colours$/);
  assert.match(steeringMessage("keep it fast"), /not a new task/, "/btw is unchanged");
  assert.equal(steeringText({ text: " hi " }), "hi");
  assert.equal(steeringText("note"), "note");
});

await test("memory keeps only the user's words from either note", () => {
  const typed = (content) => ({ role: "user", content });
  assert.equal(memorableText(typed(steeringMessage({ text: "use blue", skills: [] }))), "use blue");
  assert.equal(memorableText(typed(steeringMessage("use red"))), "use red");
  const marked = syntheticUser(steeringMessage({ text: "use green", skills: ["/python"] }), { userText: steeringText({ text: "use green" }) });
  assert.equal(memorableText(marked), "use green");
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
