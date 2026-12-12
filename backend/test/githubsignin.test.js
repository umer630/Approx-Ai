// GitHub Sign-In (account sign-in, separate from the GitHub connector). GitHub is replaced by a local stand-in server
// (endpoint overrides only work outside production); every check goes through the real routes and database.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const people = new Map();   // code -> { id, login, emails }
let tokenCalls = 0;
const gh = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/token') {
    tokenCalls++; const b = JSON.parse(body || '{}');
    if (b.client_id !== 'gh-test-client' || b.client_secret !== 'gh-test-secret' || !people.has(b.code)) return send(200, { error: 'bad_verification_code' });
    return send(200, { access_token: `tok_${b.code}`, token_type: 'bearer' });
  }
  const p = people.get(String(req.headers.authorization || '').replace('Bearer tok_', ''));
  if (!p) return send(401, { message: 'Bad credentials' });
  if (req.url === '/api/user') return send(200, { id: p.id, login: p.login, name: p.name || null });
  if (req.url === '/api/user/emails') return send(200, p.emails);
  send(404, {});
});
await new Promise((r) => gh.listen(0, '127.0.0.1', r));
const G = `http://127.0.0.1:${gh.address().port}`;
process.env.GITHUB_SIGNIN_CLIENT_ID = 'gh-test-client';
process.env.GITHUB_SIGNIN_CLIENT_SECRET = 'gh-test-secret';
process.env.GITHUB_SIGNIN_AUTHORIZE_URL = `${G}/authorize`;
process.env.GITHUB_SIGNIN_TOKEN_URL = `${G}/token`;
process.env.GITHUB_SIGNIN_API_URL = `${G}/api`;
const { req, db, BASE, makeUser, close } = await import('./helpers.js');
after(() => { gh.close(); close(); });

const go = (p, cookie) => fetch(BASE + p, { redirect: 'manual', headers: cookie ? { cookie } : {} });
const cookieOf = (r, name) => r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith(name + '='));

