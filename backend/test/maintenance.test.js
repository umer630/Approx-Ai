// Maintenance Mode: persistent backend state, 503 gate for EVERY client session (health, status and the admin API stay
// open), admin-only control,
// automatic notices to EVERY eligible user (not a fixed list), one notice per user per event, retries, provider-confirmed
// counts, no notices without a provider, masked failure report, neutral copy (no greeting).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, asAdmin, close, db, supabase } from './helpers.js';
import { config } from '../src/config.js';
import { resetMaintenanceCache } from '../src/maintenance.js';
import { PROHIBITED_GREETING } from '../src/greetingguard.js';

// Mock transactional mail provider (Resend-compatible JSON). Fails one address once (500 → retried) and rejects one (400).
const got = []; let flaky = 0;
const provider = await new Promise((r) => { const s = http.createServer(async (rq, rs) => {
  const b = []; for await (const c of rq) b.push(c); const j = JSON.parse(Buffer.concat(b).toString());
  const to = j.to[0];
  if (to.startsWith('flaky') && flaky++ === 0) { rs.writeHead(500); return rs.end('{}'); }
  if (to.startsWith('bounce')) { rs.writeHead(422); return rs.end('{}'); }
  got.push(j); rs.writeHead(200, { 'content-type': 'application/json' }); rs.end('{"id":"x"}');
}); s.listen(0, '127.0.0.1', () => r(s)); });
after(() => { provider.close(); close(); });
const useProvider = () => Object.assign(config.mail, { transport: 'http', httpEndpoint: `http://127.0.0.1:${provider.address().port}/emails`, httpApiKey: 'test-key', from: 'Approx AI <no-reply@approx.test>' });
const noProvider = () => Object.assign(config.mail, { transport: 'outbox', httpEndpoint: '', httpApiKey: '' });

let ADMIN; let USERS = [];
const realEmail = async (u, local) => {
  const e = `${local}_${u.id.slice(-6)}@mailbox.dev`; await db.run('UPDATE users SET email = ? WHERE id = ?', e, u.id);
  const su = supabase.users.get(u.email.toLowerCase()); if (su) { supabase.users.delete(u.email.toLowerCase()); su.email = e; supabase.users.set(e, su); }
  u.email = e;
};
// Background delivery runs after the response; wait until the queue is empty (retries made due immediately).
async function settle(kind) {
  for (let i = 0; i < 100; i++) {
    await db.run("UPDATE maintenance_deliveries SET next_at = 0 WHERE status = 'queued'");
    const r = (await req('POST', '/api/admin/maintenance/deliver', { token: ADMIN.token })).data;
    const ev = r.events.find((e) => e.kind === kind);
    if (ev && ev.queued === 0) return ev;
    await new Promise((x) => setTimeout(x, 100));
  }
  throw new Error('queue did not settle');
}
const sentTo = (subject) => got.filter((m) => m.subject === subject).map((m) => m.to[0]);

test('setup: users of every kind', async () => {
  ADMIN = await asAdmin(await makeUser(), 'superadmin');
  for (const name of ['ana', 'bilal', 'chen', 'flaky', 'bounce']) { const u = await makeUser(); await realEmail(u, name); USERS.push(u); }
  // Confirmed in Supabase but never signed in since: locally still unverified → refreshed from Supabase at ON.
  const lateConfirm = await makeUser(); await realEmail(lateConfirm, 'late'); await db.run('UPDATE users SET email_verified = 0 WHERE id = ?', lateConfirm.id); USERS.push(lateConfirm);
  const unverified = await makeUser({ verify: false }); await realEmail(unverified, 'unverified'); await db.run('UPDATE users SET email_verified = 0 WHERE id = ?', unverified.id);
  const suspended = await makeUser(); await realEmail(suspended, 'suspended'); await db.run("UPDATE users SET status = 'suspended' WHERE id = ?", suspended.id);
  await makeUser();   // @example.com test address
});

