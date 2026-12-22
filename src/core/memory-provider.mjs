// Memory provider interface — NewPlanConversion.md, Phases 1-4.
//
// Phase 1: a MemoryProvider boundary with two implementations selected by a
//   config flag (settings.memory.provider), so the new layered system can be
//   rolled back to the original flat behavior at any time.
//     - legacy-jsonl : the original flat <HOME>/memory.jsonl store (same file
//                       src/tools/index.mjs's memory_save/search/list/forget
//                       already use). Unchanged behavior — this IS the
//                       rollback path.
//     - layered-okf  : L1 "atoms" (preference/fact/constraint/decision/…)
//                       with provenance, a confidence WEIGHT, and a lifecycle.
//
// Phase 2 (L0 immutable evidence — stable event ids + redaction) lives in
//   core/config.mjs's Session.append(), not here; atoms just cite session
//   file + event id as their `sources`.
//
// Phase 3: async L1 extraction. extractAtomsFromMessages() is a dependency-
//   free heuristic extractor (cue-phrase matching, no model call). There is
//   NO manual review gate: every atom — extracted or manually saved — is
//   weighted (confidence) and placed straight into the index as "active".
//   The indexer decides where it goes purely from that weight, never from a
//   human approval step.
//
// Phase 4: contradiction + lifecycle handling. The atom store
//   (<HOME>/memory-atoms.jsonl) is APPEND-ONLY — an atom is never rewritten
//   in place. Its "current" state is the last event on disk with that id, so
//   the full history stays inspectable via explainAtom(). When a new atom's
//   weight is >= an existing atom it contradicts, the old one is
//   auto-superseded (a new event is appended for the OLD id — it is never
//   mutated or deleted). When the new atom is weaker, both stay active and
//   ranking (by weight, then recency) is what surfaces the stronger one.

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { HOME, SETTINGS_PATH, redactForModel } from "./config.mjs";
import { atomicWriteFileSync } from "./atomic-write.mjs";
import { publishActivity } from "../local/activity-bus.mjs";
import { projectSlug } from "./context-mode.mjs";
import { syntheticInfo, isTyped } from "./synthetic.mjs";
import { recordMemory } from "./brain/store.mjs";

// Project scope for atoms. Atoms created after this rollout tag themselves
// with { project: <slug> }; older atoms have no scope and remain visible
// from every project (legacy fallback). Filter helpers below narrow reads
// to the current project when a slug is available, so per-project memory
// is the default without breaking the shared global pool.
function currentProjectScope() {
  const p = projectSlug();
  return p ? { project: p } : {};
}
// Legacy records keep their scope in a top-level `project`; records saved
// before scoping have none and stay visible everywhere.
function legacyMatchesCurrentProject(m) {
  if (!m?.project) return true;
  const cur = projectSlug();
  return !cur || m.project === cur;
}
function atomMatchesCurrentProject(a) {
  const p = a?.scope?.project;
  if (!p) return true; // legacy atoms — visible everywhere
  const cur = projectSlug();
  if (!cur) return true; // no project context (tests, non-cwd use)
  return p === cur;
}

export const ATOM_TYPES = [
  "preference", "fact", "constraint", "decision", "event",
  "correction", "project_state", "successful_technique", "failed_technique",
];

export const STATUSES = ["active", "superseded", "deprecated"];
export const EXTRACTOR_VERSION = "heuristic-v1";

function atomsFile() {
  return path.join(HOME, "memory-atoms.jsonl");
}

function legacyMemoryFile() {
  return path.join(HOME, "memory.jsonl");
}

