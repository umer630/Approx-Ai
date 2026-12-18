// Usage accuracy: a retried request (same Idempotency-Key) is counted once, a reused key never runs for free,
// requests show which app made them, and the person's own spending limits stop new requests.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { one, run } from '../src/db.js';
after(close);

const count = async (u) => (await one('SELECT COUNT(*) c FROM usage_events WHERE user_id = (SELECT id FROM users WHERE email = ?)', u.email)).c;
const send = async (u, chatId, headers = {}) => req('POST', `/api/chats/${chatId}/messages`, { token: u.token, headers, body: { content: 'Hello there' } });

test('usage: idempotency key counts a retry once and refuses a free repeat', async () => {
  const u = await makeUser();
  const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const before = await count(u);
  const first = await send(u, c.id, { 'idempotency-key': 'send-abc-12345' });
  assert.ok(first.status < 400, `first send ok (${first.status})`);
  const afterFirst = await count(u);
  assert.ok(afterFirst > before, 'first send counted');

  const repeat = await send(u, c.id, { 'idempotency-key': 'send-abc-12345' });
  assert.equal(repeat.status, 409, 'a finished request with the same key is refused, not run for free');
  assert.equal(await count(u), afterFirst, 'and not counted again');

  // A retry after a server failure reuses the counted row instead of adding one.
  await run("UPDATE usage_events SET status = 'failed' WHERE idem_key LIKE 'send-abc-12345#%'");
  const retry = await send(u, c.id, { 'idempotency-key': 'send-abc-12345' });
  assert.ok(retry.status < 400, `retry after failure runs (${retry.status})`);
  assert.equal(await count(u), afterFirst, 'retry after failure not double counted');

  await send(u, c.id, { 'idempotency-key': 'send-other-67890' });
  assert.ok(await count(u) > afterFirst, 'a different key is a new request');
  await send(u, c.id);
  const d = (await req('GET', '/api/usage/details', { token: u.token })).data;
  assert.ok(d.periods.today >= 3 && d.periods.last_7_days >= 3);
  assert.equal(d.by_source[0].app, 'approx-ai');
  assert.ok(d.by_served_model.length >= 1, 'served model reported');
  assert.equal(d.by_session[0].chat_id, c.id, 'usage attributed to the session');
  assert.equal(d.cost.available, false, 'no invented cost');
  assert.equal(d.credits.available, false, 'no invented credits');
  const row = await one("SELECT status, served_model_id FROM usage_events WHERE idem_key = 'send-other-67890#1'");
  assert.equal(row.status, 'ok');
  assert.ok(row.served_model_id, 'answering model recorded');
});

test('usage: Approx Bot requests are attributed to Approx Bot', async () => {
  const u = await makeUser();
  const uid = (await one('SELECT id FROM users WHERE email = ?', u.email)).id;
  await run("INSERT INTO usage_events (user_id,source,model_id,mode,request_id,created_at,status) VALUES (?, 'approx-bot:research', 'auto', 'high', 'r1', ?, 'ok')", uid, Date.now());
  await run("INSERT INTO usage_events (user_id,source,model_id,mode,request_id,created_at,status) VALUES (?, 'chat', 'auto', 'high', 'r2', ?, 'ok')", uid, Date.now());
  const d = (await req('GET', '/api/usage/details', { token: u.token })).data;
  const apps = Object.fromEntries(d.by_source.map((x) => [x.app, x.requests]));
  assert.deepEqual(apps, { 'approx-bot': 1, 'approx-ai': 1 });
});

test('usage: spending limits are validated, saved and enforced', async () => {
  const u = await makeUser();
  assert.equal((await req('PUT', '/api/usage/controls', { token: u.token, body: { daily_limit: 0 } })).status, 400);
  assert.equal((await req('PUT', '/api/usage/controls', { token: u.token, body: { daily_limit: 2.5 } })).status, 400);
  const saved = await req('PUT', '/api/usage/controls', { token: u.token, body: { daily_limit: 1, weekly_limit: null, bot_daily_limit: '' } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.controls, { daily_limit: 1, weekly_limit: null, bot_daily_limit: null });
  assert.deepEqual((await req('GET', '/api/usage/controls', { token: u.token })).data.controls, { daily_limit: 1, weekly_limit: null, bot_daily_limit: null });

  const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  assert.ok((await send(u, c.id)).status < 400, 'first request under the cap');
  const blocked = await send(u, c.id);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.data.error.code, 'spending_limit_reached');

  await req('PUT', '/api/usage/controls', { token: u.token, body: { daily_limit: null } });
  assert.ok((await send(u, c.id)).status < 400, 'removing the cap lets requests through');
  const other = await makeUser();
  assert.deepEqual((await req('GET', '/api/usage/controls', { token: other.token })).data.controls, { daily_limit: null, weekly_limit: null, bot_daily_limit: null }, 'per user');
});
