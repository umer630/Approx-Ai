// Interactive Questions & Hand Raise: AI question cards (single, multiple, own words, Skip, several in a row), the answer
// reaching the model as conversation context, persistence on reopening, Hand Raise statuses, and per-person isolation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, parseSse, db, close } from './helpers.js';
import { extractQuestion, answerText } from '../src/questions.js';
test.after(close);

const newChat = async (u) => (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat.id;
const send = (u, chat, content, extra = {}) => req('POST', `/api/chats/${chat}/messages`, { token: u.token, body: { content, ask_cards: true, ...extra } });
const answer = (u, chat, qid, body) => req('POST', `/api/chats/${chat}/questions/${qid}/answer`, { token: u.token, body });
const ev = (r, name) => parseSse(r.data).find((e) => e.event === name)?.data;

test('extractQuestion validates the block and removes it from the reply', () => {
  const ok = extractQuestion('Text first.\n<approx-question>{"question":"Pick one?","options":["A","B","a","Write your own answer","C","D","E"],"multi":true}</approx-question>');
  assert.equal(ok.text, 'Text first.');
  assert.deepEqual(ok.question, { question: 'Pick one?', options: ['A', 'B', 'C', 'D'], multi: true, optional: true });
  const bad = extractQuestion('Hi <approx-question>{"question":"x?","options":["only one"]}</approx-question>');
  assert.equal(bad.question, null); assert.equal(bad.text, 'Hi');
  assert.equal(extractQuestion('No block here').question, null);
  assert.equal(answerText({ question: 'Q?', options: ['A', 'B'] }, { selected: [1], custom: 'more' }), 'Answer to your question "Q?": B. In my own words: more');
});

test('without ask_cards the model is not offered question cards', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const r = await req('POST', `/api/chats/${c}/messages`, { token: u.token, body: { content: 'Please ask me what to focus on' } });
  assert.equal(ev(r, 'question'), undefined);
  assert.equal((await db.one('SELECT COUNT(*) n FROM chat_questions WHERE chat_id = ?', c)).n, 0);
});

test('single-choice question: card arrives, block is not in the saved reply, answer goes back to the model', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const r = await send(u, c, 'Plan my app, but ask me what to focus on');
  const q = ev(r, 'question');
  assert.ok(q, 'question event'); assert.equal(q.status, 'pending'); assert.equal(q.multi, false); assert.equal(q.options.length, 4);
  const done = ev(r, 'done');
  assert.equal(done.question.id, q.id);
  assert.ok(!done.content.includes('approx-question'));
  const saved = await db.one('SELECT content FROM messages WHERE id = ?', done.message_id);
  assert.ok(!saved.content.includes('approx-question'), 'block is not stored in the reply');
  // two options on a single-choice question is refused; nothing changes
  assert.equal((await answer(u, c, q.id, { selected: [0, 1] })).status, 400);
  assert.equal((await answer(u, c, q.id, { selected: [9] })).status, 400);
  assert.equal((await answer(u, c, q.id, {})).status, 400);
  const a = await answer(u, c, q.id, { selected: [1] });
  assert.equal(a.status, 200);
  const d2 = ev(a, 'done');
  // The simulator echoes the start of the user message it received: the answer reached the model as context.
  assert.match(d2.content, /Answer to your question/);
  const user = await db.one('SELECT content FROM messages WHERE id = ?', d2.user_message_id);
  assert.equal(user.content, 'Answer to your question "[Simulator] What would you like me to focus on?": Backend development');
  const row = await db.one('SELECT status, answer, answer_message_id FROM chat_questions WHERE id = ?', q.id);
  assert.equal(row.status, 'answered'); assert.deepEqual(JSON.parse(row.answer).selected, [1]); assert.equal(row.answer_message_id, d2.user_message_id);
  // answered once only
  const again = await answer(u, c, q.id, { selected: [0] });
  assert.equal(again.status, 409); assert.equal(again.data.error.code, 'question_closed');
});

