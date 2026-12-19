// "Apps with memory" (Settings → Instructions and memory) and the usage banner/ring data (GET /api/usage).
// Memory: an app switched off neither reads saved memories into the prompt nor saves "remember that …" requests.
// Usage: the weekly block is the person's own 7-day limit, counted from real usage rows; null when they set none.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { run, one, now } from '../src/db.js';
import { buildMessages, memoryApp, MEMORY_APPS } from '../src/engine.js';
after(() => close());

const MODEL = { id: 'nick-4.8', family: 'nick' };
const sys = async (u, chat, source) => (await buildMessages({ user: { id: u.id }, model: MODEL, mode: 'medium', chat, text: 'hello there', source }))[0].content;

test('memoryApp maps every surface to its app', () => {
  assert.deepEqual(MEMORY_APPS.map(([id]) => id), ['chat', 'projects', 'code', 'agents', 'voice_rooms', 'meet']);
  assert.equal(memoryApp({ source: 'chat', chat: { id: 'c' } }), 'chat');
  assert.equal(memoryApp({ source: 'chat', chat: { id: 'c', project_id: 'p' } }), 'projects');
  assert.equal(memoryApp({ source: 'chat', chat: { id: 'c', session_id: 's' } }), 'code');
  assert.equal(memoryApp({ source: 'chat', chat: { id: 'c', agent_id: 'a' } }), 'agents');
  assert.equal(memoryApp({ source: 'agent' }), 'agents');
  assert.equal(memoryApp({ source: 'room' }), 'voice_rooms');
  assert.equal(memoryApp({ source: 'meeting' }), 'meet');
  assert.equal(memoryApp({ source: 'tool-planner' }), null);
});

test('apps with memory: switching an app off removes memory from its prompts only', async () => {
  const u = await makeUser();
  await req('PATCH', '/api/settings', { token: u.token, body: { memory_enabled: true } });
  const add = await req('POST', '/api/memory', { token: u.token, body: { content: 'My favourite colour is teal' } });
  assert.equal(add.status, 201);
  const chat = { id: 'c1' }; const proj = { id: 'c2', project_id: 'p1' };
  assert.match(await sys(u, chat, 'chat'), /favourite colour is teal/);
  assert.match(await sys(u, proj, 'chat'), /favourite colour is teal/);

  const r = await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { memory_apps_off: ['projects', 'meet'] } } });
  assert.equal(r.status, 200);
  assert.match(await sys(u, chat, 'chat'), /favourite colour is teal/, 'Chat still on');
  assert.doesNotMatch(await sys(u, proj, 'chat'), /favourite colour is teal/, 'Projects off');
  assert.doesNotMatch(await sys(u, null, 'meeting'), /favourite colour is teal/, 'Meet off');
  assert.match(await sys(u, null, 'room'), /favourite colour is teal/, 'Voice rooms still on');

  // The master switch still wins.
  await req('PATCH', '/api/settings', { token: u.token, body: { memory_enabled: false } });
  assert.doesNotMatch(await sys(u, chat, 'chat'), /favourite colour is teal/);

  // Another person's switches never affect this person.
  const v = await makeUser();
  await req('PATCH', '/api/settings', { token: v.token, body: { memory_enabled: true } });
  await req('POST', '/api/memory', { token: v.token, body: { content: 'I live in Lahore' } });
  assert.match(await sys(v, proj, 'chat'), /I live in Lahore/);
  assert.doesNotMatch(await sys(v, proj, 'chat'), /teal/, 'memories stay per person');

  const bad = await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { memory_apps_off: 'projects' } } });
  assert.equal(bad.status, 400);
});

test('usage summary: weekly block only from the person\'s own limit and real rows', async () => {
  const u = await makeUser();
  let s = (await req('GET', '/api/usage', { token: u.token })).data;
  assert.deepEqual(s.weekly, { limit: null, used: null, resets_at: null }, 'no invented weekly limit');
  assert.ok(s.window.limit > 0);

  const put = await req('PUT', '/api/usage/controls', { token: u.token, body: { weekly_limit: 10 } });
  assert.equal(put.status, 200);
  const t = now();
  for (let i = 0; i < 4; i++) await run('INSERT INTO usage_events (user_id,source,model_id,mode,request_id,created_at,status) VALUES (?,?,?,?,?,?,?)', u.id, 'chat', 'nick-4.8', 'medium', `r${i}`, t - (i + 1) * 3_600_000, 'complete');
  // Older than 7 days: not counted.
  await run('INSERT INTO usage_events (user_id,source,model_id,mode,request_id,created_at,status) VALUES (?,?,?,?,?,?,?)', u.id, 'chat', 'nick-4.8', 'medium', 'old', t - 8 * 86_400_000, 'complete');
  s = (await req('GET', '/api/usage', { token: u.token })).data;
  assert.equal(s.weekly.limit, 10); assert.equal(s.weekly.used, 4);
  const first = (await one('SELECT MIN(created_at) m FROM usage_events WHERE user_id = ? AND created_at >= ?', u.id, t - 7 * 86_400_000)).m;
  assert.equal(s.weekly.resets_at, first + 7 * 86_400_000);
});
