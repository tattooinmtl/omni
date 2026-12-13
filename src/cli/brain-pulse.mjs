// The brain in front of Omi's face on the activity line above the prompt:
// 🧠 at rest, 🧠⚡ while Omni thinks, and a ⚡ flash each time Omni reads or
// writes its brain — the terminal twin of the sparking icon on the /brain view
// page. Driven by the activity bus, so the agent loop and the brain store don't
// know it exists.
//
// OMNI_BRAIN_ICON=ascii shows [B ]/[B*] for terminals without emoji;
// OMNI_BRAIN_ICON=0 hides it.

import { activityBus } from "../local/activity-bus.mjs";
import { fitVisible } from "./footer.mjs";

const ZAP_MS = 900;
let thinking = false;
let zapUntil = 0;
let zapTimer = null;
const listeners = new Set();

function changed() {
  for (const fn of listeners) { try { fn(); } catch { /* a listener must not break the bus */ } }
}

export function brainPulseEvent(e) {
  if (!e || e.replay) return;
  if (e.kind === "thinking") {
    const on = e.phase === "start";
    if (on !== thinking) { thinking = on; changed(); }
  } else if (e.kind === "brain_write" || e.kind === "brain_read") {
    zapUntil = Date.now() + ZAP_MS;
    clearTimeout(zapTimer);
    zapTimer = setTimeout(changed, ZAP_MS + 10);
    zapTimer.unref?.();
    changed();
  }
}
activityBus.on("activity", brainPulseEvent);

// Called when the icon should be redrawn. Returns an unsubscribe.
export function onBrainPulse(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function brainSparking(now = Date.now()) {
  return thinking || now < zapUntil;
}

// { text, width }: `width` is the columns it takes on screen (emoji draw two
// wide but count as one character), so the rest of the bar can be fitted.
export function brainBadge(now = Date.now(), mode = process.env.OMNI_BRAIN_ICON) {
  const m = String(mode ?? "").toLowerCase();
  if (m === "0" || m === "off" || m === "false") return { text: "", width: 0 };
  const on = brainSparking(now);
  if (m === "ascii") return { text: on ? "[B*] " : "[B ] ", width: 5 };
  return { text: on ? "🧠⚡ " : "🧠   ", width: 5 };
}

// Omi's activity line ("  (•‿•)ᕗ  Omi ready…") with the brain in front of
// the face. The rest is fitted to what the brain leaves of the row, so a long
// line can't wrap because the emoji draw two columns wide.
export function withBrain(line, cols = 80, badge = brainBadge()) {
  if (!badge.width) return line;
  const rest = String(line ?? "").replace(/^ {2}/, "");
  return " " + badge.text + fitVisible(rest, Math.max(0, cols - 2 - badge.width));
}

export function resetBrainPulseForTests() {
  thinking = false;
  zapUntil = 0;
  clearTimeout(zapTimer);
  listeners.clear();
}
