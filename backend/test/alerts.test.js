// Emergency Alerts & Monitoring: registry-driven detection (4xx spikes, sign-in attack, feature-specific 5xx, slow
// database), per-code e-mail / SMS switches (superadmin only), the predefined template in every alert, retries of
// e-mails the provider did not accept, the admin "Send test alert", and one-way SMS through a mocked provider.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, asAdmin, close, db } from './helpers.js';
import { config } from '../src/config.js';
import { recordServerError, monitorTick, retryFailedAlerts } from '../src/incidents.js';
import { __setSmsFetch, smsConfigured, sendSms } from '../src/sms.js';

// Mock mail provider; `failNext` makes the next N sends fail with HTTP 500.
const mails = []; let failNext = 0;
const provider = await new Promise((r) => { const s = http.createServer(async (rq, rs) => {
  const b = []; for await (const c of rq) b.push(c); const j = JSON.parse(Buffer.concat(b).toString());
  if (failNext > 0) { failNext--; rs.writeHead(500); return rs.end('{"error":"temporary"}'); }
  mails.push({ to: j.to[0], subject: j.subject, text: j.text }); rs.writeHead(200, { 'content-type': 'application/json' }); rs.end(JSON.stringify({ id: `msg_${mails.length}` }));
}); s.listen(0, '127.0.0.1', () => r(s)); });
after(() => { provider.close(); close(); __setSmsFetch(null); });
Object.assign(config.mail, { transport: 'http', httpEndpoint: `http://127.0.0.1:${provider.address().port}/emails`, httpApiKey: 'test-key', from: 'Approx AI <alerts@approx.test>' });

let ADMIN; let SUPER;
const clearErrors = () => db.run('DELETE FROM server_error_minutes');
const resolveAll = () => db.run("UPDATE incidents SET status = 'resolved', resolved_at = ? WHERE status = 'open'", Date.now());

test('setup: one confirmed contact', async () => {
  ADMIN = await asAdmin(await makeUser(), 'admin'); SUPER = await asAdmin(await makeUser(), 'superadmin');
  await db.run('DELETE FROM rate_buckets');
  await db.run("INSERT INTO emergency_contacts (id, email, status, created_by, created_at, updated_at) VALUES ('ec_t1', 'oncall@ops.dev', 'active', 'test', ?, ?)", Date.now(), Date.now());
});

test('4xx answers are counted on the API only; a 401 flood on sign-in opens SECURITY_SIGN_IN_ATTACK', async () => {
  await clearErrors();
  await recordServerError('/index.html', 404, 'not_found');           // static path: not counted
  for (let i = 0; i < 3; i++) await recordServerError('/api/nope', 404, 'not_found');
  const rows = await db.all('SELECT route, code, n FROM server_error_minutes');
  assert.deepEqual(rows.map((r) => [r.route, r.code, r.n]), [['/api/nope', 'http_404', 3]]);
  // the real handler records a 401 too
  assert.equal((await req('GET', '/api/admin/system-health')).status, 401);
  assert.ok(await db.one("SELECT 1 FROM server_error_minutes WHERE code = 'http_401' AND route = '/api/admin/system-health'"));
  await clearErrors();
  for (let i = 0; i < 50; i++) await recordServerError('/api/auth/login', 401, 'invalid_credentials');
  const before = mails.length;
  const r = await monitorTick({ source: 'test' });
  assert.ok(r.codes.includes('APPROX-ERR-026'), JSON.stringify(r.codes));
  const m = mails.slice(before).find((x) => /APPROX-ERR-026/.test(x.subject));
  assert.ok(m, 'alert e-mail sent');
  assert.match(m.subject, /\[Approx AI HIGH\] APPROX-ERR-026 — SECURITY SIGN IN ATTACK/);
  for (const re of [/Error: SECURITY_SIGN_IN_ATTACK/, /Severity: High/, /Affected service: Sign-in/, /Incident ID: inc_/, /Recommended action: /, /Evidence: .*\/api\/auth\/login/, /emergency\?token=/]) assert.match(m.text, re);
  await clearErrors(); await resolveAll();
});

