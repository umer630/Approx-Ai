// Person-to-person messages between two genuinely separate accounts (real routes, real database).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close, db } from './helpers.js';
after(() => close());

const as = (u) => ({ token: u.token });
const start = (u, email) => req('POST', '/api/dm/conversations', { ...as(u), body: { email } });
const send = (u, cid, content, client_id) => req('POST', `/api/dm/conversations/${cid}/messages`, { ...as(u), body: { content, ...(client_id ? { client_id } : {}) } });
const read = (u, cid, after) => req('GET', `/api/dm/conversations/${cid}/messages${after ? `?after=${after}` : ''}`, as(u));

test('A sends to B: stored once, visible to both, replies both ways, unread counts', async () => {
  const A = await makeUser(); const B = await makeUser();
  const s = await start(A, B.email);
  assert.equal(s.status, 200); const cid = s.data.conversation.id;
  assert.equal(s.data.conversation.with.email, B.email);
  assert.equal((await send(A, cid, 'Hello B, this is A', 'cid_a_000001')).status, 201);
  // B sees the conversation and the message without doing anything else.
  const listB = (await req('GET', '/api/dm/conversations', as(B))).data.conversations;
  assert.equal(listB.length, 1); assert.equal(listB[0].id, cid); assert.equal(listB[0].with.email, A.email); assert.equal(listB[0].unread, 1);
  assert.equal((await req('GET', '/api/dm/unread', as(B))).data.unread, 1);
  assert.equal((await req('GET', '/api/dm/unread', as(A))).data.unread, 0, 'own messages are not unread');
  const mb = (await read(B, cid)).data.messages;
  assert.deepEqual(mb.map((m) => [m.content, m.from_me]), [['Hello B, this is A', false]]);
  assert.equal((await req('GET', '/api/dm/unread', as(B))).data.unread, 0, 'reading marks it read');
  // Reply from B reaches A.
  const t0 = (await read(A, cid)).data.now;
  await send(B, cid, 'Hi A, got it', 'cid_b_000001');
  const newer = (await read(A, cid, t0)).data.messages;
  assert.deepEqual(newer.map((m) => [m.content, m.from_me]), [['Hi A, got it', false]]);
  const ma = (await read(A, cid)).data.messages;
  assert.deepEqual(ma.map((m) => [m.content, m.from_me]), [['Hello B, this is A', true], ['Hi A, got it', false]]);
  // B starting a conversation with A reopens the same one (one per pair).
  assert.equal((await start(B, A.email)).data.conversation.id, cid);
});

test('history persists across sign-out and sign-in', async () => {
  const A = await makeUser(); const B = await makeUser();
  const cid = (await start(A, B.email)).data.conversation.id;
  await send(A, cid, 'persist me', 'cid_persist1');
  await req('POST', '/api/auth/logout', as(B));
  const l = await req('POST', '/api/auth/login', { body: { email: B.email, password: B.password, client: 'mobile' } });
  const again = (await read({ token: l.data.token }, cid)).data.messages;
  assert.equal(again.length, 1); assert.equal(again[0].content, 'persist me');
});

test('a third account cannot see, read, post to or discover the conversation', async () => {
  const A = await makeUser(); const B = await makeUser(); const C = await makeUser();
  const cid = (await start(A, B.email)).data.conversation.id;
  await send(A, cid, 'private between A and B', 'cid_private1');
  assert.equal((await req('GET', '/api/dm/conversations', as(C))).data.conversations.length, 0);
  assert.equal((await read(C, cid)).status, 404);
  assert.equal((await send(C, cid, 'intrusion', 'cid_intrude1')).status, 404);
  assert.equal((await req('GET', '/api/dm/unread', as(C))).data.unread, 0);
  assert.equal((await db.one('SELECT COUNT(*) n FROM dm_messages WHERE conversation_id = ?', cid)).n, 1, 'nothing written by C');
  assert.equal((await req('GET', `/api/dm/conversations/${cid}/messages`)).status, 401, 'signed out: refused');
});

test('a retried send with the same client_id is stored once', async () => {
  const A = await makeUser(); const B = await makeUser();
  const cid = (await start(A, B.email)).data.conversation.id;
  const a = await send(A, cid, 'only once', 'cid_retry001'); const b = await send(A, cid, 'only once', 'cid_retry001');
  assert.equal(a.status, 201); assert.equal(b.status, 200); assert.equal(b.data.duplicate, true); assert.equal(a.data.message.id, b.data.message.id);
  assert.equal((await read(B, cid)).data.messages.length, 1);
});

test('validation: unknown email, own email, empty and oversized messages, unverified sender', async () => {
  const A = await makeUser(); const B = await makeUser();
  assert.equal((await start(A, 'nobody-here@example.com')).status, 404);
  assert.equal((await start(A, A.email)).status, 400);
  assert.equal((await start(A, 'not-an-email')).status, 400);
  const cid = (await start(A, B.email)).data.conversation.id;
  assert.equal((await send(A, cid, '   ', 'cid_empty001')).status, 400);
  assert.equal((await send(A, cid, 'x'.repeat(4001), 'cid_big00001')).status, 400);
  assert.equal((await send(A, cid, 'ok', 'bad id with spaces')).status, 400);
  const U = await makeUser({ verify: false });
  assert.notEqual((await start(U, B.email)).status, 200, 'an unverified account cannot start conversations');
});
