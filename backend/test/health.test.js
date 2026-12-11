// Admin → API Health: admin-only, honest per-component statuses, no AI generation in the basic check, worker
// "Running" only from real polls, and the full AI diagnostic is admin-triggered, rate-limited and audited.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, asAdmin, close, db } from './helpers.js';
import { resetWorkerSeen } from '../src/healthstatus.js';

let ADMIN; let USER;
const byId = (o, id) => o.items.find((x) => x.id === id);
const STATUSES = ['operational', 'configured', 'running', 'not_configured', 'not_running', 'not_verified', 'error'];

test('setup', async () => { USER = await makeUser(); ADMIN = await asAdmin(await makeUser(), 'admin'); });

test('only administrators can read the health dashboard or run the AI diagnostic', async () => {
  assert.equal((await req('GET', '/api/admin/health')).status, 401);
  assert.equal((await req('GET', '/api/admin/health', { token: USER.token })).status, 401);
  assert.equal((await req('POST', '/api/admin/health/diagnostics', { token: USER.token, body: {} })).status, 401);
});

test('dashboard: every component reported separately with an allowed status; nothing claims to be running without evidence', async () => {
  for (const k of ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'VOICE_WORKER_KEY', 'MEET_BOT_KEY']) delete process.env[k];
  const r = await req('GET', '/api/admin/health', { token: ADMIN.token });
  assert.equal(r.status, 200);
  const o = r.data;
  for (const id of ['api', 'database', 'auth', 'fallback', 'voice_rooms', 'meet_agent', 'agent_panel', 'mail', 'worker:mail_pump', 'worker:load_test', 'worker:gpu']) assert.ok(byId(o, id), id);
  assert.ok(o.items.every((x) => STATUSES.includes(x.status) && x.name && typeof x.detail === 'string'), JSON.stringify(o.items.map((x) => [x.id, x.status])));
  assert.equal(byId(o, 'database').status, 'operational');
  assert.equal(byId(o, 'auth').status, 'operational');           // Supabase Auth health endpoint answered
  assert.equal(byId(o, 'voice_rooms').status, 'not_configured');
  assert.match(byId(o, 'voice_rooms').detail, /LIVEKIT_URL/);
  assert.equal(byId(o, 'meet_agent').status, 'not_configured');
  assert.ok(o.items.filter((x) => x.group === 'workers').every((x) => x.status !== 'operational'));
  assert.ok(o.last_successful_check_at > 0 && o.checked_at > 0);
  const json = JSON.stringify(o);
  for (const k of ['APPROX_CONNECTOR_KEY', 'SUPABASE_SECRET_KEY', 'MAIL_SMTP_PASS']) if ((process.env[k] || '').length > 6) assert.ok(!json.includes(process.env[k]), `${k} leaked`);
});

test('worker shows "Running" only after it really polled; "Not running" when configured but silent', async () => {
  process.env.MEET_BOT_KEY = 'mk-test-0123456789abcdef'; resetWorkerSeen();
  await db.run("DELETE FROM platform_settings WHERE key LIKE 'worker.%'");
  let o = (await req('GET', '/api/admin/health', { token: ADMIN.token })).data;
  assert.equal(byId(o, 'meet_agent').status, 'not_running');
  assert.equal((await req('GET', '/api/meet-bot/jobs', { headers: { 'x-meet-bot-key': 'wrong-key-0123456789abc' } })).status, 401);
  o = (await req('GET', '/api/admin/health', { token: ADMIN.token })).data;
  assert.equal(byId(o, 'meet_agent').status, 'not_running');      // a refused poll is not evidence
  assert.equal((await req('GET', '/api/meet-bot/jobs', { headers: { 'x-meet-bot-key': process.env.MEET_BOT_KEY } })).status, 200);
  o = (await req('GET', '/api/admin/health', { token: ADMIN.token })).data;
  assert.equal(byId(o, 'meet_agent').status, 'running');
  await db.run("UPDATE platform_settings SET value = ? WHERE key = 'worker.meet_agent.seen'", String(Date.now() - 10 * 60_000));
  o = (await req('GET', '/api/admin/health', { token: ADMIN.token })).data;
  assert.equal(byId(o, 'meet_agent').status, 'not_running');
  delete process.env.MEET_BOT_KEY;
});

test('basic health never runs a generation; the public /api/health keeps its contract', async () => {
  const before = (await db.one("SELECT last_health_check FROM model_registry WHERE model_id = 'gaga-1.5'"))?.last_health_check ?? null;
  await req('GET', '/api/admin/health', { token: ADMIN.token });
  const afterAdmin = (await db.one("SELECT last_health_check FROM model_registry WHERE model_id = 'gaga-1.5'"))?.last_health_check ?? null;
  assert.equal(afterAdmin, before);
  const h = await req('GET', '/api/health');
  assert.equal(h.status, 200);
  for (const k of ['status', 'service', 'version', 'database', 'auth_configured', 'mail_configured', 'runtime']) assert.ok(k in h.data, k);
  const d = await req('GET', '/api/health/db');
  assert.deepEqual([d.status, d.data.database], [200, 'ok']);
});

test('full AI diagnostic: admin only, audited, rate-limited', async () => {
  const r = await req('POST', '/api/admin/health/diagnostics', { token: ADMIN.token, body: {} });
  assert.equal(r.status, 200);
  assert.ok('fallback' in r.data && r.data.ran_at > 0);
  const a = await db.one("SELECT COUNT(*) n FROM audit_logs WHERE action = 'admin.health_ai_diagnostic'");
  assert.ok(a.n >= 1);
  let last;
  for (let i = 0; i < 6; i++) last = await req('POST', '/api/admin/health/diagnostics', { token: ADMIN.token, body: {} });
  assert.equal(last.status, 429);
});

after(close);
