// Tasks in Chat: document, multi-step and coding tasks run as real steps, one per request, with real timings.
// MOCK: GitHub is a local stand-in API (GITHUB_OAUTH_API_URL) and the model is the dev provider — these verify Approx's
// behaviour (steps, approvals, branch creation request, nothing pushed), not GitHub itself.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, db } from './helpers.js';

const calls = [];
const ghServer = await new Promise((r) => { const s = http.createServer(async (rq, rs) => {
  let b = ''; for await (const c of rq) b += c;
  calls.push(`${rq.method} ${rq.url}`);
  rs.setHeader('content-type', 'application/json');
  if (rq.headers.authorization !== 'Bearer gh-standin-token') { rs.statusCode = 401; return rs.end('{}'); }
  const u = new URL(rq.url, 'http://x').pathname;
  if (u === '/repos/octo/app') return rs.end(JSON.stringify({ full_name: 'octo/app', private: false, default_branch: 'main', language: 'JavaScript', description: 'Demo app' }));
  if (u === '/repos/octo/app/contents/') return rs.end(JSON.stringify([{ name: 'src', type: 'dir' }, { name: 'package.json', type: 'file' }]));
  if (u === '/repos/octo/app/readme') return rs.end(JSON.stringify({ content: Buffer.from('# Demo app\nRun npm test.').toString('base64') }));
  if (u === '/repos/octo/app/issues') return rs.end(JSON.stringify([{ number: 7, title: 'Login button misaligned' }]));
  if (u === '/repos/octo/app/git/ref/heads/main') return rs.end(JSON.stringify({ object: { sha: 'abc1234def5678' } }));
  if (u === '/repos/octo/app/git/refs' && rq.method === 'POST') { const j = JSON.parse(b); rs.statusCode = 201; return rs.end(JSON.stringify({ ref: j.ref })); }
  rs.statusCode = 404; rs.end('{}');
}); s.listen(0, '127.0.0.1', () => r(s)); });
process.env.APPROX_CONNECTOR_KEY ||= 'test-key-123456789';
process.env.GITHUB_OAUTH_API_URL = `http://127.0.0.1:${ghServer.address().port}`;
after(() => { ghServer.close(); return close(); });

const advanceAll = async (u, id, max = 12) => {
  let t; for (let i = 0; i < max; i++) { t = (await req('POST', `/api/tasks/${id}/advance`, { token: u.token })).data.task; if (t.status !== 'running') break; }
  return t;
};