function readJsonl(file) {
  try {
    return fs.readFileSync(file, "utf8")
      .split(/\r?\n/).filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function appendJsonl(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(record) + "\n");
  // Fold the new event into the warm cache instead of dropping it. Dropping
  // it meant the very next currentAtoms() call re-read and re-parsed the
  // whole append-only store — and a single extraction pass appends several
  // atoms, each one calling currentAtoms() again through
  // findContradictions(). That is O(store²) work per turn on a file that
  // only ever grows. Applying the record keeps the same "last event per id
  // wins" semantics, and the mtime is re-stamped so a write from ANOTHER
  // process still invalidates the cache on the next read.
  if (file === atomsFile()) applyToAtomCache(file, record);
  return record;
}

// Atom ids must be unique: the store is append-only and "current state" is
// the LAST event per id, so two atoms sharing an id silently collapse into
// one — the older text disappears from every read and explainAtom() shows two
// unrelated claims as one lifecycle. The old suffix was 4 decimal digits of
// Math.random, and a single extraction pass creates many atoms inside the
// same millisecond, which is exactly when the timestamp stops separating
// them. 8 bytes of crypto randomness makes a collision impossible in
// practice, and a per-process counter keeps ids distinct even if the RNG is
// ever seeded identically.
let idCounter = 0;
function newId(prefix) {
  return (
    prefix +
    Date.now().toString(36) +
    (idCounter++).toString(36) +
    randomBytes(8).toString("hex")
  );
}

function tokenSet(text) {
  return new Set(String(text || "").toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1));
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

// ---------------------------------------------------------------------------
// Atom store — append-only event log, collapsed to "current state" on read.
// ---------------------------------------------------------------------------

function readAtomEvents() {
  return readJsonl(atomsFile());
}

// Every event in insertion order, grouped by id — used by explainAtom() to
// show the full lifecycle.
function historyFor(id) {
  return readAtomEvents().filter((e) => e.id === id);
}

// Current state: last event per id wins. Nothing is ever deleted or edited —
// "current" is just "most recent".
//
// Cached per-process (TODO #22): previously re-read + re-parsed the entire
// JSONL on every call — a 1000-atom session saw thousands of redundant disk
// reads per turn (extractAtomsFromMessages, findContradictions, memory_list,
// etc. all call currentAtoms). The cache key is the atoms file's mtime, so
// appendJsonl updates invalidate it automatically without any explicit
// invalidation calls scattered across the providers.
let currentAtomsById = null;   // id -> latest event
let currentAtomsCache = null;  // the array view, rebuilt only when dirty
let currentAtomsCacheMtime = -1;

// Apply one just-appended event to the warm cache (see appendJsonl).
function applyToAtomCache(file, record) {
  if (!currentAtomsById) return; // cold cache — the next read builds it
  if (record?.id) {
    // Copy: the caller keeps a reference to the record it just proposed, and
    // a cached read must not alias (and follow) their object.
    currentAtomsById.set(record.id, { ...record });
    currentAtomsCache = null; // array view is stale; values() is unchanged
  }
  try {
    currentAtomsCacheMtime = fs.statSync(file).mtimeMs;
  } catch {
    // Can't confirm the file's state — drop the cache rather than trust it.
    currentAtomsById = null;
    currentAtomsCache = null;
    currentAtomsCacheMtime = -1;
  }
}

export function currentAtoms() {
  const file = atomsFile();
  let mtime = -1;
  try { mtime = fs.statSync(file).mtimeMs; } catch { /* file not yet created */ }
  if (currentAtomsById && mtime === currentAtomsCacheMtime) {
    return (currentAtomsCache ||= [...currentAtomsById.values()]);
  }
  const byId = new Map();
  for (const ev of readAtomEvents()) if (ev.id) byId.set(ev.id, ev);
  currentAtomsById = byId;
  currentAtomsCache = [...byId.values()];
  currentAtomsCacheMtime = mtime;
  return currentAtomsCache;
}

// Ranking used everywhere atoms are listed/retrieved: heavier weight first,
// most-recent as the tiebreaker. This IS the "indexer weighs them to see
// where they go" behavior — there's no separate approval step to sort by.
function byWeightThenRecency(a, b) {
  const dw = (b.confidence ?? 0) - (a.confidence ?? 0);
  if (dw) return dw;
  return String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt));
}

export function activeAtoms({ limit = 10 } = {}) {
  return currentAtoms()
    .filter((a) => a.status === "active")
    .filter(atomMatchesCurrentProject)
    .sort(byWeightThenRecency)
    .slice(0, limit);
}

