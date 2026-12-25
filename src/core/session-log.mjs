// The session log on disk: its names, its pictures, and old logs compressed.
//
//   <home>/sessions/<folder>/<time>.jsonl       one record a line, appended to
//   <home>/sessions/<folder>/<time>.jsonl.gz    the same, once 30 days old
//   <home>/session-pictures/<hash>.<ext>        pictures the logs refer to
//
// A picture used to sit in the log as base64 text, twice (in the tool's
// answer and in the message that showed it to the model): 23 of one log's 42
// MB. Now the log says "omni-picture:image/png;<hash>.png" and the pixels are
// one file, however many records or sessions show it.
//
// Nothing here loses anything: a log is replaced only after its compressed
// copy has been read back from disk and gives the same records.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { atomicWriteFileSync } from "./atomic-write.mjs";

export const COMPRESS_AFTER_DAYS = 30;
const DAY = 86_400_000;
const LOG = /\.jsonl(\.gz)?$/;

export const isSessionLog = (name) => LOG.test(name);
export const sessionLogId = (file) => path.basename(file).replace(LOG, "");
// The name a log had before it was compressed: other logs point to that one.
export const plainLogPath = (file) => String(file).replace(/\.gz$/, "");

// The logs in one folder, oldest first. A log somebody wrote to again after
// it was compressed has two files; it is listed once and read as one.
export function listSessionLogs(dir) {
  let names;
  try { names = fs.readdirSync(dir).filter(isSessionLog); } catch { return []; }
  const have = new Set(names);
  return names.filter((n) => !(n.endsWith(".gz") && have.has(plainLogPath(n)))).sort().map((n) => path.join(dir, n));
}

// The file a log is in now: as named, or compressed since. Null when gone.
export function findSessionLog(file) {
  const plain = plainLogPath(file);
  return [plain, `${plain}.gz`].find((f) => fs.existsSync(f)) || null;
}

const parse = (text) => text.split(/\r?\n/).map((l) => { if (!l.trim()) return null; try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const textOf = (file) => { try { const b = fs.readFileSync(file); return (file.endsWith(".gz") ? zlib.gunzipSync(b) : b).toString("utf8"); } catch { return ""; } };

// The records of a log. pictures: put the pixels back in, for a conversation
// that goes back to a model; searching and listing don't need them.
export function readSessionLog(file, { pictures = false } = {}) {
  const plain = plainLogPath(file);
  const records = [...parse(textOf(`${plain}.gz`)), ...parse(textOf(plain))];
  // Both files there with the same records: a compression that was cut short.
  const seen = new Set();
  const out = records.filter((r) => !r.eventId || (!seen.has(r.eventId) && seen.add(r.eventId)));
  return pictures ? out.map((r) => loadPictures(r, plain)) : out;
}

// The first record alone (the folder it was started in), without the rest.
export function firstSessionRecord(file) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    let buf = Buffer.alloc(4096);
    buf = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0));
    if (file.endsWith(".gz")) buf = zlib.gunzipSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    return JSON.parse(buf.toString("utf8").split("\n")[0]);
  } catch { return null; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}

// ---- pictures -----------------------------------------------------------------

const DATA_URL = /^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=]+)$/;
const REF = /^omni-picture:([\w.+-]+\/[\w.+-]+|base64);([0-9a-f]{32}\.[a-z0-9]{1,5})$/;
const SMALL = 2000; // characters: an icon this size costs less in the log than as a file
export const picturesDir = (logFile) => path.join(path.dirname(path.dirname(path.dirname(logFile))), "session-pictures");

function savePicture(dir, mime, b64) {
  const bytes = Buffer.from(b64, "base64");
  if (bytes.toString("base64") !== b64) return null; // not exactly this text again: leave it where it is
  const ext = (/^image\/(png|jpeg|gif|webp|bmp)$/.exec(mime)?.[1] || "bin").replace("jpeg", "jpg");
  const name = `${crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${ext}`;
  const file = path.join(dir, name);
  try {
    if (!fs.existsSync(file)) { fs.mkdirSync(dir, { recursive: true }); atomicWriteFileSync(file, bytes); }
  } catch { return null; } // a full disk: the log keeps it
  return name;
}

