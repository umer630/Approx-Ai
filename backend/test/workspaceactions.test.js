// AI-managed workspace: the planner's JSON is checked against the person's own data, nothing changes before Confirm,
// Confirm runs once, missing details are asked for, pins for projects / threads / schedules work and persist.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close, db } from './helpers.js';
import { mentionsWorkspace, parseIntent, resolveIntent, proposeWorkspaceAction } from '../src/workspaceactions.js';
after(() => close());

const idx = {
  projects: [{ id: 'p1', name: 'Business plan' }, { id: 'p2', name: 'Wedding' }],
  threads: [{ id: 'c1', title: 'Budget', project_id: 'p1' }],
  schedules: [{ id: 's1', name: 'Weekly review', project_id: 'p1', frequency: 'weekly', enabled: 1 }],
};

test('gate: only workspace-like messages pay for a planning call', () => {
  assert.ok(mentionsWorkspace('Create a new project for my business'));
  assert.ok(mentionsWorkspace('Schedule this task for tomorrow at 9'));
  assert.ok(mentionsWorkspace('add a new discussion thread inside this project'));
  assert.ok(!mentionsWorkspace('What is the capital of France?'));
});

test('intent → checked proposal; duplicates and missing details are never guessed', () => {
  const p = (o) => parseIntent(JSON.stringify(o));
  assert.equal(parseIntent('not json').action, 'none');
  assert.equal(p({ action: 'delete_everything' }).action, 'none', 'unknown actions are ignored');
  let r = resolveIntent(p({ action: 'create_project', project: 'Shop' }), idx, {});
  assert.deepEqual([r.ok, r.args.name], [true, 'Shop']);
  r = resolveIntent(p({ action: 'create_project', project: 'business plan' }), idx, {});
  assert.equal(r.exists, true, 'an existing project is not created twice');
  r = resolveIntent(p({ action: 'create_thread', thread: 'Marketing' }), idx, {});
  assert.deepEqual(r.missing, ['project'], 'no project named and not inside one → ask');
  r = resolveIntent(p({ action: 'create_thread', thread: 'Marketing' }), idx, { currentProjectId: 'p1' });
  assert.equal(r.args.project_id, 'p1', 'inside a project → that project');
  r = resolveIntent(p({ action: 'create_thread', project: 'Business plan', thread: 'budget' }), idx, {});
  assert.equal(r.exists, true, 'an existing thread is reused, not duplicated');
  r = resolveIntent(p({ action: 'add_to_thread', thread: 'Budget', update: 'Rent went up' }), idx, {});
  assert.equal(r.args.chat_id, 'c1');
  r = resolveIntent(p({ action: 'create_schedule', instructions: 'Call the supplier' }), idx, { timezone: 'Asia/Karachi' });
  assert.ok(r.missing.includes('date and time'), 'no time given → ask, never guess');
  r = resolveIntent(p({ action: 'create_schedule', instructions: 'Call the supplier', start_local: '2030-01-05T09:00', frequency: 'daily' }), idx, {});
  assert.ok(r.missing.includes('time zone'));
  r = resolveIntent(p({ action: 'create_schedule', instructions: 'Call the supplier', start_local: '2030-01-05T09:00', frequency: 'daily' }), idx, { timezone: 'Asia/Karachi' });
  assert.match(r.summary, /2030-01-05 09:00 \(Asia\/Karachi\), daily/);
  r = resolveIntent(p({ action: 'pause_schedule', schedule: 'weekly review' }), idx, {});
  assert.equal(r.args.id, 's1');
});

