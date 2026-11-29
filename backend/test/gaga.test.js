// Gaga 1.5 (internal emergency fallback) — chain Nick 4.8 → … → Lala 3.5 → Gaga 1.5, hidden from users.
// MOCK: both upstreams below are local stand-ins (an OpenAI-compatible server for Gaga, an Ollama-API server for
// Lala). They prove routing, hiding and switching — not real inference (that is checked live, outside this test).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, asAdmin, close, parseSse } from './helpers.js';
import { resetLalaHealthCache } from '../src/providers/ollama.js';

const serve = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });
const gagaUp = await serve(async (rq, rs) => {
  let b = ''; for await (const c of rq) b += c;
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[{"id":"standin"}]}'); }
  rs.setHeader('content-type', 'text/event-stream');
  for (const p of ['[gaga stand-in] ', 'hello']) rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
  rs.end('data: [DONE]\n\n');
});
const ollama = await serve(async (rq, rs) => {
  let b = ''; for await (const c of rq) b += c;
  if (rq.url === '/api/tags') return rs.end(JSON.stringify({ models: [{ name: 'lala-standin:1b' }] }));
  if (rq.url === '/api/chat') { rs.write(JSON.stringify({ message: { content: '[lala stand-in] hi' }, done: false }) + '\n'); return rs.end(JSON.stringify({ done: true, eval_count: 2 }) + '\n'); }
  rs.statusCode = 404; rs.end('{}');
});
process.env.GAGA_API_KEY = 'test-only-not-a-real-key';
process.env.GAGA_API_URL = `http://127.0.0.1:${gagaUp.address().port}`;
after(() => { gagaUp.close(); ollama.close(); close(); });

const ask = async (token, model) => {
  const c = (await req('POST', '/api/chats', { token, body: model ? { model } : {} })).data.chat;
  const r = await req('POST', `/api/chats/${c.id}/messages`, { token, body: { content: 'hello there' } });
  return { ev: parseSse(r.data), raw: typeof r.data === 'string' ? r.data : JSON.stringify(r.data) };
};
const NO_VENDOR = /gemini|google|generativelanguage/i;

let user, admin;
test('Lala 3.5 unavailable → Gaga 1.5 answers; hidden from users; vendor never named', async () => {
  user = await makeUser(); admin = await asAdmin(await makeUser(), 'superadmin');
  const models = await req('GET', '/api/models', { token: user.token });
  assert.equal(models.data.models.some((m) => m.id === 'gaga-1.5'), false, 'not in a user model list');
  assert.doesNotMatch(JSON.stringify(models.data), NO_VENDOR);
  const pub = await req('GET', '/api/version');
  assert.equal(Object.keys(pub.data.models).includes('gaga-1.5'), false, 'not in the public /api/version');
  const { ev, raw } = await ask(user.token);
  const route = ev.find((e) => e.event === 'route')?.data;
  assert.equal(route.model_id, 'gaga-1.5', JSON.stringify(ev.slice(0, 2)));
  assert.match(route.reason, /answered by Gaga 1\.5/);
  assert.match(ev.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), /gaga stand-in/);
  assert.doesNotMatch(raw, NO_VENDOR, 'no vendor name in the chat stream');
  const st = (await req('GET', '/api/admin/model-router', { token: admin.token })).data;
  assert.equal(st.gaga.state, 'ACTIVE_FALLBACK');
  assert.deepEqual(st.fallback_order.at(-2), 'lala-3.5'); assert.equal(st.fallback_order.at(-1), 'gaga-1.5');
});

test('chosen Nick 4.8 while it is not live falls through to the healthy fallback', async () => {
  const { ev } = await ask(user.token, 'nick-4.8');
  assert.equal(ev.find((e) => e.event === 'route')?.data.model_id, 'gaga-1.5', 'Nick 4.8 not live → fallback chain');
});

test('Lala 3.5 healthy again → Lala answers immediately and Gaga 1.5 is DISQUALIFIED', async () => {
  process.env.APPROX_OLLAMA_URL = `http://127.0.0.1:${ollama.address().port}`;
  process.env.APPROX_LALA_MODEL_TAG = 'lala-standin:1b';
  resetLalaHealthCache();
  const { ev } = await ask(user.token);
  const route = ev.find((e) => e.event === 'route')?.data;
  assert.equal(route.model_id, 'lala-3.5', JSON.stringify(ev.slice(0, 2)));
  assert.match(ev.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), /lala stand-in/);
  const st = (await req('GET', '/api/admin/model-router', { token: admin.token })).data;
  assert.equal(st.gaga.state, 'DISQUALIFIED');
  // Lala down again → Gaga takes over again (nothing "sticks").
  delete process.env.APPROX_OLLAMA_URL; resetLalaHealthCache();
  assert.equal((await ask(user.token)).ev.find((e) => e.event === 'route')?.data.model_id, 'gaga-1.5');
});

test('no key configured → Gaga 1.5 NOT_CONFIGURED and never routed', async () => {
  const k = process.env.GAGA_API_KEY; delete process.env.GAGA_API_KEY;
  const st = (await req('GET', '/api/admin/model-router', { token: admin.token })).data;
  assert.equal(st.gaga.state, 'NOT_CONFIGURED');
  const { ev } = await ask(user.token);
  assert.notEqual(ev.find((e) => e.event === 'route')?.data.model_id, 'gaga-1.5');
  process.env.GAGA_API_KEY = k;
});
