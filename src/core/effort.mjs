// Leaf module (no imports): provider.mjs and provider-responses.mjs both
// use it, and provider.mjs imports provider-responses.mjs.

// The effort to send for an Omni tier (off, low, medium, high, xhigh), given
// the levels the model takes (`reasoningLevels` on the model or provider, or
// what a llama.cpp template reports). null = send none. Without a list,
// xhigh goes out as high, as it always did: most OpenAI-compatible APIs
// refuse it. With one, the tier is sent if listed, else the nearest listed
// level (a tie goes up), so a model that has no "medium" or no "low" is
// never sent one.
const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"];
export function effortFor(tier, levels) {
  let t = String(tier || "").toLowerCase();
  if (t === "extra") t = "xhigh";
  if (!t || t === "off" || t === "none") return null;
  const list = Array.isArray(levels) ? levels.map((x) => String(x).toLowerCase()).filter(Boolean) : [];
  if (!list.length) return t === "xhigh" ? "high" : t;
  if (list.includes(t)) return t;
  const rank = (x) => EFFORT_ORDER.indexOf(x);
  const known = list.filter((x) => rank(x) >= 0);
  if (!known.length || rank(t) < 0) return list.find((x) => x !== "none" && x !== "off") || null;
  let best = known[0];
  for (const x of known) {
    const d = Math.abs(rank(x) - rank(t));
    const bd = Math.abs(rank(best) - rank(t));
    if (d < bd || (d === bd && rank(x) > rank(best))) best = x;
  }
  return best;
}
