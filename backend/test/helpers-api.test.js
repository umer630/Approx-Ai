// Approx Bot Helpers task API: link keys are scoped and revocable, nothing runs before the person approves, a task can
// use only the person's own clean files it names, retries never create a second task, and usage is attributed to
// Approx Bot.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { one } from '../src/db.js';
after(close);

const H = (key) => ({ authorization: `Bearer ${key}` });
const hreq = (method, p, key, body) => req(method, p, { body, headers: H(key) });

test('Helpers: link, approval gate, scoped files, run, output, idempotency, retry limits, revoke', async () => {
  const u = await makeUser();
  const other = await makeUser();

  // A link with only the document capability; capabilities without a real engine cannot be granted.
  assert.equal((await req('POST', '/api/helpers/links', { token: u.token, body: { name: 'Approx Bot', capabilities: ['code'] } })).status, 400);
  const lk = await req('POST', '/api/helpers/links', { token: u.token, body: { name: 'Approx Bot', capabilities: ['document'] } });
  assert.equal(lk.status, 201, JSON.stringify(lk.data));
  const key = lk.data.key;
  assert.match(key, /^apxh_/);
  const stored = await one('SELECT key_hash, prefix FROM helper_links WHERE id = ?', lk.data.link.id);
  assert.notEqual(stored.key_hash, key, 'only a hash is stored');
  assert.ok(!JSON.stringify((await req('GET', '/api/helpers/links', { token: u.token })).data).includes(key), 'the key is never listed again');

  // The link key is not a session: it cannot read the person's chats, files or settings.
  for (const p of ['/api/chats', '/api/files', '/api/settings', '/api/helpers/tasks']) assert.equal((await req('GET', p, { headers: H(key) })).status, 401, p);
  assert.equal((await hreq('GET', '/api/helpers/v1/capabilities', 'apxh_wrong')).status, 401);

  const mine = (await req('POST', '/api/files', { token: u.token, raw: true, body: 'Quarterly notes: revenue grew.', headers: { 'x-filename': 'notes.txt' } })).data.file;
  const theirs = (await req('POST', '/api/files', { token: other.token, raw: true, body: 'secret', headers: { 'x-filename': 's.txt' } })).data.file;
  const body = (extra = {}) => ({ helper: { id: 'doc-helper', name: 'Document Helper' }, capability: 'document', permissions: { files: [mine.id] }, input: { text: 'Summarise the notes' }, ...extra });

  // Not granted, not available, other people's files.
  assert.equal((await hreq('POST', '/api/helpers/v1/tasks', key, body({ capability: 'research', permissions: { files: [] } }))).data.error?.code ?? 'x', 'capability_not_granted');
  assert.equal((await hreq('POST', '/api/helpers/v1/tasks', key, body({ capability: 'deployment' }))).status, 422);
  assert.equal((await hreq('POST', '/api/helpers/v1/tasks', key, body({ permissions: { files: [theirs.id] } }))).status, 403, 'another person\'s file');

  // Create; a retried create with the same client_task_id returns the same task.
  const c1 = await hreq('POST', '/api/helpers/v1/tasks', key, body({ client_task_id: 'bot-42', parent_task_id: 'bot-root-1' }));
  assert.equal(c1.status, 201, JSON.stringify(c1.data));
  const t = c1.data.task;
  assert.deepEqual([t.status, t.approval_state, t.parent_task_id, t.helper.id, t.permissions.files], ['awaiting_approval', 'pending', 'bot-root-1', 'doc-helper', [mine.id]]);
  const c2 = await hreq('POST', '/api/helpers/v1/tasks', key, body({ client_task_id: 'bot-42' }));
  assert.deepEqual([c2.status, c2.data.task.id, c2.data.duplicate], [200, t.id, true]);
  assert.equal((await one('SELECT COUNT(*) n FROM helper_tasks WHERE link_id = ?', lk.data.link.id)).n, 1);

  // Nothing runs before approval, and a helper cannot approve.
  assert.equal((await hreq('POST', `/api/helpers/v1/tasks/${t.id}/run`, key)).status, 409);
  assert.equal((await hreq('POST', `/api/helpers/tasks/${t.id}/decision`, key, { decision: 'approve' })).status, 401);
  assert.equal((await req('POST', `/api/helpers/tasks/${t.id}/decision`, { token: other.token, body: { decision: 'approve' } })).status, 404, 'only the owner decides');
  const ok = await req('POST', `/api/helpers/tasks/${t.id}/decision`, { token: u.token, body: { decision: 'approve' } });
  assert.equal(ok.data.task.status, 'approved');
  assert.equal((await req('POST', `/api/helpers/tasks/${t.id}/decision`, { token: u.token, body: { decision: 'reject' } })).status, 409, 'decided once');

  // Run: result saved as a document listed in output_refs; usage recorded as Approx Bot's.
  const before = (await one("SELECT COUNT(*) n FROM usage_events WHERE user_id = ? AND source = 'approx-bot:document'", u.id)).n;
  const r1 = await hreq('POST', `/api/helpers/v1/tasks/${t.id}/run`, key);
  assert.equal(r1.data.task.status, 'completed', JSON.stringify(r1.data));
  assert.equal(r1.data.task.output_refs.length, 1);
  assert.equal((await one("SELECT COUNT(*) n FROM usage_events WHERE user_id = ? AND source = 'approx-bot:document'", u.id)).n, before + 1);
  const out = await hreq('GET', `/api/helpers/v1/tasks/${t.id}/output`, key);
  assert.equal(out.data.documents.length, 1);
  assert.ok(out.data.documents[0].content.length > 0);
  assert.equal((await hreq('POST', `/api/helpers/v1/tasks/${t.id}/run`, key)).status, 409, 'a finished task does not run again');
  const logs = (await hreq('GET', `/api/helpers/v1/tasks/${t.id}/logs`, key)).data.logs.map((l) => l.actor);
  assert.ok(logs.includes('person') && logs.includes('approx-ai') && logs.includes('helper:doc-helper'));

  // Failure, retries and the attempt limit: the file is deleted after approval, so every run fails at the scope check.
  const t2 = (await hreq('POST', '/api/helpers/v1/tasks', key, body())).data.task;
  await req('POST', `/api/helpers/tasks/${t2.id}/decision`, { token: u.token, body: { decision: 'approve' } });
  await req('DELETE', `/api/files/${mine.id}`, { token: u.token });
  for (let i = 1; i <= 3; i++) {
    const r = await hreq('POST', `/api/helpers/v1/tasks/${t2.id}/run`, key);
    assert.equal(r.data.task.status, 'failed');
    assert.equal(r.data.task.attempts, i);
    assert.match(r.data.task.error, /file_not_permitted/);
    const rt = await hreq('POST', `/api/helpers/v1/tasks/${t2.id}/retry`, key);
    assert.equal(rt.status, i < 3 ? 200 : 409, `retry ${i}`);
  }

  // Another link cannot see this link's tasks; revoking a link stops its key and its waiting tasks.
  const lk2 = (await req('POST', '/api/helpers/links', { token: u.token, body: { capabilities: ['document'] } })).data;
  assert.equal((await hreq('GET', `/api/helpers/v1/tasks/${t.id}`, lk2.key)).status, 404);
  const t3 = (await hreq('POST', '/api/helpers/v1/tasks', key, body({ permissions: { files: [] } }))).data.task;
  assert.equal((await req('DELETE', `/api/helpers/links/${lk.data.link.id}`, { token: u.token })).status, 200);
  assert.equal((await hreq('GET', `/api/helpers/v1/tasks/${t.id}`, key)).status, 401);
  assert.equal((await req('GET', `/api/helpers/tasks/${t3.id}`, { token: u.token })).data.task.status, 'cancelled');
});