// ---- Phase 4: contradiction detection --------------------------------------
// Heuristic: same atom type, enough shared subject (tags or topic words), but
// not saying near-enough the same thing => plausibly a conflicting claim.
//
// Thresholds tightened (TODO #9). The old (tagOverlap >= 0.34 || textSim >=
// 0.25) tripped on routine overlaps: two atoms with one shared tag out of
// 2-3 total hit jaccard 0.33+ and got flagged, then the new atom's weight
// auto-superseded the old one. A user saving "I prefer dark mode" and later
// "I like the new dashboard" could watch the first get auto-superseded just
// because they shared the `preferences` tag. Now requires ALL THREE:
//   - very high tag overlap (>= 0.8; "they're tagged almost identically")
//   - some shared text (>= 0.2; "they're clearly about the same subject")
//   - not too similar (< 0.8; "they're not just duplicates")
// Any one missing → not a contradiction. The price is missing some real
// contradictions ("love X" vs "hate X" with shared tags hits the heuristic,
// but "I prefer X" vs "I always use X" with shared tags also hits it and
// isn't actually a contradiction); the benefit is that no atom gets
// auto-superseded on tag overlap alone.
export function findContradictions(candidate, pool = currentAtoms()) {
  const cText = tokenSet(candidate.text);
  const cTags = new Set((candidate.tags || []).map((t) => String(t).toLowerCase()));
  // Only look for contradictions inside the same project — a preference set
  // in project A must never auto-supersede a preference in project B.
  return pool.filter(atomMatchesCurrentProject).filter((a) => {
    if (a.id === candidate.id) return false;
    if (a.type !== candidate.type) return false;
    if (a.status !== "active") return false;
    const aTags = new Set((a.tags || []).map((t) => String(t).toLowerCase()));
    const tagOverlap = jaccard(cTags, aTags);
    const textSim = jaccard(cText, tokenSet(a.text));
    return tagOverlap >= 0.8 && textSim >= 0.2 && textSim < 0.8;
  });
}

function supersede(oldId, newId, reason) {
  const cur = currentAtoms().find((a) => a.id === oldId);
  if (!cur || cur.status === "superseded" || cur.status === "deprecated") return null;
  const rec = appendJsonl(atomsFile(), {
    ...cur,
    status: "superseded",
    supersededBy: newId,
    supersedeReason: reason,
    updatedAt: new Date().toISOString(),
  });
  publishActivity({ kind: "memory_atom", action: "superseded", id: oldId, by: newId, atomType: rec.type, text: rec.text.slice(0, 100) });
  return rec;
}

// ---------------------------------------------------------------------------
// layered-okf provider
// ---------------------------------------------------------------------------