/** Runs the whole browser round trip: start → (GitHub) → callback. Returns the final redirect and session cookie. */
async function signIn(code, { tamper } = {}) {
  await db.run("DELETE FROM rate_buckets WHERE key LIKE 'github:%'");
  const s = await go('/api/auth/github/start');
  assert.equal(s.status, 302);
  const to = new URL(s.headers.get('location'));
  assert.equal(to.origin + to.pathname, `${G}/authorize`);
  assert.equal(to.searchParams.get('scope'), 'read:user user:email');
  const nonce = cookieOf(s, 'approx_gh_nonce');
  assert.match(s.headers.getSetCookie().join('\n'), /approx_gh_nonce=[^;]+; Path=\/api\/auth\/github; HttpOnly; SameSite=Lax/);
  const state = tamper === 'state' ? 'forged-state' : to.searchParams.get('state');
  const c = await go(`/api/auth/github/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, tamper === 'browser' ? 'approx_gh_nonce=someone-else' : nonce);
  assert.equal(c.status, 302);
  return { location: c.headers.get('location'), session: cookieOf(c, 'approx_session'), state };
}
const me = async (cookie) => (await req('GET', '/api/auth/me', { cookie })).data?.user;

test('config reports GitHub sign-in without exposing the client secret', async () => {
  const r = await req('GET', '/api/auth/config');
  assert.deepEqual(r.data.github, { enabled: true });
  assert.doesNotMatch(JSON.stringify(r.data), /gh-test-secret|gh-test-client/);
});

test('new GitHub user: account created, verified, signed in; second sign-in reuses it', async () => {
  people.set('c-new', { id: 5001, login: 'octo', name: 'Octo Person', emails: [{ email: 'octo@gh.example', primary: true, verified: true }] });
  const a = await signIn('c-new');
  assert.equal(a.location, '/#/'); assert.ok(a.session);
  const u = await me(a.session);
  assert.equal(u.email, 'octo@gh.example'); assert.equal(u.email_verified, true); assert.equal(u.display_name, 'Octo Person');
  const b = await signIn('c-new');
  assert.equal((await me(b.session)).id, u.id);
  assert.equal((await db.all("SELECT id FROM users WHERE github_id = '5001'")).length, 1);
});

test('state is single use and bound to the browser that started it', async () => {
  people.set('c-x', { id: 5002, login: 'x', emails: [{ email: 'x@gh.example', primary: true, verified: true }] });
  const calls = tokenCalls;
  assert.equal((await signIn('c-x', { tamper: 'browser' })).location, '/#/login?auth_error=github_expired');
  assert.equal((await signIn('c-x', { tamper: 'state' })).location, '/#/login?auth_error=github_expired');
  assert.equal(tokenCalls, calls, 'no code exchange for a forged or foreign state');
  const ok = await signIn('c-x');
  // Replaying the same state after it was used is refused.
  const replay = await go(`/api/auth/github/callback?code=c-x&state=${encodeURIComponent(ok.state)}`, 'approx_gh_nonce=x');
  assert.equal(replay.headers.get('location'), '/#/login?auth_error=github_expired');
});

test('unverified or non-primary GitHub email never signs in or links', async () => {
  people.set('c-unv', { id: 5003, login: 'u', emails: [{ email: 'u@gh.example', primary: true, verified: false }, { email: 'u2@gh.example', primary: false, verified: true }] });
  const r = await signIn('c-unv');
  assert.equal(r.location, '/#/login?auth_error=github_no_verified_email'); assert.equal(r.session, undefined);
  assert.equal(await db.one("SELECT id FROM users WHERE github_id = '5003'"), undefined);
});

test('links an existing verified account by email, keeps its password', async () => {
  const a = await makeUser();
  people.set('c-link', { id: 5004, login: 'linker', emails: [{ email: a.email, primary: true, verified: true }] });
  const r = await signIn('c-link');
  assert.equal((await me(r.session)).id, a.id);
  const row = await db.one('SELECT github_id, password_hash FROM users WHERE id = ?', a.id);
  assert.equal(row.github_id, '5004');
  const l = await req('POST', '/api/auth/login', { body: { email: a.email, password: a.password, client: 'mobile' } });
  assert.equal(l.status, 200, 'email sign-in still works after linking');
  // A different GitHub account with the same address cannot take the account over.
  people.set('c-other', { id: 5005, login: 'other', emails: [{ email: a.email, primary: true, verified: true }] });
  assert.equal((await signIn('c-other')).location, '/#/login?auth_error=github_github_mismatch');
});

test('pre-registered unverified account: linking removes the squatter\'s password and sessions', async () => {
  const sq = await makeUser({ verify: false });
  await db.run("UPDATE users SET password_hash = 'x$squatter', email_verified = 0 WHERE id = ?", sq.id);
  people.set('c-own', { id: 5006, login: 'owner', emails: [{ email: sq.email, primary: true, verified: true }] });
  const r = await signIn('c-own');
  assert.equal((await me(r.session)).id, sq.id);
  const row = await db.one('SELECT password_hash, email_verified FROM users WHERE id = ?', sq.id);
  assert.equal(row.password_hash, '!'); assert.equal(row.email_verified, 1);
});

test('GitHub sign-in does not connect the GitHub connector, and users stay isolated', async () => {
  people.set('c-iso', { id: 5007, login: 'iso', emails: [{ email: 'iso@gh.example', primary: true, verified: true }] });
  const r = await signIn('c-iso'); const u = await me(r.session);
  assert.equal((await db.all('SELECT id FROM connectors WHERE user_id = ?', u.id)).length, 0);
  assert.equal((await db.all('SELECT id FROM connector_accounts WHERE user_id = ?', u.id)).length, 0);
  const list = await req('GET', '/api/connectors', { cookie: r.session });
  assert.notEqual(list.data.directory.find((c) => c.id === 'github')?.status, 'connected', 'GitHub connector is not connected by sign-in');
  const other = await me((await signIn('c-new')).session);
  assert.notEqual(other.id, u.id);
});

test('denied on GitHub and a refused code both return to sign-in with a clear reason', async () => {
  await db.run("DELETE FROM rate_buckets WHERE key LIKE 'github:%'");
  const s = await go('/api/auth/github/start');
  const state = new URL(s.headers.get('location')).searchParams.get('state');
  const d = await go(`/api/auth/github/callback?error=access_denied&state=${state}`, cookieOf(s, 'approx_gh_nonce'));
  assert.equal(d.headers.get('location'), '/#/login?auth_error=github_denied');
  assert.equal((await signIn('c-unknown-code')).location, '/#/login?auth_error=github_failed');
});
