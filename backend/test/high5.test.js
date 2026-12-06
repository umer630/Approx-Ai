// HIGH-5: workspace session isolation (server-enforced), real image pipeline (pixels reach an image-capable model),
// connectors (OAuth with encrypted tokens, custom MCP with a real JSON-RPC handshake, per-chat enabling).
// MOCK: the model, OAuth provider and MCP server below are local stand-ins — they verify Approx's behaviour only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { req, makeUser, close, parseSse, db, BASE } from './helpers.js';

const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
let lastVisionBody = null;
const vision = await serve(async (rq, rs) => {   // stand-in image-capable model: answers from the pixels it receives
  let b = ''; for await (const c of rq) b += c;
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  const j = JSON.parse(b); lastVisionBody = j;
  const parts = j.messages.at(-1).content;
  const img = Array.isArray(parts) ? parts.find((x) => x.type === 'image_url')?.image_url.url : null;
  const answer = img ? `[stand-in] I received an image of ${Buffer.from(img.split(',')[1], 'base64').length} bytes` : '[stand-in] no image';
  rs.setHeader('content-type', 'text/event-stream');
  rs.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: [DONE]\n\n`);
});
let issuedToken = null;
const oauth = await serve(async (rq, rs) => {   // stand-in OAuth provider + API
  let b = ''; for await (const c of rq) b += c;
  const u = new URL(rq.url, 'http://x');
  rs.setHeader('content-type', 'application/json');
  if (u.pathname === '/token') { const f = new URLSearchParams(b); if (f.get('client_secret') !== 'cs') { rs.statusCode = 401; return rs.end(JSON.stringify({ error: 'invalid_client', error_description: 'Unauthorized' })); } if (f.get('code') !== 'good-code') { rs.statusCode = 400; return rs.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Malformed auth code.' })); } issuedToken = 'tok-' + Math.random(); return rs.end(JSON.stringify({ access_token: issuedToken, refresh_token: 'r', expires_in: 3600, scope: 'repo' })); }
  if (u.pathname === '/user') return rq.headers.authorization === `Bearer ${issuedToken}` ? rs.end('{"login":"octo-standin"}') : (rs.statusCode = 401, rs.end('{}'));
  rs.statusCode = 404; rs.end('{}');
});
const mcp = await serve(async (rq, rs) => {   // stand-in remote MCP server (Streamable HTTP, requires a bearer token)
  let b = ''; for await (const c of rq) b += c;
  if (rq.headers.authorization !== 'Bearer mcp-secret') { rs.statusCode = 401; return rs.end('{}'); }
  const m = JSON.parse(b);
  if (m.id === undefined) { rs.statusCode = 202; return rs.end(); }
  const result = m.method === 'initialize' ? { protocolVersion: '2025-03-26', serverInfo: { name: 'standin-mcp' }, capabilities: { tools: {} } }
    : m.method === 'tools/list' ? { tools: [{ name: 'echo', description: 'Echo text back' }] }
      : m.method === 'tools/call' ? { content: [{ type: 'text', text: `echo: ${m.params.arguments.text}` }] } : {};
  rs.setHeader('content-type', 'text/event-stream'); rs.setHeader('mcp-session-id', 'sess-1');
  rs.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`);
});
Object.assign(process.env, {
  GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${vision.address().port}`,
  APPROX_CONNECTOR_KEY: 'test-connector-key-0123456789', APPROX_ALLOW_PRIVATE_CONNECTORS: '1',
  GITHUB_OAUTH_CLIENT_ID: 'ci', GITHUB_OAUTH_CLIENT_SECRET: 'cs', GITHUB_OAUTH_AUTHORIZE_URL: `http://127.0.0.1:${oauth.address().port}/authorize`,
  GITHUB_OAUTH_TOKEN_URL: `http://127.0.0.1:${oauth.address().port}/token`, GITHUB_OAUTH_TEST_URL: `http://127.0.0.1:${oauth.address().port}/user`,
});
after(() => { vision.close(); oauth.close(); mcp.close(); close(); });