export const layeredProvider = {
  name: "layered-okf",

  // Generic capture — used by the extractor for a raw observation it isn't
  // confident enough to type more specifically; always lands as "event".
  capture(event) {
    return this.propose({
      type: "event",
      text: String(event.text || event.summary || "").trim(),
      tags: event.tags || [],
      confidence: event.confidence ?? 0.4,
      sources: event.sources || [],
    });
  },

  // Weighs and places an atom — no review step. `confidence` is the weight
  // the indexer uses to decide what wins on conflict and what ranks first;
  // callers set it (a direct memory_save is more confident than a heuristic
  // cue-phrase match). Every atom lands "active" immediately.
  propose({ type, text, tags = [], confidence = 0.5, sources = [], scope = {} }) {
    text = String(text || "").trim();
    if (!text) throw new Error("text is required");
    if (!ATOM_TYPES.includes(type)) throw new Error(`type must be one of: ${ATOM_TYPES.join(", ")}`);
    const now = new Date().toISOString();
    const weight = Math.max(0, Math.min(1, Number(confidence) || 0));
    // Default scope pulls in the current project slug so per-project
    // filtering works without every caller having to remember to pass it.
    // Callers who explicitly set scope.project win.
    const effectiveScope = { ...currentProjectScope(), ...scope };
    const atom = {
      id: newId("a"),
      type,
      text,
      tags: [...new Set(tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))],
      confidence: weight,
      sources,
      scope: effectiveScope,
      status: "active",
      contradicts: [],
      supersedes: [],
      extractorVersion: EXTRACTOR_VERSION,
      createdAt: now,
      observedAt: now,
      updatedAt: now,
    };
    const conflicts = findContradictions(atom);
    if (conflicts.length) {
      atom.contradicts = conflicts.map((c) => c.id);
      // Heavier-or-equal weight wins and supersedes the older claim; a
      // lighter new atom stays active too (both are on record) but ranks
      // below the stronger one — no human has to referee this.
      const outweighed = conflicts.filter((c) => weight >= (c.confidence ?? 0));
      if (outweighed.length) {
        for (const c of outweighed) supersede(c.id, atom.id, `superseded by a heavier atom (${weight} >= ${c.confidence ?? 0})`);
        atom.supersedes = outweighed.map((c) => c.id);
      }
    }
    appendJsonl(atomsFile(), atom);
    publishActivity({ kind: "memory_atom", action: "created", id: atom.id, atomType: atom.type, weight: atom.confidence, text: atom.text.slice(0, 100) });
    recordMemory(atom, { provider: "layered-okf" }); // the brain keeps it too (never throws)
    return atom;
  },

  update(id, fields = {}) {
    const cur = currentAtoms().find((a) => a.id === id);
    if (!cur) throw new Error(`no atom with id "${id}"`);
    if (fields.status && !STATUSES.includes(fields.status)) throw new Error(`status must be one of: ${STATUSES.join(", ")}`);
    return appendJsonl(atomsFile(), { ...cur, ...fields, id, updatedAt: new Date().toISOString() });
  },

  deprecate(id, reason = "") {
    const cur = currentAtoms().find((a) => a.id === id);
    if (!cur) throw new Error(`no atom with id "${id}"`);
    const rec = appendJsonl(atomsFile(), { ...cur, status: "deprecated", deprecateReason: reason, updatedAt: new Date().toISOString() });
    publishActivity({ kind: "memory_atom", action: "deprecated", id, atomType: rec.type, text: rec.text.slice(0, 100) });
    return rec;
  },

  get(id) {
    return currentAtoms().find((a) => a.id === id) || null;
  },

  search(query, context = {}, budget = {}) {
    const terms = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const pool = currentAtoms()
      .filter((a) => budget.includeInactive || a.status === "active")
      .filter(atomMatchesCurrentProject);
    if (!terms.length) {
      return pool.sort(byWeightThenRecency).slice(0, budget.limit || 10);
    }
    return pool
      .map((a) => {
        const hay = (a.text + " " + (a.tags || []).join(" ")).toLowerCase();
        const matchScore = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
        // Weight nudges ranking among equally-matching atoms — the "where it
        // goes" the indexer decides, not just raw keyword overlap.
        return { a, matchScore, score: matchScore + (a.confidence ?? 0) * 0.25 };
      })
      .filter((x) => x.matchScore > 0)
      .sort((x, y) => y.score - x.score)
      .slice(0, budget.limit || 10)
      .map((x) => x.a);
  },

  // Full lifecycle + relationships for one atom — the "explain recall" view
  // Phase 10 calls the single most important control surface.
  explain(id) {
    const events = historyFor(id);
    if (!events.length) throw new Error(`no atom with id "${id}"`);
    const cur = events[events.length - 1];
    const all = currentAtoms();
    const contradictedBy = all.filter((a) => (a.contradicts || []).includes(id));
    const supersededBy = all.find((a) => a.id === cur.supersededBy) || null;
    return {
      id,
      current: cur,
      history: events,
      contradicts: (cur.contradicts || []).map((cid) => all.find((a) => a.id === cid)).filter(Boolean),
      contradictedBy,
      supersededBy,
      supersedes: (cur.supersedes || []).map((sid) => all.find((a) => a.id === sid)).filter(Boolean),
    };
  },
};

// ---------------------------------------------------------------------------
// legacy-jsonl provider — thin wrapper around the original flat memory.jsonl
// so behavior matches src/tools/index.mjs's memory_* tools exactly. This is
// the default and the rollback path.
// ---------------------------------------------------------------------------

