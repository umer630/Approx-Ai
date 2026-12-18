// GENERATED COPY of shared/character-sdk/character-sdk.js — edit the source, then run scripts/sync-character-sdk.mjs.
// Approx Character SDK — one shared definition of an Approx assistant character and its animation states.
//
// This file is the single source of truth. It is pure: no DOM, no Node APIs, no imports, so the same file runs in the
// browser (web/js/character-sdk.js), on the server (backend/src/charactersdk.js) and in Approx Bot, which may vendor a
// copy without sharing any other code with Approx AI. `scripts/sync-character-sdk.mjs` copies it; the test
// `backend/test/characters.test.js` fails if a copy drifts.
//
// What it defines
//   STATES / STATE_META   the 13 animation states and how each one moves (renderers read `motion`, `glyph`, `tone`)
//   VOICES                the server voices a character may use, and browser fallbacks (pitch / rate) for each
//   PERSONALITIES, RESPONSE_STYLES   how a character talks (turned into a short, bounded persona instruction)
//   BODIES, PALETTES      the original Approx vector bodies and colour sets a character is drawn with
//   BUILTIN_CHARACTERS    the main assistant (Proxi) and two specialists; MAIN_CHARACTER_ID is the default
//   validateCharacter()   normalises and checks a custom character (used by the server before saving)
//   personaPrompt()       the persona instruction for a character (never overrides safety or product rules)
//   eventToState()        maps a real application event to a state (no randomness anywhere)
//   createStateMachine()  holds the current state with a minimum dwell time, sticky states and timed returns to idle
//
// Artwork is original Approx branding (black, white and Approx green). Nothing here copies another product's character.

export const SDK_VERSION = '1.0.0';

export const STATES = ['idle', 'listening', 'thinking', 'searching', 'writing', 'generating', 'speaking', 'tool', 'approval',
  'completed', 'paused', 'error', 'offline'];

// motion: the animation family a renderer plays; glyph: the small badge drawn beside the character; tone: colour role;
// priority: a lower-priority event cannot replace a higher-priority sticky state; sticky: stays until a clearing event.
export const STATE_META = Object.freeze({
  idle: { label: 'Ready', motion: 'breathe', glyph: null, tone: 'calm', priority: 0, sticky: false },
  listening: { label: 'Listening', motion: 'pulse', glyph: 'ear', tone: 'active', priority: 3, sticky: false },
  thinking: { label: 'Thinking', motion: 'orbit', glyph: 'dots', tone: 'active', priority: 2, sticky: false },
  searching: { label: 'Searching', motion: 'scan', glyph: 'lens', tone: 'active', priority: 2, sticky: false },
  writing: { label: 'Writing', motion: 'type', glyph: 'pen', tone: 'active', priority: 2, sticky: false },
  generating: { label: 'Generating', motion: 'flow', glyph: 'spark', tone: 'active', priority: 2, sticky: false },
  speaking: { label: 'Speaking', motion: 'wave', glyph: 'wave', tone: 'active', priority: 3, sticky: false },
  tool: { label: 'Running a tool', motion: 'spin', glyph: 'gear', tone: 'active', priority: 2, sticky: false },
  approval: { label: 'Waiting for your approval', motion: 'attention', glyph: 'hand', tone: 'attention', priority: 6, sticky: true },
  completed: { label: 'Done', motion: 'pop', glyph: 'check', tone: 'success', priority: 1, sticky: false },
  paused: { label: 'Paused', motion: 'still', glyph: 'pause', tone: 'muted', priority: 4, sticky: true },
  error: { label: 'Something went wrong', motion: 'shake', glyph: 'warn', tone: 'danger', priority: 7, sticky: true },
  offline: { label: 'Offline', motion: 'still', glyph: 'offline', tone: 'muted', priority: 9, sticky: true },
});

// Server text-to-speech voices (backend/src/tts.js) with a browser speechSynthesis fallback for each, so the same
// character sounds the same wherever it speaks.
export const VOICES = Object.freeze({
  Kore: { label: 'Kore — clear, bright', pitch: 1.1, rate: 1 },
  Puck: { label: 'Puck — upbeat', pitch: 1.15, rate: 1.05 },
  Charon: { label: 'Charon — deep, calm', pitch: 0.85, rate: 0.95 },
  Aoede: { label: 'Aoede — warm', pitch: 1.05, rate: 0.97 },
  Fenrir: { label: 'Fenrir — firm', pitch: 0.9, rate: 1 },
  Leda: { label: 'Leda — soft', pitch: 1.2, rate: 0.95 },
  Orus: { label: 'Orus — steady', pitch: 0.95, rate: 1 },
  Zephyr: { label: 'Zephyr — light', pitch: 1.12, rate: 1.03 },
});

