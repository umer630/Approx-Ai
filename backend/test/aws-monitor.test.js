// AWS independent monitor (monitoring/aws): the Lambda code generated into approx-monitor.yaml. Simulated outages
// (crash, network timeout, database down, failed migration, API 500, AI failure, DNS, TLS), alert content (registry
// code, severity, service, evidence, cause, action, incident ID), no duplicates, severity reminders, one recovery mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { code } from '../../monitoring/aws/build.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-awsmon-'));
for (const p of ['client-sns', 'client-dynamodb', 'client-cloudwatch']) {          // the Lambda runtime provides these
  fs.mkdirSync(path.join(dir, 'node_modules/@aws-sdk', p), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules/@aws-sdk', p, 'index.js'), 'module.exports = new Proxy({}, { get: () => class {} });');
}
fs.writeFileSync(path.join(dir, 'index.js'), code());
process.env.SITE = 'https://approx-ai.vercel.app';
const M = createRequire(import.meta.url)(path.join(dir, 'index.js'));
const T0 = Date.UTC(2026, 11, 15, 12, 0, 0), min = 6e4;
const ok = { status: 200, json: { status: 'ok', database: 'ok', fallback: { configured: true, ok: true } }, ms: 300 };
const io = (health, extra = {}) => ({ resolve: async () => ['1.2.3.4'], certDays: async () => ({ days: 60, authorized: true }),
  get: async (u) => (u.endsWith('/api/health') ? health : u.endsWith('/api/maintenance') ? (extra.maint || { status: 200, json: {} }) : { status: 200 }), ...extra.io });

test('template is generated from index.js + the registry and passes its own check', () => {
  execFileSync(process.execPath, ['monitoring/aws/build.mjs', '--check'], { cwd: path.resolve(import.meta.dirname, '../..') });
  const reg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../monitoring/error-registry.json'))).errors;
  assert.equal(Object.keys(M.R).length, reg.length);
  for (const c of ['APPROX-ERR-001', 'APPROX-ERR-002', 'APPROX-ERR-003', 'APPROX-ERR-004', 'APPROX-ERR-005', 'APPROX-ERR-006', 'APPROX-ERR-007', 'APPROX-ERR-008']) assert.ok(M.R[c], c);
  assert.equal(M.R['APPROX-ERR-001'].name, 'APPLICATION_CRASH');
});

test('simulated failures map to the right registry code', async () => {
  const k = async (h, e) => Object.keys((await M.check(io(h, e))).problems);
  assert.deepEqual(await k(ok), []);
  assert.deepEqual(await k({ status: 500, text: 'A server error has occurred FUNCTION_INVOCATION_FAILED', ms: 90 }), ['APPROX-ERR-001']);
  assert.deepEqual(await k({ status: 0, error: 'no answer within 15 s', ms: 15000 }), ['APPROX-ERR-008']);
  assert.deepEqual(await k({ status: 503, json: { database: 'error', database_error: 'auth_failed' }, ms: 200 }), ['APPROX-ERR-002']);
  assert.deepEqual(await k({ status: 503, json: { database: 'error', database_failed_stage: 'migrate' }, ms: 200 }), ['APPROX-ERR-009']);
  assert.deepEqual(await k(ok, { maint: { status: 500, json: {} } }), ['APPROX-ERR-003']);
  assert.deepEqual(await k({ ...ok, json: { ...ok.json, fallback: { configured: true, ok: false, error: 'quota' } } }), ['APPROX-ERR-004']);
  assert.deepEqual(await k({ ...ok, ms: 12000 }), ['APPROX-ERR-005']);
  assert.deepEqual(await k(ok, { io: { resolve: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); } } }), ['APPROX-ERR-011']);
  assert.deepEqual(await k(ok, { io: { certDays: async () => ({ days: 5, authorized: true }) } }), ['APPROX-ERR-010']);
});

test('one alert per incident, severity reminders, one recovery e-mail after 2 clean checks', () => {
  const crash = { 'APPROX-ERR-001': 'HTTP 500 FUNCTION_INVOCATION_FAILED' };
  let s = {}; const sent = [];
  for (let t = T0; t <= T0 + 7 * 60 * min; t += 5 * min) { const r = M.decide(s, crash, t); s = r.next; for (const m of r.mails) sent.push(`${m.kind}@${(t - T0) / min}`); }
  assert.deepEqual(sent, ['alert@0', 'reminder@30', 'reminder@120', 'reminder@360']);
  let r = M.decide(s, {}, T0 + 425 * min); assert.equal(r.mails.length, 0, 'one clean check is not a recovery');
  r = M.decide(r.next, {}, T0 + 430 * min);
  assert.deepEqual(r.mails.map((m) => m.kind), ['recovered']); assert.deepEqual(r.next, {});
  assert.equal(M.decide(r.next, {}, T0 + 435 * min).mails.length, 0);
});

test('alert e-mail carries code, name, severity, time, service, evidence, cause, action and incident ID; nothing secret', () => {
  const { mails } = M.decide({}, { 'APPROX-ERR-002': 'database "error" (auth_failed)' }, T0);
  const { subject, message } = M.render(mails[0], T0);
  assert.equal(subject, '[Approx AI CRITICAL] APPROX-ERR-002 DATABASE_CONNECTION_FAILURE');
  for (const re of [/Severity: Critical/, /Incident: INC-202612151200-002/, /Affected service: Database \(Turso\)/, /Detected: 2026-12-15T12:00:00/, /Evidence: database "error" \(auth_failed\)/, /Probable cause: /, /Recommended action: .*Do not reset/, /Customer impact: /]) assert.match(message, re);
  assert.ok(!/libsql:\/\/|password|secret key|token=/i.test(message));
  const rec = M.render({ kind: 'recovered', code: 'APPROX-ERR-002', id: 'INC-x', since: T0, ev: 'x' }, T0 + 95 * min);
  assert.match(rec.subject, /RECOVERED/); assert.match(rec.message, /Outage duration: 1 h 35 min/); assert.match(rec.message, /Current status: healthy/);
});

test('real read-only check against the live site (skipped when offline)', async (t) => {
  let r; try { r = await M.check(); } catch (e) { t.skip(`no network: ${e.message}`); return; }
  if (r.problems['APPROX-ERR-011'] || r.problems['APPROX-ERR-008']) { t.skip('site not reachable from here'); return; }
  console.log('# live check:', JSON.stringify(r));
  assert.equal(typeof r.metrics.up, 'number');
});
