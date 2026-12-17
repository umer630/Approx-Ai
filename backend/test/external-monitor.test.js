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

// ---------------------------------------------------------------- repeat alerts until acknowledged, then escalation
import { repeatStage, ESCALATION_PREFIX, ACK_HINT } from '../../scripts/monitor/outage-state.mjs';
import { findReply } from '../../scripts/monitor/imap-ack.mjs';
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const ESC = { everyMin: 5, max: 5 };

test('no reply: alert, 4 repeats 5 minutes apart, ONE escalation, then only 1 h / 6 h / daily', () => {
  let s = { outage: null }; const sent = [];
  for (let t = T0; t <= T0 + 26 * 60 * min; t += 5 * min) {
    const r = decide(s, DOWN, t, { escalate: ESC }); s = r.state;
    if (r.email) sent.push([r.email.stage, (t - T0) / min, r.email.kind]);
  }
  assert.deepEqual(sent.map(([st, m]) => [st, m]), [['alert', 0], ['r1', 5], ['r2', 10], ['r3', 15], ['r4', 20], ['escalation', 25], ['1h', 60], ['6h', 360], ['d1', 1440]]);
  assert.equal(sent.find((x) => x[0] === 'escalation')[2], 'escalation');
});

test('escalation e-mail has the fixed subject prefix; every urgent e-mail says how to acknowledge', () => {
  let s = { outage: null }; const mails = [];
  for (let t = T0; t <= T0 + 25 * min; t += 5 * min) { const r = decide(s, DOWN, t, { escalate: ESC }); s = r.state; if (r.email) mails.push(r.email); }
  assert.ok(mails.at(-1).subject.startsWith(`${ESCALATION_PREFIX} ${s.outage.id}`));
  assert.match(mails[1].subject, /^\[Alert 2 of 5\]/);
  for (const m of mails) assert.ok(m.text.includes(ACK_HINT));
});

test('a reply stops the repeats; recovery e-mail still comes', () => {
  let s = decide({ outage: null }, DOWN, T0, { escalate: ESC }).state;
  s = decide(s, DOWN, T0 + 5 * min, { escalate: ESC }).state;
  s = { outage: { ...s.outage, acked_at: T0 + 7 * min } };
  for (let t = T0 + 10 * min; t <= T0 + 55 * min; t += 5 * min) assert.equal(decide(s, DOWN, t, { escalate: ESC }).email, null);
  assert.equal(repeatStage(s.outage, T0 + 30 * min, ESC), null);
  s = decide(s, UP, T0 + 60 * min, { escalate: ESC }).state;
  assert.equal(decide(s, UP, T0 + 65 * min, { escalate: ESC }).email.kind, 'recovered');
});

test('a failed repeat send is retried on the next run (stage not lost)', () => {
  let s = decide({ outage: null }, DOWN, T0, { escalate: ESC }).state;
  const r = decide(s, DOWN, T0 + 5 * min, { escalate: ESC });
  assert.equal(r.email.stage, 'r1');
  const kept = { outage: { ...r.state.outage, sent: r.state.outage.sent.filter((x) => x !== 'r1') } };   // what external.mjs saves after a failed send
  assert.equal(decide(kept, DOWN, T0 + 6 * min, { escalate: ESC }).email.stage, 'r1');
});

// A throw-away self-signed certificate for the mock IMAP server, made at test time (no key is kept in the repository).
function testCert() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imap-cert-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
      '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
    return dir;
  } catch { return null; }
}

test('acknowledgement check: read-only IMAP search for a reply carrying the incident ID', async (t) => {
  const dir = testCert();
  if (!dir) return t.skip('openssl not available');
  const key = fs.readFileSync(path.join(dir, 'key.pem')), cert = fs.readFileSync(path.join(dir, 'cert.pem'));
  const seen = [];
  const server = tls.createServer({ key, cert }, (sock) => {
    sock.setEncoding('utf8'); sock.write('* OK mock IMAP ready\r\n');
    let buf = '';
    sock.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2); seen.push(line);
        const [tag, cmd] = line.split(' ');
        if (cmd === 'LOGIN') sock.write(line.includes('"good"') ? `${tag} OK logged in\r\n` : `${tag} NO bad credentials\r\n`);
        else if (cmd === 'EXAMINE') sock.write(`* 3 EXISTS\r\n${tag} OK [READ-ONLY] done\r\n`);
        else if (cmd === 'SEARCH') sock.write(`* SEARCH${line.includes('INC-202612131200-GH') ? ' 2 3' : ''}\r\n${tag} OK done\r\n`);
        else if (cmd === 'LOGOUT') { sock.write(`* BYE\r\n${tag} OK bye\r\n`); sock.end(); }
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = { user: 'monitor@example.test', since: T0, host: 'localhost', port: server.address().port, connectOpts: { ca: cert, host: '127.0.0.1' } };
  try {
    assert.equal(await findReply({ ...base, pass: 'good', incidentId: 'INC-202612131200-GH' }), true);
    assert.equal(await findReply({ ...base, pass: 'good', incidentId: 'INC-202612131300-GH' }), false);
    await assert.rejects(findReply({ ...base, pass: 'wrong', incidentId: 'INC-202612131200-GH' }), /login refused/);
    await assert.rejects(findReply({ ...base, pass: 'good', incidentId: 'x" OR ALL' }), /bad incident id/);
    assert.ok(seen.some((l) => /^a1 EXAMINE INBOX$/.test(l)), 'opens the inbox read-only');
    assert.ok(!seen.some((l) => /STORE|EXPUNGE|DELETE|COPY|MOVE/.test(l)), 'never changes the mailbox');
    assert.ok(seen.some((l) => /HEADER In-Reply-To ""/.test(l)), 'only replies count');
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