test('multiple choice with own words, Skip, and several questions in one conversation persist on reopening', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const q1 = ev(await send(u, c, 'Ask me which several areas to cover'), 'question');
  assert.equal(q1.multi, true);
  const a1 = await answer(u, c, q1.id, { selected: [0, 3], custom: 'Also accessibility' });
  assert.equal(a1.status, 200);
  const u1 = await db.one('SELECT content FROM messages WHERE id = ?', ev(a1, 'done').user_message_id);
  assert.equal(u1.content, 'Answer to your question "[Simulator] Which areas should I cover?": Design and UI; Security and testing. In my own words: Also accessibility');
  const q2 = ev(await send(u, c, 'Now clarify the next step'), 'question');
  const own = await answer(u, c, q2.id, { custom: 'Only the login page' });
  assert.equal(own.status, 200);
  const q3 = ev(await send(u, c, 'One more, ask me'), 'question');
  const sk = await answer(u, c, q3.id, { skip: true });
  assert.equal(sk.status, 200);
  assert.match((await db.one('SELECT content FROM messages WHERE id = ?', ev(sk, 'done').user_message_id)).content, /skip your question/);
  const g = await req('GET', `/api/chats/${c}`, { token: u.token });
  assert.deepEqual(g.data.questions.map((q) => [q.kind, q.status]), [['ai', 'answered'], ['ai', 'answered'], ['ai', 'skipped']]);
  assert.deepEqual(g.data.questions[0].answer, { selected: [0, 3], custom: 'Also accessibility', skip: false });
  const ids = new Set(g.data.messages.map((m) => m.id));
  assert.ok(g.data.questions.every((q) => ids.has(q.message_id) && ids.has(q.answer_message_id)), 'each card is tied to messages in the thread');
});

test('a required question cannot be skipped; typing a reply instead closes the open card', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const q = ev(await send(u, c, 'ask me'), 'question');
  await db.run('UPDATE chat_questions SET optional = 0 WHERE id = ?', q.id);
  const s = await answer(u, c, q.id, { skip: true });
  assert.equal(s.status, 400); assert.equal(s.data.error.code, 'answer_required');
  await send(u, c, 'Focus on whatever you think is best');
  assert.equal((await db.one('SELECT status FROM chat_questions WHERE id = ?', q.id)).status, 'dismissed');
  assert.equal((await answer(u, c, q.id, { selected: [0] })).status, 409);
});

test('Hand Raise: stored as raised, answered by the model, status visible after reopening', async () => {
  const u = await makeUser(); const c = await newChat(u);
  assert.equal((await req('POST', `/api/chats/${c}/hand-raise`, { token: u.token, body: { question: ' ' } })).status, 400);
  const r = await req('POST', `/api/chats/${c}/hand-raise`, { token: u.token, body: { question: 'How do I reset my password?' } });
  assert.equal(r.status, 200);
  const done = ev(r, 'done');
  assert.match(done.content, /Hand raised/);
  const g = await req('GET', `/api/chats/${c}`, { token: u.token });
  const h = g.data.questions.find((q) => q.kind === 'hand');
  assert.equal(h.status, 'answered'); assert.equal(h.question, 'How do I reset my password?');
  assert.equal(h.message_id, done.user_message_id); assert.equal(h.answer_message_id, done.message_id);
});

test('another person can neither see nor answer your questions', async () => {
  const a = await makeUser(); const b = await makeUser(); const c = await newChat(a);
  const q = ev(await send(a, c, 'ask me'), 'question');
  assert.equal((await answer(b, c, q.id, { selected: [0] })).status, 404);
  assert.equal((await req('GET', `/api/chats/${c}`, { token: b.token })).status, 404);
  assert.equal((await req('POST', `/api/chats/${c}/hand-raise`, { token: b.token, body: { question: 'hi there' } })).status, 404);
  const cb = await newChat(b);
  assert.equal((await answer(b, cb, q.id, { selected: [0] })).status, 404);
  assert.equal((await db.one('SELECT status FROM chat_questions WHERE id = ?', q.id)).status, 'pending');
});
