// New sidebar: the person's own sections of chats, short Recents, layout preference, and owner isolation.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { run } from '../src/db.js';
after(close);

const newChat = async (u, title) => {
  const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: `hello ${title}` } });
  await req('PATCH', `/api/chats/${c.id}`, { token: u.token, body: { title } });
  return c;
};

test('sections: create, rename, move chats in and out, delete keeps chats', async () => {
  const u = await makeUser();
  const s0 = (await req('GET', '/api/sidebar', { token: u.token })).data;
  assert.deepEqual(s0.sections, []);
  assert.ok(s0.suggested_sections.includes('Work'));

  const work = await req('POST', '/api/sections', { token: u.token, body: { name: 'Work' } });
  assert.equal(work.status, 201);
  const sid = work.data.section.id;
  assert.equal((await req('POST', '/api/sections', { token: u.token, body: { name: 'work' } })).status, 409, 'names are unique');
  assert.equal((await req('POST', '/api/sections', { token: u.token, body: { name: '' } })).status, 400);

  const a = await newChat(u, 'Quarterly plan');
  const b = await newChat(u, 'Grocery list');
  assert.equal((await req('PUT', `/api/chats/${a.id}/section`, { token: u.token, body: { section_id: sid } })).status, 200);
  let sb = (await req('GET', '/api/sidebar', { token: u.token })).data;
  assert.deepEqual(sb.sections[0].chats.map((c) => c.id), [a.id]);
  assert.ok(!sb.recents.some((c) => c.id === a.id), 'a chat in a section leaves Recents');
  assert.ok(sb.recents.some((c) => c.id === b.id));
  assert.ok(!sb.suggested_sections.includes('Work'), 'used names are not suggested again');

  assert.equal((await req('PATCH', `/api/sections/${sid}`, { token: u.token, body: { name: 'Office' } })).data.section.name, 'Office');
  await req('PUT', `/api/chats/${a.id}/section`, { token: u.token, body: { section_id: null } });
  sb = (await req('GET', '/api/sidebar', { token: u.token })).data;
  assert.deepEqual(sb.sections[0].chats, []);

  await req('PUT', `/api/chats/${a.id}/section`, { token: u.token, body: { section_id: sid } });
  assert.equal((await req('DELETE', `/api/sections/${sid}`, { token: u.token })).status, 200);
  sb = (await req('GET', '/api/sidebar', { token: u.token })).data;
  assert.deepEqual(sb.sections, []);
  assert.ok(sb.recents.some((c) => c.id === a.id), 'deleting a section returns its chats to Recents');
  assert.equal((await req('GET', `/api/chats/${a.id}`, { token: u.token })).status, 200, 'chat still exists');
});

test('sidebar: recents keep the last three, then only the last day unless the span is a week', async () => {
  const u = await makeUser();
  const chats = [];
  for (let i = 0; i < 5; i++) chats.push(await newChat(u, `Chat ${i}`));
  const old = Date.now() - 3 * 86_400_000;
  for (const c of chats.slice(0, 4)) await run('UPDATE chats SET updated_at = ? WHERE id = ?', old, c.id);
  let sb = (await req('GET', '/api/sidebar', { token: u.token })).data;
  assert.equal(sb.recents.length, 3, 'one fresh chat plus the last two older ones');
  assert.equal(sb.recents[0].id, chats[4].id);
  assert.equal(sb.more_chats, 2);
  assert.equal((await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { recents_span: 'week' } } })).status, 200);
  sb = (await req('GET', '/api/sidebar', { token: u.token })).data;
  assert.equal(sb.recents.length, 5);
  assert.equal(sb.recents_span, 'week');
});

test('sidebar: layout preference and owner isolation', async () => {
  const u = await makeUser();
  const s = (await req('GET', '/api/settings', { token: u.token })).data;
  assert.equal(s.settings.prefs.ui_layout, 'new');
  assert.equal(s.settings.prefs.layout_tour_seen, false);
  assert.equal((await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { ui_layout: 'classic', layout_tour_seen: true } } })).status, 200);
  assert.equal((await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { ui_layout: 'retro' } } })).status, 400);

  const mine = (await req('POST', '/api/sections', { token: u.token, body: { name: 'Ideas' } })).data.section;
  const c = await newChat(u, 'Secret');
  const other = await makeUser();
  assert.equal((await req('PUT', `/api/chats/${c.id}/section`, { token: other.token, body: { section_id: null } })).status, 404, 'cannot move another person\'s chat');
  const oc = await newChat(other, 'Theirs');
  assert.equal((await req('PUT', `/api/chats/${oc.id}/section`, { token: other.token, body: { section_id: mine.id } })).status, 404, 'cannot use another person\'s section');
  assert.equal((await req('DELETE', `/api/sections/${mine.id}`, { token: other.token })).status, 404);
  assert.deepEqual((await req('GET', '/api/sections', { token: other.token })).data.sections, []);
});
