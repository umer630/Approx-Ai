// Every built-in connector tool against a local stand-in of each provider's REST API: real HTTP requests with the
// bearer token, correct endpoints and parameters, empty results, expired token (401), permission denied (403), and the
// approval rules (write tools default to Needs approval; Blocked tools never execute).
// MOCK: the provider APIs are local stand-ins — this verifies Approx's requests and handling, not Google/GitHub/Slack.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, db } from './helpers.js';

let mode = 'ok'; const seen = [];
const api = await new Promise((r) => { const s = http.createServer(async (rq, rs) => {
  let b = ''; for await (const c of rq) b += c;
  const u = new URL(rq.url, 'http://x'); seen.push({ method: rq.method, path: u.pathname, q: Object.fromEntries(u.searchParams), body: b, auth: rq.headers.authorization });
  rs.setHeader('content-type', 'application/json');
  if (rq.headers.authorization !== 'Bearer tok-1' || mode === 'expired') { rs.statusCode = 401; return rs.end('{}'); }
  if (mode === 'forbidden') { rs.statusCode = 403; return rs.end('{}'); }
  const empty = mode === 'empty'; const p = u.pathname;
  const J = (x) => rs.end(JSON.stringify(x));
  // Drive
  if (p === '/drive/v3/files') return J({ files: empty ? [] : [{ id: 'f1', name: 'Plan', mimeType: 'application/vnd.google-apps.document' }] });
  if (p === '/drive/v3/files/f1' && !u.searchParams.get('alt')) return J({ id: 'f1', name: 'Plan', mimeType: 'application/vnd.google-apps.document', size: '10' });
  if (p === '/drive/v3/files/f1/export') { rs.setHeader('content-type', 'text/plain'); return rs.end('Plan text from Drive'); }
  if (p === '/drive/v3/files/img') return J({ id: 'img', name: 'photo.png', mimeType: 'image/png', size: '9' });
  // Gmail
  if (p === '/gmail/v1/users/me/messages') return J(empty ? {} : { messages: [{ id: 'm1' }] });
  if (p === '/gmail/v1/users/me/messages/m1') return J({ threadId: 't1', snippet: 'Hello', payload: { headers: [{ name: 'From', value: 'Ana <ana@example.com>' }, { name: 'Subject', value: 'Budget' }, { name: 'Date', value: 'Mon, 1 Dec 2026' }] } });
  if (p === '/gmail/v1/users/me/threads/t1') return J({ messages: [{ payload: { headers: [{ name: 'From', value: 'Ana' }, { name: 'Subject', value: 'Budget' }], mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: Buffer.from('Budget is approved.').toString('base64url') } }] } }] });
  // Calendar
  if (p === '/calendar/v3/calendars/primary/events') return J({ items: empty ? [] : [{ summary: 'Standup', start: { dateTime: '2026-12-05T09:00:00Z' }, end: { dateTime: '2026-12-05T09:15:00Z' } }] });
  if (p === '/calendar/v3/freeBusy') return J({ calendars: { primary: { busy: [{ start: '2026-12-05T09:00:00Z', end: '2026-12-05T09:15:00Z' }] } } });
  // Meet
  if (p === '/v2/conferenceRecords') return J({ conferenceRecords: empty ? [] : [{ name: 'conferenceRecords/C1', startTime: '2026-12-01T10:00:00Z', space: 'spaces/S1' }] });
  // GitHub
  if (p === '/user/repos') return J(empty ? [] : [{ full_name: 'octo/app', private: true, html_url: 'https://github.com/octo/app' }]);
  if (p === '/repos/octo/app/issues/7') return J({ title: 'Bug', state: 'open', user: { login: 'ana' }, body: 'It breaks', html_url: 'u' });
  if (p === '/repos/octo/app/issues/7/comments') return J([{ user: { login: 'omar' }, body: 'Confirmed' }]);
  if (p === '/repos/octo/app/pulls') return J([{ number: 3, title: 'Fix', user: { login: 'ana' }, head: { ref: 'fix' }, base: { ref: 'main' } }]);
  if (p === '/repos/octo/app/contents/src/a.js') return J({ path: 'src/a.js', size: 5, content: Buffer.from('a = 1').toString('base64') });
  if (p === '/repos/octo/app') return J({ default_branch: 'main' });
  if (p === '/repos/octo/app/git/ref/heads/main') return J({ object: { sha: 'abc' } });
  if (p === '/repos/octo/app/git/refs' && rq.method === 'POST') { rs.statusCode = 201; return J({}); }
  // Slack
  if (p === '/api/conversations.list') return J({ ok: true, channels: empty ? [] : [{ id: 'C1', name: 'general', num_members: 4 }] });
  if (p === '/api/conversations.history') return J({ ok: true, messages: [{ user: 'U1', text: 'Ship it', ts: '1764950400.000100' }] });
  if (p === '/api/search.messages') return J({ ok: true, messages: { matches: [{ channel: { name: 'general' }, username: 'ana', text: 'Ship it', ts: '1764950400.0001', permalink: 'https://x.slack.com/p1' }] } });
  rs.statusCode = 404; rs.end('{}');
}); s.listen(0, '127.0.0.1', () => r(s)); });
const A = `http://127.0.0.1:${api.address().port}`;
Object.assign(process.env, { GOOGLE_OAUTH_API_URL: A, GITHUB_OAUTH_API_URL: A, SLACK_OAUTH_API_URL: `${A}/api`, MEET_API_URL: `${A}/v2`, APPROX_CONNECTOR_KEY: process.env.APPROX_CONNECTOR_KEY || 'test-key-123456789' });
after(() => { api.close(); return close(); });
const { BUILTIN_TOOLS, connectorDef, SETUP } = await import('../src/connectors.js');
const run = (k, name, args = {}) => BUILTIN_TOOLS[k].find((t) => t.name === name).run(connectorDef(k), 'tok-1', args);
const last = () => seen.at(-1);

