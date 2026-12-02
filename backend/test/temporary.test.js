// Temporary chats (reference screen 1's ghost button): usable like any chat, never listed, never in memory.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close, db } from './helpers.js';
after(close);

test('temporary chat: not in History / Recents / search, not trainable, no memory, deletable; normal chats unaffected', async () => {
  const u = await makeUser();
  const tmp = (await req('POST', '/api/chats', { token: u.token, body: { temporary: true } })).data.chat;
  const normal = (await req('POST', '/api/chats', { token: u.token, body: { title: 'Kept chat' } })).data.chat;
  assert.equal(tmp.temporary, true); assert.equal(tmp.training_eligible, false); assert.equal(normal.temporary, false);
  const r = await req('POST', `/api/chats/${tmp.id}/messages`, { token: u.token, body: { content: 'Remember that my favourite colour is teal' } });
  assert.equal(r.status, 200);
  assert.equal((await req('GET', `/api/chats/${tmp.id}`, { token: u.token })).data.messages.length, 2, 'the conversation works');
  const listed = (await req('GET', '/api/chats', { token: u.token })).data.chats.map((c) => c.id);
  assert.ok(listed.includes(normal.id) && !listed.includes(tmp.id), 'History lists only the normal chat');
  assert.ok(!(await req('GET', '/api/chats?q=teal', { token: u.token })).data.chats.length, 'search does not find it');
  assert.ok(!(await req('GET', '/api/recents', { token: u.token })).data.recents.some((x) => x.id === tmp.id), 'not in Recents');
  assert.equal((await db.one('SELECT COUNT(*) n FROM memories WHERE user_id = ?', u.id)).n, 0, 'nothing saved to memory');
  assert.equal((await req('DELETE', `/api/chats/${tmp.id}?purge=1`, { token: u.token })).status, 200);
  assert.equal((await req('GET', `/api/chats/${tmp.id}`, { token: u.token })).status, 404);
});
