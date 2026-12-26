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
import crypto from 'node:crypto';
import { setJwksFetcher } from '../src/ghoidc.js';
import { SMTPServer } from 'smtp-server';

// A stand-in for GitHub's OIDC signing key: tokens are signed exactly like GitHub's (RS256 + kid from JWKS).
const gh = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ghJwk = { ...gh.publicKey.export({ format: 'jwk' }), kid: 'gh-test-kid', alg: 'RS256', use: 'sig' };
setJwksFetcher(async () => [ghJwk]);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function ghToken(over = {}, key = gh.privateKey) {
  const t = Math.floor(Date.now() / 1000);
  const c = { iss: 'https://token.actions.githubusercontent.com', aud: 'approx-ai-maintenance-pump', repository: 'umer630/Approx-Ai', ref: 'refs/heads/ccr-b9e70091-57vl48',
    workflow_ref: 'umer630/Approx-Ai/.github/workflows/maintenance-mail-pump.yml@refs/heads/ccr-b9e70091-57vl48', run_id: '123', iat: t, nbf: t - 5, exp: t + 300, ...over };
  const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'gh-test-kid' }); const body = b64(c);
  return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
}
const pumpWith = (headers, q = '') => req('POST', `/api/maintenance/pump${q}`, { headers });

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
  const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, notify: true, confirm_recipients: 6, return_window: 'about 2 hours' } });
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

test('pump: only the scheduled workflow (GitHub OIDC) or the pump key may call it; never duplicates', async () => {
  assert.equal((await pumpWith({})).status, 401);
  const bad = { 'wrong repository': { repository: 'someone/else', workflow_ref: 'someone/else/.github/workflows/maintenance-mail-pump.yml@refs/heads/main' },
    'wrong workflow': { workflow_ref: 'umer630/Approx-Ai/.github/workflows/other.yml@refs/heads/ccr-b9e70091-57vl48' },
    'wrong branch': { ref: 'refs/heads/feature' }, 'wrong audience': { aud: 'something-else' }, expired: { exp: Math.floor(Date.now() / 1000) - 600 } };
  for (const [why, over] of Object.entries(bad)) assert.equal((await pumpWith({ authorization: `Bearer ${ghToken(over)}` })).status, 401, why);
  const forged = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const f = await pumpWith({ authorization: `Bearer ${ghToken({}, forged)}` });
  assert.equal(f.status, 401); assert.match(f.data.error.message, /bad_signature/);
  assert.equal((await pumpWith({ 'x-maintenance-pump-key': 'guess' })).status, 401);
  const before = got.length;
  const p = await pumpWith({ authorization: `Bearer ${ghToken()}` });
  assert.equal(p.status, 200); assert.equal(p.data.caller, 'github_actions'); assert.equal(p.data.ran, false); assert.equal(p.data.reason, 'nothing_queued');
  assert.equal(p.data.remaining_queued, 0);
  const ev = p.data.events.find((e) => e.kind === 'start');
  assert.deepEqual([ev.accepted, ev.failed, ev.skipped, ev.delivered], [5, 1, 4, 'not_tracked']);
  assert.ok(!JSON.stringify(p.data).includes('@'));            // counts only — no addresses
  // Reason codes with counts, so the workflow log shows WHY notices failed / were skipped.
  assert.equal(ev.reasons['failed:failed_422'], 1);
  assert.equal(Object.entries(ev.reasons).filter(([k]) => k.startsWith('skipped:')).reduce((a, [, n]) => a + n, 0), 4);
  assert.ok(Object.keys(ev.reasons).every((k) => /^(failed|skipped|blocked):[\w.-]+$/.test(k)));
  assert.equal(p.data.mail_check, undefined);                  // only on request
  const c = await pumpWith({ authorization: `Bearer ${ghToken()}` }, '?check_mail=1');
  assert.equal(c.status, 200); assert.equal(c.data.mail_check.checked, false);   // HTTP provider: cannot check without sending
  assert.equal(c.data.mail_check.code, 'not_checkable_without_sending');
  assert.equal((await pumpWith({}, '?check_mail=1')).status, 401);               // unauthenticated callers get nothing
  process.env.MAINTENANCE_PUMP_KEY = 'pump-key-0123456789abcdef';
  assert.equal((await pumpWith({ 'x-maintenance-pump-key': 'pump-key-0123456789abcdef' })).data.caller, 'pump_key');
  delete process.env.MAINTENANCE_PUMP_KEY;
  assert.equal(got.length, before);
});