test('off by default: app works; public status says off; only admins can switch', async () => {
  assert.equal((await req('GET', '/api/maintenance')).data.on, false);
  assert.equal((await req('GET', '/api/auth/me', { token: USERS[0].token })).status, 200);
  assert.equal((await req('PUT', '/api/admin/maintenance', { token: USERS[0].token, body: { on: true } })).status, 401);
  assert.equal((await req('GET', '/api/admin/maintenance')).status, 401);
});

test('ON without an email provider: nothing is claimed as sent', async () => {
  noProvider();
  const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, return_window: 'about 2 hours' } });
  assert.equal(r.status, 200); assert.equal(r.data.maintenance.on, true); assert.equal(r.data.mail.configured, false);
  const ev = r.data.events[0];
  assert.equal(ev.kind, 'start'); assert.equal(ev.provider_ready, false);
  assert.equal(ev.eligible, 6);                         // verified (incl. refreshed from Supabase), active, real addresses
  assert.equal(ev.verification_synced, 1);
  assert.equal(ev.blocked, 6); assert.equal(ev.skipped, 4); assert.equal(ev.accepted, 0); assert.equal(ev.delivered, null);
  assert.equal(ev.registered_users, 10);
  assert.deepEqual(ev.reasons.filter((x) => x.status === 'skipped').map((x) => x.reason).sort(), ['account_not_active', 'email_not_verified', 'test_address']);
});

test('gate: 503 for every client session (admins too), health/status/admin API open, data untouched', async () => {
  resetMaintenanceCache();
  const me = await req('GET', '/api/auth/me', { token: USERS[0].token });
  assert.equal(me.status, 503); assert.equal(me.data.error.code, 'maintenance'); assert.equal(me.data.error.maintenance.return_window, 'about 2 hours');
  assert.equal(me.headers.get('retry-after'), '300');
  assert.equal((await req('GET', '/api/chats', { token: USERS[1].token })).status, 503);
  assert.equal((await req('POST', '/api/auth/login', { body: { email: USERS[2].email, password: USERS[2].password } })).status, 503);
  assert.equal((await req('GET', '/api/health')).status, 200);
  assert.equal((await req('GET', '/healthz')).status, 200);
  const pub = (await req('GET', '/api/maintenance')).data;
  assert.deepEqual([pub.on, pub.return_window], [true, 'about 2 hours']); assert.equal(pub.by, undefined);
  assert.equal((await req('GET', '/api/auth/me', { token: ADMIN.token })).status, 503);     // admin's CLIENT session: blocked too
  assert.equal((await req('GET', '/api/admin/maintenance', { token: ADMIN.token })).status, 200);   // admin dashboard
  assert.equal((await db.one('SELECT COUNT(*) n FROM users')).n, 10);
});

test('state is persistent (stored in the database, not in memory)', async () => {
  const row = await db.one("SELECT value FROM platform_settings WHERE key = 'maintenance'");
  assert.equal(JSON.parse(row.value).on, true);
  resetMaintenanceCache();     // a fresh instance / restart reads the same state
  assert.equal((await req('GET', '/api/maintenance')).data.on, true);
});

test('admin test email shows the provider\'s exact answer', async () => {
  noProvider();
  const no = (await req('POST', '/api/admin/maintenance/test-email', { token: ADMIN.token, body: { to: 'owner@mailbox.dev' } })).data;
  assert.equal(no.accepted, false); assert.equal(no.status, 'stored'); assert.equal(no.explanation, 'no_mail_provider');
  useProvider();
  const yes = (await req('POST', '/api/admin/maintenance/test-email', { token: ADMIN.token, body: { to: 'owner@mailbox.dev' } })).data;
  assert.equal(yes.accepted, true); assert.equal(yes.message_id, 'x'); assert.equal(yes.to, 'o***@mailbox.dev');
  const bounce = (await req('POST', '/api/admin/maintenance/test-email', { token: ADMIN.token, body: { to: 'bounce@mailbox.dev' } })).data;
  assert.equal(bounce.accepted, false); assert.equal(bounce.status, 'failed_422');
  assert.equal((await req('POST', '/api/admin/maintenance/test-email', { token: USERS[0].token, body: {} })).status, 401);
  got.length = 0;
});

