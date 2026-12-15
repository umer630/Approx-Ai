// Emergency incident response: contacts (max 12, superadmin-only, masked, verified by a single-use link that a GET
// alone never confirms), crash detection from real 5xx answers (maintenance 503s excluded), ONE incident and ONE alert per
// active contact (pending/disabled contacts get none; no re-alert while open), recovery after consecutive clean checks,
// the emergency maintenance link (admin sign-in, explicit confirmation, single use, expiry, audit, user notice held),
// the monitor's GitHub OIDC authentication, and the readiness report never claiming capacity.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { req, makeUser, asAdmin, close, db } from './helpers.js';
import { config } from '../src/config.js';
import { setJwksFetcher } from '../src/ghoidc.js';
import { recordServerError } from '../src/incidents.js';
import { resetMaintenanceCache } from '../src/maintenance.js';

const gh = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
setJwksFetcher(async () => [{ ...gh.publicKey.export({ format: 'jwk' }), kid: 'inc-kid', alg: 'RS256', use: 'sig' }]);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function ghToken(over = {}) {
  const t = Math.floor(Date.now() / 1000);
  const c = { iss: 'https://token.actions.githubusercontent.com', aud: 'approx-ai-incident-monitor', repository: 'umer630/Approx-Ai', ref: 'refs/heads/ccr-b9e70091-57vl48',
    workflow_ref: 'umer630/Approx-Ai/.github/workflows/incident-monitor.yml@refs/heads/ccr-b9e70091-57vl48', run_id: '7', actor: 'octo', iat: t, nbf: t - 5, exp: t + 300, ...over };
  const h = b64({ alg: 'RS256', typ: 'JWT', kid: 'inc-kid' }); const b = b64(c);
  return `${h}.${b}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${b}`), gh.privateKey).toString('base64url')}`;
}
const monitor = (over) => req('POST', '/api/incidents/monitor', { headers: { authorization: `Bearer ${ghToken(over)}` } });

// Mock mail provider: records every message (to, subject, text).
const mails = [];
const provider = await new Promise((r) => { const s = http.createServer(async (rq, rs) => {
  const b = []; for await (const c of rq) b.push(c); const j = JSON.parse(Buffer.concat(b).toString());
  mails.push({ to: j.to[0], subject: j.subject, text: j.text }); rs.writeHead(200, { 'content-type': 'application/json' }); rs.end(JSON.stringify({ id: `msg_${mails.length}` }));
}); s.listen(0, '127.0.0.1', () => r(s)); });
after(() => { provider.close(); close(); });
Object.assign(config.mail, { transport: 'http', httpEndpoint: `http://127.0.0.1:${provider.address().port}/emails`, httpApiKey: 'test-key', from: 'Approx AI <alerts@approx.test>' });

let ADMIN; let SUPER; let USER;
const linkIn = (text, re) => (re.exec(text) || [])[1];
const verifyToken = (to) => decodeURIComponent(linkIn(mails.filter((m) => m.to === to).at(-1).text, /verify\?token=([^\s]+)/));

test('setup', async () => {
  USER = await makeUser(); ADMIN = await asAdmin(await makeUser(), 'admin'); SUPER = await asAdmin(await makeUser(), 'superadmin');
  await db.run('DELETE FROM rate_buckets');
});

