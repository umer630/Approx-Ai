// Recents filter menu (reference "Recents": All · Pinned · Working · Needs input · Archived): every filter is computed by
// the server from real rows (pins in preferences, pending turns / running tasks, pending approvals, archived flag), only
// for the signed-in person's own chats.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { run, now } from '../src/db.js';
after(() => close());

test('recents filters: pinned, working, needs input, archived; ownership; validation', async () => {
  const a = await makeUser(); const b = await makeUser();
  const mk = async (u) => (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat.id;
  const [cPin, cWork, cNeed, cArch, cPlain] = [await mk(a), await mk(a), await mk(a), await mk(a), await mk(a)];
  const other = await mk(b);
  const ids = (r) => r.data.chats.map((c) => c.id).sort();
  const list = (q, u = a) => req('GET', `/api/chats?${q}`, { token: u.token });

  await req('PATCH', '/api/settings', { token: a.token, body: { prefs: { pinned_chats: [cPin, other] } } });
  // Working: an answer being written (user turn still pending) in cWork; Needs input: a pending confirmation card in cNeed.
  await run("INSERT INTO messages (id,chat_id,user_id,role,content,attachments,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)", 'm_w1', cWork, a.id, 'user', 'hi', '[]', now());
  await run("INSERT INTO tool_approvals (id,user_id,chat_id,connector_key,connector_name,tool,args,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)", 'wsa_t1', a.id, cNeed, 'approx_workspace', 'Approx workspace', 'create_project', '{}', 'pending', now());
  // Another person's pending approval on their own chat never shows up for a.
  await run("INSERT INTO tool_approvals (id,user_id,chat_id,connector_key,connector_name,tool,args,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)", 'wsa_t2', b.id, other, 'approx_workspace', 'Approx workspace', 'create_project', '{}', 'pending', now());
  await req('PATCH', `/api/chats/${cArch}`, { token: a.token, body: { archived: true } });

  const all = await list('view=active'); assert.equal(all.status, 200);
  assert.deepEqual(ids(all), [cPin, cWork, cNeed, cPlain].sort(), 'All = live, not archived');
  const byId = Object.fromEntries(all.data.chats.map((c) => [c.id, c]));
  assert.equal(byId[cPin].pinned, true); assert.equal(byId[cPlain].pinned, false);
  assert.equal(byId[cWork].state, 'working'); assert.equal(byId[cNeed].state, 'needs_input'); assert.equal(byId[cPlain].state, null);

  assert.deepEqual(ids(await list('view=active&filter=pinned')), [cPin], "Pinned: own pinned chats only (another person's id ignored)");
  assert.deepEqual(ids(await list('view=active&filter=working')), [cWork]);
  assert.deepEqual(ids(await list('view=active&filter=needs_input')), [cNeed]);
  assert.deepEqual(ids(await list('view=archived')), [cArch]);
  assert.deepEqual(ids(await list('view=active&filter=needs_input', b)), [other], 'b sees only b');

  // When the answer finishes / the card is decided, the chat leaves Working / Needs input.
  await run("UPDATE messages SET status = 'complete' WHERE id = 'm_w1'");
  await run("UPDATE tool_approvals SET status = 'approved' WHERE id = 'wsa_t1'");
  assert.deepEqual(ids(await list('view=active&filter=working')), []);
  assert.deepEqual(ids(await list('view=active&filter=needs_input')), []);
  // A stale pending turn (> 15 min, e.g. a crashed request) is not "working" forever.
  await run("INSERT INTO messages (id,chat_id,user_id,role,content,attachments,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)", 'm_w2', cWork, a.id, 'user', 'old', '[]', now() - 20 * 60_000);
  assert.deepEqual(ids(await list('view=active&filter=working')), []);

  assert.equal((await list('view=active&filter=bogus')).status, 400);
  await req('PATCH', '/api/settings', { token: a.token, body: { prefs: { pinned_chats: [] } } });
  assert.deepEqual(ids(await list('view=active&filter=pinned')), []);
});

test('Code screen Group by is saved per person and validated', async () => {
  const a = await makeUser();
  assert.equal((await req('GET', '/api/settings', { token: a.token })).data.settings.prefs.code_group_by, 'none', 'default keeps the old ungrouped list');
  const r = await req('PATCH', '/api/settings', { token: a.token, body: { prefs: { code_group_by: 'folder' } } });
  assert.equal(r.status, 200); assert.equal(r.data.settings.prefs.code_group_by, 'folder');
  assert.equal((await req('PATCH', '/api/settings', { token: a.token, body: { prefs: { code_group_by: 'colour' } } })).status, 400);
});
