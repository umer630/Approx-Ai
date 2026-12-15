// External outage monitor — decision logic (pure, unit-tested in backend/test/external-monitor.test.js).
// Runs OUTSIDE Approx AI (GitHub Actions), so it can alert when the application, its database or its start-up is down.
// One initial alert per outage, controlled follow-ups (1 h, 6 h, then daily), one recovery e-mail after 2 clean checks.
// No secrets, credentials or customer data ever go into these messages.

import { createRequire } from 'node:module';
export const REGISTRY = Object.fromEntries(createRequire(import.meta.url)('../../monitoring/error-registry.json').errors.map((e) => [e.code, e]));
export const RECOVERY_CHECKS = 2;
const errText = (e) => String(typeof e === 'object' && e ? e.code || e.message || 'error' : e).slice(0, 60);

/** Classify one GET /api/health answer. `body` may be null (no JSON / network failure). */
export function classify({ http, body, error }) {
  if (error || !http) return { up: false, code: 'APPROX-ERR-008', service: 'Approx AI application', reason: `no answer (${String(error || 'network error').slice(0, 80)})` };
  if (http === 200 && body?.ok !== false && (body?.database ?? 'ok') === 'ok') return { up: true, code: null, service: null, reason: 'healthy' };
  if (body?.database && body.database !== 'ok') {
    const st = body.database_failed_stage;
    if (st === 'migrate' || st === 'schema') return { up: false, code: 'APPROX-ERR-009', service: 'Database migration', reason: `database start-up failed at the "${st}" step` };
    return { up: false, code: 'APPROX-ERR-002', service: 'Database', reason: `database ${body.database}${body.database_error ? ` (${errText(body.database_error)})` : ''}` };
  }
  return { up: false, code: 'APPROX-ERR-001', service: 'Approx AI application', reason: `HTTP ${http}${body?.error ? ` (${errText(body.error)})` : ''}` };
}

export function followupStage(since, at) {
  const h = (at - since) / 3600_000;
  if (h >= 24) return `d${Math.floor(h / 24)}`;
  if (h >= 6) return '6h';
  if (h >= 1) return '1h';
  return null;
}

export function formatDuration(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return [d && `${d} d`, h && `${h} h`, `${mm} min`].filter(Boolean).join(' ');
}

const iso = (t) => new Date(t).toISOString();
/** Registry block for an alert: code, name, severity, cause and action (falls back to APPLICATION_CRASH). */
export function registryBlock(code, withAction = true) {
  const r = REGISTRY[code] || REGISTRY['APPROX-ERR-001'];
  return `${r.code}: ${r.name}\nSeverity: ${r.severity}\nAffected service: ${r.service}\nProbable cause: ${r.cause}${withAction ? `\nRecommended action: ${r.action}` : ''}\n`;
}

/**
 * state: { outage: null | { since, service, reason, sent: [stage...], up_streak } }
 * Returns { state, email: null | { kind, stage, subject, text } }. The caller commits `state` only after the e-mail was
 * accepted (or when there is no e-mail), so a failed send is retried on the next run instead of being lost.
 */
export function decide(state, obs, at, { site = 'https://approx-ai.vercel.app', runUrl = '' } = {}) {
  const o = state?.outage || null;
  const tail = `\n\nSite: ${site}\nAdmin: ${site}/admin/incidents${runUrl ? `\nMonitor run: ${runUrl}` : ''}\n\nNothing has been switched off automatically. The database is never stopped or reset by this monitor.\n\n— Approx AI external monitor (GitHub Actions)`;
  if (!obs.up) {
    if (!o) {
      const id = `INC-${iso(at).slice(0, 16).replace(/\D/g, '')}-GH`;
      const next = { outage: { since: at, id, code: obs.code, service: obs.service, reason: obs.reason, sent: ['alert'], up_streak: 0 } };
      return { state: next, email: { kind: 'alert', stage: 'alert', subject: `[Approx AI CRITICAL] ${obs.code || ''} ${REGISTRY[obs.code]?.name || `${obs.service} is down`}`.replace(/\s+/g, ' '),
        text: `${registryBlock(obs.code)}Incident: ${id}\nEvidence: ${obs.reason}\nDetected: ${iso(at)}\nChecked from outside the application, 3 attempts.${tail}` } };
    }
    if (!o.sent.includes('alert')) {                       // the first alert was not accepted last time: retry it
      return { state: { outage: { ...o, sent: [...o.sent, 'alert'], up_streak: 0 } }, email: { kind: 'alert', stage: 'alert', subject: `[Approx AI CRITICAL] ${o.code || ''} ${REGISTRY[o.code]?.name || `${o.service} is down`}`.replace(/\s+/g, ' '),
        text: `${registryBlock(o.code)}Incident: ${o.id || 'n/a'}\nEvidence: ${obs.reason}\nDetected: ${iso(o.since)}\nStill down at: ${iso(at)}\nChecked from outside the application, 3 attempts.${tail}` } };
    }
    const stage = followupStage(o.since, at);
    const cur = { outage: { ...o, code: obs.code || o.code, service: obs.service, reason: obs.reason, up_streak: 0 } };
    if (!stage || o.sent.includes(stage)) return { state: cur, email: null };
    cur.outage.sent = [...o.sent, stage];
    return { state: cur, email: { kind: 'followup', stage, subject: `[Approx AI CRITICAL — still down] ${obs.code || ''} ${REGISTRY[obs.code]?.name || obs.service}`.replace(/\s+/g, ' '),
      text: `STILL ONGOING — down for ${formatDuration(at - o.since)}.\n${registryBlock(obs.code || o.code)}Incident: ${o.id || 'n/a'}\nEvidence: ${obs.reason}\nIncident started: ${iso(o.since)}\nLast check: ${iso(at)}${tail}` } };
  }
  if (!o) return { state: { outage: null }, email: null };
  const streak = (o.up_streak || 0) + 1;
  if (streak < RECOVERY_CHECKS) return { state: { outage: { ...o, up_streak: streak } }, email: null };
  return { state: { outage: null }, email: { kind: 'recovered', stage: 'recovered', subject: `[Approx AI recovered] ${o.code || ''} ${REGISTRY[o.code]?.name || o.service}`.replace(/\s+/g, ' '),
    text: `${registryBlock(o.code, false)}Incident: ${o.id || 'n/a'}\nService: ${o.service}\nOriginal problem: ${o.reason}\nIncident started: ${iso(o.since)}\nRecovered: ${iso(at)}\nOutage duration: ${formatDuration(at - o.since)}\nCurrent status: Online — health check passing (${RECOVERY_CHECKS} consecutive clean checks)${tail}` } };
}
