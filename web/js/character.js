// Approx Character Engine — the web renderer and the one global character store.
//
// One character (the person's selected one, default Proxi) and one state machine serve the whole app: the topbar
// indicator, the Approx Code new-session screen and anything else that shows the character. The state only changes on
// real events, reported through characterEvent(): chat stream events (via api.js onStreamEvent), voice input and read
// aloud, network and page visibility. There is no timer that picks states and no randomness (the test suite checks it).
//
// The selection is stored on the server (settings.prefs.character_id), cached in localStorage so the first paint is
// right, refreshed when the app gains focus and shared between tabs through the storage event, so every device and tab
// shows the same character.
//
// Drawing: one small inline SVG per avatar, original Approx artwork (SDK BODIES × PALETTES). Animations use only
// transform and opacity (styles.css .ch-*), stop when the avatar is off screen, and are off when the character's motion
// is "reduced" or the device asks for reduced motion.
import * as SDK from './character-sdk.js';
import { api, onStreamEvent } from './api.js';
import { h } from './ui.js';

const KEY = 'approx.character.v1';
const machine = SDK.createStateMachine();
let current = readCache() || SDK.builtinCharacter(SDK.MAIN_CHARACTER_ID);
const charListeners = new Set();
let lastRefresh = 0;
let started = false;

function readCache() {
  try { const c = JSON.parse(localStorage.getItem(KEY) || 'null'); return c && typeof c.id === 'string' && c.name ? c : null; } catch { return null; }
}
function setCurrent(c, { persist = true } = {}) {
  if (!c || JSON.stringify(c) === JSON.stringify(current)) return;
  current = c;
  if (persist) { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* private mode */ } }
  for (const fn of charListeners) { try { fn(current); } catch { /* a broken listener must not stop the others */ } }
}

export const currentCharacter = () => current;
export const characterState = () => machine.state;
export const characterEvent = (event, data) => machine.dispatch(event, data);
export function onCharacter(fn) { charListeners.add(fn); return () => charListeners.delete(fn); }
export function onCharacterState(fn) { return machine.subscribe(fn); }
/** Browser speech settings for the character's voice (read aloud). */
export const characterVoice = (c = current) => SDK.VOICES[c?.voice] || SDK.VOICES.Kore;

/** Fetch the selection from the server (throttled unless forced). Signed-out: keeps the cached/default character. */
export async function refreshCharacter({ force = false } = {}) {
  if (!force && Date.now() - lastRefresh < 30_000) return current;
  lastRefresh = Date.now();
  try { const r = await api('/api/characters/selected'); setCurrent(r.character); } catch { /* offline or signed out */ }
  return current;
}
export async function selectCharacter(id) {
  const r = await api('/api/characters/selected', { method: 'PUT', body: { id } });
  setCurrent(r.character); return r.character;
}
/** After an edit of the selected character, show the new version everywhere at once. */
export function characterChanged(c) { if (c?.id === current.id) setCurrent(c); }
/** On sign-out: forget the cached character (the next person on this device starts with the default). */
export function resetCharacter() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } setCurrent(SDK.builtinCharacter(SDK.MAIN_CHARACTER_ID), { persist: false }); }

