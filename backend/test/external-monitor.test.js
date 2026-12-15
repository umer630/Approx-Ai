// External outage monitor (scripts/monitor/outage-state.mjs): runs outside Approx AI, so it alerts when the app is fully
// down. ONE alert per outage, controlled follow-ups, ONE recovery e-mail after 2 clean checks, failed sends retried,
// database / migration failures named, no secrets or customer data in messages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, decide, decideSignals, followupStage, formatDuration } from '../../scripts/monitor/outage-state.mjs';

const T0 = Date.UTC(2026, 11, 13, 12, 0, 0);
const min = 60_000;
const DOWN = classify({ http: 500, body: { error: { code: 'FUNCTION_INVOCATION_FAILED' } } });
const UP = classify({ http: 200, body: { ok: true, database: 'ok' } });

test('classify: crash, network failure, database down, failed migration, healthy', () => {
  assert.deepEqual([DOWN.up, DOWN.code, DOWN.reason], [false, 'APPROX-ERR-001', 'HTTP 500 (FUNCTION_INVOCATION_FAILED)']);
  const net = classify({ http: 0, error: 'ECONNREFUSED' });
  assert.match(net.reason, /no answer \(ECONNREFUSED\)/); assert.equal(net.code, 'APPROX-ERR-008');
  assert.equal(classify({ http: 0, error: 'getaddrinfo ENOTFOUND approx-ai.vercel.app' }).code, 'APPROX-ERR-011');
  assert.equal(classify({ http: 0, error: 'CERT_HAS_EXPIRED' }).code, 'APPROX-ERR-010');
  assert.deepEqual([502, 503, 504].map((h) => classify({ http: h, body: null }).code), ['APPROX-ERR-019', 'APPROX-ERR-020', 'APPROX-ERR-021']);
  assert.equal(classify({ http: 503, body: { ok: false, database: 'error', database_error: 'auth_failed' } }).code, 'APPROX-ERR-002');
  const mig = classify({ http: 503, body: { ok: false, database: 'error', database_failed_stage: 'migrate' } });
  assert.deepEqual([mig.code, mig.up], ['APPROX-ERR-009', false]);
  assert.equal(UP.up, true);
});

test('simulated downtime: ONE alert, no repeat every 5 minutes, follow-ups at 1 h / 6 h / daily', () => {
  let s = { outage: null }; const sent = [];
  for (let t = T0; t <= T0 + 26 * 60 * min; t += 5 * min) {
    const r = decide(s, DOWN, t); s = r.state;
    if (r.email) sent.push([r.email.stage, (t - T0) / min]);
  }
  assert.deepEqual(sent, [['alert', 0], ['1h', 60], ['6h', 360], ['d1', 1440]]);
});

test('recovery: needs 2 clean checks; ONE recovery e-mail with service, start, recovery time, duration, status', () => {
  let s = decide({ outage: null }, DOWN, T0).state;
  s = decide(s, DOWN, T0 + 30 * min).state;
  let r = decide(s, UP, T0 + 95 * min);
  assert.equal(r.email, null, 'one clean check is not a recovery');
  r = decide(r.state, UP, T0 + 100 * min);
  assert.equal(r.email.kind, 'recovered');
  for (const re of [/Affected service: Backend/, /Detected: 2026-12-13T12:00:00/, /Recovered: 2026-12-13T13:40:00/, /Outage duration: 1 h 40 min/, /Status: Online/]) assert.match(r.email.text, re);
  assert.equal(r.state.outage, null);
  assert.equal(decide(r.state, UP, T0 + 105 * min).email, null, 'no second recovery e-mail');
});

test('a flap (down, one up, down) does not send a second alert', () => {
  let s = decide({ outage: null }, DOWN, T0).state;
  s = decide(s, UP, T0 + 5 * min).state;
  const r = decide(s, DOWN, T0 + 10 * min);
  assert.equal(r.email, null);
  assert.equal(r.state.outage.since, T0, 'outage start kept');
});

