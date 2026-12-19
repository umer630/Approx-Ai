// Review of the "Notify users by email" control: full silent ON → blocked → admin access → OFF → restored flow with zero
// notification / queue records, who may see the controls and the recipient count, and concurrent switching.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, asAdmin, close, db } from './helpers.js';
import { config } from '../src/config.js';

after(() => close());
Object.assign(config.mail, { transport: 'outbox', httpEndpoint: '', httpApiKey: '' });
const counts = async () => ({
  events: (await db.one('SELECT COUNT(*) n FROM maintenance_events')).n,
  deliveries: (await db.one('SELECT COUNT(*) n FROM maintenance_deliveries')).n,
});
const audits = async (action) => (await db.all('SELECT detail FROM audit_logs WHERE action = ? ORDER BY rowid', action)).map((r) => JSON.parse(r.detail || '{}'));

// Accounts on a real-looking domain (example.com addresses are test addresses and never counted as recipients).
let seq = 0;
async function realUser() { const u = await makeUser(); u.email = `person${++seq}_${u.id.slice(-6)}@mailbox.dev`; await db.run('UPDATE users SET email = ? WHERE id = ?', u.email, u.id); return u; }
let ADMIN; let USER; let OTHER;
test('setup', async () => {
  ADMIN = await asAdmin(await makeUser(), 'admin');   // plain "admin" role, not only superadmin
  USER = await realUser(); OTHER = await realUser();
  assert.equal((await req('GET', '/api/admin/maintenance/recipients', { token: ADMIN.token })).data.eligible >= 2, true);
});

test('silent ON → user blocked, admin keeps access → silent OFF → user restored; zero notification records throughout', async () => {
  assert.equal((await req('GET', '/api/chats', { token: USER.token })).status, 200);
  const on = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, message: 'Upgrade' } });   // notify omitted
  assert.equal(on.status, 200); assert.equal(on.data.maintenance.on, true); assert.equal(on.data.event_id, null);
  // user side
  assert.equal((await req('GET', '/api/chats', { token: USER.token })).status, 503);
  assert.equal((await req('GET', '/api/auth/me', { token: OTHER.token })).status, 503);
  assert.equal((await req('GET', '/api/chats')).status, 503);
  assert.equal((await req('GET', '/api/maintenance')).data.on, true);
  assert.equal((await req('GET', '/api/health')).status, 200);
  // admin side
  assert.equal((await req('GET', '/api/admin/maintenance', { token: ADMIN.token })).status, 200);
  assert.equal((await req('GET', '/api/admin/users', { token: ADMIN.token })).status !== 503, true);
  assert.equal((await req('GET', '/api/admin/maintenance/recipients', { token: ADMIN.token })).status, 200);
  assert.deepEqual(await counts(), { events: 0, deliveries: 0 });
  // a delivery run has nothing to send
  const d = await req('POST', '/api/admin/maintenance/deliver', { token: ADMIN.token });
  assert.equal(d.status, 200); assert.equal(d.data.events.length, 0);
  const off = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: false, notify: false } });
  assert.equal(off.status, 200); assert.equal(off.data.maintenance.on, false); assert.equal(off.data.event_id, null);
  assert.equal((await req('GET', '/api/chats', { token: USER.token })).status, 200);
  assert.equal((await req('GET', '/api/maintenance')).data.on, false);
  assert.deepEqual(await counts(), { events: 0, deliveries: 0 });
  assert.equal((await db.one("SELECT COUNT(*) n FROM outbox WHERE subject LIKE '%maintenance%' OR subject LIKE '%live again%'").catch(() => ({ n: 0 }))).n, 0);
  // audit: both switches recorded, with notify false and no recipients
  const onA = (await audits('admin.maintenance_on')).at(-1); const offA = (await audits('admin.maintenance_off')).at(-1);
  assert.deepEqual(onA, { changed: true, event: null, notify: false, recipients: null });
  assert.deepEqual(offA, { changed: true, event: null, notify: false, recipients: null });
});