test('contacts: superadmin only, masked, max 12; added addresses stay inactive until confirmed', async () => {
  assert.equal((await req('GET', '/api/admin/emergency-contacts', { token: USER.token })).status, 401);
  assert.equal((await req('POST', '/api/admin/emergency-contacts', { token: ADMIN.token, body: { email: 'a@ops.dev' } })).status, 403);
  const add = await req('POST', '/api/admin/emergency-contacts', { token: SUPER.token, body: { email: 'oncall1@ops.dev', name: 'On-call 1', role: 'Developer' } });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  assert.equal(add.data.contact.email, 'o***@ops.dev');
  assert.equal(add.data.contact.status, 'pending');
  assert.equal(add.data.verification.accepted, true);
  assert.ok(mails.some((m) => m.to === 'oncall1@ops.dev' && /confirm/i.test(m.subject)));
  const list = await req('GET', '/api/admin/emergency-contacts', { token: ADMIN.token });
  assert.ok(!JSON.stringify(list.data).includes('oncall1@ops.dev'), 'full address never returned');
  assert.equal((await req('POST', '/api/admin/emergency-contacts', { token: SUPER.token, body: { email: 'oncall1@ops.dev' } })).data.error.code, 'contact_exists');
  assert.equal((await req('POST', '/api/admin/emergency-contacts', { token: SUPER.token, body: { email: 'not-an-email' } })).data.error.code, 'invalid_email');
  for (let i = 2; i <= 12; i++) assert.equal((await req('POST', '/api/admin/emergency-contacts', { token: SUPER.token, body: { email: `oncall${i}@ops.dev` } })).status, 201);
  assert.equal((await req('POST', '/api/admin/emergency-contacts', { token: SUPER.token, body: { email: 'oncall13@ops.dev' } })).data.error.code, 'too_many_contacts');
  // remove 10 of them again (keep 1 and 2)
  const keep = (await db.all("SELECT id FROM emergency_contacts WHERE email IN ('oncall1@ops.dev','oncall2@ops.dev')")).map((x) => x.id);
  const all = (await req('GET', '/api/admin/emergency-contacts', { token: ADMIN.token })).data.contacts.filter((c) => !keep.includes(c.id));
  assert.equal(all.length, 10);
  for (const c of all) assert.equal((await req('DELETE', `/api/admin/emergency-contacts/${c.id}`, { token: SUPER.token })).status, 200);
  const audit = await db.one("SELECT COUNT(*) n FROM audit_logs WHERE action = 'emergency_contact.added'");
  assert.equal(audit.n, 12);
});

test('confirmation link: GET only shows a button; POST confirms once; expired links fail', async () => {
  const t = verifyToken('oncall1@ops.dev');
  const g = await req('GET', `/api/emergency-contacts/verify?token=${encodeURIComponent(t)}`, { raw: true });
  assert.equal(g.status, 200);
  const one1 = async () => (await req('GET', '/api/admin/emergency-contacts', { token: ADMIN.token })).data.contacts.find((x) => x.email === 'o***@ops.dev' && x.name === 'On-call 1');
  let c = await one1();
  assert.equal(c.status, 'pending', 'opening the link does not confirm it');
  const p = await fetchForm(t);
  assert.equal(p.status, 200); assert.match(p.text, /Address confirmed/);
  c = await one1();
  assert.equal(c.status, 'active');
  assert.equal((await fetchForm(t)).status, 400, 'single use');
  // contact 2: expired link
  const t2 = verifyToken('oncall2@ops.dev');
  await db.run("UPDATE emergency_contacts SET verify_expires_at = ? WHERE email = 'oncall2@ops.dev'", Date.now() - 1000);
  assert.equal((await fetchForm(t2)).status, 410);
});

async function fetchForm(token) {
  const { BASE } = await import('./helpers.js');
  const r = await fetch(`${BASE}/api/emergency-contacts/verify`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `token=${encodeURIComponent(token)}` });
  return { status: r.status, text: await r.text() };
}

test('monitor: GitHub OIDC from incident-monitor.yml only', async () => {
  assert.equal((await req('POST', '/api/incidents/monitor')).status, 401);
  assert.equal((await monitor({ aud: 'approx-ai-load-test' })).status, 401);
  assert.equal((await monitor({ workflow_ref: 'umer630/Approx-Ai/.github/workflows/other.yml@refs/heads/ccr-b9e70091-57vl48' })).status, 401);
  const ok = await monitor();
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.ok, true);
  assert.deepEqual(ok.data.opened, []);
});

