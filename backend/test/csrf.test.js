// Login CSRF regression: sign-in / sign-up / sign-out must work for a browser that still carries a valid session
// cookie but no CSRF token (the production failure), while every other cookie-authenticated write keeps requiring
// the token, and cross-site requests are refused. Plus sliding session renewal and expiry.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close, db, BASE } from './helpers.js';
import { config } from '../src/config.js';

after(close);
const post = (path, { cookie, csrf, body = {}, headers = {} } = {}) => fetch(BASE + path, { method: 'POST',
  headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf-token': csrf } : {}), ...headers }, body: JSON.stringify(body) });
async function webLogin(u, extra = {}) {
  const r = await post('/api/auth/login', { body: { email: u.email, password: u.password }, ...extra });
  const j = await r.json();
  return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], csrf: j.csrf_token, body: j };
}
const resetLimits = () => db.run("DELETE FROM rate_buckets WHERE key LIKE 'login%'");

test('the production failure: signing in again with a stale session cookie and no CSRF token works (was 403 csrf_failed)', async () => {
  const u = await makeUser(); await resetLimits();
  const first = await webLogin(u);
  assert.equal(first.status, 200); assert.ok(first.cookie && first.csrf);
  // The page reloaded, /api/auth/me failed once, the sign-in screen is shown: no token in memory, cookie still sent.
  const again = await webLogin(u, { cookie: first.cookie });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.notEqual(again.cookie, first.cookie, 'a new session cookie is issued');
  // The replaced session is revoked, not left valid behind the new cookie.
  assert.equal((await req('GET', '/api/auth/me', { cookie: first.cookie })).status, 401);
  const me = await req('GET', '/api/auth/me', { cookie: again.cookie });
  assert.equal(me.status, 200); assert.equal(me.data.csrf_token, again.csrf, 'the token returned at sign-in matches the session');
});

test('sign-out works without the CSRF token and clears exactly the cookie session', async () => {
  const u = await makeUser(); await resetLimits();
  const a = await webLogin(u); const b = await webLogin(u);   // two browsers
  const r = await post('/api/auth/logout', { cookie: a.cookie });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /approx_session=;.*Max-Age=0/);
  assert.equal((await req('GET', '/api/auth/me', { cookie: a.cookie })).status, 401, 'this browser is signed out');
  assert.equal((await req('GET', '/api/auth/me', { cookie: b.cookie })).status, 200, 'the other browser is not');
  assert.equal((await req('GET', '/api/auth/me', { token: u.token })).status, 200, 'the Android session is not');
});

test('CSRF is still enforced on every other cookie-authenticated write', async () => {
  const u = await makeUser(); await resetLimits();
  const s = await webLogin(u);
  let r = await post('/api/chats', { cookie: s.cookie });
  assert.equal(r.status, 403); assert.equal((await r.json()).error.code, 'csrf_failed');
  r = await post('/api/chats', { cookie: s.cookie, csrf: 'x'.repeat(s.csrf.length) });
  assert.equal(r.status, 403, 'a wrong token of the right length is refused');
  r = await post('/api/chats', { cookie: s.cookie, csrf: s.csrf });
  assert.equal(r.status, 201);
  // Bearer (Android) is not ambient: no CSRF token needed.
  assert.equal((await req('POST', '/api/chats', { token: u.token, body: {} })).status, 201);
});

test('cross-site sign-in / sign-up / sign-out are refused (login CSRF); same-origin and the app are allowed', async () => {
  const u = await makeUser(); await resetLimits();
  for (const headers of [{ origin: 'https://evil.example' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }]) {
    for (const path of ['/api/auth/login', '/api/auth/signup', '/api/auth/logout', '/api/auth/google']) {
      const r = await post(path, { headers, body: { email: u.email, password: u.password } });
      assert.equal(r.status, 403, `${path} ${JSON.stringify(headers)}`); assert.equal((await r.json()).error.code, 'origin_rejected');
    }
  }
  const own = new URL(config.publicUrl || BASE).origin;
  assert.equal((await webLogin(u, { headers: { origin: own, 'sec-fetch-site': 'same-origin' } })).status, 200, 'the web app (same origin)');
  assert.equal((await webLogin(u, { headers: { origin: BASE } })).status, 200, 'same host (preview deployments)');
  assert.equal((await webLogin(u)).status, 200, 'the Android app (no Origin header)');
});

test('wrong password and unknown accounts still fail clearly; nothing is created', async () => {
  const u = await makeUser(); await resetLimits();
  const bad = await webLogin({ email: u.email, password: 'WrongPassw0rd!' });
  assert.equal(bad.status, 401); assert.equal(bad.cookie, undefined);
  const none = await webLogin({ email: `nobody_${Date.now()}@example.com`, password: 'WrongPassw0rd!' });
  assert.equal(none.status, 401);
});

test('repeated sign-up of an existing account never overwrites its password', async () => {
  const u = await makeUser(); await resetLimits();
  await db.run("DELETE FROM rate_buckets WHERE key LIKE 'signup:%'");
  const r = await post('/api/auth/signup', { body: { email: u.email, password: 'AnotherPassw0rd!' } });
  assert.ok([200, 202, 409].includes(r.status), String(r.status));
  assert.equal((await webLogin(u)).status, 200, 'the original password still signs in');
  assert.equal((await webLogin({ email: u.email, password: 'AnotherPassw0rd!' })).status, 401, 'the new one does not');
});

test('sessions: active ones are renewed (sliding expiry); expired or revoked ones are refused with 401', async () => {
  const u = await makeUser(); await resetLimits();
  const s = await webLogin(u);
  const row = await db.one('SELECT id FROM sessions WHERE csrf_token = ?', s.csrf);
  await db.run('UPDATE sessions SET expires_at = ? WHERE id = ?', Date.now() + 3600_000, row.id);   // 1 hour left
  const me = await fetch(BASE + '/api/auth/me', { headers: { cookie: s.cookie } });
  assert.equal(me.status, 200);
  assert.match(me.headers.get('set-cookie') || '', /approx_session=.+Max-Age=\d{6,}/, 'the cookie is re-issued with a full lifetime');
  const after1 = await db.one('SELECT expires_at FROM sessions WHERE id = ?', row.id);
  assert.ok(after1.expires_at > Date.now() + 86400_000, 'expiry extended');
  await db.run('UPDATE sessions SET expires_at = ? WHERE id = ?', Date.now() - 1000, row.id);
  const exp = await req('GET', '/api/auth/me', { cookie: s.cookie });
  assert.equal(exp.status, 401); assert.equal(exp.data.error.code, 'unauthorized');
  // An expired session does not block signing in again in the same browser.
  assert.equal((await webLogin(u, { cookie: s.cookie })).status, 200);
});
