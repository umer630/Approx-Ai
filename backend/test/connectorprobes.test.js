// Truthful connector status: after sign-in, each Google API a connector needs is probed; an API that is switched off in
// the server's Cloud project is reported by name (never shown as plain "Connected"), and the administrator's pre-sign-in
// "Verify server setup" reports what the provider itself says about the OAuth app (client ID, redirect URI, scopes).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, asAdmin, close, db, BASE } from './helpers.js';

let disabled = new Set();      // API path prefixes that answer 403 SERVICE_DISABLED
let authorizeMode = 'ok';      // what the stand-in sign-in page answers
const provider = http.createServer((rq, rs) => {
  let raw = ''; rq.on('data', (c) => { raw += c; }); rq.on('end', () => {
    const url = new URL(rq.url, 'http://x');
    const send = (code, j, hdr = {}) => { rs.writeHead(code, { 'content-type': 'application/json', ...hdr }); rs.end(JSON.stringify(j)); };
    if (url.pathname === '/authorize') {
      if (url.searchParams.get('client_id') === 'cid-MICROSOFT_OAUTH') { rs.writeHead(200, { 'content-type': 'text/html' }); return rs.end(authorizeMode === 'ok' ? '<html>Sign in</html>' : '<html>AADSTS700016: Application not found</html>'); }
      rs.writeHead(302, { location: authorizeMode === 'ok' ? 'https://accounts.google.com/v3/signin/identifier?x=1' : 'https://accounts.google.com/signin/oauth/error?authError=x' }); return rs.end();
    }
    if (url.pathname === '/token') return send(200, { access_token: 'acc-probe', refresh_token: 'ref-probe', expires_in: 3600 });
    if (url.pathname === '/test') return send(200, { email: 'person@example.com' });
    if (url.pathname === '/revoke') return send(200, {});
    for (const [prefix, title] of disabled) if (url.pathname.startsWith(prefix)) {
      return send(403, { error: { code: 403, message: `${title} has not been used in project 675179225441 before or it is disabled.`, status: 'PERMISSION_DENIED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', metadata: { serviceTitle: title } }] } });
    }
    send(404, { error: { code: 404, message: 'not found' } });   // API on, test object missing → the API is enabled
  });
});
await new Promise((r) => provider.listen(0, '127.0.0.1', r));
const P = `http://127.0.0.1:${provider.address().port}`;
for (const env of ['GOOGLE_OAUTH', 'MICROSOFT_OAUTH']) {
  Object.assign(process.env, { [`${env}_CLIENT_ID`]: `cid-${env}`, [`${env}_CLIENT_SECRET`]: `sec-${env}`,
    [`${env}_AUTHORIZE_URL`]: `${P}/authorize`, [`${env}_TOKEN_URL`]: `${P}/token`, [`${env}_TEST_URL`]: `${P}/test`, [`${env}_REVOKE_URL`]: `${P}/revoke` });
}
for (const n of ['API', 'DOCS', 'SHEETS', 'SLIDES', 'PEOPLE', 'TASKS']) process.env[`GOOGLE_OAUTH_${n}_URL`] = P;
Object.assign(process.env, { MEET_API_URL: `${P}/v2`, APPROX_CONNECTOR_KEY: 'probe-test-key-0123456789' });
after(() => { provider.close(); close(); for (const n of ['API', 'DOCS', 'SHEETS', 'SLIDES', 'PEOPLE', 'TASKS']) delete process.env[`GOOGLE_OAUTH_${n}_URL`]; delete process.env.MEET_API_URL; });

async function connect(u, id) {
  await db.run("DELETE FROM rate_buckets WHERE key LIKE 'conn%'");
  const s = await req('POST', `/api/connectors/${id}/connect`, { token: u.token });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const state = new URL(s.data.authorize_url).searchParams.get('state');
  const cb = await fetch(`${BASE}/api/connectors/oauth/callback?code=good-code&state=${state}`, { redirect: 'manual' });
  return cb.headers.get('location');
}
const entry = async (u, id) => (await req('GET', '/api/connectors', { token: u.token })).data.directory.find((x) => x.id === id);

test('directory reports server readiness and the account separately', async () => {
  const u = await makeUser();
  const d = (await req('GET', '/api/connectors', { token: u.token })).data.directory;
  const docs = d.find((x) => x.id === 'google-docs');
  assert.equal(docs.server_status, 'available'); assert.equal(docs.account_status, 'not_connected'); assert.deepEqual(docs.apis_disabled, []);
  const slack = d.find((x) => x.id === 'slack');
  assert.equal(slack.status, 'needs_setup'); assert.equal(slack.server_status, 'setup_required'); assert.equal(slack.account_status, 'not_connected');
});

