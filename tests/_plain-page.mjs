// The browser tools mark page text as outside content
// (src/core/untrusted.mjs). The browser suites check what is inside, so this
// takes the marks off again; tests/browser-session.test.mjs checks the marks.

const strip = (s) => {
  const m = /^\[untrusted content from [^\n]*begins:[^\n]*\]\n([\s\S]*?)\n\[untrusted content from [^\n]* ends\]/.exec(s);
  if (!m) return s;
  const rest = s.slice(m[0].length);
  // A list or an object goes out as JSON.
  if (!rest && /^[[{]/.test(m[1])) { try { return JSON.parse(m[1]); } catch { /* text */ } }
  return m[1] + rest;
};

export const plainPage = (impl) => Object.fromEntries(Object.entries(impl).map(([name, fn]) => [name, async (...a) => {
  const out = await fn(...a);
  if (typeof out === "string") return strip(out);
  return typeof out?.snapshot === "string" ? { ...out, snapshot: strip(out.snapshot) } : out;
}]));