test('unauthorized callers cannot see or use maintenance controls or the recipient count', async () => {
  const paths = [['GET', '/api/admin/maintenance'], ['GET', '/api/admin/maintenance/recipients'], ['PUT', '/api/admin/maintenance']];
  for (const [m, p] of paths) {
    const body = m === 'PUT' ? { on: true } : undefined;
    const anon = await req(m, p, { body });
    const user = await req(m, p, { body, token: USER.token });
    assert.ok([401, 403].includes(anon.status), `${m} ${p} anonymous → ${anon.status}`);
    assert.ok([401, 403].includes(user.status), `${m} ${p} user token → ${user.status}`);
    assert.equal(anon.data?.eligible, undefined); assert.equal(user.data?.eligible, undefined);
  }
  // an admin session without the admin CSRF header cannot switch
  const noCsrf = await req('PUT', '/api/admin/maintenance', { cookie: ADMIN.admin.cookie, body: { on: true } });
  assert.ok([401, 403].includes(noCsrf.status), `no CSRF → ${noCsrf.status}`);
  // a demoted admin (role back to user) loses access with the same session
  const demoted = await asAdmin(await makeUser(), 'admin');
  await db.run("UPDATE users SET role = 'user' WHERE id = ?", demoted.id);
  for (const [m, p] of paths) {
    const r = await req(m, p, { token: demoted.token, body: m === 'PUT' ? { on: true } : undefined });
    assert.ok([401, 403].includes(r.status), `${m} ${p} demoted → ${r.status}`);
  }
  assert.equal((await req('GET', '/api/maintenance')).data.on, false);
  assert.deepEqual(await counts(), { events: 0, deliveries: 0 });
});

test('recipient count shows numbers only (no addresses)', async () => {
  const r = await req('GET', '/api/admin/maintenance/recipients', { token: ADMIN.token });
  assert.deepEqual(Object.keys(r.data).sort(), ['eligible', 'mail_configured', 'skipped', 'total']);
  assert.ok(!JSON.stringify(r.data).includes('@'));
});

test('race: concurrent silent ON requests create no events', async () => {
  const rs = await Promise.all([1, 2, 3, 4].map(() => req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, notify: false } })));
  assert.ok(rs.every((r) => r.status === 200));
  assert.deepEqual(await counts(), { events: 0, deliveries: 0 });
  await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: false, notify: false } });
});

test('race: a user who signs up after the count was shown makes the confirmed count stale → 409, nothing queued', async () => {
  const shown = (await req('GET', '/api/admin/maintenance/recipients', { token: ADMIN.token })).data.eligible;
  await realUser();   // new verified account between "count shown" and "Confirm"
  const r = await req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, notify: true, confirm_recipients: shown } });
  assert.equal(r.status, 409, JSON.stringify({ shown, data: r.data })); assert.match(JSON.stringify(r.data), new RegExp(`${shown + 1} users would be emailed`));
  assert.equal((await req('GET', '/api/maintenance')).data.on, false);
  assert.deepEqual(await counts(), { events: 0, deliveries: 0 });
});

test('race: concurrent confirmed notify-ON requests create at most ONE notification event', async () => {
  const n = (await req('GET', '/api/admin/maintenance/recipients', { token: ADMIN.token })).data.eligible;
  const rs = await Promise.all([1, 2, 3, 4].map(() => req('PUT', '/api/admin/maintenance', { token: ADMIN.token, body: { on: true, notify: true, confirm_recipients: n } })));
  assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join(','));
  const c = await counts();
  assert.equal(c.events, 1, `events created: ${c.events}`);
  const ev = await db.one('SELECT * FROM maintenance_events');
  assert.equal((await db.one('SELECT COUNT(*) n FROM maintenance_deliveries WHERE event_id = ?', ev.id)).n, c.deliveries);
  // the audit shows the request that created the event; the others record no event
  const withEvent = (await audits('admin.maintenance_on')).filter((a) => a.event);
  assert.equal(withEvent.length, 1);
  assert.equal(withEvent[0].recipients, n);
});
