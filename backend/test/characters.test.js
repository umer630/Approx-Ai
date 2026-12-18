// Character Engine: shared SDK copies stay identical, the state machine follows real events only (no randomness),
// validation bounds, the API (built-ins read-only, owner isolation, selection persists across sessions/devices, fallback
// after delete), and the persona instruction in model requests.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { req, makeUser, close } from './helpers.js';
import { buildMessages } from '../src/engine.js';
import * as SDK from '../src/charactersdk.js';
after(close);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('SDK: web and backend copies are identical to shared/character-sdk (no drift)', () => {
  const src = fs.readFileSync(path.join(root, 'shared/character-sdk/character-sdk.js'), 'utf8');
  for (const copy of ['web/js/character-sdk.js', 'backend/src/charactersdk.js']) {
    const body = fs.readFileSync(path.join(root, copy), 'utf8').split('\n').slice(1).join('\n');
    assert.equal(body, src, `${copy} differs: run node scripts/sync-character-sdk.mjs`);
  }
});

test('SDK: 13 states, each with motion metadata; no Math.random anywhere in the engine', () => {
  assert.deepEqual(SDK.STATES, ['idle', 'listening', 'thinking', 'searching', 'writing', 'generating', 'speaking', 'tool', 'approval', 'completed', 'paused', 'error', 'offline']);
  for (const s of SDK.STATES) assert.ok(SDK.STATE_META[s]?.motion && SDK.STATE_META[s].label, s);
  for (const f of ['shared/character-sdk/character-sdk.js', 'web/js/character.js']) {
    assert.ok(!/Math\.random/.test(fs.readFileSync(path.join(root, f), 'utf8')), `${f} must not choose states at random`);
  }
  assert.equal(SDK.builtinCharacter(SDK.MAIN_CHARACTER_ID).main, true);
});

test('eventToState maps real application events', () => {
  const e = SDK.eventToState;
  assert.equal(e('request:start'), 'thinking');
  assert.equal(e('status', { stage: 'browsing' }), 'searching');
  assert.equal(e('status', { stage: 'writing' }), 'writing');
  assert.equal(e('status', { stage: 'command' }), 'tool');
  assert.equal(e('status', { stage: 'image' }), 'generating');
  assert.equal(e('delta'), 'writing');
  assert.equal(e('approval'), 'approval');
  assert.equal(e('done'), 'completed');
  assert.equal(e('error'), 'error');
  assert.equal(e('voice:listen-start'), 'listening');
  assert.equal(e('voice:speak-start'), 'speaking');
  assert.equal(e('net:offline'), 'offline');
  assert.equal(e('unknown'), null);
});