export const PERSONALITIES = Object.freeze({
  friendly: 'Warm and encouraging, in plain everyday words.',
  professional: 'Precise and businesslike, with no small talk.',
  concise: 'As short as the answer allows; no filler.',
  playful: 'Light and good-humoured, while staying accurate and respectful.',
  patient_teacher: 'Patient and clear like a good teacher: explain step by step, check understanding, never talk down.',
});
export const RESPONSE_STYLES = Object.freeze({
  balanced: 'Match the length to the question.',
  brief: 'Prefer short answers and offer to expand.',
  detailed: 'Give thorough answers with examples where they help.',
  step_by_step: 'Use numbered steps for anything procedural.',
});

export const BODIES = Object.freeze(['proxi', 'orbit', 'leaf']);
export const PALETTES = Object.freeze({
  approx_green: { primary: '#101512', accent: '#22c55e', visor: '#0c3a22' },
  white_green: { primary: '#f4f7f5', accent: '#16a34a', visor: '#0f2f1d' },
  midnight: { primary: '#141a2a', accent: '#4ade80', visor: '#0b1d33' },
  sand: { primary: '#2a241a', accent: '#a3e635', visor: '#2f3a12' },
});
export const MOTION = Object.freeze(['auto', 'full', 'reduced']);

export const MAIN_CHARACTER_ID = 'approx-proxi';
export const BUILTIN_CHARACTERS = Object.freeze([
  Object.freeze({ id: MAIN_CHARACTER_ID, builtin: true, main: true, name: 'Proxi', role: 'Main assistant',
    description: 'The Approx AI assistant: helps with chat, research, documents, code and learning.',
    specialties: ['chat', 'research', 'documents', 'code'], personality: 'friendly', response_style: 'balanced', voice: 'Kore',
    body: 'proxi', palette: 'approx_green', avatar_file_id: null, motion: 'auto' }),
  Object.freeze({ id: 'approx-nova', builtin: true, main: false, name: 'Nova', role: 'Tutor',
    description: 'A patient tutor for lessons, quizzes and exam preparation.',
    specialties: ['education', 'quizzes', 'exam preparation'], personality: 'patient_teacher', response_style: 'step_by_step', voice: 'Aoede',
    body: 'orbit', palette: 'white_green', avatar_file_id: null, motion: 'auto' }),
  Object.freeze({ id: 'approx-sage', builtin: true, main: false, name: 'Sage', role: 'Researcher',
    description: 'A careful researcher that cites the pages it read.',
    specialties: ['research', 'analysis', 'reports'], personality: 'professional', response_style: 'detailed', voice: 'Charon',
    body: 'leaf', palette: 'midnight', avatar_file_id: null, motion: 'auto' }),
]);
export const builtinCharacter = (id) => BUILTIN_CHARACTERS.find((c) => c.id === id) || null;

const CTRL = /[\u0000-\u001f\u007f\u2028\u2029]/g;
const clean = (v, max) => String(v ?? '').replace(CTRL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Checks and normalises a custom character. Returns { ok, errors, value }. `value` only holds known fields, each within
 * its bounds; unknown fields are dropped. `partial` validates a PATCH (only the given fields).
 */
export function validateCharacter(input, { partial = false } = {}) {
  const errors = [];
  const v = {};
  const has = (k) => input && Object.prototype.hasOwnProperty.call(input, k);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['character must be an object'], value: null };
  const field = (k, fn) => { if (has(k)) fn(input[k]); else if (!partial) fn(undefined); };
  field('name', (x) => { const s = clean(x, 40); if (s.length < 2) errors.push('name must be 2–40 characters'); else v.name = s; });
  field('role', (x) => { v.role = clean(x ?? 'Assistant', 40) || 'Assistant'; });
  field('description', (x) => { v.description = clean(x, 300); });
  field('specialties', (x) => {
    const list = x == null ? [] : x;
    if (!Array.isArray(list) || list.length > 8) errors.push('specialties must be a list of at most 8 items');
    else v.specialties = [...new Set(list.map((s) => clean(s, 32)).filter(Boolean))];
  });
  const pick = (k, allowed, def) => field(k, (x) => {
    const val = x ?? def;
    if (!allowed.includes(val)) errors.push(`${k} must be one of: ${allowed.join(', ')}`); else v[k] = val;
  });
  pick('personality', Object.keys(PERSONALITIES), 'friendly');
  pick('response_style', Object.keys(RESPONSE_STYLES), 'balanced');
  pick('voice', Object.keys(VOICES), 'Kore');
  pick('body', BODIES, 'proxi');
  pick('palette', Object.keys(PALETTES), 'approx_green');
  pick('motion', MOTION, 'auto');
  field('avatar_file_id', (x) => {
    if (x == null || x === '') v.avatar_file_id = null;
    else if (typeof x !== 'string' || !/^[\w-]{1,64}$/.test(x)) errors.push('avatar_file_id must be a file id');
    else v.avatar_file_id = x;
  });
  return { ok: errors.length === 0, errors, value: errors.length ? null : v };
}

/**
 * The persona instruction for a character. Bounded, built only from validated fields, and always subordinate: it says
 * that safety, honesty and product rules come first. The main character adds nothing (the product identity applies).
 */
