// External outage monitor (scripts/monitor/outage-state.mjs): runs outside Approx AI, so it alerts when the app is fully
// down. ONE alert per outage, controlled follow-ups, ONE recovery e-mail after 2 clean checks, failed sends retried,
// database / migration failures named, no secrets or customer data in messages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, decide, followupStage, formatDuration } from '../../scripts/monitor/outage-state.mjs';

const T0 = Date.UTC(2026, 11, 13, 12, 0, 0);
const min = 60_000;
const DOWN = classify({ http: 500, body: { error: { code: 'FUNCTION_INVOCATION_FAILED' } } });
const UP = classify({ http: 200, body: { ok: true, database: 'ok' } });

test('classify: crash, network failure, database down, failed migration, healthy', () => {
  assert.deepEqual([DOWN.up, DOWN.service, DOWN.reason], [false, 'Approx AI application', 'HTTP 500 (FUNCTION_INVOCATION_FAILED)']);
  assert.match(classify({ http: 0, error: 'ECONNREFUSED' }).reason, /no answer \(ECONNREFUSED\)/);
  assert.equal(classify({ http: 503, body: { ok: false, database: 'error', database_error: 'auth_failed' } }).service, 'Database');
  const mig = classify({ http: 503, body: { ok: false, database: 'error', database_failed_stage: 'migrate' } });
  assert.deepEqual([mig.service, mig.up], ['Database migration', false]);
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
  for (const re of [/Service: Approx AI application/, /Incident started: 2026-12-13T12:00:00/, /Recovered: 2026-12-13T13:40:00/, /Outage duration: 1 h 40 min/, /Current status: Online/]) assert.match(r.email.text, re);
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
  assert.match(r.email.subject, /APPROX-ERR-002 DATABASE_CONNECTION_FAILURE/);
  assert.match(r.email.text, /Severity: Critical/); assert.match(r.email.text, /Recommended action: /); assert.match(r.email.text, /Incident: INC-/);
  assert.deepEqual([followupStage(T0, T0 + 59 * min), followupStage(T0, T0 + 61 * min), followupStage(T0, T0 + 50 * 60 * min)], [null, '1h', 'd2']);
  assert.equal(formatDuration(26 * 60 * min + 5 * min), '1 d 2 h 5 min');
});

test('in-app incident codes match the permanent registry', async () => {
  const { ERROR_CODES } = await import('../src/incidents.js');
  const { REGISTRY } = await import('../../scripts/monitor/outage-state.mjs');
  for (const v of Object.values(ERROR_CODES)) assert.deepEqual([REGISTRY[v.code].name, REGISTRY[v.code].severity], [v.name, v.severity], v.code);
});