test('Google Drive: search, metadata, read Google Docs as text; unsupported types are said, not faked', async () => {
  assert.equal((await run('google-drive', 'search_files', { query: "plan's" }))[0].name, 'Plan');
  assert.match(seen.at(-1).q.q, /fullText contains 'plan s' and trashed = false/, 'query escaped');
  assert.equal((await run('google-drive', 'file_metadata', { file_id: 'f1' })).name, 'Plan');
  assert.equal((await run('google-drive', 'read_file', { file_id: 'f1' })).text, 'Plan text from Drive'); assert.equal(last().q.mimeType, 'text/plain');
  assert.equal((await run('google-drive', 'read_file', { file_id: 'img' })).supported, false);
});
test('Gmail: search returns sender/subject/date/thread; conversation text read; there is no send tool', async () => {
  const r = await run('gmail', 'search_email', { query: 'budget' });
  assert.deepEqual(r[0], { from: 'Ana <ana@example.com>', subject: 'Budget', date: 'Mon, 1 Dec 2026', snippet: 'Hello', thread_id: 't1' });
  assert.equal((await run('gmail', 'read_conversation', { thread_id: 't1' }))[0].text, 'Budget is approved.');
  assert.ok(!BUILTIN_TOOLS.gmail.some((t) => /send|draft|delete/.test(t.name)) && connectorDef('gmail').scopes.every((s) => s.endsWith('.readonly')));
});
test('Google Calendar: upcoming, range and availability are read-only; no create/change tools', async () => {
  assert.equal((await run('google-calendar', 'upcoming_events'))[0].summary, 'Standup');
  await run('google-calendar', 'events_between', { from: '2026-12-01', to: '2026-12-08' }); assert.equal(last().q.timeMin, '2026-12-01T00:00:00.000Z');
  const av = await run('google-calendar', 'availability', { from: '2026-12-05T00:00:00Z', to: '2026-12-06T00:00:00Z' });
  assert.equal(av.busy.length, 1); assert.equal(last().method, 'POST'); assert.equal(last().path, '/calendar/v3/freeBusy');
  assert.ok(!BUILTIN_TOOLS['google-calendar'].some((t) => t.write) && connectorDef('google-calendar').scopes.every((s) => s.endsWith('.readonly')));
});
test('Google Meet: recent conferences through the Meet REST API', async () => {
  assert.equal((await run('google-meet', 'recent_meetings'))[0].record, 'conferenceRecords/C1');
});
test('GitHub: repos, issue with comments, pull requests, files; create_branch is the only write and never pushes', async () => {
  assert.equal((await run('github', 'list_my_repositories'))[0].name, 'octo/app');
  const i = await run('github', 'read_issue', { repo: 'octo/app', number: 7 }); assert.equal(i.comments[0].body, 'Confirmed');
  assert.equal((await run('github', 'list_pull_requests', { repo: 'octo/app' }))[0].head, 'fix');
  assert.equal((await run('github', 'read_file', { repo: 'octo/app', path: 'src/a.js' })).content, 'a = 1');
  await assert.rejects(run('github', 'read_file', { repo: '../../etc', path: 'x' }), /owner\/name/);
  await assert.rejects(run('github', 'create_branch', { repo: 'octo/app', branch: 'bad..name' }), /valid branch/);
  const b = await run('github', 'create_branch', { repo: 'octo/app', branch: 'approx/try' });
  assert.equal(b.created, true); assert.deepEqual(JSON.parse(last().body), { ref: 'refs/heads/approx/try', sha: 'abc' });
  assert.deepEqual(BUILTIN_TOOLS.github.filter((t) => t.write).map((t) => t.name), ['create_branch']);
});
test('Slack: channels, channel history, search; no tool can send a message', async () => {
  assert.equal((await run('slack', 'list_channels'))[0].name, 'general');
  assert.equal((await run('slack', 'read_channel', { channel: 'C1' }))[0].text, 'Ship it'); assert.equal(last().q.channel, 'C1');
  assert.equal((await run('slack', 'search_messages', { query: 'ship' }))[0].link, 'https://x.slack.com/p1');
  assert.ok(connectorDef('slack').scopes.includes('search:read') && !connectorDef('slack').scopes.some((s) => /write/.test(s)));
});
test('every connector: empty results, expired token (401) and permission denied (403) are reported, not faked', async () => {
  mode = 'empty';
  assert.deepEqual(await run('google-drive', 'search_files', { query: 'x' }), []); assert.deepEqual(await run('gmail', 'search_email', { query: 'x' }), []);
  assert.deepEqual(await run('google-calendar', 'upcoming_events'), []); assert.deepEqual(await run('github', 'list_my_repositories'), []);
  assert.deepEqual(await run('slack', 'list_channels'), []); assert.deepEqual(await run('google-meet', 'recent_meetings'), []);
  mode = 'expired';
  for (const [k, t, a] of [['google-drive', 'search_files', { query: 'x' }], ['gmail', 'search_email', { query: 'x' }], ['google-calendar', 'upcoming_events'], ['github', 'list_my_repositories'], ['slack', 'list_channels'], ['google-meet', 'recent_meetings']]) {
    await assert.rejects(run(k, t, a), (e) => e.code === 'connector_auth_expired', `${k}: 401 → reconnect`);
  }
  mode = 'forbidden';
  await assert.rejects(run('google-drive', 'search_files', { query: 'x' }), (e) => e.code === 'connector_forbidden');
  mode = 'ok';
});
test('directory: setup instructions name the variables and redirect URI, never values; write tools default to Needs approval', async () => {
  const u = await makeUser();
  const r = (await req('GET', '/api/connectors', { token: u.token })).data;
  for (const c of r.directory) {
    assert.ok(c.setup.env.includes('APPROX_CONNECTOR_KEY') && /\/api\/connectors\/oauth\/callback$/.test(c.setup.redirect_uri), c.id);
    assert.ok(c.setup.steps.length >= 3 && /^https:\/\//.test(c.setup.console));
  }
  { const bad = JSON.stringify(r).match(/tok-1|test-key-|gsecret/); assert.ok(!bad, `no secret values: ${bad}`); }
  assert.equal(r.directory.find((c) => c.id === 'github').tools.find((t) => t.name === 'create_branch').default_level, 'ask');
  assert.ok(SETUP.GOOGLE_OAUTH.env.includes('GOOGLE_CLIENT_ID'));
});
test('chat: Needs approval by default for create_branch; Blocked never executes; read tools run', async () => {
  const u = await makeUser();
  const chat = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const { seal } = await import('../src/connectors.js');
  await db.run("INSERT INTO connector_accounts (id,user_id,connector_id,status,token_enc,created_at) VALUES (?,?,'github','connected',?,?)", `ca_${u.id}`, u.id, seal('tok-1'), Date.now());
  await db.run('INSERT INTO chat_connectors (chat_id,user_id,connector_key,created_at) VALUES (?,?,?,?)', chat.id, u.id, 'github', Date.now());
  const { chatTools, planAndExecute } = await import('../src/chattools.js');
  const tools = (await chatTools(u.id, chat.id)).tools;
  const n = (name) => tools.findIndex((t) => t.name === name) + 1;
  assert.equal(tools.find((t) => t.name === 'create_branch').level, 'ask'); assert.equal(tools.find((t) => t.name === 'list_my_repositories').level, 'always');
  const events = []; const emit = (e, d) => events.push(d);
  const posts = () => seen.filter((x) => x.method === 'POST' && x.path.endsWith('/git/refs')).length;
  const before = posts();
  let calls = await planAndExecute({ tools, text: 'make a branch', userId: u.id, chatId: chat.id, emit,
    ask: async () => JSON.stringify({ calls: [{ tool_number: n('create_branch'), arguments: { repo: 'octo/app', branch: 'x1' } }, { tool_number: n('list_my_repositories'), arguments: {} }] }) });
  assert.equal(calls.find((c) => c.tool === 'create_branch').approval, true); assert.equal(posts(), before, 'not run without approval');
  assert.equal(calls.find((c) => c.tool === 'list_my_repositories').ok, true);
  await db.run("INSERT INTO tool_permissions (user_id,connector_key,tool,level,updated_at) VALUES (?,'github','create_branch','blocked',?)", u.id, Date.now());
  const t2 = (await chatTools(u.id, chat.id)).tools;
  calls = await planAndExecute({ tools: t2, text: 'make a branch', userId: u.id, chatId: chat.id, emit, ask: async () => JSON.stringify({ calls: [{ tool_number: t2.findIndex((t) => t.name === 'create_branch') + 1, arguments: { repo: 'octo/app', branch: 'x2' } }] }) });
  assert.equal(calls.length, 0); assert.equal(posts(), before, 'blocked → never executes');
});