let u, other;
test('session isolation: Code / Education / Approx Work threads never appear in Chat history (server-enforced)', async () => {
  u = await makeUser(); other = await makeUser();
  const chat = (await req('POST', '/api/chats', { token: u.token, body: { title: 'Plain chat' } })).data.chat;
  const sessions = {};
  for (const kind of ['code', 'education', 'work']) {
    const body = kind === 'code' ? { workspace: 'code', project_id: (await req('POST', '/api/workspaces/code/projects', { token: u.token, body: { name: `iso-${Date.now()}` } })).data.project.id } : { workspace: kind, title: `${kind} session` };
    sessions[kind] = (await req('POST', '/api/work-sessions', { token: u.token, body })).data.session;
    assert.ok(sessions[kind]?.id, JSON.stringify(sessions[kind]));
  }
  const chats = (await req('GET', '/api/chats', { token: u.token })).data.chats;
  assert.deepEqual(chats.map((c) => c.id), [chat.id], 'Chat history = only the Chat conversation');
  for (const kind of ['code', 'education', 'work']) {
    const hist = (await req('GET', `/api/session-history?workspace=${kind}`, { token: u.token })).data.sessions.map((s) => s.id);
    assert.deepEqual(hist, [sessions[kind].id], `${kind} history has only its own session`);
    const threads = (await req('GET', `/api/chats?session_id=${sessions[kind].id}`, { token: u.token })).data.chats;
    assert.ok(threads.length >= 1 && threads.every((t) => t.id !== chat.id), `${kind} threads listed only inside the session`);
  }
  assert.equal((await req('GET', `/api/chats?session_id=${sessions.code.id}`, { token: other.token })).status, 404, 'another user cannot list my session threads');
});

test('image understanding: the image pixels reach an image-capable model; the reply is saved in history', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(zlib.deflateSync(Buffer.alloc(64)))]);
  const up = await fetch(`${BASE}/api/files`, { method: 'POST', headers: { authorization: `Bearer ${u.token}`, 'x-filename': 'square.png', 'content-type': 'application/octet-stream' }, body: png });
  const file = (await up.json()).file;
  assert.equal(file?.kind, 'image', JSON.stringify(file));
  const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const r = await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'What is in this picture?', attachments: [file.id] } });
  const ev = parseSse(r.data);
  const route = ev.find((e) => e.event === 'route')?.data;
  assert.equal(route.model_id, 'gaga-1.5', JSON.stringify(ev.slice(0, 2)));
  const sent = lastVisionBody.messages.at(-1).content;
  assert.ok(Array.isArray(sent) && sent.some((p) => p.type === 'image_url' && p.image_url.url.startsWith('data:image/png;base64,')), 'the image itself was sent');
  assert.equal(Buffer.from(sent.find((p) => p.type === 'image_url').image_url.url.split(',')[1], 'base64').length, png.length, 'exact bytes');
  assert.match(ev.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), new RegExp(`image of ${png.length} bytes`));
  const msgs = (await req('GET', `/api/chats/${c.id}`, { token: u.token })).data.messages;
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant']);
  const atts = typeof msgs[0].attachments === 'string' ? JSON.parse(msgs[0].attachments) : msgs[0].attachments;
  assert.equal(atts[0].id, file.id, 'the image stays attached to the message in history');
  // Without an image-capable model the request is answered honestly as text (no pretend vision).
  const k = process.env.GAGA_API_KEY; delete process.env.GAGA_API_KEY;
  const c2 = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const r2 = parseSse((await req('POST', `/api/chats/${c2.id}/messages`, { token: u.token, body: { content: 'And this?', attachments: [file.id] } })).data);
  assert.notEqual(r2.find((e) => e.event === 'route')?.data.model_id, 'gaga-1.5');
  process.env.GAGA_API_KEY = k;
});

