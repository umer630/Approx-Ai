// Connectors Universe: every OAuth connector goes through the real connect → provider → callback → token exchange →
// verification call → encrypted storage → health check → refresh → disconnect path against a stand-in provider that
// enforces each provider's token-request style (client secret in the body or HTTP Basic, form or JSON body, PKCE).
// Token connectors are checked the same way, every tool of every new connector is run against recorded-shape provider
// responses, and the admin switch is enforced on the server.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { req, makeUser, asAdmin, close, db, BASE } from './helpers.js';

const calls = [];   // every request the stand-in provider received
let expect = null;  // the connector under test (its definition)
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const challenges = new Map();
const provider = http.createServer((rq, rs) => {
  let raw = ''; rq.on('data', (c) => { raw += c; }); rq.on('end', () => {
    const url = new URL(rq.url, 'http://x');
    const ct = rq.headers['content-type'] || '';
    const body = ct.includes('json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
    calls.push({ path: url.pathname, method: rq.method, headers: rq.headers, body, query: Object.fromEntries(url.searchParams) });
    const send = (code, j) => { rs.writeHead(code, { 'content-type': 'application/json' }); rs.end(JSON.stringify(j)); };
    const def = expect;
    if (url.pathname === '/token') {
      // Client authentication exactly as this provider requires it.
      const prefix = def.env;
      const basic = `Basic ${Buffer.from(`cid-${prefix}:sec-${prefix}`).toString('base64')}`;
      if (def.tokenAuth === 'basic') { if (rq.headers.authorization !== basic || body.client_secret) return send(401, { error: 'invalid_client' }); }
      else if (body.client_id !== `cid-${prefix}` || body.client_secret !== `sec-${prefix}`) return send(401, { error: 'invalid_client' });
      if (def.tokenFormat === 'json' && !ct.includes('json')) return send(400, { error: 'invalid_request' });
      if (def.tokenFormat !== 'json' && !ct.includes('x-www-form-urlencoded')) return send(400, { error: 'invalid_request' });
      if (body.grant_type === 'authorization_code') {
        if (body.code !== 'good-code') return send(400, { error: 'invalid_grant' });
        if (def.pkce && b64url(crypto.createHash('sha256').update(String(body.code_verifier || '')).digest()) !== challenges.get(def.id)) return send(400, { error: 'invalid_grant' });
        return send(200, { access_token: `acc-1-${def.id}`, refresh_token: `ref-1-${def.id}`, expires_in: 3600, token_type: 'bearer' });
      }
      if (body.grant_type === 'refresh_token') {
        if (body.refresh_token !== `ref-1-${def.id}`) return send(400, { error: 'invalid_grant' });
        return send(200, { access_token: `acc-2-${def.id}`, refresh_token: `ref-2-${def.id}`, expires_in: 3600 });
      }
      return send(400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/test') {
      const want = def.authHeaders ? null : `${def.authScheme ?? 'Bearer'}${def.authScheme === '' ? '' : ' '}`;
      const auth = String(rq.headers.authorization || '');
      if (want !== null && !(auth === `${want}acc-1-${def.id}` || auth === `${want}acc-2-${def.id}`)) return send(401, { error: 'invalid_token' });
      if (def.test?.method === 'POST' && rq.method !== 'POST') return send(405, { error: 'method' });
      return send(200, { email: 'person@example.com', username: 'person', login: 'person', data: { viewer: { email: 'person@example.com' }, me: { email: 'person@example.com' }, email: 'person@example.com' } });
    }
    if (url.pathname === '/revoke') return send(200, {});
    // Token connectors: Telegram getMe, Trello members/me, Shopify shop.json
    if (/^\/bot\d+:[\w-]+\/getMe$/.test(url.pathname)) return url.pathname.includes(':GOOD') ? send(200, { ok: true, result: { username: 'approx_test_bot' } }) : send(401, { ok: false, error_code: 401, description: 'Unauthorized' });
    if (url.pathname === '/trello-me') return /oauth_token="t{64}"/.test(rq.headers.authorization || '') ? send(200, { username: 'trello-person' }) : send(401, { message: 'invalid token' });
    if (url.pathname === '/shop.json') return rq.headers['x-shopify-access-token'] === `shpat_${'a'.repeat(32)}` ? send(200, { shop: { name: 'Test Store' } }) : send(401, { errors: 'Invalid API key or access token' });
    send(404, { error: 'not_found' });
  });
});
await new Promise((r) => provider.listen(0, '127.0.0.1', r));
const P = `http://127.0.0.1:${provider.address().port}`;

const { CONNECTORS, BUILTIN_TOOLS, unseal, connectorAccessToken, connectorDef } = await import('../src/connectors.js');
const { CONNECTORS2, TOOLS2 } = await import('../src/connectors2.js');
const oauthDefs = CONNECTORS.filter((c) => c.mode !== 'token');
for (const env of new Set(oauthDefs.map((c) => c.env))) {
  Object.assign(process.env, { [`${env}_CLIENT_ID`]: `cid-${env}`, [`${env}_CLIENT_SECRET`]: `sec-${env}`,
    [`${env}_AUTHORIZE_URL`]: `${P}/authorize`, [`${env}_TOKEN_URL`]: `${P}/token`, [`${env}_TEST_URL`]: `${P}/test`, [`${env}_REVOKE_URL`]: `${P}/revoke` });
}
Object.assign(process.env, { APPROX_CONNECTOR_KEY: 'universe-test-key-0123456789', TELEGRAM_TOKEN_API_URL: P, TRELLO_TOKEN_TEST_URL: `${P}/trello-me`, SHOPIFY_TOKEN_API_URL: P });
after(() => { provider.close(); close(); });

let u;
test('registry: 36 connectors, unique ids, each with setup steps, access text, a verification call and tools', () => {
  assert.equal(CONNECTORS.length, 36);
  assert.equal(new Set(CONNECTORS.map((c) => c.id)).size, CONNECTORS.length);
  for (const c of CONNECTORS) {
    assert.ok(c.access?.length && c.description && c.category, c.id);
    assert.ok(c.test?.url || c.test?.build, `${c.id} has no verification call`);
    assert.ok(BUILTIN_TOOLS[c.id]?.length, `${c.id} has no tools`);
    for (const t of BUILTIN_TOOLS[c.id]) assert.ok(t.name && t.description && t.input_schema && typeof t.run === 'function', `${c.id}/${t.name}`);
  }
  // Every write tool says so (it then defaults to Needs approval); every read-only connector has no write tool.
  const writes = Object.entries(TOOLS2).flatMap(([k, ts]) => ts.filter((t) => t.write).map((t) => `${k}/${t.name}`)).sort();
  assert.deepEqual(writes, ['jira/add_comment', 'linear/create_issue', 'notion/append_text', 'telegram/send_message', 'trello/add_card', 'wordpress/create_draft']);
});

test('every OAuth connector: connect → callback → token exchange in the provider’s style → verified → stored encrypted → check → refresh → disconnect', async () => {
  u = await makeUser();
  const dir = (await req('GET', '/api/connectors', { token: u.token })).data.directory;
  assert.equal(dir.length, 36);
  for (const def of oauthDefs) {
    expect = def;
    await db.run("DELETE FROM rate_buckets WHERE key LIKE 'conn%'");   // 36 connects in a row exceed the per-hour limit
    assert.equal(dir.find((x) => x.id === def.id).status, 'available', def.id);
    const s = await req('POST', `/api/connectors/${def.id}/connect`, { token: u.token });
    assert.equal(s.status, 200, `${def.id}: ${JSON.stringify(s.data)}`);
    const au = new URL(s.data.authorize_url);
    assert.equal(au.searchParams.get('client_id'), `cid-${def.env}`, def.id);
    assert.match(au.searchParams.get('redirect_uri'), /\/api\/connectors\/oauth\/callback$/, def.id);
    if (def.scopes.length) assert.equal(au.searchParams.get(def.scopeParam || 'scope'), def.scopes.join(def.scopeSep || ' '), def.id);
    else assert.equal(au.searchParams.get('scope'), null, `${def.id} must not send scope`);
    for (const [k, v] of Object.entries(def.extra || {})) assert.equal(au.searchParams.get(k), v, `${def.id} ${k}`);
    if (def.pkce) { assert.equal(au.searchParams.get('code_challenge_method'), 'S256'); challenges.set(def.id, au.searchParams.get('code_challenge')); }
    else assert.equal(au.searchParams.get('code_challenge'), null, def.id);
    const state = au.searchParams.get('state');

    calls.length = 0;
    const cb = await fetch(`${BASE}/api/connectors/oauth/callback?code=good-code&state=${state}`, { redirect: 'manual' });
    assert.match(cb.headers.get('location'), new RegExp(`connected=${def.id}$`), `${def.id}: ${cb.headers.get('location')}`);
    const tokenCall = calls.find((c) => c.path === '/token');
    assert.equal(tokenCall.body.grant_type, 'authorization_code');
    if (def.tokenAuth === 'basic') assert.equal(tokenCall.body.client_secret, undefined, `${def.id} must not put the secret in the body`);
    const verify = calls.find((c) => c.path === '/test');
    assert.ok(verify, `${def.id}: no verification call before saving`);

    const row = await db.one('SELECT * FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, def.id);
    assert.equal(row.status, 'connected');
    assert.ok(!row.token_enc.includes(`acc-1-${def.id}`) && !row.refresh_enc.includes(`ref-1-${def.id}`), `${def.id}: tokens stored in clear`);
    assert.equal(unseal(row.token_enc), `acc-1-${def.id}`);
    assert.equal(unseal(row.refresh_enc), `ref-1-${def.id}`);

    const chk = await req('POST', `/api/connectors/${def.id}/check`, { token: u.token });
    assert.equal(chk.data.ok, true, `${def.id}: ${JSON.stringify(chk.data)}`);

    // Expired → refreshed with the stored refresh token (same client authentication style); rotated refresh saved.
    await db.run('UPDATE connector_accounts SET expires_at = ? WHERE id = ?', Date.now() - 1000, row.id);
    assert.equal(await connectorAccessToken(u.id, def.id), `acc-2-${def.id}`);
    const row2 = await db.one('SELECT * FROM connector_accounts WHERE id = ?', row.id);
    assert.equal(unseal(row2.refresh_enc), `ref-2-${def.id}`);

    const listed = (await req('GET', '/api/connectors', { token: u.token })).data.directory.find((x) => x.id === def.id);
    assert.equal(listed.status, 'connected');
    assert.doesNotMatch(JSON.stringify(listed), /acc-\d|ref-\d|sec-/, `${def.id}: a token or secret reached the client`);

    calls.length = 0;
    const d = await req('DELETE', `/api/connectors/${def.id}`, { token: u.token });
    assert.equal(d.data.status, 'disconnected');
    if (def.revoke) assert.ok(calls.some((c) => c.path === '/revoke'), `${def.id}: grant not revoked`);
    if (def.revokeMode === 'bearer') assert.equal(calls.find((c) => c.path === '/revoke').headers.authorization, `Bearer acc-2-${def.id}`);
    assert.equal(await db.one('SELECT id FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, def.id), undefined);
  }
});

test('OAuth errors: a bad code and a wrong client secret show the provider’s reason; nothing is stored', async () => {
  for (const id of ['notion', 'jira', 'outlook']) {
    const def = connectorDef(id); expect = def;
    await db.run("DELETE FROM rate_buckets WHERE key LIKE 'conn%' OR key LIKE 'connector-oauth-probe%'");
    const st = new URL((await req('POST', `/api/connectors/${id}/connect`, { token: u.token })).data.authorize_url).searchParams.get('state');
    const cb = await fetch(`${BASE}/api/connectors/oauth/callback?code=bad-code&state=${st}`, { redirect: 'manual' });
    assert.match(cb.headers.get('location'), new RegExp(`connector_error=token&reason=invalid_grant&id=${id}`));
    const saved = process.env[`${def.env}_CLIENT_SECRET`]; process.env[`${def.env}_CLIENT_SECRET`] = 'wrong';
    try {
      const probe = (await req('GET', `/api/connectors/selftest/oauth?connector=${id}`)).data;
      assert.equal(probe.client_credentials, 'rejected'); assert.equal(probe.provider_error, 'invalid_client');
    } finally { process.env[`${def.env}_CLIENT_SECRET`] = saved; }
    assert.equal((await req('GET', `/api/connectors/selftest/oauth?connector=${id}`)).data.client_credentials, 'accepted');
    assert.equal(await db.one('SELECT id FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, id), undefined);
  }
});

test('token connectors (Telegram, Trello, Shopify): format checked, then verified with the provider before saving encrypted', async () => {
  const good = { telegram: { token: `123456789:GOOD${'a'.repeat(31)}` }, trello: { key: 'a'.repeat(32), token: 't'.repeat(64) }, shopify: { shop: 'test-store.myshopify.com', token: `shpat_${'a'.repeat(32)}` } };
  const refused = { telegram: { token: `123456789:BAD${'a'.repeat(32)}` }, trello: { key: 'a'.repeat(32), token: 'x'.repeat(64) }, shopify: { shop: 'test-store.myshopify.com', token: `shpat_${'b'.repeat(32)}` } };
  for (const id of ['telegram', 'trello', 'shopify']) {
    expect = connectorDef(id);
    const entry = (await req('GET', '/api/connectors', { token: u.token })).data.directory.find((x) => x.id === id);
    assert.equal(entry.auth, 'token'); assert.equal(entry.status, 'available'); assert.ok(entry.fields.length);
    assert.equal((await req('POST', `/api/connectors/${id}/connect`, { token: u.token })).status, 400);   // no sign-in page
    assert.equal((await req('POST', `/api/connectors/${id}/token`, { token: u.token, body: { fields: { token: 'nope', key: 'x', shop: 'evil.example.com' } } })).status, 400);
    const r1 = await req('POST', `/api/connectors/${id}/token`, { token: u.token, body: { fields: refused[id] } });
    assert.equal(r1.status, 400); assert.equal(r1.data.error.code, 'connector_token_refused');
    assert.equal(await db.one('SELECT id FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, id), undefined);
    const r2 = await req('POST', `/api/connectors/${id}/token`, { token: u.token, body: { fields: good[id] } });
    assert.equal(r2.status, 200, JSON.stringify(r2.data)); assert.ok(r2.data.account_label);
    const row = await db.one('SELECT * FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, id);
    assert.ok(!row.token_enc.includes(good[id].token));
    assert.equal((await req('POST', `/api/connectors/${id}/check`, { token: u.token })).data.ok, true);
    assert.doesNotMatch(JSON.stringify((await req('GET', '/api/connectors', { token: u.token })).data), new RegExp(good[id].token));
  }
});

// ---------------------------------------------------------------- every tool, against provider-shaped responses
const FIX = [
  [/accessible-resources/, [{ id: 'cloud-1', url: 'https://acme.atlassian.net', name: 'acme', scopes: ['read:jira-work'] }]],
  [/\/ex\/jira\/.*\/search\/jql/, { issues: [{ key: 'PROJ-1', fields: { summary: 'Fix login', status: { name: 'To Do' } } }] }],
  [/\/ex\/jira\/.*\/issue\/PROJ-12\/comment/, { id: '10001' }],
  [/\/ex\/jira\/.*\/issue\/PROJ-12/, { fields: { summary: 'S', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ADF body text' }] }] }, comment: { comments: [] } } }],
  [/docs\.googleapis\.com/, { title: 'Doc', body: { content: [{ paragraph: { elements: [{ textRun: { content: 'Hello doc\n' } }] } }] } }],
  [/gitlab\.com\/api\/v4\/(projects|issues|merge_requests)\?|gitlab\.com\/api\/v4\/projects\/group%2Frepo\/merge_requests/, [{ id: 1, iid: 2, title: 'T', path_with_namespace: 'group/repo' }]],
  [/gitlab\.com\/api\/v4\/projects\/group%2Frepo$/, { default_branch: 'main' }],
  [/users\/@me\/guilds/, [{ id: '1', name: 'Guild', owner: true }]],
  [/trello\.com\/1\/members\/me\/boards/, [{ id: 'b1', name: 'Board' }]],
  [/trello\.com\/1\/boards\/.*\/lists/, [{ id: 'l1', name: 'To do' }]],
  [/trello\.com\/1\/boards\/.*\/cards/, [{ id: 'c1', name: 'Card', idList: 'l1' }]],
  [/services\/oauth2\/userinfo/, { urls: { rest: 'https://acme.my.salesforce.com/services/data/v{version}/' } }],
  [/my\.salesforce\.com\/services\/data\/v60\.0\/recent/, [{ attributes: { type: 'Account' }, Id: '001', Name: 'Acme' }]],
  [/files\/get_metadata/, { '.tag': 'file', name: 'notes.md', size: 10, path_display: '/notes.md' }],
  [/api\.box\.com\/2\.0\/files\/12345\?/, { name: 'a.txt', size: 5 }],
  [/graph\.microsoft\.com\/v1\.0\/(me\/drive|sites\/[^/]+\/drive)\/items\/01ABCDEF$/, { name: 'a.txt', size: 5, webUrl: 'https://x' }],
  [/app\.asana\.com\/api\/1\.0\/users\/me/, { data: { workspaces: [{ gid: '1200000000000001' }] } }],
  [/api\.clickup\.com\/api\/v2\/user$/, { user: { id: 7 } }],
  [/api\.clickup\.com\/api\/v2\/team\/\d+\/space/, { spaces: [{ id: '55', name: 'Space' }] }],
  [/api\.notion\.com\/v1\/search/, { results: [{ id: 'p1', object: 'page', url: 'https://notion.so/p1', properties: { Name: { type: 'title', title: [{ plain_text: 'Roadmap' }] } } }] }],
  [/bitbucket\.org\/2\.0\/repositories\/team\/repo$/, { mainbranch: { name: 'main' } }],
  [/\/(raw|content|download|src\/)/, 'file text'],
  [/api\.telegram\.org\/bot.*\/sendMessage/, { ok: true, result: { message_id: 5 } }],
];
const ARGS = { query: 'roadmap', document: 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit', spreadsheet: '1AbCdEfGhIjKlMnOpQrStUvWxYz', range: 'Sheet1!A1:B2',
  presentation: '1AbCdEfGhIjKlMnOpQrStUvWxYz', message_id: 'AAMkAGI2THVSAAA=', item_id: '01ABCDEF', team_id: '19a2b3c4-d5e6-7890-abcd-ef1234567890', channel_id: '19:abc@thread.tacv2',
  site_id: 'contoso.sharepoint.com,1234,5678', meeting_id: '1234567890', chat_id: '123456', text: 'hello', project: 'group/repo', path: 'README.md', repo: 'team/repo',
  jql: 'project = PROJ', key: 'PROJ-12', title: 'Title', page_id: '0123456789abcdef0123456789abcdef', board_id: '5f1a2b3c4d5e6f7a8b9c0d1e', list_id: '5f1a2b3c4d5e6f7a8b9c0d1f',
  name: 'Card', base_id: 'appABCDEFGHIJKLMN', table: 'Tasks', file: 'https://www.figma.com/design/AbCdEfGhIjKlMn/Name', site: 'example.wordpress.com', content: '<p>x</p>', term: 'acme',
  folder_id: '0', file_id: '12345', task_id: '1200000000000002', description: 'd' };
const OVERRIDE = { salesforce: { query: 'SELECT Name FROM Account LIMIT 1' }, dropbox: { path: '/notes.md' }, monday: { board_id: '1234567890' }, clickup: { list_id: '901234', workspace_id: '9012345' }, linear: { team_id: 'team-abcdef12' } };
const HOSTS = { 'google-docs': ['docs.googleapis.com'], 'google-sheets': ['sheets.googleapis.com'], 'google-slides': ['slides.googleapis.com'], outlook: ['graph.microsoft.com'], onedrive: ['graph.microsoft.com'],
  teams: ['graph.microsoft.com'], sharepoint: ['graph.microsoft.com'], 'microsoft-365': ['graph.microsoft.com'], discord: ['discord.com'], zoom: ['api.zoom.us'], telegram: ['api.telegram.org'],
  gitlab: ['gitlab.com'], bitbucket: ['api.bitbucket.org'], jira: ['api.atlassian.com'], linear: ['api.linear.app'], notion: ['api.notion.com'], trello: ['api.trello.com'], asana: ['app.asana.com'],
  monday: ['api.monday.com'], clickup: ['api.clickup.com'], airtable: ['api.airtable.com'], figma: ['api.figma.com'], canva: ['api.canva.com'], wordpress: ['public-api.wordpress.com'],
  hubspot: ['api.hubapi.com'], salesforce: ['login.salesforce.com', 'acme.my.salesforce.com'], pipedrive: ['api.pipedrive.com'], shopify: ['test-store.myshopify.com'],
  dropbox: ['api.dropboxapi.com', 'content.dropboxapi.com'], box: ['api.box.com'] };
const TOKENS = { telegram: `123456789:${'a'.repeat(35)}`, trello: JSON.stringify({ key: 'a'.repeat(32), token: 't'.repeat(64) }), shopify: JSON.stringify({ shop: 'test-store.myshopify.com', token: `shpat_${'a'.repeat(32)}` }) };

test('every tool of every new connector calls only its provider, with the account’s credentials, and maps the answer', async () => {
  for (const k of ['TELEGRAM_TOKEN_API_URL', 'SHOPIFY_TOKEN_API_URL']) delete process.env[k];
  for (const k of Object.keys(process.env)) if (/_(API|DOCS|SHEETS|SLIDES|CONTENT|USERINFO)_URL$/.test(k)) delete process.env[k];
  const realFetch = globalThis.fetch; const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    const u2 = String(url); seen.push({ url: u2, method: init.method || 'GET', headers: init.headers || {} });
    const hit = FIX.find(([re]) => re.test(u2));
    const body = hit ? hit[1] : {};
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, headers: { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' } });
  };
  let n = 0;
  try {
    for (const [id, tools] of Object.entries(TOOLS2)) {
      const def = CONNECTORS2.find((c) => c.id === id);
      for (const t of tools) {
        seen.length = 0;
        const args = Object.fromEntries((t.input_schema.required || []).map((p) => [p, OVERRIDE[id]?.[p] ?? ARGS[p]]));
        let out;
        try { out = await t.run(def, TOKENS[id] || `tok-${id}`, args); } catch (e) { assert.fail(`${id}/${t.name} threw: ${e.message}`); }
        assert.ok(out !== undefined && out !== null, `${id}/${t.name} returned nothing`);
        assert.ok(seen.length, `${id}/${t.name} made no request`);
        for (const s of seen) {
          assert.ok(HOSTS[id].includes(new URL(s.url).host), `${id}/${t.name} called ${new URL(s.url).host}`);
          const h = Object.fromEntries(Object.entries(s.headers).map(([a, b]) => [a.toLowerCase(), b]));
          if (id === 'telegram') assert.match(s.url, /\/bot123456789:/);
          else if (id === 'shopify') assert.equal(h['x-shopify-access-token'], `shpat_${'a'.repeat(32)}`);
          else if (id === 'trello') assert.match(h.authorization, /^OAuth oauth_consumer_key="a{32}", oauth_token="t{64}"$/);
          else if (s.url.includes('dl.boxcloud') === false) assert.match(String(h.authorization), new RegExp(`${def.authScheme === '' ? '^' : '^Bearer '}tok-${id}$`), `${id}/${t.name} auth`);
          if (id === 'notion') assert.equal(h['notion-version'], '2022-06-28');
        }
        if (t.write) assert.ok(seen.some((s) => s.method !== 'GET'), `${id}/${t.name} is marked write but only reads`);
        else assert.ok(seen.every((s) => s.method === 'GET' || /search|graphql|v2$|list_folder|get_metadata|download|get_current_account|files\/search_v2/.test(s.url)), `${id}/${t.name} is read-only but changes something`);
        n++;
      }
    }
    // A few mappings checked in detail.
    const run = (id, name, a) => TOOLS2[id].find((t) => t.name === name).run(CONNECTORS2.find((c) => c.id === id), TOKENS[id] || `tok-${id}`, a);
    assert.equal((await run('google-docs', 'read_document', { document: ARGS.document })).text, 'Hello doc\n');
    assert.match((await run('jira', 'read_issue', { key: 'proj-12' })).description, /ADF body text/);
    assert.equal((await run('notion', 'search', { query: 'x' }))[0].title, 'Roadmap');
    await assert.rejects(run('salesforce', 'soql_query', { query: 'DELETE FROM Account' }), /Only SELECT/);
    await assert.rejects(run('gitlab', 'read_file', { project: '../../etc', path: 'x' }), /valid project path/);
    seen.length = 0; await run('dropbox', 'read_file', { path: '/notes.md' });
    assert.equal(seen.find((s) => s.url.includes('/files/download')).headers['dropbox-api-arg'], '{"path":"/notes.md"}');
  } finally { globalThis.fetch = realFetch; }
  assert.equal(n, Object.values(TOOLS2).flat().length);
  assert.ok(n >= 70, `${n} tools`);
});

test('admin: turning a connector off hides it, refuses connect and chat use; non-admins cannot change it', async () => {
  const admin = await makeUser(); await asAdmin(admin);
  const list = await req('GET', '/api/admin/connectors', { token: admin.token });
  assert.equal(list.status, 200); assert.equal(list.data.connectors.length, 36);
  assert.doesNotMatch(JSON.stringify(list.data), /sec-|cid-/);   // variable names only, never values
  assert.equal((await req('PUT', '/api/admin/connectors/notion', { token: u.token, body: { enabled: false } })).status, 401);
  assert.equal((await req('PUT', '/api/admin/connectors/notion', { token: admin.token, body: { enabled: false } })).status, 200);
  assert.ok(!(await req('GET', '/api/connectors', { token: u.token })).data.directory.some((c) => c.id === 'notion'));
  const c = await req('POST', '/api/connectors/notion/connect', { token: u.token });
  assert.equal(c.status, 403); assert.equal(c.data.error.code, 'connector_disabled');
  // Someone already connected keeps seeing it (to disconnect) but its tools are not offered in chats.
  await db.run("INSERT INTO connector_accounts (id, user_id, connector_id, status, token_enc, created_at) VALUES ('cac_x', ?, 'notion', 'connected', 'v1.x.y.z', ?)", u.id, Date.now());
  assert.equal((await req('GET', '/api/connectors', { token: u.token })).data.directory.find((x) => x.id === 'notion').status, 'disabled');
  const chat = (await req('POST', '/api/chats', { token: u.token, body: { title: 'c' } })).data.chat;
  await db.run('INSERT INTO chat_connectors (chat_id, user_id, connector_key, created_at) VALUES (?,?,?,?)', chat.id, u.id, 'notion', Date.now());
  const { chatTools } = await import('../src/chattools.js');
  const ct = await chatTools(u.id, chat.id);
  assert.ok(!ct.tools.some((t) => t.key === 'notion')); assert.match(ct.problems[0].error, /turned off/);
  assert.equal((await req('PUT', '/api/admin/connectors/notion', { token: admin.token, body: { enabled: true } })).status, 200);
  assert.ok((await req('GET', '/api/connectors', { token: u.token })).data.directory.some((c2) => c2.id === 'notion'));
});
