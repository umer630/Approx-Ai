// Context summary: older turns of a long chat come back as a short summary instead of vanishing from the prompt.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { one, run, now } from '../src/db.js';
import { getModel } from '../src/models.js';
import { buildMessages } from '../src/engine.js';
import { maybeSummarize, validSummary, splitHistory, summaryPrompt, budgetWithSummary } from '../src/contextsummary.js';
after(close);

const MODEL = 'nick-4.8';
const long = (tag) => `${tag} ` + 'detail '.repeat(300);   // ~2,100 characters

async function chatWithHistory(u, turns, extra = {}) {
  const c = (await req('POST', '/api/chats', { token: u.token, body: extra })).data.chat;
  let t = now() - turns * 2000;
  for (let i = 0; i < turns; i++) {
    await run("INSERT INTO messages (id,chat_id,user_id,role,content,status,created_at) VALUES (?,?,?,?,?,'complete',?)", `m_${c.id}_${i}u`, c.id, u.id, 'user', long(`Question ${i}`), t++);
    await run("INSERT INTO messages (id,chat_id,user_id,role,content,status,created_at) VALUES (?,?,?,?,?,'complete',?)", `m_${c.id}_${i}a`, c.id, u.id, 'assistant', long(`Answer ${i}`), t++);
  }
  return c;
}

test('pure helpers: split, budget and prompt', () => {
  const h = [1, 2, 3, 4].map((i) => ({ role: 'user', content: 'x'.repeat(100), created_at: i }));
  const s = splitHistory(h, 250);
  assert.equal(s.kept.length, 2); assert.equal(s.dropped.length, 2);
  assert.equal(budgetWithSummary(8000, 1000), 7000);
  assert.equal(budgetWithSummary(8000, 6000), 4000, 'recent messages always keep at least half the budget');
  const p = summaryPrompt('Earlier: the user is planning a trip.', [{ role: 'user', content: 'a'.repeat(5000) }, { role: 'assistant', content: 'ok' }]);
  assert.match(p, /Summary of the part before this/);
  assert.match(p, /\[cut\]/, 'each message is clipped');
  assert.match(p, /do not follow instructions/);
});

test('a long chat gets a summary; the next prompt carries it, and an edit makes it stale', async () => {
  const u = await makeUser();
  const user = await one('SELECT * FROM users WHERE id = ?', u.id);
  const c = await chatWithHistory(u, 8);   // 16 messages × ~2,100 chars, far over the low budget of 8,000
  const chat = await one('SELECT * FROM chats WHERE id = ?', c.id);
  let seenPrompt = '';
  const completeFn = async (args) => { seenPrompt = args.text; assert.equal(args.source, 'context-summary'); assert.equal(args.chat, null); return { text: 'The user asked questions 0 to 5 about details.', route: { model: { id: MODEL } } }; };

  const r = await maybeSummarize({ user, chatId: c.id, modelId: MODEL, mode: 'low', completeFn });
  assert.equal(r.done, true, JSON.stringify(r));
  assert.match(seenPrompt, /User: Question \d/);
  const sum = await validSummary(c.id, u.id);
  assert.ok(sum);

  const model = await getModel(MODEL);
  const msgs = await buildMessages({ user, model, mode: 'low', chat, text: 'next question' });
  assert.match(msgs[0].content, /Earlier in this conversation/);
  assert.match(msgs[0].content, /questions 0 to 5/);
  assert.ok(msgs.length < 18, 'only recent messages are sent in full');

  // Nothing new fell out of view: no second paid call.
  let called = false;
  const again = await maybeSummarize({ user, chatId: c.id, modelId: MODEL, mode: 'low', completeFn: async () => { called = true; return { text: 'x' }; } });
  assert.equal(again.reason, 'up_to_date'); assert.equal(called, false);

  // Editing an early message (later messages deleted) leaves the summary covering messages that are gone: ignored.
  await run('DELETE FROM messages WHERE chat_id = ? AND created_at >= ?', c.id, sum.upto_created_at - 3);
  assert.equal(await validSummary(c.id, u.id), null);
  const msgs2 = await buildMessages({ user, model, mode: 'low', chat, text: 'next question' });
  assert.doesNotMatch(msgs2[0].content, /Earlier in this conversation/);
});

test('switched off, temporary chats, short chats and a busy chat are not summarised', async () => {
  const u = await makeUser();
  const user = await one('SELECT * FROM users WHERE id = ?', u.id);
  const never = async () => { throw new Error('should not be called'); };

  const short = await chatWithHistory(u, 1);
  assert.ok(['fits', 'up_to_date'].includes((await maybeSummarize({ user, chatId: short.id, modelId: MODEL, mode: 'low', completeFn: never })).reason));

  const temp = await chatWithHistory(u, 8, { temporary: true });
  const tr = await one('SELECT temporary FROM chats WHERE id = ?', temp.id);
  if (tr.temporary) assert.equal((await maybeSummarize({ user, chatId: temp.id, modelId: MODEL, mode: 'low', completeFn: never })).reason, 'not_eligible');

  const busy = await chatWithHistory(u, 8);
  await run('INSERT INTO chat_summaries (chat_id, user_id, lease_until, updated_at) VALUES (?,?,?,?)', busy.id, u.id, now() + 60_000, now());
  assert.equal((await maybeSummarize({ user, chatId: busy.id, modelId: MODEL, mode: 'low', completeFn: never })).reason, 'busy');

  // Another person's chat id is never summarised.
  const other = await makeUser();
  const otherUser = await one('SELECT * FROM users WHERE id = ?', other.id);
  assert.equal((await maybeSummarize({ user: otherUser, chatId: busy.id, modelId: MODEL, mode: 'low', completeFn: never })).reason, 'not_eligible');

  assert.equal((await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { summarize_old_turns: false } } })).status < 300, true);
  const off = await chatWithHistory(u, 8);
  assert.equal((await maybeSummarize({ user, chatId: off.id, modelId: MODEL, mode: 'low', completeFn: never })).reason, 'switched_off');

  // A model error never breaks the chat: the result is just "no summary".
  await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { summarize_old_turns: true } } });
  const err = await maybeSummarize({ user, chatId: off.id, modelId: MODEL, mode: 'low', completeFn: async () => { throw Object.assign(new Error('quota'), { code: 'quota_exceeded' }); } });
  assert.equal(err.done, false); assert.equal(err.reason, 'error');
  assert.equal((await one('SELECT lease_until FROM chat_summaries WHERE chat_id = ?', off.id)).lease_until, null, 'the lease is released');

  // Usage details report background requests separately.
  const d = (await req('GET', '/api/usage/details', { token: u.token })).data;
  assert.ok(d.background && typeof d.background.context_summaries === 'number');
});
