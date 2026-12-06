// "Proxi", the Approx Code companion: a small original character in Approx black and green. It has a rounded black
// body, a green visor with two eyes, and an antenna whose green tip glows. It works at its own little laptop.
//
// It is one inline SVG (about 3 KB, no downloads). Each state is a class on the root that shows a prop and runs a CSS
// animation (styles.css: .mx-*):
//   working    — types on the laptop, code lines grow on the screen
//   sleeping   — eyes closed, slow breathing, z's float up; the laptop is dimmed
//   thinking   — looks up, a thought bubble with three pulsing dots
//   reading    — holds a page, eyes move along the lines
//   building   — blocks stack up beside the laptop
//   celebrating — hops, arms up, confetti
//   waiting    — blinks, the antenna tip pulses gently
// prefers-reduced-motion: every state is shown still (the prop is visible, nothing moves).
import { h } from './ui.js';

export const MASCOT_STATES = ['working', 'sleeping', 'thinking', 'reading', 'building', 'celebrating', 'waiting'];
const LABEL = { working: 'working on its laptop', sleeping: 'asleep beside its laptop', thinking: 'thinking', reading: 'reading code',
  building: 'building something', celebrating: 'celebrating', waiting: 'waiting for your next instruction' };

const SVG = `<svg viewBox="0 0 160 120" aria-hidden="true" focusable="false">
  <ellipse class="mx-shadow" cx="80" cy="112" rx="46" ry="5"/>
  <g class="mx-thought"><circle cx="112" cy="30" r="2.6"/><circle cx="119" cy="22" r="3.6"/>
    <rect x="118" y="2" width="34" height="18" rx="9"/><circle class="mx-dot d1" cx="127" cy="11" r="2.2"/><circle class="mx-dot d2" cx="135" cy="11" r="2.2"/><circle class="mx-dot d3" cx="143" cy="11" r="2.2"/></g>
  <g class="mx-z"><text class="z1" x="104" y="40">z</text><text class="z2" x="112" y="30">z</text><text class="z3" x="121" y="18">Z</text></g>
  <g class="mx-confetti"><rect class="c1" x="34" y="18" width="5" height="5" rx="1"/><rect class="c2" x="124" y="16" width="5" height="5" rx="1"/>
    <circle class="c3" cx="48" cy="8" r="2.6"/><circle class="c4" cx="112" cy="6" r="2.6"/><rect class="c5" x="80" y="2" width="4" height="7" rx="1"/></g>
  <g class="mx-blocks"><rect class="b1" x="128" y="96" width="14" height="12" rx="2"/><rect class="b2" x="130" y="83" width="14" height="12" rx="2"/><rect class="b3" x="127" y="70" width="14" height="12" rx="2"/></g>
  <g class="mx-bot">
    <g class="mx-antenna"><path d="M80 30V18"/><circle class="mx-bulb" cx="80" cy="15" r="4.2"/></g>
    <rect class="mx-head" x="56" y="30" width="48" height="36" rx="15"/>
    <rect class="mx-visor" x="62" y="38" width="36" height="18" rx="9"/>
    <g class="mx-eyes"><ellipse class="mx-eye" cx="73" cy="47" rx="3.4" ry="4.2"/><ellipse class="mx-eye" cx="87" cy="47" rx="3.4" ry="4.2"/></g>
    <g class="mx-eyes-closed"><path d="M69 48q4 3 8 0M83 48q4 3 8 0"/></g>
    <rect class="mx-body" x="60" y="64" width="40" height="34" rx="13"/>
    <path class="mx-chest" d="M74 78h12"/>
    <g class="mx-arm-l"><path d="M62 74q-12 6-10 20"/></g>
    <g class="mx-arm-r"><path d="M98 74q12 6 10 20"/></g>
    <g class="mx-doc"><rect x="64" y="70" width="32" height="24" rx="3"/><path d="M69 77h22M69 82h18M69 87h20"/></g>
  </g>
  <g class="mx-laptop">
    <path class="mx-lid" d="M48 84h64l-6-26H54z"/>
    <g class="mx-code"><path class="l1" d="M60 66h14"/><path class="l2" d="M63 71h22"/><path class="l3" d="M60 76h17"/></g>
    <rect class="mx-base" x="40" y="84" width="80" height="7" rx="3.5"/>
  </g>
</svg>`;

/** The mascot element. `api.set(state)` switches state; `auto()` makes it drift between calm states on its own. */
export function mascot(initial = 'waiting') {
  const art = h('span', { class: 'mx-art' }); art.innerHTML = SVG;
  const live = h('span', { class: 'sr-only', 'aria-live': 'polite' });
  const el = h('button', { class: 'mx', type: 'button', 'aria-label': 'Proxi, the Approx Code companion — tap to change what it is doing' }, art, live);
  let state = null; let timer = null;
  const set = (s) => {
    if (!MASCOT_STATES.includes(s) || s === state) return;
    if (state) el.classList.remove(`mx-${state}`);
    state = s; el.classList.add(`mx-${s}`); el.dataset.state = s; live.textContent = `Proxi is ${LABEL[s]}`;
  };
  // Idle drift: waiting → working / thinking / reading / building …; after a while with nothing happening, it sleeps.
  const CALM = ['working', 'thinking', 'reading', 'building', 'waiting'];
  let idleTicks = 0;
  const tick = () => {
    if (!el.isConnected) { clearInterval(timer); timer = null; return; }
    if (document.hidden || el.dataset.pinned) return;
    idleTicks += 1;
    if (idleTicks > 8) { set('sleeping'); return; }
    const next = CALM.filter((x) => x !== state);
    set(next[Math.floor(Math.random() * next.length)]);
  };
  const api = {
    el, set: (s) => { idleTicks = 0; set(s); }, get state() { return state; },
    /** Pin a state (e.g. while starting a session) until unpin(). */
    pin(s) { el.dataset.pinned = '1'; idleTicks = 0; set(s); },
    unpin() { delete el.dataset.pinned; },
    auto(ms = 5200) { if (!timer) timer = setInterval(tick, ms); return api; },
    wake() { idleTicks = 0; if (state === 'sleeping') set('waiting'); },
  };
  el.addEventListener('click', () => { idleTicks = 0; const i = MASCOT_STATES.indexOf(state); set(MASCOT_STATES[(i + 1) % MASCOT_STATES.length]); });
  set(initial);
  return api;
}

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