test('connectors: directory with real statuses; OAuth connect → callback (state checked) → token encrypted → disconnect', async () => {
  const dir = (await req('GET', '/api/connectors', { token: u.token })).data;
  const gh = dir.directory.find((c) => c.id === 'github');
  assert.equal(gh.status, 'available', 'configured on the server');
  assert.equal(dir.directory.find((c) => c.id === 'slack').status, 'needs_setup', 'no OAuth app → honest "needs setup"');
  assert.doesNotMatch(JSON.stringify(dir), /ollama|anthropic|gemini|"cs"|test-connector-key|tok-/i);   // vendor names and secret *values* (variable names in setup help are fine)
  const start = (await req('POST', '/api/connectors/github/connect', { token: u.token })).data;
  const state = new URL(start.authorize_url).searchParams.get('state');
  // The test secret is the 2-letter string 'cs', which random state/PKCE values can contain → check the parameters exactly.
  assert.ok(state && ![...new URL(start.authorize_url).searchParams].some(([k, v]) => k === 'client_secret' || v === 'cs'), 'no client secret in the browser URL');
  // Wrong state → refused.
  let cb = await fetch(`${BASE}/api/connectors/oauth/callback?code=good-code&state=forged`, { redirect: 'manual' });
  assert.match(cb.headers.get('location'), /connector_error=expired/);
  cb = await fetch(`${BASE}/api/connectors/oauth/callback?code=good-code&state=${state}`, { redirect: 'manual' });
  assert.match(cb.headers.get('location'), /connected=github/);
  const again = await fetch(`${BASE}/api/connectors/oauth/callback?code=good-code&state=${state}`, { redirect: 'manual' });
  assert.match(again.headers.get('location'), /connector_error=expired/, 'state is single-use');
  const row = await db.one("SELECT token_enc, account_label FROM connector_accounts WHERE user_id = ? AND connector_id = 'github'", u.id);
  assert.ok(row.token_enc.startsWith('v1.') && !row.token_enc.includes(issuedToken), 'token stored encrypted');
  assert.equal(row.account_label, 'octo-standin', 'a real authenticated call verified the token');
  const after1 = (await req('GET', '/api/connectors', { token: u.token })).data.directory.find((c) => c.id === 'github');
  assert.equal(after1.status, 'connected'); assert.equal(after1.account_label, 'octo-standin');
  assert.doesNotMatch(JSON.stringify(after1), /tok-/);
  // Health check: a real call with the stored token; a token the provider no longer accepts → "expired", then reconnect.
  const chk = (await req('POST', '/api/connectors/github/check', { token: u.token })).data;
  assert.equal(chk.ok, true); assert.equal(chk.status, 'connected');
  const h1 = (await req('GET', '/api/connectors', { token: u.token })).data.directory.find((c) => c.id === 'github');
  assert.ok(h1.last_ok_at && h1.last_checked_at && !h1.last_error); assert.equal(h1.category, 'Development'); assert.ok(h1.access.length > 0);
  const good = issuedToken; issuedToken = 'revoked-by-provider';
  const chk2 = (await req('POST', '/api/connectors/github/check', { token: u.token })).data;
  assert.equal(chk2.ok, false); assert.equal(chk2.status, 'expired');
  const h2 = (await req('GET', '/api/connectors', { token: u.token })).data.directory.find((c) => c.id === 'github');
  assert.equal(h2.status, 'expired', 'never shown as connected after a refused call'); assert.equal(h2.last_error, 'refused');
  assert.equal((await req('POST', '/api/connectors/slack/check', { token: u.token })).status, 404, 'cannot check what is not connected');
  const st2 = new URL((await req('POST', '/api/connectors/github/connect', { token: u.token })).data.authorize_url).searchParams.get('state');
  assert.match((await fetch(`${BASE}/api/connectors/oauth/callback?code=good-code&state=${st2}`, { redirect: 'manual' })).headers.get('location'), /connected=github/, 'reconnect');
  assert.notEqual(issuedToken, good);
  assert.equal((await req('GET', '/api/connectors', { token: u.token })).data.directory.find((c) => c.id === 'github').status, 'connected');
  assert.equal((await req('DELETE', '/api/connectors/github', { token: u.token })).status, 200);
  assert.equal((await req('GET', '/api/connectors', { token: u.token })).data.directory.find((c) => c.id === 'github').status, 'available');
});

