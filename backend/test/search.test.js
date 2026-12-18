// Advanced chat search: model, time window and titles-only filters are applied by the server, combine with ?q=,
// and never leak another user's chats.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { run } from '../src/db.js';
after(close);

test('history search: model, days and titles-only filters', async () => {
  const u = await makeUser();
  const a = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  await req('POST', `/api/chats/${a.id}/messages`, { token: u.token, body: { content: 'Karahi recipe please' } });
  await req('PATCH', `/api/chats/${a.id}`, { token: u.token, body: { title: 'Dinner plan' } });
  const b = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  await req('PATCH', `/api/chats/${b.id}`, { token: u.token, body: { title: 'Karahi notes' } });
  await run('UPDATE chats SET updated_at = ? WHERE id = ?', Date.now() - 40 * 86_400_000, b.id);
  const ids = async (qs) => (await req('GET', `/api/chats?${qs}`, { token: u.token })).data.chats.map((c) => c.id).sort();

  assert.deepEqual(await ids('q=karahi'), [a.id, b.id].sort(), 'content or title match');
  assert.deepEqual(await ids('q=karahi&in=titles'), [b.id], 'titles only skips message text');
  assert.deepEqual(await ids('q=karahi&days=30'), [a.id], 'time window');
  assert.deepEqual(await ids(`model=${encodeURIComponent(a.model_id)}&days=7`), [a.id]);
  assert.deepEqual(await ids('model=no-such-model'), []);

  const other = await makeUser();
  assert.deepEqual((await req('GET', '/api/chats?q=karahi', { token: other.token })).data.chats, [], 'owner isolation');
});
