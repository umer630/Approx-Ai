// Reflect: written reflections from the person's own chats — generated with the checked JSON protocol, saved,
// listed, reopened and deleted; other accounts cannot see them; too few chats is answered honestly.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';

after(close);
const chatWith = async (u, text) => {
  const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: text } });
  return c;
};

test('reflect: not enough chats is reported, nothing saved', async () => {
  const u = await makeUser();
  await chatWith(u, 'Only one conversation');
  const r = await req('POST', '/api/reflections', { token: u.token, body: { range: 'month' } });
  assert.equal(r.status, 200); assert.equal(r.data.reflection, null); assert.equal(r.data.chats_considered, 1);
  assert.match(r.data.note, /at least two/);
  assert.equal((await req('GET', '/api/reflections', { token: u.token })).data.reflections.length, 0);
});

test('reflect: generate → saved → list → reopen → delete; private to the owner', async () => {
  const u = await makeUser();
  for (const t of ['Plan a trip to Lahore', 'Explain recursion in Python', 'Write a cover letter']) await chatWith(u, t);
  const r = await req('POST', '/api/reflections', { token: u.token, body: { range: 'week' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const x = r.data.reflection;
  assert.ok(x.id.startsWith('rfl_')); assert.equal(x.range, 'week'); assert.equal(x.chats_considered, 3);
  assert.ok(x.headline.length > 0); assert.ok(x.paragraphs.length >= 1); assert.ok(Array.isArray(x.themes));
  assert.match(x.paragraphs[0], /3 conversations/, 'the model saw the person\'s three chats');
  assert.ok(x.period_end - x.period_start === 7 * 86_400_000);
  const list = (await req('GET', '/api/reflections', { token: u.token })).data.reflections;
  assert.equal(list.length, 1); assert.equal(list[0].id, x.id); assert.equal(list[0].paragraphs, undefined, 'the list is light');
  const again = (await req('GET', `/api/reflections/${x.id}`, { token: u.token })).data.reflection;
  assert.deepEqual(again.paragraphs, x.paragraphs); assert.equal(again.headline, x.headline);
  const o = await makeUser();
  assert.equal((await req('GET', `/api/reflections/${x.id}`, { token: o.token })).status, 404);
  assert.equal((await req('DELETE', `/api/reflections/${x.id}`, { token: o.token })).status, 404);
  assert.equal((await req('GET', '/api/reflections', { token: o.token })).data.reflections.length, 0);
  assert.equal((await req('DELETE', `/api/reflections/${x.id}`, { token: u.token })).status, 200);
  assert.equal((await req('GET', `/api/reflections/${x.id}`, { token: u.token })).status, 404);
  // Older clients still get themes.
  const legacy = await req('GET', '/api/reflect?range=month', { token: u.token });
  assert.equal(legacy.status, 200); assert.ok(legacy.data.themes.length >= 1);
});

test('reflect: sign-in required', async () => {
  assert.equal((await req('GET', '/api/reflections')).status, 401);
  assert.equal((await req('POST', '/api/reflections', { body: { range: 'month' } })).status, 401);
});