/** Wire the global sources of real state once: chat streams, network, visibility, other tabs. Call after sign-in. */
export function startCharacterEngine() {
  if (started) { refreshCharacter(); return; }
  started = true;
  onStreamEvent(({ type, path, ev, data }) => {
    if (!/^\/api\/chats\//.test(path)) return;               // only the person's chat turns drive the character
    if (type === 'start') machine.dispatch('request:start');
    else if (type === 'event') machine.dispatch(ev, data);
    else if (type === 'abort') machine.dispatch('request:abort');
    else if (type === 'error' && machine.state !== 'approval') machine.dispatch('error');   // a turn that ended asking for approval is not a failure
  });
  addEventListener('online', () => machine.dispatch('net:online'));
  addEventListener('offline', () => machine.dispatch('net:offline'));
  if (navigator.onLine === false) machine.dispatch('net:offline');
  document.addEventListener('visibilitychange', () => {
    machine.dispatch(document.hidden ? 'app:hidden' : 'app:visible');
    if (!document.hidden) refreshCharacter();
  });
  addEventListener('focus', () => refreshCharacter());
  addEventListener('storage', (e) => { if (e.key === KEY) { const c = readCache(); if (c) setCurrent(c, { persist: false }); } });
  refreshCharacter({ force: true });
}

// ---- drawing ----
const BODY = {
  proxi: (p) => `<g class="ch-figure"><g class="ch-antenna"><path d="M32 16V8" stroke="${p.primary}" stroke-width="3" stroke-linecap="round"/><circle class="ch-bulb" cx="32" cy="7" r="3.4" fill="${p.accent}"/></g>
    <rect class="ch-head" x="11" y="16" width="42" height="36" rx="15" fill="${p.primary}" stroke="${p.accent}" stroke-opacity=".35" stroke-width="1.2"/>
    <rect x="17" y="24" width="30" height="15" rx="7.5" fill="${p.visor}"/>
    <g class="ch-eyes"><circle class="ch-eye" cx="26" cy="31.5" r="3" fill="${p.accent}"/><circle class="ch-eye" cx="38" cy="31.5" r="3" fill="${p.accent}"/></g>
    <path class="ch-mouth" d="M27 45h10" stroke="${p.accent}" stroke-width="2.2" stroke-linecap="round"/></g>`,
  orbit: (p) => `<g class="ch-figure"><ellipse class="ch-ring" cx="32" cy="34" rx="27" ry="8" fill="none" stroke="${p.accent}" stroke-width="2" opacity=".75"/>
    <circle class="ch-head" cx="32" cy="32" r="19" fill="${p.primary}" stroke="${p.accent}" stroke-opacity=".35" stroke-width="1.2"/>
    <rect x="19" y="25" width="26" height="13" rx="6.5" fill="${p.visor}"/>
    <g class="ch-eyes"><circle class="ch-eye" cx="27" cy="31.5" r="2.8" fill="${p.accent}"/><circle class="ch-eye" cx="37" cy="31.5" r="2.8" fill="${p.accent}"/></g>
    <path class="ch-mouth" d="M28 43h8" stroke="${p.accent}" stroke-width="2" stroke-linecap="round"/></g>`,
  leaf: (p) => `<g class="ch-figure"><path class="ch-head" d="M32 6C48 14 54 28 50 42c-3 9-10 14-18 14S17 51 14 42C10 28 16 14 32 6z" fill="${p.primary}" stroke="${p.accent}" stroke-opacity=".35" stroke-width="1.2"/>
    <path d="M32 10v8" stroke="${p.accent}" stroke-width="2" stroke-linecap="round" opacity=".7"/>
    <rect x="19" y="27" width="26" height="13" rx="6.5" fill="${p.visor}"/>
    <g class="ch-eyes"><circle class="ch-eye" cx="27" cy="33.5" r="2.8" fill="${p.accent}"/><circle class="ch-eye" cx="37" cy="33.5" r="2.8" fill="${p.accent}"/></g>
    <path class="ch-mouth" d="M28 46h8" stroke="${p.accent}" stroke-width="2" stroke-linecap="round"/></g>`,
};
// Small badge per state (16×16, drawn at the lower right). Stroke-only line icons.
const GLYPH = {
  dots: '<circle cx="4" cy="8" r="1.6"/><circle cx="8" cy="8" r="1.6"/><circle cx="12" cy="8" r="1.6"/>',
  lens: '<circle cx="7" cy="7" r="3.6" fill="none"/><path d="M10 10l3.4 3.4"/>',
  pen: '<path d="M3 13l2.5-.6L13 5l-2-2-7.4 7.5z" fill="none"/>',
  spark: '<path d="M8 2v4M8 10v4M2 8h4M10 8h4"/>',
  wave: '<path d="M2 8h1.5M5 5v6M8 3v10M11 5v6M13.5 8H14"/>',
  gear: '<circle cx="8" cy="8" r="2.4" fill="none"/><path d="M8 2v2M8 12v2M2 8h2M12 8h2M3.8 3.8l1.4 1.4M10.8 10.8l1.4 1.4M3.8 12.2l1.4-1.4M10.8 5.2l1.4-1.4"/>',
  hand: '<path d="M5 13V6.5a1 1 0 012 0V8V4a1 1 0 012 0v4V5a1 1 0 012 0v5c0 2-1.4 3-3.4 3H7.5C6 13 5 12 4 10.5L3 9a1 1 0 011.6-1.2L5 8.5" fill="none"/>',
  check: '<path d="M3.5 8.5l3 3 6-7" fill="none"/>',
  pause: '<path d="M6 4v8M10 4v8"/>',
  warn: '<path d="M8 3v6M8 12v.5"/>',
  offline: '<path d="M2 6c3.5-3 8.5-3 12 0M4.5 8.5c2-1.6 5-1.6 7 0M7 11h2M3 3l10 10" fill="none"/>',
  ear: '<path d="M5 6a3 3 0 016 0c0 2-2 2.5-2 4.5a2 2 0 01-3.6 1.2" fill="none"/>',
};

function svgFor(c, state) {
  const p = SDK.PALETTES[c.palette] || SDK.PALETTES.approx_green;
  const meta = SDK.STATE_META[state] || SDK.STATE_META.idle;
  // A picture the person uploaded (their own file, checked by the server) replaces the drawn body; the state badge and
  // motion stay the same. The id is validated (^[\w-]{1,64}$) on the server and here, so it is safe in the attribute.
  const pic = typeof c.avatar_file_id === 'string' && /^[\w-]{1,64}$/.test(c.avatar_file_id) ? c.avatar_file_id : null;
  const body = pic
    ? `<g class="ch-figure"><clipPath id="chc-${pic}"><circle cx="32" cy="32" r="22"/></clipPath><circle cx="32" cy="32" r="23" fill="${p.accent}"/><image href="/api/files/${pic}/download" x="10" y="10" width="44" height="44" preserveAspectRatio="xMidYMid slice" clip-path="url(#chc-${pic})"/></g>`
    : (BODY[c.body] || BODY.proxi)(p);
  const g = meta.glyph ? `<g class="ch-badge" transform="translate(42 42)"><circle cx="9" cy="9" r="10" class="ch-badge-bg"/><g transform="translate(1 1)" class="ch-glyph" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${GLYPH[meta.glyph] || ''}</g></g>` : '';
  return `<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><ellipse class="ch-shadow" cx="32" cy="60" rx="16" ry="2.6"/>${body}${g}</svg>`;
}

const offscreen = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver((entries) => { for (const e of entries) e.target.classList.toggle('ch-off', !e.isIntersecting); }) : null;

/**
 * An avatar of the current character (or a fixed `character`, for pickers), following the global state.
 * `state` pins a state (previews). `label` shows the state label beside it.
 */
export function characterAvatar({ size = 36, label = false, character = null, state = null, className = '' } = {}) {
  const art = h('span', { class: 'ch-art' });
  const text = label ? h('span', { class: 'ch-label' }) : null;
  const el = h('span', { class: `ch ${className}`.trim(), role: 'img' }, art, text);
  el.style.setProperty('--ch-size', `${Number(size) || 36}px`);   // CSSOM, not a style attribute: allowed by the CSP
  let drawnKey = '';
  const draw = () => {
    const c = character || current;
    const s = state || machine.state;
    const meta = SDK.STATE_META[s] || SDK.STATE_META.idle;
    el.dataset.state = s; el.dataset.motion = meta.motion; el.dataset.tone = meta.tone;
    el.classList.toggle('ch-still', c.motion === 'reduced');
    el.setAttribute('aria-label', `${c.name}: ${meta.label}`);
    el.title = `${c.name} · ${meta.label}`;
    if (text) text.textContent = meta.label;
    const key = `${c.body}|${c.palette}|${c.avatar_file_id || ''}|${meta.glyph}`;
    if (key !== drawnKey) { art.innerHTML = svgFor(c, s); drawnKey = key; }   // redraw only when the picture changes
  };
  draw();
  let wasConnected = false;
  const guard = (fn) => () => {
    if (el.isConnected) { wasConnected = true; fn(); return; }
    if (wasConnected) { offCh?.(); offSt?.(); offscreen?.unobserve(el); }   // removed from the page: stop listening
  };
  const offCh = character ? null : onCharacter(guard(draw));
  const offSt = state ? null : onCharacterState(guard(draw));
  offscreen?.observe(el);
  return el;
}
