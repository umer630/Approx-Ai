// "Your Approx" memory controls: searching the person's own earlier chats, and keeping sensitive topics out of memory.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { run, now } from '../src/db.js';
import { pastChatContext, searchTerms, SENSITIVE } from '../src/engine.js';
after(() => close());

const addMsg = async (chatId, userId, content) => run(
  "INSERT INTO messages (id,chat_id,user_id,role,content,created_at) VALUES (?,?,?,'user',?,?)",
  'msg_' + Math.random().toString(36).slice(2, 14), chatId, userId, content, now());

test('memory prefs: defaults, validation and save', async () => {
  const a = await makeUser();
  const s = (await req('GET', '/api/settings', { token: a.token })).data.settings.prefs;
  assert.equal(s.memory_search_chats, true); assert.equal(s.memory_sensitive, true);
  assert.equal((await req('PATCH', '/api/settings', { token: a.token, body: { prefs: { memory_search_chats: 'yes' } } })).status, 400);
  const r = await req('PATCH', '/api/settings', { token: a.token, body: { prefs: { memory_search_chats: false, memory_sensitive: false } } });
  assert.equal(r.status, 200); assert.equal(r.data.settings.prefs.memory_search_chats, false); assert.equal(r.data.settings.prefs.memory_sensitive, false);
});

test('search and reference chats: only the owner\'s own live chats, never the current one', async () => {
  const a = await makeUser(); const b = await makeUser();
  const mk = async (u) => (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat.id;
  const old = await mk(a); const cur = await mk(a); const gone = await mk(a); const others = await mk(b);
  await addMsg(old, a.id, 'My kaggle notebook uses a T4 accelerator');
  await addMsg(cur, a.id, 'kaggle question in this very chat');
  await addMsg(gone, a.id, 'kaggle secret deleted chat');
  await run('UPDATE chats SET deleted_at = ? WHERE id = ?', now(), gone);
  await addMsg(others, b.id, 'kaggle private note of another person');
  const proj = await mk(a); await addMsg(proj, a.id, 'kaggle project-only material');
  await run("UPDATE chats SET session_id = 'ws_x' WHERE id = ?", proj);
  const ctx = await pastChatContext(a.id, cur, 'Which kaggle accelerator did I use?');
  assert.match(ctx, /T4 accelerator/);
  assert.doesNotMatch(ctx, /this very chat|deleted chat|another person|project-only/);
  assert.equal(await pastChatContext(a.id, cur, 'hi'), '', 'no search words → nothing added');
  assert.deepEqual(searchTerms('what is the kaggle quota'), ['kaggle', 'quota']);
});

test('sensitive topics are recognised', () => {
  assert.ok(SENSITIVE.test('my medical diagnosis is private'));
  assert.ok(!SENSITIVE.test('I prefer short answers'));
});
