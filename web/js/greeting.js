// The home welcome: a time-aware greeting with the signed-in person's own first name, in their local time zone.
// Pure functions (no DOM) so they are unit-tested; the same wording is in android/src/com/approxtech/ai/Greeting.java.
//
// Owner requirement (26 Dec 2026): only these greetings — Good Morning / Good Afternoon / Good Evening, <name>, and
// "Your Daily Briefing, <name>" for the briefing card. No religious, cultural or identity-based greeting anywhere.

/** A first name we can greet by: the display name, or a name-like email local part (e.g. "maria.lopez" → "Maria"). */
export function firstName({ displayName, email } = {}) {
  const fromDisplay = String(displayName || '').trim().split(/\s+/)[0];
  if (fromDisplay) return cap(fromDisplay.slice(0, 24));
  const local = String(email || '').split('@')[0].split(/[._+-]/)[0];
  // Only letters, 2–20 long: "maria" yes, "ab123456" no — a random handle is worse than no name.
  return /^\p{L}{2,20}$/u.test(local) ? cap(local) : '';
}
const cap = (s) => s.charAt(0).toLocaleUpperCase() + s.slice(1);

/** Part of the day for a local hour: morning 05:00–11:59, afternoon 12:00–16:59, evening 17:00–04:59. */
export function partOfDay(hour) {
  const h = ((Math.floor(Number(hour)) % 24) + 24) % 24;
  return h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 17 ? 'afternoon' : 'evening';
}

const WORDING = {
  morning: ['Good Morning', 'Your day is ready. What would you like to work on?'],
  afternoon: ['Good Afternoon', 'Let’s make some progress today.'],
  evening: ['Good Evening', 'Ready to continue where you left off?'],
};

/**
 * The home greeting for the person's local time.
 * @param {{displayName?: string, email?: string, hour?: number}} o  hour defaults to the device's local hour
 * @returns {{ title: string, subtitle: string, part: 'morning'|'afternoon'|'evening', name: string }}
 */
export function greeting({ displayName, email, hour = new Date().getHours() } = {}) {
  const n = firstName({ displayName, email });
  const part = partOfDay(hour);
  const [hello, subtitle] = WORDING[part];
  return { title: n ? `${hello}, ${n}` : hello, subtitle, part, name: n };
}

/** Title of the Daily Briefing card: "Your Daily Briefing, <name>" (or without the name when there is none). */
export const briefingTitle = (name) => (name ? `Your Daily Briefing, ${name}` : 'Your Daily Briefing');

/** The date line above the greeting, in the person's locale and time zone, e.g. "Friday, 26 December". */
export function dateLine(date = new Date(), locale) {
  try { return date.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' }); } catch { return ''; }
}

/**
 * Briefing items from real data only: scheduled tasks due before the end of the person's local day, and
 * conversations waiting for their input. Returns [] when there is nothing, so no card is shown.
 * @param {{ scheduled?: Array<{name: string, next_run_at: number|null, enabled: boolean}>, needsInput?: number, needsInputMore?: boolean, now?: Date }} o
 */
export function briefingItems({ scheduled = [], needsInput = 0, needsInputMore = false, now = new Date() } = {}) {
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  const due = scheduled.filter((t) => t && t.enabled && t.next_run_at && t.next_run_at <= end.getTime());
  const items = [];
  if (due.length) items.push({ kind: 'scheduled', count: due.length, href: '#/scheduled',
    text: due.length === 1 ? `“${String(due[0].name).slice(0, 60)}” runs today` : `${due.length} scheduled tasks run today` });
  if (needsInput > 0) items.push({ kind: 'needs_input', count: needsInput, href: '#/history?filter=needs_input',
    text: `${needsInput}${needsInputMore ? '+' : ''} conversation${needsInput === 1 && !needsInputMore ? '' : 's'} waiting for your input` });
  return items;
}