test('feature failures: chat 5xx below the API threshold opens CHAT_MESSAGE_FAILURE (not both)', async () => {
  process.env.INCIDENT_5XX_THRESHOLD = '20';
  for (let i = 0; i < 6; i++) await recordServerError('/api/chats/chat_abcdef123456/messages', 500, 'TypeError');
  let r = await monitorTick({ source: 'test' });
  assert.deepEqual(r.codes, ['APPROX-ERR-024']);
  await resolveAll(); await clearErrors();
  for (let i = 0; i < 25; i++) await recordServerError('/api/chats/chat_abcdef123456/messages', 500, 'TypeError');
  r = await monitorTick({ source: 'test' });
  assert.deepEqual(r.codes, ['APPROX-ERR-003'], 'above the API threshold: one API_SERVER_ERROR incident only');
  await resolveAll(); await clearErrors();
});

test('switches: superadmin only; e-mail off for a code → incident recorded, no e-mail', async () => {
  assert.equal((await req('GET', '/api/admin/alerts/registry')).status, 401);
  const reg = await req('GET', '/api/admin/alerts/registry', { token: ADMIN.token });
  assert.equal(reg.status, 200); assert.ok(reg.data.errors.length >= 27);
  assert.equal(reg.data.prefs['APPROX-ERR-017'].email, false, 'Low severity off by default');
  assert.equal((await req('PATCH', '/api/admin/alerts/prefs', { token: ADMIN.token, body: { prefs: { 'APPROX-ERR-024': { email: false } } } })).status, 403);
  assert.equal((await req('PATCH', '/api/admin/alerts/prefs', { token: SUPER.token, body: { prefs: { 'APPROX-ERR-999': { email: false } } } })).status, 400);
  const p = await req('PATCH', '/api/admin/alerts/prefs', { token: SUPER.token, body: { prefs: { 'APPROX-ERR-024': { email: false } } } });
  assert.equal(p.status, 200); assert.equal(p.data.prefs['APPROX-ERR-024'].email, false);
  const before = mails.length;
  for (let i = 0; i < 6; i++) await recordServerError('/api/chats/x/messages', 500, 'TypeError');
  const r = await monitorTick({ source: 'test' });
  assert.equal(r.opened.length, 1); assert.equal(r.opened[0].alerts.skipped, 1);
  assert.equal(mails.length, before, 'no e-mail for a switched-off code');
  assert.ok(await db.one("SELECT 1 FROM audit_logs WHERE action = 'alerts.prefs_changed'"));
  await req('PATCH', '/api/admin/alerts/prefs', { token: SUPER.token, body: { prefs: { 'APPROX-ERR-024': { email: true } } } });
  await resolveAll(); await clearErrors();
});

test('retries: an alert the provider refused is retried (max 3 attempts), never duplicated once accepted', async () => {
  failNext = 1;
  for (let i = 0; i < 6; i++) await recordServerError('/api/files/upload', 500, 'Error');
  const r = await monitorTick({ source: 'test' });
  assert.equal(r.opened[0].alerts.failed, 1);
  const id = r.opened[0].id;
  let row = await db.one('SELECT status, attempts FROM incident_alerts WHERE incident_id = ?', id);
  assert.deepEqual([row.status === 'sent', row.attempts], [false, 1]);
  const before = mails.length;
  const rt = await retryFailedAlerts();
  assert.deepEqual([rt.retried, rt.accepted], [1, 1]);
  row = await db.one('SELECT status, attempts FROM incident_alerts WHERE incident_id = ?', id);
  assert.deepEqual([row.status, row.attempts], ['sent', 2]);
  assert.match(mails.at(-1).subject, /APPROX-ERR-023 — FILE UPLOAD FAILURE/);
  assert.equal((await retryFailedAlerts()).retried, 0, 'accepted rows are not sent again');
  assert.equal(mails.length, before + 1);
  // a row that keeps failing stops after MAX_ATTEMPTS
  await db.run("UPDATE incident_alerts SET status = 'failed_http', attempts = 3 WHERE incident_id = ?", id);
  assert.equal((await retryFailedAlerts()).retried, 0);
  const sh = await req('GET', '/api/admin/system-health', { token: ADMIN.token });
  const f = sh.data.failed_attempts.find((x) => x.incident_id === id);
  assert.deepEqual([f.retrying, f.email], [false, 'o***@o***.dev']);
  await resolveAll(); await clearErrors();
});

