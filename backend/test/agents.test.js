// Custom agents (preparation pipeline, permissions, approvals, audit, orchestration), the Live Activity / token usage
// record, and the Google Meet integration (OAuth, link validation, conference records, transcripts, summary).
// MOCK: the text model, Google OAuth and the Meet REST API are local stand-ins with the real services' request and
// response shapes (no open internet here). They prove the server's logic, not that Google accepted anything.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, parseSse, db, BASE } from './helpers.js';

const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const readBody = async (rq) => { const b = []; for await (const c of rq) b.push(c); return Buffer.concat(b).toString(); };

let modelMode = 'ok'; let reportUsage = true;
const INSTR = 'You are a mathematics tutor. '.repeat(20);
const model = await serve(async (rq, rs) => {
  const b = await readBody(rq);
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  const msgs = JSON.parse(b).messages; const sys = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  let reply = 'Here is a complete, careful answer: 2 + 2 = 4, because adding two and two gives four. Checked twice.';
  if (modelMode === 'sim') reply = '[Development simulator] not a real model';
  else if (sys.includes('AGENT_PREP_PURPOSE_JSON')) reply = JSON.stringify({ domain: 'mathematics', goals: ['teach algebra'], audience: 'students', deliverables: ['worked solutions'], out_of_scope: ['medical'], tone: 'patient' });
  else if (sys.includes('AGENT_PREP_INSTRUCTIONS')) reply = INSTR;
  else if (sys.includes('AGENT_PREP_KNOWLEDGE_JSON')) reply = JSON.stringify({ concepts: [{ term: 'equation', explanation: 'two equal expressions' }], practices: ['show steps'] });
  else if (sys.includes('AGENT_PREP_TESTS_JSON')) reply = JSON.stringify({ tasks: [{ task: 'Solve x+2=5', criteria: 'x=3' }, { task: 'Explain fractions', criteria: 'clear' }, { task: 'Add 2 and 2', criteria: '4' }] });
  else if (sys.includes('AGENT_PREP_EVAL_JSON')) reply = JSON.stringify({ score: 4, reason: 'Correct and clear.' });
  else if (sys.includes('MEETING_SUMMARY_JSON')) reply = JSON.stringify({ summary: 'The team agreed to ship on Friday.', decisions: ['Ship Friday'], action_items: [{ owner: 'Sara', task: 'Write release notes', due: 'Thursday' }] });
  rs.setHeader('content-type', 'text/event-stream');
  rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
  if (reportUsage) rs.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 20 } } })}\n\n`);
  rs.end('data: [DONE]\n\n');
});

// Google OAuth + userinfo + revoke + Meet REST API v2 stand-in.
const seen = { revoked: [], refreshed: 0, auth: [] };
let meetMode = 'ok';
const google = await serve(async (rq, rs) => {
  const b = await readBody(rq); const u = new URL(rq.url, 'http://x');
  rs.setHeader('content-type', 'application/json');
  if (u.pathname === '/token') {
    const f = new URLSearchParams(b);
    if (f.get('grant_type') === 'authorization_code') {
      assert.ok(f.get('code_verifier'), 'PKCE verifier sent'); assert.equal(f.get('redirect_uri'), 'https://approx.test/api/connectors/oauth/callback');
      return rs.end(JSON.stringify({ access_token: 'ya29.access-1', refresh_token: '1//refresh-1', expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/meetings.space.readonly' }));
    }
    seen.refreshed++;
    if (f.get('refresh_token') === '1//refresh-1' && meetMode !== 'refresh_refused') return rs.end(JSON.stringify({ access_token: 'ya29.access-2', expires_in: 3600 }));
    rs.statusCode = 400; return rs.end('{"error":"invalid_grant"}');
  }
  if (u.pathname === '/userinfo') return rs.end(JSON.stringify({ email: 'person@example.com' }));
  if (u.pathname === '/revoke') { seen.revoked.push(new URLSearchParams(b).get('token')); return rs.end('{}'); }
  seen.auth.push(rq.headers.authorization);
  if (!/^Bearer ya29\./.test(rq.headers.authorization || '')) { rs.statusCode = 401; return rs.end('{}'); }
  if (meetMode === 'disabled') { rs.statusCode = 403; return rs.end(JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Google Meet REST API has not been used in project 675179225441 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/meet.googleapis.com/overview?project=675179225441 then retry.', details: [{ reason: 'SERVICE_DISABLED' }] } })); }
  if (meetMode === 'forbidden') { rs.statusCode = 403; return rs.end(JSON.stringify({ error: { message: 'Permission denied' } })); }
  const p = u.pathname.replace(/^\/v2\//, '');
  if (p === 'spaces/abc-defg-hij') return rs.end(JSON.stringify({ name: 'spaces/SPACE1', meetingUri: 'https://meet.google.com/abc-defg-hij', meetingCode: 'abc-defg-hij' }));
  if (p.startsWith('spaces/')) { rs.statusCode = 404; return rs.end('{}'); }
  if (p === 'conferenceRecords') {
    if (u.searchParams.get('filter')?.includes('abc-defg-hij')) return rs.end(JSON.stringify({ conferenceRecords: [{ name: 'conferenceRecords/CR1', startTime: '2026-12-01T10:00:00Z', endTime: '2026-12-01T11:00:00Z', space: 'spaces/SPACE1' }] }));
    return rs.end(JSON.stringify({ conferenceRecords: [] }));
  }
  if (p === 'conferenceRecords/CR1/participants') return rs.end(JSON.stringify({ participants: [{ name: 'conferenceRecords/CR1/participants/P1', signedinUser: { displayName: 'Sara' } }, { name: 'conferenceRecords/CR1/participants/P2', anonymousUser: { displayName: 'Guest' } }] }));
  if (p === 'conferenceRecords/CR1/transcripts') return rs.end(JSON.stringify({ transcripts: [{ name: 'conferenceRecords/CR1/transcripts/T1', state: 'FILE_GENERATED' }] }));
  if (p === 'conferenceRecords/CR1/recordings') return rs.end(JSON.stringify({ recordings: [] }));
  if (p === 'conferenceRecords/CR1/transcripts/T1/entries') {
    if (!u.searchParams.get('pageToken')) return rs.end(JSON.stringify({ transcriptEntries: [{ participant: 'conferenceRecords/CR1/participants/P1', text: 'Let us ship on Friday.' }], nextPageToken: 'n2' }));
    return rs.end(JSON.stringify({ transcriptEntries: [{ participant: 'conferenceRecords/CR1/participants/P2', text: 'Sara will write release notes by Thursday.' }] }));
  }
  rs.statusCode = 404; rs.end('{}');
});
const G = `http://127.0.0.1:${google.address().port}`;
Object.assign(process.env, {
  GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}`,
  APPROX_CONNECTOR_KEY: 'test-connector-key-0123456789',
  GOOGLE_CLIENT_ID: 'gid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'gsecret', GOOGLE_REDIRECT_URI: 'https://approx.test/api/connectors/oauth/callback',
  GOOGLE_OAUTH_AUTHORIZE_URL: `${G}/authorize`, GOOGLE_OAUTH_TOKEN_URL: `${G}/token`, GOOGLE_OAUTH_TEST_URL: `${G}/userinfo`, GOOGLE_OAUTH_REVOKE_URL: `${G}/revoke`,
  MEET_API_URL: `${G}/v2`,
});
after(() => { model.close(); google.close(); close(); });

// Point the person's default model at the stand-in (the dev simulator is rejected as "not a real model").
const realUser = async () => { const u = await makeUser(); await db.run("INSERT INTO settings (user_id, default_model) VALUES (?, 'gaga-1.5') ON CONFLICT(user_id) DO UPDATE SET default_model = 'gaga-1.5'", u.id); return u; };
const mkAgent = (u, body) => req('POST', '/api/agents', { token: u.token, body: { name: 'Math Tutor', type: 'mathematics', purpose: 'Teach algebra step by step to students.', ...body } });
async function prepareFully(u, id) {
  let a;
  for (let i = 0; i < 40; i++) {
    a = (await req('POST', `/api/agents/${id}/prepare`, { token: u.token })).data.agent;
    if (['ready', 'needs_attention', 'failed'].includes(a.status)) return a;
  }
  return a;
}

test('agents: create validates input, saves immediately with type icon, safe default permissions and its own identity', async () => {
  const u = await realUser();
  assert.equal((await mkAgent(u, { type: 'wizard' })).status, 400);
  assert.equal((await mkAgent(u, { purpose: 'short' })).status, 400);
  assert.equal((await mkAgent(u, { name: '' })).status, 400);
  const r = await mkAgent(u);
  assert.equal(r.status, 201);
  const a = r.data.agent;
  assert.match(a.id, /^agt_/); assert.equal(a.status, 'creating'); assert.equal(a.icon, 'sigma');
  for (const k of ['connectors', 'calendar', 'meetings', 'meeting_speak', 'write_files', 'execute_code']) assert.notEqual(a.permissions[k], 'on', `${k} is never on by default`);
  assert.equal(a.prep.stages.length, 8);
  const list = (await req('GET', '/api/agents', { token: u.token })).data.agents;
  assert.equal(list[0].id, a.id, 'appears in the list at once');
  const c = await mkAgent(u, { type: 'custom', custom_type: 'Poetry Coach', name: 'Muse' });
  assert.equal(c.data.agent.custom_type, 'Poetry Coach');
  const other = await makeUser();
  assert.equal((await req('GET', `/api/agents/${a.id}`, { token: other.token })).status, 404, 'owner-scoped');
  assert.equal((await req('POST', `/api/agents/${a.id}/prepare`, { token: other.token })).status, 404);
});

test('agents: preparation runs the 8 real stages (resumable), records activity + token usage, then the agent chats with its own identity', async () => {
  const u = await realUser();
  const a0 = (await mkAgent(u)).data.agent;
  const a = await prepareFully(u, a0.id);
  assert.equal(a.status, 'ready', JSON.stringify(a.prep));
  assert.ok(a.prep.stages.every((s) => s.status === 'completed'), JSON.stringify(a.prep.stages));
  assert.ok(a.instructions.length > 200); assert.ok(a.chat_id); assert.ok(a.evaluation.tests?.length >= 1 || a.evaluation.passed >= 1, JSON.stringify(a.evaluation));
  const ev = (await req('GET', `/api/activity/tasks/${a.prep.task_id}`, { token: u.token })).data.events;
  assert.ok(ev.length >= 8, 'every stage is a recorded activity');
  assert.ok(ev.some((e) => e.token_usage?.input_tokens === 120 && e.token_usage.output_tokens === 30 && e.token_usage.total_tokens === 150), 'real provider usage is stored');
  assert.ok(ev.every((e) => !JSON.stringify(e).includes('test-only')), 'no keys in activity');
  // Chat in the agent's own conversation.
  const s = parseSse((await req('POST', `/api/chats/${a.chat_id}/messages`, { token: u.token, body: { content: 'What is 2+2?' } })).data);
  const route = s.find((e) => e.event === 'route').data;
  assert.equal(route.agent_id, a.id); assert.ok(route.task_id);
  const done = s.find((e) => e.event === 'done').data;
  assert.equal(done.token_usage.input_tokens, 120); assert.equal(done.token_usage.cached_tokens, 20); assert.equal(done.token_usage_status, 'reported');
  assert.ok(s.some((e) => e.event === 'activity' && e.data.activity_type === 'responding'));
  const msgs = (await req('GET', `/api/chats/${a.chat_id}`, { token: u.token })).data.messages;
  assert.equal(msgs.at(-1).usage.total_tokens, 150, 'usage persisted with the reply');
  const acts = (await req('GET', `/api/agents/${a.id}/actions`, { token: u.token })).data.actions;
  assert.ok(acts.some((x) => x.action === 'chat.task'), 'agent tasks are audited');
});

test('token usage: when the provider reports none, the reply says "unavailable" — nothing is estimated', async () => {
  const u = await realUser(); reportUsage = false;
  try {
    const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
    const s = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'hello there' } })).data);
    const done = s.find((e) => e.event === 'done').data;
    assert.equal(done.token_usage, null); assert.equal(done.token_usage_status, 'unavailable');
    const m = (await req('GET', `/api/chats/${c.id}`, { token: u.token })).data.messages.at(-1);
    assert.equal(m.usage.unavailable, true);
  } finally { reportUsage = true; }
});

test('agents: preparation fails honestly when no real model answers, keeps the reason, and Retry resumes', async () => {
  const u = await realUser();
  const a0 = (await mkAgent(u)).data.agent;
  modelMode = 'sim';
  let a;
  try { a = await prepareFully(u, a0.id); } finally { modelMode = 'ok'; }
  assert.equal(a.status, 'failed'); assert.match(a.prep.error, /simulator|real model/i);
  assert.equal(a.chat_id, null, 'no chat until the agent is prepared');
  const r = await req('POST', `/api/agents/${a.id}/retry`, { token: u.token, body: {} });
  assert.equal(r.status, 200); assert.equal(r.data.agent.status, 'preparing');
  assert.equal((await prepareFully(u, a.id)).status, 'ready');
});

test('agents: rename, disable (chat refused), permission clamping, connector approval gate, delete', async () => {
  const u = await realUser();
  const a = await prepareFully(u, (await mkAgent(u)).data.agent.id);
  let r = await req('PATCH', `/api/agents/${a.id}`, { token: u.token, body: { name: 'Algebra Tutor', permissions: { execute_code: 'on', web_research: 'off', meetings: 'on' } } });
  assert.equal(r.status, 200); assert.equal(r.data.agent.name, 'Algebra Tutor');
  assert.equal(r.data.agent.permissions.execute_code, 'ask', 'sensitive permissions are never unrestricted');
  assert.equal(r.data.agent.permissions.meetings, 'ask');
  assert.equal(r.data.agent.permissions.web_research, 'off');
  // research refused by permission
  let s = await req('POST', `/api/chats/${a.chat_id}/messages`, { token: u.token, body: { content: 'look this up', tool: 'research' } });
  assert.equal(s.status, 403);
  // a connector in the agent's chat needs explicit approval first
  await db.run('INSERT INTO chat_connectors (chat_id,user_id,connector_key,created_at) VALUES (?,?,?,?)', a.chat_id, u.id, 'google-drive', Date.now());
  await req('PATCH', `/api/agents/${a.id}`, { token: u.token, body: { permissions: { connectors: 'ask' } } });
  s = await req('POST', `/api/chats/${a.chat_id}/messages`, { token: u.token, body: { content: 'read my drive' } });
  let sev = parseSse(s.data);
  const apEv = sev.find((e) => e.event === 'approval')?.data; const errEv = sev.find((e) => e.event === 'error')?.data;
  assert.equal(errEv?.code, 'approval_required', JSON.stringify(sev).slice(0, 300)); const apId = apEv.approval_id; assert.equal(errEv.approval_id, apId);
  assert.ok(!sev.some((e) => e.event === 'done'), 'nothing runs before approval');
  const pend = (await req('GET', '/api/agent-approvals', { token: u.token })).data.approvals;
  assert.ok(pend.some((x) => x.id === apId));
  assert.equal((await req('POST', `/api/agent-approvals/${apId}`, { token: u.token, body: { decision: 'approve' } })).data.status, 'approved');
  s = await req('POST', `/api/chats/${a.chat_id}/messages`, { token: u.token, body: { content: 'read my drive', approval_id: apId } });
  sev = parseSse(s.data); assert.ok(sev.some((e) => e.event === 'done'), JSON.stringify(sev).slice(0, 300));
  const acts = (await req('GET', `/api/agents/${a.id}/actions`, { token: u.token })).data.actions;
  assert.ok(acts.some((x) => x.id === apId && x.status === 'used'), 'an approval is used once');
  await db.run('DELETE FROM chat_connectors WHERE chat_id = ?', a.chat_id);
  // disable
  await req('PATCH', `/api/agents/${a.id}`, { token: u.token, body: { disabled: true } });
  s = await req('POST', `/api/chats/${a.chat_id}/messages`, { token: u.token, body: { content: 'hi' } });
  assert.equal(s.status, 403);
  // delete removes the agent and its chat
  assert.equal((await req('DELETE', `/api/agents/${a.id}`, { token: u.token })).status, 200);
  assert.equal((await req('GET', `/api/agents/${a.id}`, { token: u.token })).status, 404);
  assert.equal((await req('GET', `/api/chats/${a.chat_id}`, { token: u.token })).status, 404);
});

test('orchestration: two agents in sequence hand off, then the orchestrator synthesises', async () => {
  const u = await realUser();
  const a = await prepareFully(u, (await mkAgent(u)).data.agent.id);
  const b = await prepareFully(u, (await mkAgent(u, { name: 'Researcher', type: 'research', purpose: 'Find and compare sources on a topic.' })).data.agent.id);
  const w = (await req('POST', '/api/agent-workflows', { token: u.token, body: { task: 'Explain 2+2', agent_ids: [a.id, b.id], mode: 'sequential' } })).data.workflow;
  assert.equal(w.steps.length, 3);
  let wf;
  for (let i = 0; i < 6; i++) { wf = (await req('POST', `/api/agent-workflows/${w.id}/advance`, { token: u.token })).data.workflow; if (wf.status !== 'running') break; }
  assert.equal(wf.status, 'completed', JSON.stringify(wf));
  assert.ok(wf.result);
});

// ------------------------------------------------------------------ Google Meet
async function connectMeet(u) {
  const st = await req('GET', '/api/meet/status', { token: u.token });
  assert.equal(st.data.configured, true); assert.equal(st.data.account, null);
  assert.equal(st.data.capabilities.google_account_connected.available, false);
  const start = (await req('POST', '/api/connectors/google-meet/connect', { token: u.token })).data;
  const au = new URL(start.authorize_url);
  assert.equal(au.searchParams.get('scope'), 'openid email https://www.googleapis.com/auth/meetings.space.readonly', 'minimal scopes');
  assert.equal(au.searchParams.get('redirect_uri'), 'https://approx.test/api/connectors/oauth/callback');
  assert.equal(au.searchParams.get('access_type'), 'offline'); assert.equal(au.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(!start.authorize_url.includes('gsecret'), 'the client secret never reaches the browser');
  const cb = await fetch(`${BASE}/api/connectors/oauth/callback?code=c1&state=${au.searchParams.get('state')}`, { redirect: 'manual' });
  assert.equal(cb.headers.get('location'), '/#/settings/meet?connected=google-meet');
}

test('meet: link validation accepts only real Meet links and codes', async () => {
  const u = await realUser();
  for (const ok of ['https://meet.google.com/abc-defg-hij', 'meet.google.com/abc-defg-hij?authuser=0', 'ABC-DEFG-HIJ']) assert.equal((await req('POST', '/api/meetings/validate', { token: u.token, body: { url: ok } })).data.code, 'abc-defg-hij', ok);
  for (const badUrl of ['https://evil.com/abc-defg-hij', 'https://meet.google.com.evil.com/abc-defg-hij', 'https://meet.google.com/abcdefghij', 'javascript:alert(1)', '']) assert.equal((await req('POST', '/api/meetings/validate', { token: u.token, body: { url: badUrl } })).status, 400, badUrl);
});

test('meet: OAuth connect → test connection → link → sync → assistant controls (consent) → summary saved in Work + agent chat → disconnect revokes', async () => {
  const u = await realUser();
  await connectMeet(u);
  const row = await db.one("SELECT * FROM connector_accounts WHERE user_id = ? AND connector_id = 'google-meet'", u.id);
  assert.ok(!row.token_enc.includes('ya29'), 'tokens stored encrypted');
  let st = (await req('GET', '/api/meet/status', { token: u.token })).data;
  assert.equal(st.account.email, 'person@example.com');
  assert.equal(st.capabilities.google_account_connected.available, true);
  assert.equal(st.capabilities.meeting_assistant_available.available, false, 'not available until Test Connection passes');
  assert.equal(st.capabilities.live_audio_available.available, false);
  assert.equal(st.capabilities.live_speaking_available.available, false);
  assert.ok(!JSON.stringify(st).includes('ya29') && !JSON.stringify(st).includes('refresh-1'), 'no tokens in responses');
  assert.equal((await req('POST', '/api/meet/test', { token: u.token })).data.ok, true);
  st = (await req('GET', '/api/meet/status', { token: u.token })).data;
  assert.equal(st.capabilities.meeting_assistant_available.available, true);

  const agent = await prepareFully(u, (await mkAgent(u, { name: 'Scribe', type: 'meeting', purpose: 'Take notes and list action items for meetings.' })).data.agent.id);
  let m = (await req('POST', '/api/meetings', { token: u.token, body: { url: 'https://meet.google.com/abc-defg-hij', agent_id: agent.id, title: 'Release sync' } }));
  assert.equal(m.status, 201, JSON.stringify(m.data)); m = m.data.meeting;
  assert.equal(m.space_name, 'spaces/SPACE1'); assert.equal(m.agent.id, agent.id);
  assert.equal(m.controls.mute, false); assert.equal(m.controls.allow_speak, false, 'speaking controls are never offered');
  // start needs consent
  assert.equal((await req('POST', `/api/meetings/${m.id}/assistant`, { token: u.token, body: { action: 'start' } })).data.error.code, 'consent_required');
  m = (await req('POST', `/api/meetings/${m.id}/assistant`, { token: u.token, body: { action: 'start', consent: true } })).data.meeting;
  // the stand-in conference has ended → status ended after sync
  assert.equal(m.status, 'ended'); assert.ok(m.consent_at);
  assert.equal(m.participants.length, 2); assert.equal(m.transcript_status, 'available'); assert.equal(m.transcript_entries, 2, 'pagination followed');
  assert.equal((await req('POST', `/api/meetings/${m.id}/assistant`, { token: u.token, body: { action: 'pause' } })).status, 409, 'cannot pause an ended meeting');
  const sum = await req('POST', `/api/meetings/${m.id}/summarize`, { token: u.token });
  assert.equal(sum.status, 200, JSON.stringify(sum.data));
  m = sum.data.meeting;
  assert.equal(m.status, 'summarized'); assert.deepEqual(m.decisions, ['Ship Friday']); assert.equal(m.action_items[0].owner, 'Sara');
  assert.equal(sum.data.token_usage.total_tokens, 150);
  const art = await db.one('SELECT * FROM artifacts WHERE id = ?', m.artifact_id);
  assert.equal(art.kind, 'markdown');
  assert.equal(m.chat_id, agent.chat_id, 'the report continues in the agent’s own chat');
  const msgs = (await req('GET', `/api/chats/${agent.chat_id}`, { token: u.token })).data.messages;
  assert.match(msgs.at(-1).content, /Write release notes/);
  st = (await req('GET', '/api/meet/status', { token: u.token })).data;
  assert.equal(st.capabilities.transcript_available.available, true);
  // other users cannot see it
  const other = await makeUser();
  assert.equal((await req('GET', `/api/meetings/${m.id}`, { token: other.token })).status, 404);
  // disconnect revokes at Google and deletes the tokens
  const d = await req('DELETE', '/api/connectors/google-meet', { token: u.token });
  assert.equal(d.data.revoked, true); assert.equal(seen.revoked.at(-1), '1//refresh-1');
  assert.equal(await db.one("SELECT 1 x FROM connector_accounts WHERE user_id = ? AND connector_id = 'google-meet'", u.id), undefined);
});

test('meet: expired tokens are refreshed server-side; a refused refresh marks the account for reconnect; 403 is explained', async () => {
  const u = await realUser();
  await connectMeet(u);
  await db.run("UPDATE connector_accounts SET expires_at = 1 WHERE user_id = ? AND connector_id = 'google-meet'", u.id);
  const before = seen.refreshed;
  assert.equal((await req('POST', '/api/meet/test', { token: u.token })).data.ok, true);
  assert.equal(seen.refreshed, before + 1); assert.equal(seen.auth.at(-1), 'Bearer ya29.access-2');
  meetMode = 'forbidden';
  try {
    const t = (await req('POST', '/api/meet/test', { token: u.token })).data;
    assert.equal(t.ok, false); assert.equal(t.error, 'meet_forbidden');
    assert.equal((await req('GET', '/api/meet/status', { token: u.token })).data.capabilities.meeting_assistant_available.available, false, 'a failed test turns the capability off');
  } finally { meetMode = 'ok'; }
  await db.run("UPDATE connector_accounts SET expires_at = 1 WHERE user_id = ? AND connector_id = 'google-meet'", u.id);
  meetMode = 'refresh_refused';
  try { assert.equal((await req('POST', '/api/meet/test', { token: u.token })).data.ok, false); } finally { meetMode = 'ok'; }
  const st = (await req('GET', '/api/meet/status', { token: u.token })).data;
  assert.equal(st.account.status, 'expired'); assert.equal(st.capabilities.google_account_connected.available, false);
});

test('meet: Meet REST API disabled in the Cloud project → a plain "enable the API" message; linking a meeting still works', async () => {
  const u = await realUser();
  await connectMeet(u);
  meetMode = 'disabled';
  try {
    const t = (await req('POST', '/api/meet/test', { token: u.token })).data;
    assert.equal(t.ok, false); assert.equal(t.error, 'meet_api_disabled');
    const r = await req('POST', '/api/meetings', { token: u.token, body: { url: 'https://meet.google.com/abc-defg-hij' } });
    assert.equal(r.status, 201, 'the meeting is still saved');
    assert.match(r.data.meeting.error, /Google Meet REST API is turned off in the Google Cloud project 675179225441/);
    assert.match(r.data.meeting.error, /Opening meetings in Google Meet works without it/);
    assert.equal(r.data.meeting.meet_url, 'https://meet.google.com/abc-defg-hij');
  } finally { meetMode = 'ok'; }
});

test('meet: an agent without the meetings permission cannot be attached; summary needs a transcript', async () => {
  const u = await realUser();
  const a = (await mkAgent(u, { name: 'Coder', type: 'developer', purpose: 'Write and review code for web apps.' })).data.agent;
  await req('PATCH', `/api/agents/${a.id}`, { token: u.token, body: { permissions: { meetings: 'off' } } });
  const r = await req('POST', '/api/meetings', { token: u.token, body: { url: 'abc-defg-hij', agent_id: a.id } });
  assert.equal(r.status, 403);
  const m = (await req('POST', '/api/meetings', { token: u.token, body: { url: 'xyz-abcd-efg' } })).data.meeting;
  assert.match(m.error, /Connect your Google account/);
  assert.equal((await req('POST', `/api/meetings/${m.id}/summarize`, { token: u.token })).status, 404, 'not connected → clear error');
});

test('meet: transcript with speakers, date and duration; questions answered only from the transcript; missing transcript explained', async () => {
  const u = await realUser();
  // Forged / missing OAuth state is refused and connects nothing.
  const forged = await fetch(`${BASE}/api/connectors/oauth/callback?code=c1&state=forged-state`, { redirect: 'manual' });
  assert.match(forged.headers.get('location') || '', /error/); assert.ok(!(await db.one("SELECT id FROM connector_accounts WHERE user_id = ? AND connector_id = 'google-meet'", u.id)));
  await connectMeet(u);
  let m = (await req('POST', '/api/meetings', { token: u.token, body: { url: 'https://meet.google.com/abc-defg-hij', title: 'Planning' } })).data.meeting;
  m = (await req('POST', `/api/meetings/${m.id}/sync`, { token: u.token })).data.meeting;
  assert.equal(m.conference_start, Date.parse('2026-12-01T10:00:00Z')); assert.equal(m.duration_ms, 3600_000, 'duration from the conference record');
  const tx = (await req('GET', `/api/meetings/${m.id}/transcript`, { token: u.token })).data;
  assert.equal(tx.available, true); assert.equal(tx.entries.length, 2);
  assert.deepEqual(tx.entries.map((e) => e.speaker), ['Sara', tx.entries[1].speaker]); assert.match(tx.entries[1].text, /release notes/);
  const ask = await req('POST', `/api/meetings/${m.id}/ask`, { token: u.token, body: { question: 'Who writes the release notes?' } });
  assert.equal(ask.status, 200, JSON.stringify(ask.data)); assert.equal(ask.data.entries_used, 2); assert.ok(ask.data.answer.length > 0);
  // Not yours → 404; no session → 401.
  const o = await realUser();
  assert.equal((await req('GET', `/api/meetings/${m.id}/transcript`, { token: o.token })).status, 404);
  assert.equal((await req('POST', `/api/meetings/${m.id}/ask`, { token: o.token, body: { question: 'x?' } })).status, 404);
  assert.equal((await req('GET', `/api/meetings/${m.id}/transcript`)).status, 401);
  // A meeting that has not happened: no transcript, an honest reason, nothing invented.
  const m2 = (await req('POST', '/api/meetings', { token: u.token, body: { url: 'https://meet.google.com/xyz-abcd-efg', title: 'Later' } }));
  assert.equal(m2.status, 201);
  {
    const t2 = (await req('GET', `/api/meetings/${m2.data.meeting.id}/transcript`, { token: u.token })).data;
    assert.equal(t2.available, false); assert.deepEqual(t2.entries, []); assert.match(t2.reason, /not taken place|cannot see/);
    const a2 = await req('POST', `/api/meetings/${m2.data.meeting.id}/ask`, { token: u.token, body: { question: 'What was decided?' } });
    assert.equal(a2.status, 409); assert.equal(a2.data.error.code, 'transcript_unavailable');
  }
  // Empty list for a new account.
  assert.deepEqual((await req('GET', '/api/meetings', { token: o.token })).data.meetings, []);
});

test('health reports which integrations have server credentials — booleans only, no secrets', async () => {
  const r = await req('GET', '/api/health');
  assert.equal(typeof r.data.integrations.google, 'boolean'); assert.equal(r.data.integrations.google, true);
  assert.equal(typeof r.data.integrations.connector_encryption, 'boolean');
  assert.ok(!/gsecret|gid\.apps|test-key/.test(JSON.stringify(r.data)), 'no client ids, secrets or keys');
});