function fakeTimers() {
  let t = 0; let seq = 0; const q = new Map();
  return { now: () => t, set: (f, ms) => { const id = ++seq; q.set(id, { f, at: t + ms }); return id; }, clear: (id) => q.delete(id),
    advance(ms) { const end = t + ms; for (;;) { const due = [...q.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; q.delete(due[0]); t = due[1].at; due[1].f(); } t = end; } };
}

test('state machine: chat turn, completed hold, sticky approval, error and offline', () => {
  const T = fakeTimers(); const m = SDK.createStateMachine({ timers: T, minDwellMs: 250, completedHoldMs: 2000, errorHoldMs: 5000 });
  const seen = []; m.subscribe((s) => seen.push(s));
  m.dispatch('request:start'); assert.equal(m.state, 'thinking');
  m.dispatch('status', { stage: 'browsing' }); assert.equal(m.state, 'searching');
  m.dispatch('delta'); assert.equal(m.state, 'writing');
  m.dispatch('done'); assert.equal(m.state, 'writing', 'lower priority waits out the minimum dwell');
  T.advance(250); assert.equal(m.state, 'completed');
  T.advance(1999); assert.equal(m.state, 'completed'); T.advance(2); assert.equal(m.state, 'idle');
  // approval is sticky: a late delta cannot hide it; resolving returns to idle, then work continues
  m.dispatch('request:start'); m.dispatch('approval'); T.advance(1000); m.dispatch('delta'); assert.equal(m.state, 'approval');
  m.dispatch('approval:resolved'); assert.equal(m.state, 'idle');
  // error holds, then returns to idle; a new request clears it at once
  m.dispatch('error'); assert.equal(m.state, 'error'); m.dispatch('delta'); assert.equal(m.state, 'error');
  m.dispatch('request:start'); assert.equal(m.state, 'thinking');
  m.dispatch('error'); T.advance(5001); assert.equal(m.state, 'idle');
  // offline overrides everything until online
  m.dispatch('request:start'); m.dispatch('net:offline'); assert.equal(m.state, 'offline');
  m.dispatch('delta'); assert.equal(m.state, 'offline'); m.dispatch('net:online'); assert.equal(m.state, 'idle');
  // hiding the app rests only an idle character; voice states
  m.dispatch('app:hidden'); assert.equal(m.state, 'paused'); m.dispatch('app:visible'); assert.equal(m.state, 'idle');
  m.dispatch('voice:listen-start'); assert.equal(m.state, 'listening'); m.dispatch('voice:listen-end'); assert.equal(m.state, 'idle');
  m.dispatch('voice:speak-start'); assert.equal(m.state, 'speaking'); m.dispatch('voice:speak-end'); assert.equal(m.state, 'idle');
  assert.ok(!seen.includes(undefined));
  m.destroy();
});

test('state machine: minimum dwell prevents flicker between equal-priority states', () => {
  const T = fakeTimers(); const m = SDK.createStateMachine({ timers: T, minDwellMs: 300 });
  m.dispatch('request:start'); T.advance(10);
  m.dispatch('status', { stage: 'browsing' }); assert.equal(m.state, 'searching', 'equal priority commits at once');
  T.advance(10); m.dispatch('done'); assert.equal(m.state, 'searching', 'lower priority waits for the dwell');
  T.advance(300); assert.equal(m.state, 'completed');
});

test('validateCharacter: bounds, enums, unknown fields dropped, control characters removed', () => {
  const ok = SDK.validateCharacter({ name: '  Ada\u0000 Bot ', specialties: ['math', 'math', 'x'.repeat(50)], voice: 'Leda', hack: 1 });
  assert.equal(ok.ok, true); assert.equal(ok.value.name, 'Ada Bot'); assert.deepEqual(ok.value.specialties, ['math', 'x'.repeat(32)]);
  assert.equal('hack' in ok.value, false); assert.equal(ok.value.personality, 'friendly');
  assert.equal(SDK.validateCharacter({ name: 'A' }).ok, false);
  assert.equal(SDK.validateCharacter({ name: 'Abc', voice: 'Nope' }).ok, false);
  assert.equal(SDK.validateCharacter({ name: 'Abc', body: '../x' }).ok, false);
  assert.equal(SDK.validateCharacter({ name: 'Abc', avatar_file_id: '../../etc' }).ok, false);
  assert.equal(SDK.validateCharacter({ voice: 'Puck' }, { partial: true }).ok, true);
});

test('API: built-ins listed and read-only; custom CRUD is owner-only; selection persists across sessions; fallback after delete', async () => {
  const u = await makeUser(); const o = await makeUser();
  const sdk = await req('GET', '/api/character-sdk');
  assert.equal(sdk.status, 200); assert.equal(sdk.data.states.length, 13);
  let l = await req('GET', '/api/characters', { token: u.token });
  assert.equal(l.status, 200); assert.equal(l.data.selected_id, 'approx-proxi'); assert.ok(l.data.characters.some((c) => c.id === 'approx-nova'));
  assert.equal((await req('PATCH', '/api/characters/approx-proxi', { token: u.token, body: { name: 'Hacked' } })).status, 400);
  assert.equal((await req('DELETE', '/api/characters/approx-proxi', { token: u.token })).status, 400);
  assert.equal((await req('POST', '/api/characters', { token: u.token, body: { name: 'x' } })).status, 400);
  const c = (await req('POST', '/api/characters', { token: u.token, body: { name: 'Coach', role: 'Fitness coach', personality: 'playful', voice: 'Puck', body: 'orbit' } }));
  assert.equal(c.status, 201); const id = c.data.character.id;
  assert.equal((await req('GET', `/api/characters/${id}`, { token: o.token })).status, 404, 'another person cannot read it');
  assert.equal((await req('PUT', '/api/characters/selected', { token: o.token, body: { id } })).status, 404, 'or select it');
  assert.equal((await req('PATCH', `/api/characters/${id}`, { token: o.token, body: { name: 'Mine' } })).status, 404);
  assert.equal((await req('PATCH', `/api/characters/${id}`, { token: u.token, body: { voice: 'Leda' } })).data.character.voice, 'Leda');
  assert.equal((await req('PUT', '/api/characters/selected', { token: u.token, body: { id } })).status, 200);
  // a second sign-in (another device) sees the same selection
  const s2 = await req('POST', '/api/auth/login', { body: { email: u.email, password: u.password, client: 'mobile' } });
  assert.equal(s2.status, 200); const token2 = s2.data.token; assert.notEqual(token2, u.token);
  const sel = await req('GET', '/api/characters/selected', { token: token2 });
  assert.equal(sel.data.character.id, id); assert.equal(sel.data.character.voice, 'Leda'); assert.equal(sel.data.fallback, false);
  // avatar must be the owner's own clean image
  assert.equal((await req('PATCH', `/api/characters/${id}`, { token: u.token, body: { avatar_file_id: 'fil_doesnotexist' } })).status, 400);
  // delete: selection falls back to the main character
  assert.equal((await req('DELETE', `/api/characters/${id}`, { token: u.token })).status, 200);
  const after = await req('GET', '/api/characters/selected', { token: u.token });
  assert.equal(after.data.character.id, 'approx-proxi');
  l = await req('GET', '/api/characters', { token: u.token });
  assert.ok(!l.data.characters.some((x) => x.id === id));
  assert.equal((await req('GET', '/api/characters', {})).status, 401);
});

test('persona: selected custom character adds a bounded persona to chats; main character adds none; FAB never', async () => {
  const u = await makeUser();
  const chat = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const sys = async (family = 'nick') => (await buildMessages({ user: { id: u.id }, model: { id: 'nick-4.8', family }, mode: 'medium', chat: { id: chat.id }, text: 'hello' }))[0].content;
  assert.ok(!/Assistant character chosen/.test(await sys()), 'main character: no persona');
  const c = (await req('POST', '/api/characters', { token: u.token, body: { name: 'Coach', role: 'Fitness coach', personality: 'concise' } })).data.character;
  await req('PUT', '/api/characters/selected', { token: u.token, body: { id: c.id } });
  const s = await sys();
  assert.match(s, /presenting as "Coach" \(Fitness coach\)/);
  assert.match(s, /safety, honesty, greeting and product rules above still apply/);
  assert.ok(!/Assistant character chosen/.test(await sys('fab')), 'FAB keeps its fixed identity');
  const api = (await buildMessages({ user: { id: u.id }, model: { id: 'nick-4.8', family: 'nick' }, mode: 'medium', chat: null, text: 'hi' }))[0].content;
  assert.ok(!/Assistant character chosen/.test(api), 'developer API requests are not given a persona');
});
