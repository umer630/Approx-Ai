// Connectors without a sign-in app on the server (no CLIENT_ID/SECRET) fall back to the person's own token when the
// service offers one (GitHub, Linear, Notion…). The token is checked with the service before the connector shows
// Connected, it is stored sealed, and the sign-in route stays closed for them.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, db } from './helpers.js';

const GH = `ghp_${'A'.repeat(36)}`; const LIN = `lin_api_${'b'.repeat(40)}`;
const seen = [];
const provider = http.createServer((rq, rs) => {
  let raw = ''; rq.on('data', (c) => { raw += c; }); rq.on('end', () => {
    seen.push({ path: rq.url, auth: rq.headers.authorization || '' });
    const send = (code, j) => { rs.writeHead(code, { 'content-type': 'application/json' }); rs.end(JSON.stringify(j)); };
    if (rq.url === '/gh-user') return rq.headers.authorization === `Bearer ${GH}` ? send(200, { login: 'umer-dev' }) : send(401, { message: 'Bad credentials' });
    if (rq.url === '/linear') return rq.headers.authorization === LIN ? send(200, { data: { viewer: { name: 'Umer', email: 'u@example.com' } } }) : send(401, { errors: [{ message: 'auth' }] });
    send(404, {});
  });
});
await new Promise((r) => provider.listen(0, '127.0.0.1', r));
const P = `http://127.0.0.1:${provider.address().port}`;
for (const k of ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET', 'LINEAR_OAUTH_CLIENT_ID', 'LINEAR_OAUTH_CLIENT_SECRET']) delete process.env[k];
Object.assign(process.env, { APPROX_CONNECTOR_KEY: 'personal-test-key-0123456789', GITHUB_OAUTH_TEST_URL: `${P}/gh-user`, LINEAR_OAUTH_TEST_URL: `${P}/linear` });
after(() => { provider.close(); close(); });

const entry = async (token, id) => (await req('GET', '/api/connectors', { token })).data.directory.find((c) => c.id === id);

test('no server sign-in app: GitHub is offered with a personal token, not shown as needing setup', async () => {
  const u = await makeUser();
  const gh = await entry(u.token, 'github');
  assert.equal(gh.auth, 'token');
  assert.equal(gh.status, 'available');
  assert.deepEqual(gh.fields.map((f) => [f.name, f.secret]), [['token', true]]);
  assert.match(gh.setup.personal.console, /^https:\/\/github\.com\//);
  assert.ok(gh.setup.personal.steps.length >= 2);
  const s = await req('POST', '/api/connectors/github/connect', { token: u.token });
  assert.equal(s.status, 400); assert.equal(s.data.error.code, 'connector_uses_token');
});

test('a token in the wrong format or refused by the service is not saved; a good one connects, sealed', async () => {
  const u = await makeUser();
  const badShape = await req('POST', '/api/connectors/github/token', { token: u.token, body: { fields: { token: 'hello' } } });
  assert.equal(badShape.status, 400);
  const refused = await req('POST', '/api/connectors/github/token', { token: u.token, body: { fields: { token: `ghp_${'Z'.repeat(36)}` } } });
  assert.equal(refused.status, 400); assert.equal(refused.data.error.code, 'connector_token_refused');
  assert.equal((await entry(u.token, 'github')).status, 'available');
  const ok = await req('POST', '/api/connectors/github/token', { token: u.token, body: { fields: { token: GH } } });
  assert.equal(ok.status, 200); assert.equal(ok.data.status, 'connected');
  assert.equal((await entry(u.token, 'github')).status, 'connected');
  const row = await db.one('SELECT token_enc FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, 'github');
  assert.ok(row && !String(row.token_enc).includes(GH), 'stored sealed, never in plain text');
  const chk = await req('POST', '/api/connectors/github/check', { token: u.token });
  assert.equal(chk.data.ok, true);
  // Another person cannot see or remove it; disconnect forgets the sealed token and shows the connector as available again.
  const other = await makeUser();
  assert.equal((await req('DELETE', '/api/connectors/github', { token: other.token })).status, 404);
  const off = await req('DELETE', '/api/connectors/github', { token: u.token });
  assert.equal(off.status, 200); assert.equal(off.data.status, 'disconnected');
  assert.equal(await db.one('SELECT 1 x FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, 'github'), undefined);
  assert.equal((await entry(u.token, 'github')).status, 'available');
  assert.equal((await req('DELETE', '/api/connectors/github', { token: u.token })).status, 404);
});

test('Linear personal keys are sent bare (no Bearer), as Linear requires', async () => {
  const u = await makeUser();
  const ok = await req('POST', '/api/connectors/linear/token', { token: u.token, body: { fields: { token: LIN } } });
  assert.equal(ok.status, 200);
  assert.ok(seen.some((s) => s.path === '/linear' && s.auth === LIN));
});

test('once the server has a sign-in app, the connector goes back to its sign-in page', async () => {
  const u = await makeUser();
  Object.assign(process.env, { GITHUB_OAUTH_CLIENT_ID: 'cid', GITHUB_OAUTH_CLIENT_SECRET: 'sec' });
  try { assert.equal((await entry(u.token, 'github')).auth, 'oauth'); }
  finally { delete process.env.GITHUB_OAUTH_CLIENT_ID; delete process.env.GITHUB_OAUTH_CLIENT_SECRET; }
});