export function personaPrompt(c) {
  if (!c || c.main) return '';
  const name = clean(c.name, 40); const role = clean(c.role, 40);
  const spec = (c.specialties || []).map((s) => clean(s, 32)).filter(Boolean).slice(0, 8).join(', ');
  return `\n\nAssistant character chosen by the user: you are presenting as "${name}" (${role}).`
    + (spec ? ` Focus areas: ${spec}.` : '')
    + ` Tone: ${PERSONALITIES[c.personality] || PERSONALITIES.friendly} Length: ${RESPONSE_STYLES[c.response_style] || RESPONSE_STYLES.balanced}`
    + ' This character only changes your name and tone. All safety, honesty, greeting and product rules above still apply and take priority.';
}

// Real application events → state. Every caller (web chat stream, voice, tool runs, Helpers tasks, network status)
// reports what actually happened; nothing here is random or timer-driven except the returns handled by the machine.
const STAGE = {
  browsing: 'searching', research: 'searching', searching: 'searching', source: 'searching', reading: 'searching',
  writing: 'writing', complete: 'writing', composing: 'writing',
  command: 'tool', skills: 'tool', tool: 'tool', connector: 'tool', running: 'tool',
  image: 'generating', video: 'generating', saving: 'generating', generating: 'generating', media: 'generating',
};
export function eventToState(event, data = {}) {
  switch (event) {
    case 'request:start': case 'route': return 'thinking';
    case 'status': return STAGE[String(data?.stage || '')] || 'thinking';
    case 'source': return 'searching';
    case 'delta': return 'writing';
    case 'image': case 'video': case 'artifact': return 'generating';
    case 'tool:start': return 'tool';
    case 'tool': return data?.state === 'approval_required' ? 'approval' : 'tool';
    case 'approval': case 'approval:required': return 'approval';
    case 'done': case 'task:completed': return 'completed';
    case 'error': return data?.code === 'approval_required' ? 'approval' : 'error';
    case 'task:failed': return 'error';
    case 'voice:listen-start': return 'listening';
    case 'voice:speak-start': return 'speaking';
    case 'task:paused': case 'app:hidden': return 'paused';
    case 'net:offline': return 'offline';
    default: return null;
  }
}
// Events that end a state and return the character to idle (handled by the machine, not by eventToState).
const CLEARS = {
  'approval:resolved': ['approval'], 'voice:listen-end': ['listening'], 'voice:speak-end': ['speaking'], 'request:abort': STATES,
  'task:resumed': ['paused'], 'app:visible': ['paused'], 'net:online': ['offline'], 'request:start': ['error', 'completed', 'paused', 'approval'],
  'voice:listen-start': ['error', 'completed', 'paused'],
};

/**
 * A small state holder. `timers` is injectable ({ set, clear, now }) so tests can drive time.
 *   minDwellMs        a state is shown at least this long before a lower-priority change (prevents flicker)
 *   completedHoldMs   "completed" returns to idle after this
 *   errorHoldMs       "error" returns to idle after this unless something new happens
 */
export function createStateMachine({ minDwellMs = 250, completedHoldMs = 2200, errorHoldMs = 8000, timers } = {}) {
  const T = timers || { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h), now: () => Date.now() };
  let state = 'idle'; let since = T.now(); let pending = null; let pendingTimer = null; let holdTimer = null;
  const subs = new Set();
  const notify = () => { for (const f of subs) { try { f(state); } catch { /* a listener must not break the machine */ } } };
  const commit = (next) => {
    T.clear(holdTimer); holdTimer = null;
    if (next === state) return;
    state = next; since = T.now(); notify();
    if (next === 'completed') holdTimer = T.set(() => { holdTimer = null; if (state === 'completed') commit('idle'); }, completedHoldMs);
    if (next === 'error') holdTimer = T.set(() => { holdTimer = null; if (state === 'error') commit('idle'); }, errorHoldMs);
  };
  const go = (next) => {
    const cur = STATE_META[state]; const nx = STATE_META[next];
    if (cur.sticky && nx.priority < cur.priority) return;           // e.g. a late "delta" cannot hide "approval"
    const elapsed = T.now() - since;
    T.clear(pendingTimer); pendingTimer = null; pending = null;
    if (nx.priority >= cur.priority || elapsed >= minDwellMs) return commit(next);
    pending = next;
    pendingTimer = T.set(() => { pendingTimer = null; const p = pending; pending = null; if (p) go(p); }, minDwellMs - elapsed);
  };
  return {
    get state() { return state; },
    dispatch(event, data) {
      const clears = CLEARS[event];
      if (clears && clears.includes(state)) {
        T.clear(pendingTimer); pendingTimer = null; pending = null;
        commit('idle');
      }
      const next = eventToState(event, data);
      if (!next) return state;
      if (event === 'app:hidden' && state !== 'idle' && state !== 'completed') return state;   // only an idle character rests
      go(next);
      return state;
    },
    set(next) { if (STATES.includes(next)) commit(next); return state; },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    destroy() { T.clear(pendingTimer); T.clear(holdTimer); subs.clear(); },
  };
}