const legacyProvider = {
  name: "legacy-jsonl",

  capture(event) {
    return this.propose({ text: event.text || event.summary || "", tags: event.tags || [] });
  },

  propose({ text, tags = [] }) {
    text = String(text || "").trim();
    if (!text) throw new Error("text is required");
    const rec = { id: newId("m"), text, tags: tags.map(String), createdAt: new Date().toISOString() };
    // Same project scope as the layered store: a fact learned in one project
    // is not recalled into another. Without it, every session started with
    // the latest memories of whatever project was worked on last — notes
    // about another app's settings file sent the agent into that app.
    const project = projectSlug();
    if (project) rec.project = project;
    appendJsonl(legacyMemoryFile(), rec);
    publishActivity({ kind: "legacy_memory", action: "created", id: rec.id, text: rec.text.slice(0, 100) });
    recordMemory(rec, { provider: "legacy-jsonl" }); // the brain keeps it too (never throws)
    return rec;
  },

  update() {
    throw new Error("legacy-jsonl has no update — /memory forget <id> and re-save instead, or switch to layered-okf.");
  },

  deprecate(id) {
    const all = readJsonl(legacyMemoryFile());
    const kept = all.filter((m) => m.id !== id);
    if (kept.length === all.length) throw new Error(`memory not found: ${id}`);
    // Full-file rewrite: atomic, or a crash mid-write truncates the store and
    // takes every remaining memory with it.
    atomicWriteFileSync(legacyMemoryFile(), kept.map((m) => JSON.stringify(m)).join("\n") + (kept.length ? "\n" : ""));
    publishActivity({ kind: "legacy_memory", action: "deleted", id });
    return { id, status: "deleted" };
  },

  get(id) {
    return readJsonl(legacyMemoryFile()).find((m) => m.id === id) || null;
  },

  search(query, context = {}, budget = {}) {
    const terms = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const all = readJsonl(legacyMemoryFile()).filter(legacyMatchesCurrentProject);
    if (!terms.length) return all.slice(-(budget.limit || 10)).reverse();
    return all
      .map((m) => {
        const hay = (m.text + " " + (m.tags || []).join(" ")).toLowerCase();
        const score = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
        return { m, score };
      })
      .filter((x) => x.score > 0)
      .sort((x, y) => y.score - x.score)
      .slice(0, budget.limit || 10)
      .map((x) => x.m);
  },

  explain(id) {
    const rec = this.get(id);
    if (!rec) throw new Error(`no memory with id "${id}"`);
    return { id, current: rec, history: [rec], contradicts: [], contradictedBy: [], supersededBy: null, supersedes: [] };
  },
};

export const providers = {
  "legacy-jsonl": legacyProvider,
  "layered-okf": layeredProvider,
};

export function resolveProviderName(settings) {
  const name = settings?.memory?.provider;
  // Default flipped to layered-okf (from legacy-jsonl) so per-project atoms,
  // contradiction handling, and the neuralview activity feed all work out of
  // the box. Users can still opt back to the flat store by setting
  // memory.provider = "legacy-jsonl" in settings.json.
  return providers[name] ? name : "layered-okf";
}

export function activeProvider(settings) {
  return providers[resolveProviderName(settings)];
}