test('crash detection: 5xx spike → ONE incident, ONE alert per ACTIVE contact with an emergency link; no re-alert while open', async () => {
  process.env.INCIDENT_5XX_THRESHOLD = '5';
  for (let i = 0; i < 3; i++) await recordServerError('/api/maintenance', 503, 'maintenance');   // intentional 503s are not crashes
  let r = await monitor();
  assert.deepEqual(r.data.problems, []);
  for (let i = 0; i < 6; i++) await recordServerError('/api/chat/chat_abcdef123456/messages', 500, 'TypeError');
  const before = mails.length;
  r = await monitor();
  assert.deepEqual(r.data.problems, ['server_errors']);
  assert.equal(r.data.opened.length, 1);
  assert.deepEqual([r.data.opened[0].alerts.contacts, r.data.opened[0].alerts.accepted], [1, 1]);   // only the confirmed contact
  const alertMail = mails.slice(before);
  assert.equal(alertMail.length, 1); assert.equal(alertMail[0].to, 'oncall1@ops.dev');
  assert.match(alertMail[0].subject, /Approx AI (HIGH|CRITICAL)\] APPROX-ERR-003 — API SERVER ERROR/);
  assert.match(alertMail[0].text, /\/api\/chat\/:id\/messages \(TypeError ×6\)/);
  assert.match(alertMail[0].text, /admin\/emergency\?token=/);
  assert.match(alertMail[0].text, /Nothing has been switched off automatically/);
  r = await monitor();
  assert.deepEqual([r.data.opened.length, r.data.updated.length], [0, 1]);
  assert.equal(mails.length, before + 1, 'no duplicate alert while the incident is open');
  const list = (await req('GET', '/api/admin/incidents', { token: ADMIN.token })).data;
  assert.equal(list.incidents.length, 1);
  assert.equal(list.incidents[0].alerts[0].email, 'o***@ops.dev');
  assert.equal(list.incidents[0].alerts[0].delivered, null);
});

test('emergency link: admin sign-in + explicit confirmation; single use; switches maintenance ON with the user notice held', async () => {
  const link = mails.find((m) => /admin\/emergency\?token=/.test(m.text)).text;
  const t = decodeURIComponent(linkIn(link, /emergency\?token=([^\s]+)/));
  assert.equal((await req('POST', '/api/admin/emergency/maintenance', { token: USER.token, body: { token: t, confirm: true } })).status, 401);
  assert.equal((await req('POST', '/api/admin/emergency/maintenance', { token: ADMIN.token, body: { token: t } })).status, 400, 'confirmation required');
  const pv = await req('POST', '/api/admin/emergency/preview', { token: ADMIN.token, body: { token: t } });
  assert.deepEqual([pv.data.state, pv.data.maintenance_on, !!pv.data.incident], ['valid', false, true]);
  await db.run("DELETE FROM platform_settings WHERE key = 'maintenance'"); resetMaintenanceCache();
  await db.run('UPDATE users SET email = ? WHERE id = ?', `held_${USER.id.slice(-6)}@mailbox.dev`, USER.id);   // one eligible recipient
  const users = (await db.one("SELECT COUNT(*) n FROM users")).n;
  const sentBefore = mails.length;
  const use = await req('POST', '/api/admin/emergency/maintenance', { token: ADMIN.token, body: { token: t, confirm: true } });
  assert.equal(use.status, 200, JSON.stringify(use.data));
  assert.equal(use.data.result, 'maintenance_on');
  resetMaintenanceCache();
  assert.equal((await req('GET', '/api/maintenance')).data.on, true);
  const ev = await db.one("SELECT id FROM maintenance_events WHERE kind = 'start' ORDER BY created_at DESC LIMIT 1");
  const q = await db.one("SELECT COUNT(*) n FROM maintenance_deliveries WHERE event_id = ? AND status = 'queued'", ev.id);
  const held = await db.one("SELECT COUNT(*) n FROM maintenance_deliveries WHERE event_id = ? AND last_error = 'held_until_admin_sends'", ev.id);
  assert.equal(q.n, 0, 'no user is emailed by the emergency switch');
  assert.ok(held.n >= 1 && held.n <= users);
  await req('POST', '/api/maintenance/pump').catch(() => {});
  assert.equal(mails.length, sentBefore);
  const again = await req('POST', '/api/admin/emergency/maintenance', { token: ADMIN.token, body: { token: t, confirm: true } });
  assert.deepEqual([again.status, again.data.error.code], [410, 'token_used']);
  const a = await db.one("SELECT COUNT(*) n FROM audit_logs WHERE action IN ('emergency.maintenance_on','emergency.maintenance_refused')");
  assert.ok(a.n >= 2);
  const inc = (await req('GET', '/api/admin/incidents', { token: ADMIN.token })).data.incidents[0];
  assert.ok(inc.maintenance_activated_at > 0);
  // expired token
  await db.run("UPDATE emergency_tokens SET used_at = NULL, expires_at = ?", Date.now() - 1);
  assert.equal((await req('POST', '/api/admin/emergency/maintenance', { token: ADMIN.token, body: { token: t, confirm: true } })).data.error.code, 'token_expired');
  assert.equal((await req('POST', '/api/admin/emergency/maintenance', { token: ADMIN.token, body: { token: 'nope', confirm: true } })).status, 404);
  await db.run("DELETE FROM platform_settings WHERE key = 'maintenance'"); resetMaintenanceCache();
});

