// Pinned chats (UI refresh): stored in settings.prefs.pinned_chats, validated, and shown first in /api/recents —
// only for the owner's own live chats (another person's chat id is ignored, never leaked).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
after(() => close());

test('pinned chats: validation, order in recents, ownership', async () => {
  const a = await makeUser(); const b = await makeUser();
  const mk = async (u, title) => (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat.id;
  const c1 = await mk(a); const c2 = await mk(a); const other = await mk(b);
  for (const bad of [{ pinned_chats: 'x' }, { pinned_chats: [1] }, { pinned_chats: ['../x'] }, { pinned_chats: Array.from({ length: 21 }, (_, i) => `c${i}`) }]) {
    assert.equal((await req('PATCH', '/api/settings', { token: a.token, body: { prefs: bad } })).status, 400, JSON.stringify(bad));
  }
  const r = await req('PATCH', '/api/settings', { token: a.token, body: { prefs: { pinned_chats: [c1, c1, other] } } });
  assert.equal(r.status, 200); assert.deepEqual(r.data.settings.prefs.pinned_chats, [c1, other]);
  const rec = (await req('GET', '/api/recents', { token: a.token })).data.recents;
  assert.equal(rec[0].id, c1); assert.equal(rec[0].pinned, true);
  assert.ok(!rec.some((x) => x.id === other), "another person's chat is never listed");
  assert.equal(rec.filter((x) => x.id === c1).length, 1, 'pinned chat is not listed twice');
  assert.ok(rec.some((x) => x.id === c2 && !x.pinned));
  assert.equal((await req('PATCH', '/api/settings', { token: a.token, body: { prefs: { full_screen_chats: true } } })).data.settings.prefs.full_screen_chats, true);
});
