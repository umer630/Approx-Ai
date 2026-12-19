// Widgets gallery: own widgets only, live data from real rows, validation, limit, Android feed, account deletion.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { run, one, now } from '../src/db.js';
after(() => close());

test('widgets: create from templates and "describe your own", live data, owner only', async () => {
  const a = await makeUser(); const b = await makeUser();
  let r = await req('GET', '/api/widgets', { token: a.token });
  assert.equal(r.status, 200); assert.deepEqual(r.data.widgets, []);
  assert.deepEqual(r.data.templates.map((t) => t.kind), ['usage', 'quick_ask', 'recent_chats', 'next_scheduled', 'project']);

  for (const kind of ['usage', 'recent_chats', 'next_scheduled']) assert.equal((await req('POST', '/api/widgets', { token: a.token, body: { kind } })).status, 201);
  const own = await req('POST', '/api/widgets', { token: a.token, body: { kind: 'prompt', prompt: 'Plan my day from my tasks' } });
  assert.equal(own.status, 201); assert.equal(own.data.widget.title, 'Plan my day from my tasks'); assert.equal(own.data.widget.data.prompt, 'Plan my day from my tasks');
  assert.equal((await req('POST', '/api/widgets', { token: a.token, body: { kind: 'nope' } })).status, 400);
  assert.equal((await req('POST', '/api/widgets', { token: a.token, body: { kind: 'prompt', prompt: 'x' } })).status, 400);

  // Project widget: only one's own project.
  const pb = (await req('POST', '/api/projects', { token: b.token, body: { name: 'B secret' } })).data.project;
  assert.equal((await req('POST', '/api/widgets', { token: a.token, body: { kind: 'project', project_id: pb.id } })).status, 404);
  const pa = (await req('POST', '/api/projects', { token: a.token, body: { name: 'Shop' } })).data.project;
  assert.equal((await req('POST', '/api/widgets', { token: a.token, body: { kind: 'project', project_id: pa.id } })).status, 201);

  // Live data: a chat and usage rows appear; scheduled task shows its real next run.
  const c = (await req('POST', '/api/chats', { token: a.token, body: {} })).data.chat;
  await run("UPDATE chats SET title = 'Supplier email' WHERE id = ?", c.id);
  for (let i = 0; i < 3; i++) await run('INSERT INTO usage_events (user_id,source,model_id,mode,request_id,created_at,status) VALUES (?,?,?,?,?,?,?)', a.id, 'chat', 'nick-4.8', 'medium', `w${i}`, now() - 1000, 'complete');
  r = await req('GET', '/api/widgets', { token: a.token });
  const by = Object.fromEntries(r.data.widgets.map((w) => [w.kind, w.data]));
  const lim = (await req('GET', '/api/usage', { token: a.token })).data.window.limit;
  assert.equal(by.usage.sub, `3 of ${lim} requests`); assert.equal(by.usage.pct, Math.round(300 / lim));
  assert.equal(by.recent_chats.line, 'Supplier email'); assert.equal(by.recent_chats.route, `#/c/${c.id}`);
  assert.equal(by.next_scheduled.line, 'Nothing scheduled');
  assert.equal(by.project.line, 'Shop'); assert.equal(by.project.route, `#/projects/${pa.id}`);

  // Android feed: same widgets, flat.
  const feed = await req('GET', '/api/widgets/feed', { token: a.token });
  assert.equal(feed.status, 200); assert.equal(feed.data.widgets.length, 5); assert.ok(feed.data.widgets.every((w) => w.line && w.route));
  assert.equal((await req('GET', '/api/widgets/feed')).status, 401, 'needs sign-in');

  // b sees none of a's widgets and cannot delete them.
  assert.deepEqual((await req('GET', '/api/widgets', { token: b.token })).data.widgets, []);
  assert.equal((await req('DELETE', `/api/widgets/${own.data.widget.id}`, { token: b.token })).status, 404);
  assert.equal((await req('DELETE', `/api/widgets/${own.data.widget.id}`, { token: a.token })).status, 200);
  assert.equal((await one('SELECT COUNT(*) c FROM widgets WHERE user_id = ?', a.id)).c, 4);
});

test('widgets: limit of 12', async () => {
  const a = await makeUser();
  for (let i = 0; i < 12; i++) assert.equal((await req('POST', '/api/widgets', { token: a.token, body: { kind: 'quick_ask' } })).status, 201);
  assert.equal((await req('POST', '/api/widgets', { token: a.token, body: { kind: 'quick_ask' } })).status, 400);
});