test('API: propose in chat → card → Confirm once → real project, thread, update and schedule; cancel; other users blocked', async () => {
  const u = await makeUser(); const other = await makeUser();
  const user = await db.one('SELECT * FROM users WHERE id = ?', u.id);
  const events = [];
  const emit = (type, data) => events.push({ type, data });
  const ask = (o) => async () => JSON.stringify(o);

  // Nothing happens for ordinary chat.
  assert.equal(await proposeWorkspaceAction({ user, chat: null, text: 'Tell me a joke', ask: ask({ action: 'create_project', project: 'X' }), emit, timezone: 'UTC' }), '');

  let note = await proposeWorkspaceAction({ user, chat: null, text: 'Create a new project for my business', ask: ask({ action: 'create_project', project: 'Corner Shop' }), emit, timezone: 'UTC' });
  assert.match(note, /NOT been done yet/);
  const card = events.at(-1);
  assert.equal(card.type, 'workspace_action');
  assert.equal((await req('GET', '/api/projects', { token: u.token })).data.projects.length, 0, 'not created before Confirm');
  assert.equal((await req('POST', `/api/workspace-actions/${card.data.id}/confirm`, { token: other.token })).status, 404, 'another account cannot confirm it');
  const ok = await req('POST', `/api/workspace-actions/${card.data.id}/confirm`, { token: u.token });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.action.status, 'done');
  assert.equal((await req('POST', `/api/workspace-actions/${card.data.id}/confirm`, { token: u.token })).status, 400, 'runs once');
  const pr = (await req('GET', '/api/projects', { token: u.token })).data.projects.find((x) => x.name === 'Corner Shop');
  assert.ok(pr);

  // A thread inside the project, then an update added to it.
  await proposeWorkspaceAction({ user, chat: null, text: 'Add a new discussion thread inside this project', ask: ask({ action: 'create_thread', project: 'corner shop', thread: 'Suppliers', update: 'List of suppliers' }), emit, timezone: 'UTC' });
  const th = await req('POST', `/api/workspace-actions/${events.at(-1).data.id}/confirm`, { token: u.token });
  assert.equal(th.status, 200);
  let detail = (await req('GET', `/api/projects/${pr.id}`, { token: u.token })).data;
  assert.equal(detail.chats[0].title, 'Suppliers');
  await proposeWorkspaceAction({ user, chat: null, text: 'Update the project thread Suppliers: Ali can deliver on Mondays', ask: ask({ action: 'add_to_thread', project: 'Corner Shop', thread: 'Suppliers', update: 'Ali can deliver on Mondays' }), emit, timezone: 'UTC' });
  assert.equal((await req('POST', `/api/workspace-actions/${events.at(-1).data.id}/confirm`, { token: u.token })).status, 200);
  const msgs = await db.all('SELECT content FROM messages WHERE chat_id = ? ORDER BY created_at', th.data.chat_id);
  assert.deepEqual(msgs.map((m) => m.content), ['List of suppliers', 'Update: Ali can deliver on Mondays']);

  // A schedule: missing time is asked for; with a time it is saved with the right next run.
  note = await proposeWorkspaceAction({ user, chat: null, text: 'Schedule a stock check', ask: ask({ action: 'create_schedule', instructions: 'Check the stock' }), emit, timezone: 'Asia/Karachi' });
  assert.match(note, /missing: date and time/);
  const before = events.length;
  await proposeWorkspaceAction({ user, chat: null, text: 'Schedule a stock check tomorrow at 9', ask: ask({ action: 'create_schedule', project: 'Corner Shop', instructions: 'Check the stock', start_local: '2030-01-05T09:00', frequency: 'once' }), emit, timezone: 'Asia/Karachi' });
  assert.equal(events.length, before + 1);
  const sc = await req('POST', `/api/workspace-actions/${events.at(-1).data.id}/confirm`, { token: u.token });
  assert.equal(sc.status, 200);
  assert.equal(sc.data.next_run_at, Date.UTC(2030, 0, 5, 4, 0), '09:00 in Karachi is 04:00 UTC');
  detail = (await req('GET', `/api/projects/${pr.id}`, { token: u.token })).data;
  assert.equal(detail.scheduled.length, 1, 'the schedule belongs to the project');

  // Cancel: nothing happens.
  await proposeWorkspaceAction({ user, chat: null, text: 'Create a new project for the wedding', ask: ask({ action: 'create_project', project: 'Wedding' }), emit, timezone: 'UTC' });
  const cid = events.at(-1).data.id;
  assert.equal((await req('POST', `/api/workspace-actions/${cid}/cancel`, { token: u.token })).data.action.status, 'cancelled');
  assert.equal((await req('POST', `/api/workspace-actions/${cid}/confirm`, { token: u.token })).status, 400);
  assert.ok(!(await req('GET', '/api/projects', { token: u.token })).data.projects.some((x) => x.name === 'Wedding'));

  // Pins: project, thread and schedule pins persist in preferences and come first.
  const second = (await req('POST', '/api/projects', { token: u.token, body: { name: 'Second' } })).data.project;
  assert.equal((await req('GET', '/api/projects', { token: u.token })).data.projects[0].id, second.id, 'newest first');
  assert.equal((await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { pinned_projects: [pr.id], pinned_threads: [th.data.chat_id], pinned_scheduled: [sc.data.task_id] } } })).status, 200);
  const list = (await req('GET', '/api/projects', { token: u.token })).data.projects;
  assert.deepEqual([list[0].id, list[0].pinned], [pr.id, true], 'pinned project first');
  assert.equal((await req('GET', `/api/projects/${pr.id}`, { token: u.token })).data.chats[0].pinned, true);
  assert.equal((await req('GET', '/api/scheduled', { token: u.token })).data.tasks[0].pinned, true);
  assert.equal((await req('GET', `/api/scheduled?project_id=${pr.id}`, { token: u.token })).data.tasks.length, 1);
});