test('pump delivers a queued batch and a parallel run waits (lease)', async () => {
  const ev0 = (await req('GET', '/api/admin/maintenance', { token: ADMIN.token })).data.events.find((e) => e.kind === 'start');
  // Simulate a stuck queue: re-queue the one failed (bounce) notice; accepted ones are never resent.
  await req('POST', `/api/admin/maintenance/events/${ev0.id}/retry`, { token: ADMIN.token });
  const before = got.length;
  await db.run("UPDATE maintenance_deliveries SET status = 'queued', attempts = 0, next_at = NULL WHERE event_id = ? AND status = 'failed'", ev0.id);
  await db.run("UPDATE platform_settings SET value = ? WHERE key = 'maintenance.pump'", String(Date.now() + 30_000));
  const busy = await pumpWith({ authorization: `Bearer ${ghToken()}` });
  assert.deepEqual([busy.data.ran, busy.data.reason, busy.data.remaining_queued], [false, 'another_runner_active', 1]);
  await db.run("UPDATE platform_settings SET value = '0' WHERE key = 'maintenance.pump'");
  const p = await pumpWith({ authorization: `Bearer ${ghToken()}` });
  assert.equal(p.data.ran, true); assert.deepEqual([p.data.batch.accepted, p.data.batch.failed], [0, 1]); assert.equal(p.data.remaining_queued, 0);
  assert.equal(got.length, before);                              // the bounce is rejected again; nobody got a second copy
});