test('provider configured later: retry delivers to every eligible user, with retries; counts are provider-accepted', async () => {
  useProvider();
  const ev0 = (await req('GET', '/api/admin/maintenance', { token: ADMIN.token })).data.events[0];
  const r = await req('POST', `/api/admin/maintenance/events/${ev0.id}/retry`, { token: ADMIN.token });
  assert.equal(r.data.requeued, 6);
  const ev = await settle('start');
  assert.deepEqual([ev.accepted, ev.accepted_with_message_id, ev.failed, ev.queued, ev.skipped, ev.delivered], [5, 5, 1, 0, 4, null]); assert.ok(ev.finished_at);
  assert.deepEqual(ev.recent_failures.map((x) => x.to), [`b***@mailbox.dev`]);   // masked, never the list
  assert.match(ev.recent_failures[0].error, /^failed_422/);
  const to = sentTo('Approx AI is temporarily unavailable for maintenance');
  assert.equal(to.length, 5); assert.equal(new Set(to).size, 5);
  assert.ok(to.some((x) => x.startsWith('late_')));
  assert.ok(!to.some((x) => /unverified|suspended|example\.com/.test(x)));
  const m = got.find((x) => x.subject.includes('maintenance'));
  assert.match(m.text, /^Approx AI is temporarily undergoing scheduled maintenance/); assert.match(m.text, /Expected return: about 2 hours\./);
  assert.match(m.text, /account, chats and files are safe/); assert.ok(!PROHIBITED_GREETING.test(m.text));
});

test('public pump: moves only queued notices, never duplicates', async () => {
  const before = got.length;
  const p = await req('POST', '/api/maintenance/pump');
  assert.equal(p.status, 200); assert.equal(p.data.ran, false); assert.equal(p.data.reason, 'nothing_queued');
  assert.equal(got.length, before);
});

test('duplicate prevention: switching ON again or delivering again sends nothing new', async () => {
  const before = got.length;
  const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, return_window: 'about 3 hours' } });
  assert.equal(r.data.changed, false); assert.equal(r.data.event_id, null);
  await req('POST', '/api/admin/maintenance/deliver', { token: ADMIN.token });
  assert.equal(got.length, before);
  assert.equal((await req('GET', '/api/maintenance')).data.return_window, 'about 3 hours');
});

test('OFF: app restored immediately and one "live again" notice per eligible user', async () => {
  const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: false, updates: '- Multi-agent meeting panel\n- Voice rooms' } });
  assert.equal(r.data.maintenance.on, false); assert.ok(r.data.event_id);
  assert.equal((await req('GET', '/api/auth/me', { token: USERS[0].token })).status, 200);
  assert.equal((await req('GET', '/api/auth/me', { token: ADMIN.token })).status, 200);
  const ev = await settle('end');
  assert.equal(ev.kind, 'end'); assert.deepEqual([ev.eligible, ev.accepted, ev.failed], [6, 5, 1]);
  const live = got.filter((x) => x.subject === 'Approx AI is live again');
  assert.equal(live.length, 5);
  assert.match(live[0].text, /LIVE again/); assert.match(live[0].text, /sign in and check the app now: http/); assert.match(live[0].text, /Multi-agent meeting panel/);
  assert.ok(!PROHIBITED_GREETING.test(live[0].text));
  // OFF again: no new event, no new mail.
  const again = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: false } });
  assert.equal(again.data.event_id, null); assert.equal(got.filter((x) => x.subject === 'Approx AI is live again').length, 5);
});