test('Send test alert: superadmin only, every verified contact, provider answer recorded, addresses hidden', async () => {
  assert.equal((await req('POST', '/api/admin/alerts/test', { token: ADMIN.token, body: {} })).status, 403);
  const before = mails.length;
  const r = await req('POST', '/api/admin/alerts/test', { token: SUPER.token, body: { code: 'APPROX-ERR-002' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.results.map((x) => [x.channel, x.accepted, x.to]), [['email', true, 'o***@o***.dev']]);
  assert.ok(r.data.results[0].provider_message_id);
  assert.equal(mails.length, before + 1);
  assert.match(mails.at(-1).subject, /TEST — APPROX-ERR-002 — DATABASE CONNECTION FAILURE/);
  assert.match(mails.at(-1).text, /This is a TEST/);
  const sh = await req('GET', '/api/admin/system-health', { token: ADMIN.token });
  assert.equal(sh.data.last_test.code, 'APPROX-ERR-002');
  assert.ok(!JSON.stringify(sh.data).includes('@ops.dev'));
  assert.equal(sh.data.sms.configured, false);
});

test('one-way SMS: off unless configured; Twilio request shape; critical alert sends ONE SMS per number', async () => {
  assert.equal(smsConfigured(), false);
  assert.equal((await sendSms('+923001234567', 'x')).status, 'not_configured');
  const calls = [];
  __setSmsFetch(async (url, opt) => { calls.push({ url, body: Object.fromEntries(new URLSearchParams(opt.body)), auth: opt.headers.authorization });
    return { status: 201, json: async () => ({ sid: `SM${calls.length}`, status: 'queued' }) }; });
  Object.assign(process.env, { SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC_test', TWILIO_AUTH_TOKEN: 'secret', TWILIO_FROM: '+15005550006', ALERT_SMS_TO: '+923001234567, bad, +447700900123' });
  try {
    assert.equal(smsConfigured(), true);
    // a Critical code: database slow is Medium (no SMS by default) — use the AI/auth path via a direct incident instead
    await db.run("INSERT INTO incidents (id, fingerprint, kind, severity, title, detail, status, opened_at, last_seen_at, code) VALUES ('inc_sms', 'x', 'application_crash', 'critical', 'test', '{}', 'open', ?, ?, 'APPROX-ERR-001')", Date.now(), Date.now());
    const { sendTestAlert } = await import('../src/incidents.js');
    const t = await sendTestAlert({ id: 'adm' }, { code: 'APPROX-ERR-001', sms: true });
    const sms = t.results.filter((x) => x.channel === 'sms');
    assert.deepEqual(sms.map((x) => [x.to, x.accepted]), [['+92•••••4567', true], ['+44•••••0123', true]]);
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /\/Accounts\/AC_test\/Messages\.json$/);
    assert.deepEqual([calls[0].body.To, calls[0].body.From], ['+923001234567', '+15005550006']);
    assert.ok(calls[0].body.Body.length <= 160);
    assert.ok(!JSON.stringify(t).includes('secret'));
  } finally {
    for (const k of ['SMS_PROVIDER', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM', 'ALERT_SMS_TO']) delete process.env[k];
    __setSmsFetch(null);
  }
});