test('a failed alert send is retried next run without losing the outage start', () => {
  const first = decide({ outage: null }, DOWN, T0);
  const kept = { outage: { ...first.state.outage, sent: first.state.outage.sent.filter((x) => x !== 'alert') } };   // what external.mjs saves
  const r = decide(kept, DOWN, T0 + 5 * min);
  assert.equal(r.email.kind, 'alert');
  assert.match(r.email.text, /Detected: 2026-12-13T12:00:00/);
});

test('messages carry no secrets or personal data; helpers', () => {
  const r = decide({ outage: null }, classify({ http: 503, body: { database: 'error', database_error: 'auth_failed' } }), T0);
  assert.ok(!/password=|libsql:\/\/|@/.test(r.email.text.replace(/approx-ai\.vercel\.app/g, '')), 'no database address, password value or e-mail address');
  assert.match(r.email.subject, /^\[Approx AI CRITICAL\] APPROX-ERR-002 — DATABASE CONNECTION FAILURE$/);
  assert.match(r.email.text, /Severity: Critical/); assert.match(r.email.text, /Recommended action: /); assert.match(r.email.text, /Incident ID: INC-/); assert.ok(r.email.sms.length <= 160 && /DATABASE_CONNECTION_FAILURE/.test(r.email.sms));
  assert.deepEqual([followupStage(T0, T0 + 59 * min), followupStage(T0, T0 + 61 * min), followupStage(T0, T0 + 50 * 60 * min)], [null, '1h', 'd2']);
  assert.equal(formatDuration(26 * 60 * min + 5 * min), '1 d 2 h 5 min');
});

test('in-app incident codes match the permanent registry', async () => {
  const { ERROR_CODES } = await import('../src/incidents.js');
  const { REGISTRY } = await import('../../scripts/monitor/outage-state.mjs');
  for (const v of Object.values(ERROR_CODES)) assert.deepEqual([REGISTRY[v.code].name, REGISTRY[v.code].severity], [v.name, v.severity], v.code);
});

test('secondary signals (failed deployment, failing job): ONE alert when it appears, ONE recovery when it clears', () => {
  let r = decideSignals({}, { 'APPROX-ERR-007': 'latest Production deployment is "failure"' }, T0);
  assert.deepEqual(r.emails.map((e) => [e.kind, e.code]), [['alert', 'APPROX-ERR-007']]);
  assert.match(r.emails[0].subject, /APPROX-ERR-007 — DEPLOYMENT FAILURE/);
  r = decideSignals(r.signals, { 'APPROX-ERR-007': 'still failing' }, T0 + 5 * min);
  assert.equal(r.emails.length, 0, 'no repeat while it lasts');
  r = decideSignals(r.signals, {}, T0 + 30 * min);
  assert.deepEqual(r.emails.map((e) => e.kind), ['recovered']); assert.match(r.emails[0].text, /Outage duration: 30 min/);
  assert.deepEqual(r.signals, {});
});

test('registry: unique codes, every entry complete, SMS texts fit one message', async () => {
  const { ERRORS, renderEmail, renderSms, effectivePrefs } = await import('../src/alerttemplates.js');
  assert.equal(new Set(ERRORS.map((e) => e.code)).size, ERRORS.length);
  assert.ok(ERRORS.length >= 27);
  for (const e of ERRORS) {
    for (const k of ['code', 'name', 'severity', 'service', 'description', 'detection', 'action']) assert.ok(e[k], `${e.code} ${k}`);
    for (const kind of ['alert', 'reminder', 'recovered', 'test']) assert.match(renderEmail(e.code, kind, { at: T0, startedAt: T0 }).subject, new RegExp(e.code));
    assert.ok(renderSms(e.code, 'alert').length <= 160, e.code);
  }
  const p = effectivePrefs({ 'APPROX-ERR-001': { sms: false } });
  assert.deepEqual(p['APPROX-ERR-001'], { email: true, sms: false });
  assert.equal(p['APPROX-ERR-002'].sms, true, 'critical: SMS on by default');
  assert.equal(p['APPROX-ERR-014'].email, false, 'low: off by default');
});
