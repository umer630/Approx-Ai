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
 * The home greeting: neutral, based ONLY on the local time, with the signed-in person's own first name.
 * No religious, cultural or ethnicity-based phrases in any language. The same rules are in
 * android/src/com/approxtech/ai/Greeting.java — keep both identical.
 *   05:00–11:59 Good morning · 12:00–16:59 Good afternoon · 17:00–21:59 Good evening · 22:00–04:59 Hello
 * @param {{displayName?: string, email?: string, hour?: number}} o  hour: local hour 0–23
 * @returns {{ title: string, subtitle: string }}
 */
export function greeting({ displayName, email, hour = new Date().getHours() } = {}) {
  const n = firstName({ displayName, email });
  return { title: `${timeGreeting(hour)}${n ? `, ${n}` : ''}`, subtitle: 'How can I help you today?' };
}
/** The time-of-day word for a local hour (0–23). */
export function timeGreeting(hour) {
  const h = ((Math.floor(Number(hour)) % 24) + 24) % 24;
  if (!Number.isFinite(h)) return 'Hello';
  return h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : h >= 17 && h < 22 ? 'Good evening' : 'Hello';
}