test('document task: draft → saved in Approx Doc → result posted in the chat, with real step timings', async () => {
  const u = await makeUser();
  const chat = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  let r = await req('POST', `/api/chats/${chat.id}/tasks`, { token: u.token, body: { kind: 'document', instruction: 'Write a one-page onboarding guide for new support staff' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.deepEqual(r.data.task.steps.map((s) => s.type), ['think', 'save_doc', 'answer']);
  assert.equal((await req('POST', `/api/chats/${chat.id}/tasks`, { token: u.token, body: { kind: 'document', instruction: 'another one' } })).status, 409, 'one running task per chat');
  const t = await advanceAll(u, r.data.task.id);
  assert.equal(t.status, 'completed', JSON.stringify(t));
  assert.ok(t.doc_id); assert.ok(await db.one('SELECT id FROM documents WHERE id = ? AND user_id = ?', t.doc_id, u.id));
  for (const s of t.steps) { assert.equal(s.status, 'completed'); assert.ok(s.finished_at >= s.started_at); }
  assert.ok(t.elapsed_ms >= 0 && t.finished_at);
  const msgs = await db.all("SELECT role, content FROM messages WHERE chat_id = ? ORDER BY created_at", chat.id);
  assert.match(msgs[0].content, /^Task: Write a one-page/); assert.equal(msgs.at(-1).role, 'assistant');
  const full = (await req('GET', `/api/tasks/${t.id}`, { token: u.token })).data;
  assert.ok(full.activity.length >= 3 && full.activity.every((a) => a.status === 'completed' && a.duration_ms >= 0));
  // Another account cannot see or drive it.
  const o = await makeUser();
  assert.equal((await req('GET', `/api/tasks/${t.id}`, { token: o.token })).status, 404);
  assert.equal((await req('POST', `/api/tasks/${t.id}/advance`, { token: o.token })).status, 404);
});

test('multi-step task: planned, then run; cancel stops it', async () => {
  const u = await makeUser();
  const chat = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const r = await req('POST', `/api/chats/${chat.id}/tasks`, { token: u.token, body: { instruction: 'Compare three ways to back up a laptop and recommend one' } });
  assert.equal(r.data.task.kind, 'multi');
  let t = (await req('POST', `/api/tasks/${r.data.task.id}/advance`, { token: u.token })).data.task;
  assert.ok(t.steps.length >= 3 && t.steps[0].status === 'completed' && t.steps.at(-1).type === 'answer');
  t = (await req('POST', `/api/tasks/${t.id}/cancel`, { token: u.token })).data.task;
  assert.equal(t.status, 'cancelled'); assert.ok(t.steps.some((s) => s.status === 'cancelled'));
  t = (await req('POST', `/api/tasks/${t.id}/advance`, { token: u.token })).data.task;
  assert.equal(t.status, 'cancelled', 'a cancelled task never runs again');
});

test('coding task: needs GitHub; reads the repo; branch only after approval; never pushes', async () => {
  const u = await makeUser();
  const chat = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  let r = await req('POST', `/api/chats/${chat.id}/tasks`, { token: u.token, body: { kind: 'code', repo: 'octo/app', instruction: 'Fix the misaligned login button' } });
  assert.equal(r.status, 409); assert.equal(r.data.error.code, 'github_not_connected');
  assert.equal((await req('POST', `/api/chats/${chat.id}/tasks`, { token: u.token, body: { kind: 'code', repo: 'not a repo', instruction: 'x y z' } })).status, 400);
  const { seal } = await import('../src/connectors.js');
  await db.run("INSERT INTO connector_accounts (id,user_id,connector_id,status,token_enc,created_at) VALUES (?,?,'github','connected',?,?)", 'ca_t', u.id, seal('gh-standin-token'), Date.now());
  r = await req('POST', `/api/chats/${chat.id}/tasks`, { token: u.token, body: { kind: 'code', repo: 'octo/app', instruction: 'Fix the misaligned login button' } });
  assert.equal(r.status, 201); assert.match(r.data.task.branch, /^approx\/task-/);
  let t = await advanceAll(u, r.data.task.id);
  assert.equal(t.status, 'waiting_approval'); assert.ok(t.approval_id);
  assert.match(t.steps[0].preview, /octo\/app.*default branch main/s); assert.match(t.steps[0].preview, /#7 Login button misaligned/);
  assert.ok(!calls.some((c) => c.startsWith('POST')), 'nothing written before approval');
  assert.equal((await req('POST', `/api/tasks/${t.id}/resume`, { token: u.token })).status, 409, 'cannot resume while pending');
  // Approve through the normal approvals endpoint, then resume.
  const csrfless = await req('POST', `/api/tool-approvals/${t.approval_id}`, { token: u.token, body: { decision: 'approve' } });
  assert.equal(csrfless.status, 200, JSON.stringify(csrfless.data));
  await req('POST', `/api/tasks/${t.id}/resume`, { token: u.token });
  t = await advanceAll(u, t.id);
  assert.equal(t.status, 'completed', JSON.stringify(t.steps));
  const post = calls.filter((c) => c.startsWith('POST'));
  assert.deepEqual(post, ['POST /repos/octo/app/git/refs'], 'only the branch ref was created — no commits, pushes or merges');
  assert.match(t.steps.find((s) => s.type === 'create_branch').preview, /Nothing was committed, pushed or merged/);
});

test('coding task: Blocked tool level never touches GitHub', async () => {
  const u = await makeUser();
  const chat = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const { seal } = await import('../src/connectors.js');
  await db.run("INSERT INTO connector_accounts (id,user_id,connector_id,status,token_enc,created_at) VALUES (?,?,'github','connected',?,?)", 'ca_b', u.id, seal('gh-standin-token'), Date.now());
  await db.run("INSERT INTO tool_permissions (user_id,connector_key,tool,level,updated_at) VALUES (?,'github','create_branch','blocked',?)", u.id, Date.now());
  const before = calls.filter((c) => c.startsWith('POST')).length;
  const r = await req('POST', `/api/chats/${chat.id}/tasks`, { token: u.token, body: { kind: 'code', repo: 'octo/app', instruction: 'Refactor the header' } });
  const t = await advanceAll(u, r.data.task.id);
  assert.equal(t.status, 'completed');
  assert.equal(t.steps.find((s) => s.type === 'create_branch').status, 'skipped');
  assert.equal(calls.filter((c) => c.startsWith('POST')).length, before, 'blocked → no write request at all');
});