test('SMTP 535: manual run diagnoses the sign-in, and test email / retry wait until the provider accepts it', async () => {
  // A real SMTP server that answers like Gmail: wrong password → 535 5.7.8; right password → accepted.
  const smtpGot = [];
  const srv = new SMTPServer({ authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false,
    onAuth: (a, _s, cb) => (a.username === 'sender@mailbox.dev' && a.password === 'abcdefghijklmnop' ? cb(null, { user: a.username })
      : cb(Object.assign(new Error('5.7.8 Username and Password not accepted'), { responseCode: 535 }))),
    onData: (stream, s, cb) => { stream.resume(); stream.on('end', () => { smtpGot.push(s.envelope.rcptTo.map((x) => x.address)); cb(null, 'Message queued as test-1'); }); } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const saved = structuredClone(config.mail);
  Object.assign(config.mail, { transport: 'smtp', from: 'Approx AI <sender@mailbox.dev>' });
  Object.assign(config.mail.smtp, { host: '127.0.0.1', port: srv.server.address().port, secure: false, user: 'sender@mailbox.dev', pass: 'wrongpasswordxyz', userSource: 'MAIL_SMTP_USER', passRaw: { set: true, had_spaces: false, had_quotes: false } });
  try {
    const ev0 = (await req('GET', '/api/admin/maintenance', { token: ADMIN.token })).data.events.find((e) => e.kind === 'start');
    const failedBefore = ev0.failed; assert.ok(failedBefore > 0);
    const bad = await pumpWith({ authorization: `Bearer ${ghToken()}` }, `?test_email=1&retry_event=${ev0.id}`);
    assert.equal(bad.status, 200);
    assert.deepEqual([bad.data.mail_check.ok, bad.data.mail_check.code], [false, '535']);
    assert.match(bad.data.mail_check.response, /Username and Password not accepted/);
    assert.deepEqual(bad.data.mail_check.config, { host: '127.0.0.1', port: config.mail.smtp.port, user: 's***@mailbox.dev', user_source: 'MAIL_SMTP_USER',
      pass_set: true, pass_length: 16, pass_looks_like_app_password: true, pass_had_spaces: false, pass_had_quotes: false });
    assert.ok(!JSON.stringify(bad.data).includes('wrongpassword'));          // never the value
    assert.deepEqual([bad.data.test_email, bad.data.retry], [{ skipped: 'mail_sign_in_not_ok' }, { skipped: 'mail_sign_in_not_ok' }]);
    assert.equal(smtpGot.length, 0);                                           // nothing sent, nothing re-queued
    assert.equal((await req('GET', '/api/admin/maintenance', { token: ADMIN.token })).data.events.find((e) => e.id === ev0.id).failed, failedBefore);
    // An unknown event id is refused once sign-in works.
    config.mail.smtp.pass = 'abcdefghijklmnop';
    assert.equal((await pumpWith({ authorization: `Bearer ${ghToken()}` }, '?retry_event=mev_nope')).status, 404);
    // The owner fixed the App Password: sign-in OK → one test email to the configured admin address, then only failed rows retried.
    const ok = await pumpWith({ authorization: `Bearer ${ghToken()}` }, `?test_email=1&retry_event=${ev0.id}`);
    assert.deepEqual([ok.data.mail_check.ok, ok.data.mail_check.code], [true, 'auth_ok']);
    assert.equal(ok.data.test_email.accepted, true); assert.equal(ok.data.test_email.status, 'sent');
    assert.match(ok.data.test_email.provider_response, /250 .*Message queued as test-1/); assert.ok(ok.data.test_email.message_id);
    assert.deepEqual(ok.data.retry, { event: ev0.id, requeued: failedBefore });
    assert.deepEqual([ok.data.batch.accepted, ok.data.batch.failed, ok.data.remaining_queued], [failedBefore, 0, 0]);
    assert.equal(smtpGot.length, 1 + failedBefore);                            // 1 test + only the previously failed notices
    const ev = ok.data.events.find((e) => e.event === ev0.id);
    assert.deepEqual([ev.accepted, ev.failed, ev.delivered], [ev0.accepted + failedBefore, 0, 'not_tracked']);
    // Running the retry again re-sends nothing (accepted notices are never re-queued).
    const again = await pumpWith({ authorization: `Bearer ${ghToken()}` }, `?retry_event=${ev0.id}`);
    assert.equal(again.data.retry.requeued, 0); assert.equal(smtpGot.length, 1 + failedBefore);
  } finally {
    Object.assign(config.mail, saved); config.mail.smtp = saved.smtp; srv.close();
  }
});

test('config status: Configured / Missing per variable for Plans A, B, C — never values — and deliver=0 sends nothing', async () => {
  const set = { LIVEKIT_URL: 'wss://secret-project.livekit.cloud', LIVEKIT_API_KEY: 'APIsecretkey123', MEET_BOT_KEY: 'meet-bot-secret-value', GEMINI_API_KEY: 'gem-secret-value' };
  const unset = ['LIVEKIT_API_SECRET', 'VOICE_WORKER_KEY', 'GAGA_API_KEY', 'STT_KEY', 'TTS_KEY', 'VOICE_TTS'];
  const saved = Object.fromEntries([...Object.keys(set), ...unset].map((k) => [k, process.env[k]]));
  Object.assign(process.env, set); for (const k of unset) delete process.env[k];
  try {
    await db.run("UPDATE maintenance_deliveries SET status = 'queued', next_at = NULL WHERE rowid = (SELECT MIN(rowid) FROM maintenance_deliveries WHERE status = 'sent')");
    const before = got.length;
    const r = await pumpWith({ authorization: `Bearer ${ghToken()}` }, '?config_status=1&deliver=0');
    assert.equal(r.status, 200); assert.deepEqual([r.data.ran, r.data.reason, r.data.remaining_queued], [false, 'delivery_skipped_by_request', 1]);
    assert.equal(got.length, before);                                          // nothing sent although one notice is queued
    const c = r.data.config_status;
    assert.deepEqual(c.plan_a_voice_rooms.variables, { LIVEKIT_URL: 'configured', LIVEKIT_API_KEY: 'configured', LIVEKIT_API_SECRET: 'missing', VOICE_WORKER_KEY: 'missing',
      'speech-to-text key (STT_KEY or GAGA_API_KEY or GEMINI_API_KEY)': 'configured', 'voice key (TTS_KEY or GAGA_API_KEY or GEMINI_API_KEY)': 'configured' });
    assert.equal(c.plan_a_voice_rooms.ready_on_server, false); assert.equal(c.plan_a_voice_rooms.livekit_url_is_wss, true);
    assert.deepEqual([c.plan_b_meet_agent.variables.MEET_BOT_KEY, c.plan_b_meet_agent.ready_on_server], ['configured', true]);
    assert.equal(c.plan_c_panel_audio_bridge.ready_on_server, true);
    const text = JSON.stringify(r.data);
    for (const v of Object.values(set)) assert.ok(!text.includes(v) && !text.includes(v.slice(0, 8)), 'a value leaked');
    for (const p of Object.values(c)) for (const v of Object.values(p.variables)) assert.ok(['configured', 'missing'].includes(v));
    assert.equal((await pumpWith({}, '?config_status=1&deliver=0')).status, 401);   // only the workflow / pump key
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await db.run("UPDATE maintenance_deliveries SET status = 'sent' WHERE status = 'queued'");
  }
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
  const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: false, notify: true, confirm_recipients: 6, updates: '- Multi-agent meeting panel\n- Voice rooms' } });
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

// ---- "Notify users by email" (Admin → Maintenance, unchecked by default): unchecked = zero notification emails.
const counts = async () => ({
  events: (await db.one('SELECT COUNT(*) c FROM maintenance_events')).c,
  deliveries: (await db.one('SELECT COUNT(*) c FROM maintenance_deliveries')).c,
  queued: (await db.one("SELECT COUNT(*) c FROM maintenance_deliveries WHERE status IN ('queued','retry')")).c,
});

test('notify unchecked (default): ON creates no event, queues and sends no email, and the gate still works', async () => {
  useProvider();
  const before = await counts(); const mails = got.length;
  const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, return_window: 'about 1 hour' } });
  assert.equal(r.status, 200); assert.equal(r.data.maintenance.on, true); assert.equal(r.data.changed, true);
  assert.equal(r.data.event_id, null, 'no notification event');
  assert.deepEqual(await counts(), before, 'no event row, no delivery row, nothing queued');
  // Deliver and pump find nothing to send.
  await req('POST', '/api/admin/maintenance/deliver', { token: ADMIN.token });
  await new Promise((x) => setTimeout(x, 300));
  assert.equal(got.length, mails, 'zero emails sent');
  resetMaintenanceCache();
  assert.equal((await req('GET', '/api/auth/me', { token: USERS[0].token })).status, 503, 'Maintenance Mode really is on');
  assert.equal((await req('GET', '/api/maintenance')).data.on, true);
  const a = await db.one("SELECT detail FROM audit_logs WHERE action = 'admin.maintenance_on' ORDER BY id DESC LIMIT 1");
  assert.deepEqual(JSON.parse(a.detail), { outcome: 'silent', changed: true, event: null, notify: false, confirmed_recipients: null, recipients: null }, 'audited with notify=false');
});

