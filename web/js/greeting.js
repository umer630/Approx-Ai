// Approx's welcome line for an empty chat: warm, brief, professional — never robotic or over-the-top.
// Pure function (no DOM) so it is unit-tested and shared by the web app.

/** A first name we can greet by: the display name, or a name-like email local part (e.g. "umer.khan" → "Umer"). */
export function firstName({ displayName, email } = {}) {
  const fromDisplay = String(displayName || '').trim().split(/\s+/)[0];
  if (fromDisplay) return cap(fromDisplay.slice(0, 24));
  const local = String(email || '').split('@')[0].split(/[._+-]/)[0];
  // Only letters, 2–20 long: "umer" yes, "uq866108" no — a random handle is worse than no name.
  return /^\p{L}{2,20}$/u.test(local) ? cap(local) : '';
}
const cap = (s) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

/**
 * The home greeting, the same at every hour: HOME_GREETING plus ", <first name>", or HOME_GREETING alone when the
 * profile has no usable name. The owner approved this wording on 18 Dec 2026 for the home screen only; what models
 * write is still checked by backend/src/greetingguard.js. Same text as android/src/com/approxtech/ai/Greeting.java.
 * @param {{displayName?: string, email?: string}} o
 * @returns {{ title: string, subtitle: string }}
 */
export const HOME_GREETING = 'Peace be upon you'; // greeting-guard: rule (owner-approved home greeting, 18 Dec 2026)
export function greeting({ displayName, email } = {}) {
  const n = firstName({ displayName, email });
  return { title: n ? `${HOME_GREETING}, ${n}` : HOME_GREETING, subtitle: 'How can I help you today?' };
}