test('recovery: two clean checks resolve the incident and send ONE recovered email per contact; notes and root cause saved', async () => {
  await db.run('DELETE FROM server_error_minutes');
  let r = await monitor();
  assert.deepEqual(r.data.resolved, []);
  const before = mails.length;
  r = await monitor();
  assert.equal(r.data.resolved.length, 1);
  assert.equal(mails.length, before + 1); assert.match(mails.at(-1).subject, /recovered/);
  r = await monitor();
  assert.equal(mails.length, before + 1);
  const id = r.data.resolved[0]?.id || (await db.one('SELECT id FROM incidents')).id;
  const u = await req('PATCH', `/api/admin/incidents/${id}`, { token: ADMIN.token, body: { root_cause: 'Null session in chat route', notes: 'Fixed in commit abc.' } });
  assert.equal(u.status, 200);
  const d = (await req('GET', `/api/admin/incidents/${id}`, { token: ADMIN.token })).data;
  assert.deepEqual([d.status, d.resolved_by, d.root_cause], ['resolved', 'recovery_monitor', 'Null session in chat route']);
  assert.ok(d.checks.length >= 3);
  assert.equal(d.emergency_links.length, 1);
  delete process.env.INCIDENT_5XX_THRESHOLD;
});

test('readiness report: blocking checks listed; never claims a capacity that was not measured', async () => {
  const r = await req('GET', '/api/admin/readiness', { token: ADMIN.token });
  assert.equal(r.status, 200);
  const cap = r.data.items.find((x) => x.id === 'capacity_production');
  assert.equal(cap.status, 'unknown'); assert.match(cap.detail, /Capacity is unknown/);
  assert.ok(r.data.items.find((x) => x.id === 'mail').blocking);
  assert.match(r.data.note, /not a claim about how many users/);
});

