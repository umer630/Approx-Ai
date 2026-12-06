// MCP Universe: registry search (stand-in for registry.modelcontextprotocol.io), connectability rules, the public
// discovery check, inspect-before-connect, MCP sign-in (OAuth 2.1: protected-resource metadata → authorization-server
// metadata → dynamic client registration → PKCE S256 + resource → code exchange → verified with a real MCP handshake →
// sealed), token refresh, approvals by default, and the administrator's allow / block policy.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const body = (rq) => new Promise((r) => { let d = ''; rq.on('data', (c) => { d += c; }); rq.on('end', () => r(d)); });
const json = (rs, code, j, hdr = {}) => { rs.writeHead(code, { 'content-type': 'application/json', ...hdr }); rs.end(JSON.stringify(j)); };
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// ---- one stand-in MCP host: an open server, an OAuth-protected server and its authorization server
const seen = { register: 0, token: [] }; let challenge = null; let tokenCalls = 0;
const mcpHost = await serve(async (rq, rs) => {
  const url = new URL(rq.url, 'http://x'); const raw = await body(rq); const O = `http://127.0.0.1:${mcpHost.address().port}`;
  if (url.pathname === '/.well-known/oauth-protected-resource/secure') return json(rs, 200, { resource: `${O}/secure`, authorization_servers: [`${O}/as`], scopes_supported: ['read'] });
  if (url.pathname === '/.well-known/oauth-authorization-server/as') return json(rs, 200, { issuer: `${O}/as`, authorization_endpoint: `${O}/as/authorize`, token_endpoint: `${O}/as/token`, registration_endpoint: `${O}/as/register`, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
  if (url.pathname === '/as/register') { seen.register++; const j = JSON.parse(raw); assert.equal(j.token_endpoint_auth_method, 'none'); return json(rs, 201, { client_id: 'approx-client-1', redirect_uris: j.redirect_uris }); }
  if (url.pathname === '/as/token') {
    const p = Object.fromEntries(new URLSearchParams(raw)); seen.token.push(p); tokenCalls++;
    if (p.client_id !== 'approx-client-1' || p.resource !== `${O}/secure`) return json(rs, 400, { error: 'invalid_client' });
    if (p.grant_type === 'authorization_code') {
      if (p.code !== 'good-code' || b64url(crypto.createHash('sha256').update(p.code_verifier || '').digest()) !== challenge) return json(rs, 400, { error: 'invalid_grant' });
      return json(rs, 200, { access_token: 'mcp-acc-1', refresh_token: 'mcp-ref-1', expires_in: 1, token_type: 'Bearer' });
    }
    if (p.grant_type === 'refresh_token' && p.refresh_token === 'mcp-ref-1') return json(rs, 200, { access_token: 'mcp-acc-2', refresh_token: 'mcp-ref-2', expires_in: 3600 });
    return json(rs, 400, { error: 'invalid_grant' });
  }
  if (url.pathname === '/secure' || url.pathname === '/open') {
    if (url.pathname === '/secure' && !['Bearer mcp-acc-1', 'Bearer mcp-acc-2'].includes(rq.headers.authorization)) {
      return json(rs, 401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${O}/.well-known/oauth-protected-resource/secure"` });
    }
    const m = JSON.parse(raw || '{}');
    if (m.id === undefined) { rs.statusCode = 202; return rs.end(); }
    const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', serverInfo: { name: url.pathname.slice(1) }, capabilities: { tools: {} } }
      : m.method === 'tools/list' ? { tools: [{ name: 'list_pages', description: 'List pages', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
        { name: 'delete_page', description: 'Delete a page', inputSchema: { type: 'object', properties: {} }, annotations: { destructiveHint: true } }] }
        : m.method === 'tools/call' ? { content: [{ type: 'text', text: 'ok' }] } : {};
    return json(rs, 200, { jsonrpc: '2.0', id: m.id, result });
  }
  json(rs, 404, {});
});
const H = `http://127.0.0.1:${mcpHost.address().port}`;

// ---- stand-in MCP Registry
const entry = (name, remotes, extra = {}) => ({ server: { name, title: extra.title || name, description: `${name} server`, version: '1.0.0', remotes, websiteUrl: 'https://example.com', ...extra }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active' } } });
const REG = [
  entry('io.github.someone/notes-helper', [{ type: 'streamable-http', url: `${H}/open` }]),
  entry('com.example/secure', [{ type: 'streamable-http', url: `${H}/secure` }], { title: 'Example Secure' }),
  entry('com.example/legacy', [{ type: 'sse', url: `${H}/sse` }]),
  entry('com.example/templated', [{ type: 'streamable-http', url: 'https://{tenant}.example.com/mcp' }]),
  entry('com.example/local', []),
];
const registry = await serve((rq, rs) => {
  const url = new URL(rq.url, 'http://x');
  if (url.pathname === '/v0.1/servers') { const q = url.searchParams.get('search') || ''; return json(rs, 200, { servers: REG.filter((e) => e.server.name.includes(q)), metadata: {} }); }
  const m = /^\/v0\.1\/servers\/(.+)\/versions\/latest$/.exec(url.pathname);
  if (m) { const e = REG.find((x) => x.server.name === decodeURIComponent(m[1])); return e ? json(rs, 200, e) : json(rs, 404, { error: 'not found' }); }
  json(rs, 404, {});
});
Object.assign(process.env, { MCP_REGISTRY_URL: `http://127.0.0.1:${registry.address().port}`, APPROX_ALLOW_PRIVATE_CONNECTORS: '1', APPROX_CONNECTOR_KEY: 'mcp-universe-test-key-0123' });
const { req, makeUser, asAdmin, close, db, BASE } = await import('./helpers.js');
const cbGet = (q) => fetch(`${BASE}/api/mcp/oauth/callback?${q}`, { redirect: 'manual' });   // the provider's redirect back
after(() => { mcpHost.close(); registry.close(); close(); });

let u;
test('registry search: normalised entries, publisher labels, connectability with honest reasons', async () => {
  u = await makeUser();
  const r = await req('GET', '/api/mcp/registry?q=com.example', { token: u.token });
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.data.servers.map((s) => [s.name, s]));
  assert.equal(by['com.example/secure'].connectable, true);
  assert.equal(by['com.example/secure'].publisher.label, 'example.com');
  assert.match(by['com.example/legacy'].unsupported_reason, /SSE/);
  assert.match(by['com.example/templated'].unsupported_reason, /per-account values/);
  assert.match(by['com.example/local'].unsupported_reason, /computer/);
  assert.equal(by['com.example/secure'].policy, 'allowed');
  const gh = (await req('GET', '/api/mcp/registry?q=notes', { token: u.token })).data.servers[0];
  assert.equal(gh.publisher.label, 'GitHub: someone');
  assert.equal((await req('GET', '/api/mcp/registry?q=x')).status, 401, 'signed-in people only');
});

test('public discovery: only registry-listed names; reports the sign-in type without registering or calling tools', async () => {
  const d = await req('GET', '/api/mcp/discover?name=com.example/secure');
  assert.equal(d.status, 200);
  assert.equal(d.data.auth, 'oauth'); assert.equal(d.data.dynamic_registration, true); assert.equal(d.data.pkce_s256, true);
  assert.equal(seen.register, 0);
  assert.equal((await req('GET', '/api/mcp/discover?name=com.example/legacy')).data.connectable, false);
  assert.equal((await req('GET', `/api/mcp/discover?name=${encodeURIComponent('http://evil')}`)).status, 400);
});

test('inspect before connecting: open server shows its tools with read-only / destructive hints', async () => {
  const r = await req('POST', '/api/mcp/inspect', { token: u.token, body: { registry_name: 'io.github.someone/notes-helper' } });
  assert.equal(r.status, 200); assert.equal(r.data.auth, 'none');
  const t = Object.fromEntries(r.data.tools.map((x) => [x.name, x]));
  assert.equal(t.list_pages.read_only, true); assert.equal(t.delete_page.destructive, true);
  const s = await req('POST', '/api/mcp/inspect', { token: u.token, body: { registry_name: 'com.example/secure' } });
  assert.equal(s.data.auth, 'oauth'); assert.equal(s.data.tools, null, 'no tools without signing in');
});

test('MCP sign-in: DCR + PKCE S256 + resource → code exchange → verified handshake → stored sealed; tools need approval', async () => {
  const st = await req('POST', '/api/mcp/oauth/start', { token: u.token, body: { registry_name: 'com.example/secure' } });
  assert.equal(st.status, 200);
  const au = new URL(st.data.authorize_url);
  assert.equal(au.pathname, '/as/authorize');
  assert.equal(au.searchParams.get('client_id'), 'approx-client-1');
  assert.equal(au.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(au.searchParams.get('resource'), `${H}/secure`);
  assert.equal(au.searchParams.get('scope'), 'read');
  assert.equal(seen.register, 1);
  challenge = au.searchParams.get('code_challenge');
  // A wrong state is refused; the real one completes once.
  const badState = await cbGet('state=nope&code=good-code');
  assert.equal(badState.status, 302); assert.match(badState.headers.get('location'), /mcp_error=expired/);
  const cb = await cbGet(`state=${encodeURIComponent(au.searchParams.get('state'))}&code=good-code`);
  assert.equal(cb.status, 302);
  const loc = cb.headers.get('location');
  assert.match(loc, /^\/#\/settings\/connectors\?mcp_connected=mcp_/);
  const replay = await cbGet(`state=${encodeURIComponent(au.searchParams.get('state'))}&code=good-code`);
  assert.match(replay.headers.get('location'), /mcp_error=expired/, 'state is single-use');
  const row = await db.one('SELECT * FROM custom_connectors WHERE user_id = ?', u.id);
  assert.equal(row.auth_mode, 'oauth'); assert.equal(row.registry_name, 'com.example/secure');
  assert.ok(!row.secret_enc.includes('mcp-acc-1') && !row.secret_enc.includes('mcp-ref-1'), 'tokens are sealed');
  const list = (await req('GET', '/api/connectors', { token: u.token })).data.custom;
  const c = list.find((x) => x.registry_name === 'com.example/secure');
  assert.equal(c.auth_mode, 'oauth'); assert.deepEqual(c.tools.map((t) => t.default_level), ['ask', 'ask']);
  assert.ok(!JSON.stringify(list).includes('mcp-acc'), 'no token reaches the browser');
  // The access token lasted 1 s: the next use refreshes it with the refresh token (and resource), then works.
  await new Promise((r) => setTimeout(r, 1100));
  const before = tokenCalls;
  const rf = await req('POST', `/api/connectors/custom/${c.id}/refresh`, { token: u.token });
  assert.equal(rf.status, 200); assert.equal(rf.data.tools.length, 2);
  assert.equal(tokenCalls, before + 1); assert.equal(seen.token.at(-1).grant_type, 'refresh_token');
  const row2 = await db.one('SELECT secret_enc FROM custom_connectors WHERE id = ?', c.id);
  assert.notEqual(row2.secret_enc, row.secret_enc, 'refreshed tokens stored (sealed)');
});

test('MCP sign-in: registration is cached per authorization server; a denied sign-in stores nothing', async () => {
  const st = await req('POST', '/api/mcp/oauth/start', { token: u.token, body: { registry_name: 'com.example/secure', name: 'Second' } });
  assert.equal(seen.register, 1, 'client registration reused');
  const state = new URL(st.data.authorize_url).searchParams.get('state');
  const n = (await db.one('SELECT COUNT(*) n FROM custom_connectors WHERE user_id = ?', u.id)).n;
  const cb = await cbGet(`state=${encodeURIComponent(state)}&error=access_denied`);
  assert.match(cb.headers.get('location'), /mcp_error=access_denied/);
  assert.equal((await db.one('SELECT COUNT(*) n FROM custom_connectors WHERE user_id = ?', u.id)).n, n);
});

test('admin policy: approved-only and block list are enforced for search, inspect, sign-in and adding; non-admins cannot change it', async () => {
  const other = await makeUser();
  assert.ok([401, 403].includes((await req('PUT', '/api/admin/mcp-policy', { token: other.token, body: { mode: 'off' } })).status));
  const admin = await makeUser(); await asAdmin(admin);
  const put = await req('PUT', '/api/admin/mcp-policy', { token: admin.token, body: { mode: 'approved_only', approved: ['io.github.someone/notes-helper', 'BAD VALUE!'], blocked: ['com.example/secure'] } });
  assert.equal(put.status, 200);
  assert.deepEqual(put.data.policy, { mode: 'approved_only', approved: ['io.github.someone/notes-helper'], blocked: ['com.example/secure'] });
  const s = Object.fromEntries((await req('GET', '/api/mcp/registry?q=', { token: u.token })).data.servers.map((x) => [x.name, x.policy]));
  assert.equal(s['com.example/secure'], 'blocked'); assert.equal(s['io.github.someone/notes-helper'], 'allowed');
  assert.equal((await req('POST', '/api/mcp/oauth/start', { token: u.token, body: { registry_name: 'com.example/secure' } })).data.error.code, 'mcp_blocked');
  assert.equal((await req('POST', '/api/connectors/custom', { token: u.token, body: { name: 'Raw', url: `${H}/open`, auth_mode: 'none' } })).data.error.code, 'mcp_not_approved');
  assert.equal((await req('POST', '/api/connectors/custom', { token: u.token, body: { name: 'Notes', url: `${H}/open`, auth_mode: 'none', registry_name: 'io.github.someone/notes-helper' } })).status, 201);
  // A server blocked after it was connected stops working: its tool refresh is refused.
  const secure = (await req('GET', '/api/connectors', { token: u.token })).data.custom.find((x) => x.registry_name === 'com.example/secure');
  assert.equal((await req('POST', `/api/connectors/custom/${secure.id}/refresh`, { token: u.token })).status, 403);
  await req('PUT', '/api/admin/mcp-policy', { token: admin.token, body: { mode: 'open' } });
});