// Lightweight settings read for call sites (tool implementations) that don't
// have `ctx.settings` in hand — just the one flag, not the full merged
// settings pipeline in loadSettings().
function readRawSettings() {
  try {
    const raw = fs.readFileSync(SETTINGS_PATH, "utf8").replace(/^\s*\/\/.*$/gm, "");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function activeProviderFromDisk() {
  return activeProvider(readRawSettings());
}

// ---------------------------------------------------------------------------
// Phase 3: heuristic L1 extraction (no model call — dependency-free, so it
// can run on every turn without cost or latency surprises — see agent.mjs,
// which calls this after every completed turn, not just /compact or /exit).
// No user effort required: no magic phrasing, no okf_add, nothing manual —
// this is the only thing that has to run for Chat Memory to grow.
// ---------------------------------------------------------------------------

// Per-cue base weight: how much the indexer trusts a heuristic match of this
// kind before any contradiction/recency adjustment. Explicit corrections and
// hard constraints are stronger signal than a loosely-phrased preference.
const CUES = [
  { type: "constraint", re: /\b(never|don'?t|do not|must not)\b/i, weight: 0.6 },
  { type: "correction", re: /\b(no,? that'?s (?:wrong|not right|not it)|actually,|instead of that)\b/i, weight: 0.65 },
  { type: "preference", re: /\bi (?:prefer|like|want|always want|generally want)\b/i, weight: 0.5 },
  { type: "decision", re: /\b(let'?s (?:use|go with)|we(?:'ll| will) use|we decided to|decided to use|going with)\b/i, weight: 0.55 },
  { type: "successful_technique", re: /\b(that worked|that fixed it|good,? that works|works now)\b/i, weight: 0.45 },
  { type: "failed_technique", re: /\b(that didn'?t work|that failed|still broken|doesn'?t work)\b/i, weight: 0.45 },
  { type: "constraint", re: /\b(always|make sure to|please always|from now on)\b/i, weight: 0.5 },
  { type: "project_state", re: /\b(we should|we need to|the plan is|the goal is)\b/i, weight: 0.35 },
];

// Whole-sentence filler that's never worth remembering even at low
// confidence — pure acknowledgments carry no durable information.
const FILLER_RE = /^(ok(ay)?|sure|sounds good|got it|thanks|thank you|great|yes|no|got you|cool|nice|perfect|noted)[.!]?$/i;
// Looks like code/a command rather than prose — leave that to the L0 log.
const CODE_LIKE_RE = /[{}<>;]|=>|\bfunction\b|\bconst\b|\bimport\b|^\s*[-*]\s|^\$ /;
// Catch-all captures (no cue phrase matched) per extraction pass — keeps a
// single long paste from flooding the store in one shot.
const MAX_CATCHALL = 5;

// What a preference, rule or decision is about: its words without the ones
// that only say like, never, always, use... findContradictions compares these,
// so "Always use tabs" meets "Never use tabs". Many words is not one topic.
const TOPIC_TYPES = new Set(["preference", "constraint", "decision"]);
const NOT_TOPIC = new Set(("a an the this that these those it its is are was be been i you we he she they me my your our us to of in on at for with from by and or but not no "
  + "do don does did doesn t s ll ve re d m will would should must can could never always please make sure now use using used go going want wants prefer like generally let lets "
  + "decided instead over rather than any anymore ever again just only so if when then as").split(" "));
function topicTags(type, sentence) {
  if (!TOPIC_TYPES.has(type)) return [];
  const words = [...new Set(sentence.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w && !NOT_TOPIC.has(w)))];
  return words.length <= 5 ? words : [];
}

function sentencesOf(text) {
  return String(text || "").split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === "string" ? p : p?.text || "")).join(" ");
  return "";
}

// User-role messages that Omni writes itself (compaction digests, nudges,
// image labels, goal continuations, skill invocations …) used to be scanned
// like the user's words, so "[CONTEXT COMPACTED] … Continue the task from
// the recent messages below." ended up in memory as a fact. Each message now
// says where it came from (synthetic.mjs): Omni's keep only the user's words
// inside them, typed ones are kept whole whatever they start with.
//
// A message from a session log written before those marks has none; for it
// alone, Omni's notes are told apart by how they start.
const LEGACY_SYNTHETIC_RE = /^\s*(?:\[(?:CONTEXT COMPACTED|system note|hook |image attached from |\d+ frames attached from |expanded tool body|resumed\])|SYSTEM: |GOAL CONTINUATION\b|Tool result\b|The user typed \/\S+ — the "|Save the procedure you just followed as a reusable skill)/;
// A /btw note (agent.mjs steeringMessage) is the user's own words inside a
// wrapper: keep the words, drop the wrapper.
const STEERING_PREFIX_RE = /^\s*\((?:btw — |the user sent this message while you were working\.)[^)]*\):\s*/;

// The text of a message worth scanning for memory: the user's own words
// only ("" when there are none).
export function memorableText(msg) {
  const text = messageText(msg?.content);
  if (msg?.role !== "user") return text;
  const omni = syntheticInfo(msg);
  if (omni) return omni.userText;
  if (isTyped(msg)) return text;
  if (LEGACY_SYNTHETIC_RE.test(text)) return "";
  return text.replace(STEERING_PREFIX_RE, "");
}

// Scans the user's messages (never the assistant's: its "I will never…" is
// not the user's constraint) for cue phrases (typed statements of
// preference/constraint/decision/correction/outcome) and weighs+places a
// matching sentence straight into the index (layeredProvider.propose — no
// review step). Sentences that don't match a cue but look like real,
// substantive prose still get captured at a low baseline weight, so nothing
// requires a specific phrasing to be remembered — the weighting system sorts
// out what actually matters later. Deduplicates against existing atoms with
// identical normalized text so repeated runs don't spam.
export function extractAtomsFromMessages(messages, { source = "session" } = {}) {
  // Known here: what another project learned doesn't count, recall never shows it.
  const existingText = new Set(currentAtoms().filter(atomMatchesCurrentProject).map((a) => a.text.toLowerCase().trim()));
  const created = [];
  let catchAllUsed = 0;
  for (const msg of messages || []) {
    if (msg.role !== "user") continue;
    // Keys out first: memory goes into later prompts, to any provider.
    const text = redactForModel(memorableText(msg));
    for (const sentence of sentencesOf(text)) {
      if (sentence.length < 8 || sentence.length > 300) continue;
      const norm = sentence.toLowerCase().trim();
      if (existingText.has(norm)) continue;
      const cue = CUES.find((c) => c.re.test(sentence));
      let type, confidence;
      if (cue) {
        type = cue.type; confidence = cue.weight;
      } else if (
        catchAllUsed < MAX_CATCHALL &&
        sentence.length >= 24 && !sentence.endsWith("?") &&
        !FILLER_RE.test(sentence.trim()) && !CODE_LIKE_RE.test(sentence)
      ) {
        type = "fact"; confidence = 0.2; catchAllUsed++;
      } else {
        continue;
      }
      existingText.add(norm);
      const atom = layeredProvider.propose({
        type,
        text: sentence,
        tags: cue ? topicTags(type, sentence) : [],
        confidence,
        sources: [{ source, snippet: sentence.slice(0, 160) }],
      });
      created.push(atom);
    }
  }
  return created;
}

// Tools whose SUCCESSFUL result is itself worth remembering (a test run
// passing/failing is durable project state); anything else that errors out
// is worth remembering as a failed technique regardless of which tool it
// was. Runs automatically after every tool call (agent.mjs) — bypasses OKF
// entirely, straight into Chat Memory, zero effort from the user or model.
const TEST_LIKE_TOOLS = new Set(["run_test", "test_coverage"]);

export function captureToolActivity({ tool, args = {}, result }) {
  const resultText = typeof result === "string" ? result : "";
  const command = redactForModel(String(args.command || "")); // before the cut: half a key matches nothing
  const failed = /^(ERROR|DENIED|BLOCKED)/.test(resultText);
  let type, text;
  if (TEST_LIKE_TOOLS.has(tool)) {
    type = failed ? "failed_technique" : "successful_technique";
    text = `${tool}${command ? " (" + command.slice(0, 80) + ")" : ""}: ${failed ? "failed" : "passed"}`;
  } else if (failed) {
    type = "failed_technique";
    text = `${tool} failed: ${redactForModel(resultText).replace(/^(ERROR|DENIED|BLOCKED)[:\s]*/i, "").slice(0, 120)}`;
  } else {
    return null;
  }
  const norm = text.toLowerCase().trim();
  if (currentAtoms().some((a) => atomMatchesCurrentProject(a) && a.text.toLowerCase().trim() === norm)) return null;
  return layeredProvider.propose({ type, text, tags: [tool], confidence: 0.3, sources: [{ source: `tool:${tool}` }] });
}

// ---------------------------------------------------------------------------
// Shared formatting — one record shape from either provider, one line.
// ---------------------------------------------------------------------------

export function formatMemoryRecord(m) {
  const date = String(m.createdAt || "").slice(0, 10);
  const tags = m.tags?.length ? ` [${m.tags.join(", ")}]` : "";
  if (m.type) {
    // layered-okf atom
    return `- (${m.id}, ${date}) <${m.type}/${m.status}>${tags} ${m.text}`;
  }
  return `- (${m.id}, ${date})${tags} ${m.text}`;
}

export function explainAtomText(id) {
  const info = layeredProvider.explain(id);
  const lines = [
    `Atom ${info.id} — currently ${info.current.status} (${info.current.type}, confidence ${info.current.confidence})`,
    info.current.text,
    "",
    `History (${info.history.length} event(s)):`,
    ...info.history.map((e, i) => `  ${i + 1}. ${e.status} @ ${e.updatedAt || e.createdAt}${e.supersedeReason ? ` — ${e.supersedeReason}` : ""}${e.deprecateReason ? ` — ${e.deprecateReason}` : ""}`),
  ];
  if (info.current.sources?.length) lines.push("", `Sources: ${JSON.stringify(info.current.sources)}`);
  if (info.contradicts.length) lines.push("", `Contradicts: ${info.contradicts.map((a) => `${a.id} (${a.text})`).join("; ")}`);
  if (info.contradictedBy.length) lines.push("", `Contradicted by: ${info.contradictedBy.map((a) => `${a.id} (${a.text})`).join("; ")}`);
  if (info.supersededBy) lines.push("", `Superseded by: ${info.supersededBy.id} (${info.supersededBy.text})`);
  if (info.supersedes.length) lines.push("", `Supersedes: ${info.supersedes.map((a) => `${a.id} (${a.text})`).join("; ")}`);
  return lines.join("\n");
}