function walk(value, fn, depth = 0) {
  if (!value || typeof value !== "object" || depth > 8) return value;
  const own = fn(value);
  if (own !== undefined) return own;
  if (Array.isArray(value)) return value.map((v) => walk(v, fn, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = walk(v, fn, depth + 1);
  return out;
}

// The record with its pictures moved to files. The record given is not changed.
export function storePictures(record, logFile) {
  const dir = picturesDir(logFile);
  return walk(record, (o) => {
    if (typeof o.base64 === "string" && typeof o.mime === "string" && o.base64.length > SMALL) {
      const name = savePicture(dir, o.mime, o.base64);
      return name ? { ...o, base64: `omni-picture:base64;${name}` } : undefined;
    }
    if (typeof o.url === "string" && o.url.length > SMALL) {
      const m = DATA_URL.exec(o.url);
      const name = m && savePicture(dir, m[1], m[2]);
      return name ? { ...o, url: `omni-picture:${m[1]};${name}` } : undefined;
    }
    return undefined;
  });
}

// And back. A picture whose file is gone becomes a line of text saying so: a
// model refuses a message with a picture address that leads nowhere.
export function loadPictures(record, logFile) {
  const dir = picturesDir(logFile);
  const pixels = (name) => { try { return fs.readFileSync(path.join(dir, name)).toString("base64"); } catch { return null; } };
  return walk(record, (o) => {
    const url = o.type === "image_url" && REF.exec(o.image_url?.url || "");
    if (url) {
      const b64 = pixels(url[2]);
      return b64 ? { ...o, image_url: { ...o.image_url, url: `data:${url[1]};base64,${b64}` } } : { type: "text", text: "[a picture was here; its file is gone]" };
    }
    const raw = typeof o.base64 === "string" && REF.exec(o.base64);
    if (raw) return { ...o, base64: pixels(raw[2]) || "" };
    return undefined;
  });
}

// ---- compressing ----------------------------------------------------------------

// Logs nobody has written to for `days`, in every folder.
export function oldSessionLogs(sessionsDir, { days = COMPRESS_AFTER_DAYS, now = Date.now() } = {}) {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(sessionsDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    for (const file of listSessionLogs(path.join(sessionsDir, d.name))) {
      if (file.endsWith(".gz")) continue;
      try { if (now - fs.statSync(file).mtimeMs > days * DAY) out.push(file); } catch { /* gone */ }
    }
  }
  return out;
}

// One log: pictures out, the rest compressed, read back, and only then the
// original removed. Returns the bytes saved in the log's folder, or null when
// it was left as it is.
export function compressSessionLog(file) {
  const gz = `${file}.gz`;
  const before = fs.statSync(file);
  const text = fs.readFileSync(file, "utf8");
  const slim = text.split("\n").map((line) => {
    if (line.length <= SMALL) return line;
    try {
      const record = JSON.parse(line);
      const small = storePictures(record, file);
      const back = JSON.stringify(loadPictures(small, file)) === JSON.stringify(record);
      return back && JSON.stringify(record) === line.trimEnd() ? JSON.stringify(small) : line;
    } catch { return line; }
  }).join("\n");
  const earlier = textOf(gz); // compressed once, then written to again
  const whole = !earlier || earlier.endsWith(slim) ? earlier || slim : earlier.replace(/\n?$/, "\n") + slim;
  if (whole !== earlier) atomicWriteFileSync(gz, zlib.gzipSync(whole, { level: 9 }));
  if (textOf(gz) !== whole) return null;
  const after = fs.statSync(file);
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) return null; // written to meanwhile: next time
  fs.utimesSync(gz, before.atime, before.mtime); // "last used" stays what it was
  fs.unlinkSync(file);
  return before.size - fs.statSync(gz).size;
}