test('a single-API connector whose API is off is NOT saved as connected; the API is named', async () => {
  const u = await makeUser();
  disabled = new Map([['/v1/documents', 'Google Docs API']]);
  const loc = await connect(u, 'google-docs');
  assert.match(loc, /connector_error=verify&reason=api_disabled&apis=Google%20Docs%20API/, loc);
  const e = await entry(u, 'google-docs');
  assert.notEqual(e.status, 'connected', 'never shown as connected while its only API is off');
  disabled = new Map();
});

test('a suite with one API off connects, but reports that API; Check/Retry re-probes and clears it once enabled', async () => {
  const u = await makeUser();
  disabled = new Map([['/v1/people', 'People API']]);
  const loc = await connect(u, 'google-workspace');
  assert.match(loc, /connected=google-workspace&apis_disabled=People%20API$/, loc);
  let e = await entry(u, 'google-workspace');
  assert.equal(e.status, 'connected'); assert.equal(e.account_status, 'connected'); assert.deepEqual(e.apis_disabled, ['People API']);
  let chk = await req('POST', '/api/connectors/google-workspace/check', { token: u.token });
  assert.equal(chk.data.ok, true); assert.deepEqual(chk.data.apis_disabled, ['People API']);
  disabled = new Map();   // administrator enabled it
  chk = await req('POST', '/api/connectors/google-workspace/check', { token: u.token });
  assert.equal(chk.data.ok, true); assert.deepEqual(chk.data.apis_disabled, []);
  e = await entry(u, 'google-workspace');
  assert.deepEqual(e.apis_disabled, []); assert.ok(e.last_ok_at);
});

test('Check on a connected single-API connector turns into Error when its API is switched off', async () => {
  const u = await makeUser();
  disabled = new Map();
  assert.match(await connect(u, 'google-sheets'), /connected=google-sheets$/);
  disabled = new Map([['/v4/spreadsheets', 'Google Sheets API']]);
  const chk = await req('POST', '/api/connectors/google-sheets/check', { token: u.token });
  assert.equal(chk.data.ok, false); assert.equal(chk.data.status, 'error'); assert.match(chk.data.message, /Google Sheets API is not enabled/);
  const e = await entry(u, 'google-sheets');
  assert.equal(e.status, 'error'); assert.equal(e.account_status, 'error'); assert.deepEqual(e.apis_disabled, ['Google Sheets API']);
  disabled = new Map();
});

test('admin "Verify server setup": provider pre-sign-in answers are stored and shown; admins only; no secrets', async () => {
  const u = await makeUser();
  assert.equal((await req('POST', '/api/admin/connectors/verify-setup', { token: u.token })).status >= 401, true, 'not for non-admins');
  const a = await makeUser(); await asAdmin(a);
  authorizeMode = 'ok';
  let r = await req('POST', '/api/admin/connectors/verify-setup', { token: a.token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = r.data.checks;
  assert.equal(c['google-docs'].result, 'ok'); assert.equal(c['google-workspace'].result, 'ok');
  assert.equal(c['outlook'].result, 'ok'); assert.equal(c['microsoft-365-suite'].result, 'ok');
  assert.equal(c.slack.result, 'setup_required'); assert.match(c.slack.detail, /SLACK_OAUTH_CLIENT_ID/);
  assert.equal(c.telegram.result, 'token');
  assert.doesNotMatch(JSON.stringify(r.data), /sec-|probe-test-key/);
  authorizeMode = 'bad';
  r = await req('POST', '/api/admin/connectors/verify-setup', { token: a.token });
  assert.equal(r.data.checks['google-drive'].result, 'error');
  assert.equal(r.data.checks['outlook'].result, 'error'); assert.match(r.data.checks['outlook'].detail, /AADSTS700016/);
  // Shown to people in the directory and to admins in the list.
  const e = await entry(u, 'google-drive');
  assert.equal(e.setup_check.result, 'error');
  const adm = (await req('GET', '/api/admin/connectors', { token: a.token })).data.connectors.find((x) => x.id === 'outlook');
  assert.equal(adm.setup_check.result, 'error');
  authorizeMode = 'ok';
});