test('notify: false explicitly, OFF: no "live again" event or email', async () => {
  const before = await counts(); const mails = got.length;
  const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: false, notify: false } });
  assert.equal(r.status, 200); assert.equal(r.data.maintenance.on, false); assert.equal(r.data.event_id, null);
  await req('POST', '/api/admin/maintenance/deliver', { token: ADMIN.token });
  assert.deepEqual(await counts(), before); assert.equal(got.length, mails);
  resetMaintenanceCache();
  assert.equal((await req('GET', '/api/auth/me', { token: USERS[0].token })).status, 200);
});

test('notify checked: needs the exact confirmed recipient count; nothing happens until it matches', async () => {
  const rc = await req('GET', '/api/admin/maintenance/recipients', { token: ADMIN.token });
  assert.equal(rc.status, 200);
  assert.deepEqual(Object.keys(rc.data).sort(), ['eligible', 'mail_configured', 'skipped', 'total'], 'numbers only, no addresses');
  const n = rc.data.eligible; assert.equal(n, 6);
  assert.equal((await req('GET', '/api/admin/maintenance/recipients', { token: USERS[0].token })).status, 401, 'admins only');
  const before = await counts();
  for (const body of [{ on: true, notify: true }, { on: true, notify: true, confirm_recipients: n + 1 }, { on: true, notify: true, confirm_recipients: String(n) }]) {
    const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body });
    assert.equal(r.status, 409, JSON.stringify(body)); assert.equal(r.data.error.code, 'confirm_recipients');
    assert.match(r.data.error.message, new RegExp(`${n} users would be emailed`));
  }
  assert.equal((await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, notify: 'yes' } })).status, 400);
  assert.deepEqual(await counts(), before, 'refused requests create nothing');
  resetMaintenanceCache();
  assert.equal((await req('GET', '/api/maintenance')).data.on, false, 'and do not switch Maintenance Mode on');
  // Confirmed: exactly one event with one delivery row per eligible user.
  const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, notify: true, confirm_recipients: n } });
  assert.equal(r.status, 200); assert.ok(r.data.event_id);
  const after = await counts();
  assert.equal(after.events, before.events + 1);
  assert.equal(after.deliveries - before.deliveries, 10, 'one row per registered user (eligible queued, others skipped)');
  const ev = await settle('start');
  assert.equal(ev.eligible, n);
  const a = await db.one("SELECT detail FROM audit_logs WHERE action = 'admin.maintenance_on' ORDER BY id DESC LIMIT 1");
  assert.equal(JSON.parse(a.detail).notify, true); assert.equal(JSON.parse(a.detail).recipients, n);
  await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: false } });
});

