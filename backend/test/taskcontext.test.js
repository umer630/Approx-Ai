// Context-aware activity: step names and 2–5 tags come from the request itself and are stored with the task.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, parseSse, close } from './helpers.js';
import { describeTask } from '../src/taskcontext.js';
after(close);

test('describeTask: category, step labels and 2–5 tags follow the request', () => {
  const cases = [
    ['My React app crashes with TypeError: cannot read properties of undefined', 'debug', 'Tracing the error', 'Writing the fix', ['Debugging', 'React']],
    ['Write a python function to parse CSV files', 'code', 'Inspecting the code problem', 'Writing the code', ['Code', 'Python']],
    ['Solve the integral of x^2 sin x', 'math', 'Working through the math', 'Writing out the solution', ['Math', 'Calculus']],
    ['Explain photosynthesis in plants', 'science', 'Analysing the science', 'Explaining the result', ['Science']],
    ['Translate this paragraph into Urdu', 'translation', 'Reading the original text', 'Writing the translation', ['Translation', 'Urdu']],
    ['Write an email to my landlord about the broken heater', 'writing', 'Planning the draft', 'Drafting the text', ['Writing', 'Email']],
    ['hi', 'greeting', 'Reading your message', 'Replying', ['Chat']],
    ['What is the capital of France?', 'general', 'Thinking about your request', 'Writing the response', ['General']],
  ];
  for (const [text, cat, first, respond, tags] of cases) {
    const d = describeTask(text);
    assert.equal(d.category, cat, text); assert.equal(d.first[1], first, text); assert.equal(d.respond[1], respond, text);
    for (const t of tags) assert.ok(d.tags.includes(t), `${text}: ${d.tags}`);
    assert.ok(d.tags.length >= 2 && d.tags.length <= 5, `${text}: ${d.tags.length} tags`);
  }
  assert.deepEqual(describeTask('draw a cat', { kind: 'image' }).tags.slice(0, 1), ['Image']);
  assert.ok(describeTask('look at these', { attachments: [{ filename: 'q3.xlsx' }] }).tags.includes('Data'), 'attached files are tagged by kind');
});

test('a chat turn streams and stores the context: tags on the first step, context-aware step names', async () => {
  const u = await makeUser();
  const chat = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const s = parseSse((await req('POST', `/api/chats/${chat.id}/messages`, { token: u.token, body: { content: 'My python script fails with a KeyError traceback' } })).data);
  const acts = s.filter((e) => e.event === 'activity').map((e) => e.data);
  assert.ok(acts.length >= 2, JSON.stringify(acts));
  assert.deepEqual(acts[0].safe_metadata.tags.slice(0, 2), ['Debugging', 'Python']);
  assert.equal(acts[0].safe_metadata.category, 'debug');
  assert.ok(acts.some((a) => a.activity_label === 'Tracing the error' && a.activity_type === 'inspecting_code'), JSON.stringify(acts.map((a) => a.activity_label)));
  assert.ok(acts.some((a) => a.activity_label === 'Writing the fix' && a.activity_type === 'writing_code'));
  const taskId = s.find((e) => e.event === 'route').data.task_id;
  const ev = (await req('GET', `/api/activity/tasks/${taskId}`, { token: u.token })).data.events;
  assert.ok(ev[0].safe_metadata.tags.includes('Debugging'), 'stored for the saved timeline');
  assert.ok(ev.filter((e) => e.safe_metadata?.tags).length === 1, 'only the first step carries the tags');
});