test('custom MCP connector: real handshake + tools/list, wrong credentials refused, tool call, per-chat enabling, isolation', async () => {
  const url = `http://127.0.0.1:${mcp.address().port}/mcp`;
  const badAuth = await req('POST', '/api/connectors/custom', { token: u.token, body: { name: 'Stand-in', url, auth_mode: 'bearer', token: 'wrong' } });
  assert.equal(badAuth.data.error.code, 'mcp_unauthorized');
  const add = await req('POST', '/api/connectors/custom', { token: u.token, body: { name: 'Stand-in', url, auth_mode: 'bearer', token: 'mcp-secret' } });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  assert.deepEqual(add.data.connector.tools.map((t) => t.name), ['echo']);
  const row = await db.one('SELECT secret_enc FROM custom_connectors WHERE id = ?', add.data.connector.id);
  assert.ok(!row.secret_enc.includes('mcp-secret'), 'credential encrypted');
  const call = await req('POST', `/api/connectors/custom/${add.data.connector.id}/call`, { token: u.token, body: { tool: 'echo', arguments: { text: 'hi' } } });
  assert.equal(call.data.result.content[0].text, 'echo: hi');
  assert.equal((await req('POST', `/api/connectors/custom/${add.data.connector.id}/call`, { token: other.token, body: { tool: 'echo', arguments: {} } })).status, 404, 'not visible to other users');
  const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  assert.deepEqual((await req('GET', `/api/chats/${c.id}/connectors`, { token: u.token })).data.enabled, [], 'nothing enabled by default');
  assert.equal((await req('PUT', `/api/chats/${c.id}/connectors`, { token: u.token, body: { enabled: ['github'] } })).status, 400, 'cannot enable a service that is not connected');
  assert.deepEqual((await req('PUT', `/api/chats/${c.id}/connectors`, { token: u.token, body: { enabled: [`mcp:${add.data.connector.id}`] } })).data.enabled, [`mcp:${add.data.connector.id}`]);
  const https = await req('POST', '/api/connectors/custom', { token: u.token, body: { name: 'x', url: 'ftp://example.com/mcp' } });
  assert.equal(https.status, 400);
  assert.equal((await req('DELETE', `/api/connectors/custom/${add.data.connector.id}`, { token: u.token })).status, 200);
});

test('connectors: a refused token exchange reports the provider error code (never secrets); OAuth credential probe', async () => {
  const start = (await req('POST', '/api/connectors/github/connect', { token: u.token })).data;
  const state = new URL(start.authorize_url).searchParams.get('state');
  const cb = await fetch(`${BASE}/api/connectors/oauth/callback?code=expired-code&state=${state}`, { redirect: 'manual' });
  const loc = cb.headers.get('location');
  assert.match(loc, /connector_error=token&reason=invalid_grant&id=github/);
  assert.doesNotMatch(loc, /expired-code|cs|ci/i);
  // Probe: the server's client ID + secret are accepted (only the code is bad) → "accepted".
  const ok = (await req('GET', '/api/connectors/selftest/oauth?connector=github')).data;
  assert.equal(ok.client_credentials, 'accepted'); assert.equal(ok.provider_error, 'invalid_grant'); assert.equal(ok.configured, true);
  assert.equal(ok.client_id_source, 'GITHUB_OAUTH_CLIENT_ID');
  assert.doesNotMatch(JSON.stringify(ok), /"cs"|"ci"|test-connector-key/);
  // Wrong secret → "rejected" with the provider's invalid_client, and a real connect shows that reason.
  const saved = process.env.GITHUB_OAUTH_CLIENT_SECRET; process.env.GITHUB_OAUTH_CLIENT_SECRET = 'wrong-secret';
  try {
    const bad = (await req('GET', '/api/connectors/selftest/oauth?connector=github')).data;
    assert.equal(bad.client_credentials, 'rejected'); assert.equal(bad.provider_error, 'invalid_client');
    assert.doesNotMatch(JSON.stringify(bad), /wrong-secret/);
    const s2 = new URL((await req('POST', '/api/connectors/github/connect', { token: u.token })).data.authorize_url).searchParams.get('state');
    const cb2 = await fetch(`${BASE}/api/connectors/oauth/callback?code=good-code&state=${s2}`, { redirect: 'manual' });
    assert.match(cb2.headers.get('location'), /connector_error=token&reason=invalid_client/);
  } finally { process.env.GITHUB_OAUTH_CLIENT_SECRET = saved; }
  // A secret pasted with surrounding quotes still works (quotes are dropped server-side).
  process.env.GITHUB_OAUTH_CLIENT_SECRET = `"${saved}"`;
  try { assert.equal((await req('GET', '/api/connectors/selftest/oauth?connector=github')).data.client_credentials, 'accepted'); }
  finally { process.env.GITHUB_OAUTH_CLIENT_SECRET = saved; }
  const { cleanEnv } = await import('../src/connectors.js');
  assert.equal(cleanEnv(' "abc" '), 'abc'); assert.equal(cleanEnv("'x'"), 'x'); assert.equal(cleanEnv('"a'), '"a'); assert.equal(cleanEnv(undefined), '');
  // Not configured → configured:false, nothing sent anywhere.
  const sl = (await req('GET', '/api/connectors/selftest/oauth?connector=slack')).data;
  assert.equal(sl.configured, false); assert.equal(sl.client_credentials, 'unknown');
  assert.equal((await req('GET', '/api/connectors/selftest/oauth?connector=nope')).status, 404);
});
