// Send → answer lifecycle (API 1.13): the question is saved at once, a model that fails or does not start answering is
// replaced by the healthy fallback in the SAME request, time limits end before the serverless cut-off, nothing is
// duplicated on retry. MOCK: all upstreams are local stand-in servers (they test Approx's behaviour, not a real model).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, parseSse, BASE } from './helpers.js';

const serve = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });
let mode = 'fail';
const primary = await serve(async (rq, rs) => {
  let b = ''; for await (const c of rq) b += c;
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  if (mode === 'fail') { rs.statusCode = 500; return rs.end('{"error":"boom"}'); }
  if (mode === 'hang') return;   // never answers: the first-token limit must end this
  rs.setHeader('content-type', 'text/event-stream');   // 'slow': answers slowly so the test can look at History meanwhile
  rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '[primary stand-in] part 1 ' } }] })}\n\n`);
  await new Promise((r) => setTimeout(r, 1500));
  rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'part 2' } }] })}\n\n`);
  rs.end('data: [DONE]\n\n');
});
const fallback = await serve(async (rq, rs) => {
  let b = ''; for await (const c of rq) b += c;
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  rs.setHeader('content-type', 'text/event-stream');
  rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '[fallback stand-in] answer' } }] })}\n\n`);
  rs.end('data: [DONE]\n\n');
});
Object.assign(process.env, {
  APPROX_MODEL_HIKE_URL: `http://127.0.0.1:${primary.address().port}`, APPROX_MODEL_HIKE_NAME: 'standin-primary',
  GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${fallback.address().port}`, APPROX_FIRST_TOKEN_TIMEOUT_MS: '800',
});
after(() => { primary.close(); fallback.close(); close(); });

let u;
const newChat = async () => (await req('POST', '/api/chats', { token: u.token, body: { model: 'hike-6.5' } })).data.chat;
const send = async (chat, content) => req('POST', `/api/chats/${chat.id}/messages`, { token: u.token, body: { content, model: 'hike-6.5' } });
const history = async (chat) => (await req('GET', `/api/chats/${chat.id}`, { token: u.token })).data.messages || [];

test('chosen model fails before answering → the healthy fallback answers in the same request', async () => {
  u = await makeUser();
  mode = 'fail';
  const c = await newChat();
  const t0 = Date.now();
  const r = await send(c, 'question one');
  const ev = parseSse(r.data);
  const route = ev.find((e) => e.event === 'route').data;
  assert.equal(route.model_id, 'gaga-1.5'); assert.match(route.reason, /Hike 6\.5 did not respond — answered by Gaga 1\.5/);
  assert.match(ev.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), /fallback stand-in/);
  assert.ok(ev.some((e) => e.event === 'done'));
  assert.ok(Date.now() - t0 < 5000, `answered in ${Date.now() - t0} ms`);
  const h = await history(c);
  assert.deepEqual(h.map((m) => m.role), ['user', 'assistant'], 'exactly one question + one answer saved');
});

test('model that never starts answering → first-token limit → fallback (no multi-minute wait)', async () => {
  mode = 'hang';
  const c = await newChat();
  const t0 = Date.now();
  const r = await send(c, 'question two');
  const ms = Date.now() - t0;
  const ev = parseSse(r.data);
  assert.equal(ev.find((e) => e.event === 'route').data.model_id, 'gaga-1.5');
  assert.ok(ms < 4000, `ended after ${ms} ms (limit 800 ms + fallback)`);
});

test('the question is in History while the answer is still streaming; final answer saved at the end', async () => {
  mode = 'slow';
  const c = await newChat();
  const pending = fetch(`${BASE}/api/chats/${c.id}/messages`, { method: 'POST', headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'question three', model: 'hike-6.5' }) }).then((x) => x.text());
  await new Promise((r) => setTimeout(r, 700));
  const during = await history(c);
  assert.deepEqual(during.map((m) => [m.role, m.content]), [['user', 'question three']], 'visible immediately, before the answer finishes');
  const ev = parseSse(await pending);
  assert.equal(ev.find((e) => e.event === 'route').data.model_id, 'hike-6.5');
  assert.equal(ev.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), '[primary stand-in] part 1 part 2');
  assert.deepEqual((await history(c)).map((m) => m.role), ['user', 'assistant']);
});

test('no fallback available and the model fails → JSON error, question rolled back (Retry does not duplicate)', async () => {
  mode = 'fail';
  const k = process.env.GAGA_API_KEY; delete process.env.GAGA_API_KEY;
  const c = await newChat();
  const r = await send(c, 'question four');
  assert.ok(r.status >= 500, `HTTP ${r.status}`);
  assert.equal(r.data.error.code, 'model_backend_error');
  assert.deepEqual(await history(c), [], 'no orphan question');
  process.env.GAGA_API_KEY = k;
  const again = await send(c, 'question four');
  assert.ok(parseSse(again.data).some((e) => e.event === 'done'));
  assert.deepEqual((await history(c)).map((m) => m.role), ['user', 'assistant'], 'retry saved exactly once');
});

test('repeated Send: two concurrent sends are two separate, complete turns (no lost or merged messages)', async () => {
  mode = 'fail';
  const c = await newChat();
  const [a, b] = await Promise.all([send(c, 'q-a'), send(c, 'q-b')]);
  for (const r of [a, b]) assert.ok(parseSse(r.data).some((e) => e.event === 'done'));
  const h = await history(c);
  assert.equal(h.filter((m) => m.role === 'user').length, 2); assert.equal(h.filter((m) => m.role === 'assistant').length, 2);
});
