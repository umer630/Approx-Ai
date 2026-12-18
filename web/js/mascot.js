// Taglines for the Approx Code new-session screen. (The old "Proxi" mascot that changed state at random every few seconds
// was replaced by the shared Character Engine, web/js/character.js, which only follows real events.)

export const TAGLINES = [
  'A clean slate. A smarter beginning.', 'Your next great idea starts here.', 'Ready when you are.', 'Let’s build something extraordinary.',
  'From idea to execution.', 'Your workspace. Your intelligence.', 'Think less about setup. Build more.', 'Every great project starts somewhere.',
  'Fresh session. Unlimited possibilities.', 'Let’s make your next idea real.',
];
/** A random tagline, never the one shown last time (remembered in this browser when storage is available). */
export function pickTagline(rand = Math.random) {
  let last = null; try { last = localStorage.getItem('approx.lastTagline'); } catch { /* storage blocked */ }
  const pool = TAGLINES.filter((t) => t !== last);
  const t = pool[Math.floor(rand() * pool.length)] || TAGLINES[0];
  try { localStorage.setItem('approx.lastTagline', t); } catch { /* storage blocked */ }
  return t;
}