test('fail-closed: an unreadable maintenance setting closes the app (503 maintenance), never opens it', async () => {
  // 26 Dec 2026 incident: a missing database credential made the stored ON setting unreadable and the app showed
  // errors instead of the maintenance page. Here the read fails because the table is briefly renamed.
  resetMaintenanceCache();
  assert.equal((await req('GET', '/api/maintenance')).data.on, false, 'starts OFF');
  assert.equal((await req('GET', '/api/auth/me', { token: USERS[0].token })).status, 200);
  await db.run('ALTER TABLE platform_settings RENAME TO platform_settings_hidden');
  try {
    resetMaintenanceCache();
    const me = await req('GET', '/api/auth/me', { token: USERS[0].token });
    assert.equal(me.status, 503); assert.equal(me.data.error.code, 'maintenance');
    assert.equal((await req('GET', '/api/chats', { token: USERS[1].token })).status, 503);
    assert.equal((await req('GET', '/api/maintenance')).data.on, true, 'public status says ON while unreadable');
    const hl = await req('GET', '/api/health'); assert.equal(hl.data.service, 'approx-ai-api', 'health stays reachable (not the maintenance gate)');
    assert.equal((await req('GET', '/healthz')).status, 200);
  } finally { await db.run('ALTER TABLE platform_settings_hidden RENAME TO platform_settings'); }
  // As soon as the database answers again, the real (OFF) setting is used: the failed read was not cached.
  assert.equal((await req('GET', '/api/maintenance')).data.on, false);
  assert.equal((await req('GET', '/api/auth/me', { token: USERS[0].token })).status, 200);
});