test('follow-ups: a long incident gets ONE reminder per stage (1 h, 6 h, daily), never one per check', async () => {
  process.env.INCIDENT_5XX_THRESHOLD = '5';
  for (let i = 0; i < 6; i++) await recordServerError('/api/chats', 500, 'TypeError');
  let r = await monitor();
  const id = r.data.opened[0]?.id || r.data.updated[0]?.id;
  assert.ok(id);
  const before = mails.length;
  r = await monitor();
  assert.equal(r.data.updated[0].followups.stage, null, 'nothing due in the first hour');
  await db.run('UPDATE incidents SET opened_at = ? WHERE id = ?', Date.now() - 2 * 3600_000, id);
  r = await monitor(); await monitor();
  assert.equal(mails.length, before + 1, 'one 1 h follow-up, not one per check');
  assert.match(mails.at(-1).subject, /still ongoing/); assert.match(mails.at(-1).text, /still ongoing after 2 h/);
  await db.run('UPDATE incidents SET opened_at = ? WHERE id = ?', Date.now() - 7 * 3600_000, id);
  await monitor(); await monitor();
  assert.equal(mails.length, before + 2, 'one 6 h follow-up');
  const d = (await req('GET', `/api/admin/incidents/${id}`, { token: ADMIN.token })).data;
  assert.deepEqual(d.alerts.filter((a) => a.kind.startsWith('followup:')).map((a) => a.kind).sort(), ['followup:1h', 'followup:6h']);
  assert.ok(d.alerts.every((a) => !a.email.includes('oncall1@')), 'addresses masked');
  await db.run('DELETE FROM server_error_minutes'); await monitor(); await monitor();
  const rec = mails.at(-1);
  assert.match(rec.subject, /recovered/);
  for (const re of [/Affected service: Approx AI API/, /Code: APPROX-ERR-003/, /Detected: \d{4}-/, /Recovered: \d{4}-/, /Outage duration: 7 h/, /Status: Online/]) assert.match(rec.text, re);
  delete process.env.INCIDENT_5XX_THRESHOLD;
});

test('AI service: two consecutive failing probes open an incident; recovery e-mail names the service and duration', async () => {
  const set = async (detail) => {
    const u = await db.run("UPDATE model_registry SET verified_detail = ? WHERE model_id = 'gaga-1.5'", JSON.stringify(detail));
    if (!u.changes) await db.run("INSERT INTO model_registry (model_id, display_name, provider, verified_detail, updated_at) VALUES ('gaga-1.5','Gaga 1.5','external',?,?)", JSON.stringify(detail), Date.now());
  };
  await set({ ok: false, error: 'provider_timeout', at: Date.now() });
  let r = await monitor();
  assert.ok(!r.data.problems.includes('ai_unavailable'), 'one failing probe is not an outage');
  const before = mails.length;
  r = await monitor();
  assert.ok(r.data.problems.includes('ai_unavailable'));
  assert.equal(mails.length, before + 1);
  assert.match(mails.at(-1).text, /AI service: failing \(provider_timeout\)/);
  assert.ok(!/sk-|apx_|token=|password=|libsql:/i.test(mails.at(-1).text.replace(/emergency\?token=\S+/, '')), 'no secrets in the alert');
  assert.match(mails.at(-1).subject, /APPROX-ERR-004 — AI PROVIDER FAILURE/);
  const sh = await req('GET', '/api/admin/system-health', { token: ADMIN.token });
  assert.deepEqual([sh.data.status, sh.data.components.ai], ['degraded', 'failing']);
  await set({ ok: true, at: Date.now() });
  await monitor(); await monitor();
  assert.match(mails.at(-1).subject, /recovered/); assert.match(mails.at(-1).text, /Affected service: AI models and fallback/); assert.match(mails.at(-1).text, /Outage duration: /);
});

test('System Health & Alerts: admin only, overall status, components, email counts, no addresses', async () => {
  assert.equal((await req('GET', '/api/admin/system-health')).status, 401);
  assert.equal((await req('GET', '/api/admin/system-health', { token: USER.token })).status, 401, 'ordinary users are refused');
  const r = await req('GET', '/api/admin/system-health', { token: ADMIN.token });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'online');
  assert.deepEqual(Object.keys(r.data.components).sort(), ['ai', 'auth', 'backend', 'database']);
  assert.equal(r.data.components.ai, 'ok');
  assert.ok(r.data.last_successful_check_at > 0);
  assert.equal(r.data.active_incidents.length, 0);
  assert.ok(r.data.alert_history.length >= 2);
  assert.ok(r.data.email.accepted >= 4 && r.data.email.failed === 0);
  assert.match(r.data.email.note, /inbox delivery is not confirmed/);
  assert.ok(!JSON.stringify(r.data).includes('@ops.dev'), 'no contact address in the summary');
});
