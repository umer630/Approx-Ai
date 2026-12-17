// External outage monitor — decision logic (pure, unit-tested in backend/test/external-monitor.test.js).
// Runs OUTSIDE Approx AI (GitHub Actions), so it can alert when the application, its database or its start-up is down.
// One initial alert per outage, controlled follow-ups (1 h, 6 h, then daily), one recovery e-mail after 2 clean checks.
// Uses the SAME error registry and e-mail templates as the in-app monitor (backend/src/errorregistry.json via
// backend/src/alerttemplates.js). No secrets, credentials or customer data ever go into these messages.

import { BY_CODE, renderEmail, renderSms } from '../../backend/src/alerttemplates.js';

export const REGISTRY = BY_CODE;
export const RECOVERY_CHECKS = 2;
const errText = (e) => String(typeof e === 'object' && e ? e.code || e.message || 'error' : e).slice(0, 60);
const svc = (code) => BY_CODE[code]?.service || 'Approx AI application';

/** Network-level failure → registry code (timeout, DNS, TLS certificate, anything else = network). */
function networkCode(error) {
  const e = String(error || '');
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(e)) return 'APPROX-ERR-011';
  if (/CERT|SSL|TLS|self.signed|UNABLE_TO_VERIFY/i.test(e)) return 'APPROX-ERR-010';
  return 'APPROX-ERR-008';
}

/** Classify one GET /api/health answer. `body` may be null (no JSON / network failure). */
export function classify({ http, body, error }) {
  if (error || !http) {
    const code = networkCode(error);
    return { up: false, code, service: svc(code), reason: `no answer (${String(error || 'network error').slice(0, 80)})` };
  }
  if (http === 200 && body?.ok !== false && (body?.database ?? 'ok') === 'ok') return { up: true, code: null, service: null, reason: 'healthy' };
  if (body?.database && body.database !== 'ok') {
    const st = body.database_failed_stage;
    if (st === 'migrate' || st === 'schema') return { up: false, code: 'APPROX-ERR-009', service: svc('APPROX-ERR-009'), reason: `database start-up failed at the "${st}" step` };
    return { up: false, code: 'APPROX-ERR-002', service: svc('APPROX-ERR-002'), reason: `database ${body.database}${body.database_error ? ` (${errText(body.database_error)})` : ''}` };
  }
  const code = { 502: 'APPROX-ERR-019', 503: 'APPROX-ERR-020', 504: 'APPROX-ERR-021' }[http] || 'APPROX-ERR-001';
  return { up: false, code, service: svc(code), reason: `HTTP ${http}${body?.error ? ` (${errText(body.error)})` : ''}` };
}

export function followupStage(since, at) {
  const h = (at - since) / 3600_000;
  if (h >= 24) return `d${Math.floor(h / 24)}`;
  if (h >= 6) return '6h';
  if (h >= 1) return '1h';
  return null;
}
export { formatDuration } from '../../backend/src/alerttemplates.js';

const iso = (t) => new Date(t).toISOString();
const incidentId = (at, suffix = 'GH') => `INC-${iso(at).slice(0, 16).replace(/\D/g, '')}-${suffix}`;

/** E-mail + SMS text for one event, from the shared templates. */
function message(code, kind, ctx, { site, runUrl }) {
  const m = renderEmail(code, kind, { ...ctx, site, source: `Approx AI external monitor (GitHub Actions)${runUrl ? ` — ${runUrl}` : ''}` });
  const sev = BY_CODE[code]?.severity || 'Critical';
  const tag = kind === 'recovered' ? 'Approx AI recovered' : `Approx AI ${sev.toUpperCase()}`;
  return { subject: `[${tag}] ${m.subject}`, text: `${m.text}\n\n— Approx AI external monitor (GitHub Actions)`, sms: renderSms(code, kind) };
}

/**
 * state: { outage: null | { since, id, code, service, reason, sent: [stage...], up_streak } }
 * Returns { state, email: null | { kind, stage, code, subject, text, sms } }. The caller commits `state` only after the
 * e-mail was accepted (or when there is no e-mail), so a failed send is retried on the next run instead of being lost.
 */
/**
 * Urgent repeat stage while nobody has acknowledged the outage: r1..r(max-1) every `everyMin` minutes after the first
 * alert, then ONE 'escalation' message, then only the normal 1 h / 6 h / daily follow-ups. Acknowledged → no repeats.
 */
export function repeatStage(o, at, esc) {
  if (!esc || o.acked_at) return null;
  const k = Math.floor((at - o.since) / (esc.everyMin * 60_000));
  if (k < 1) return null;
  if (k < esc.max) return o.sent.includes(`r${k}`) ? null : `r${k}`;
  return o.sent.includes('escalation') ? null : 'escalation';
}
export const ESCALATION_PREFIX = '[APPROX-ESCALATION]';
export const ACK_HINT = 'To stop the repeat alerts, reply to this e-mail (any text). Opening it is not enough: e-mail opens cannot be detected reliably.';

export function decide(state, obs, at, { site = 'https://approx-ai.vercel.app', runUrl = '', escalate = null } = {}) {
  const o = state?.outage || null;
  const opt = { site, runUrl };
  const hint = (m) => (escalate ? { ...m, text: `${m.text}\n\n${ACK_HINT}` } : m);
  if (!obs.up) {
    if (!o) {
      const id = incidentId(at);
      const next = { outage: { since: at, id, code: obs.code, service: obs.service, reason: obs.reason, sent: ['alert'], up_streak: 0 } };
      return { state: next, email: { kind: 'alert', stage: 'alert', code: obs.code,
        ...hint(message(obs.code, 'alert', { incidentId: id, startedAt: at, at, evidence: `${obs.reason}. Checked from outside the application, 3 attempts.` }, opt)) } };
    }
    if (!o.sent.includes('alert')) {                       // the first alert was not accepted last time: retry it
      return { state: { outage: { ...o, sent: [...o.sent, 'alert'], up_streak: 0 } }, email: { kind: 'alert', stage: 'alert', code: o.code,
        ...hint(message(o.code, 'alert', { incidentId: o.id, startedAt: o.since, at, evidence: `${obs.reason}. Still down at ${iso(at)}.` }, opt)) } };
    }
    const rep = repeatStage(o, at, escalate);
    if (rep) {
      const code = obs.code || o.code, n = rep === 'escalation' ? escalate.max : Number(rep.slice(1)) + 1;
      const m = message(code, 'reminder', { incidentId: o.id, startedAt: o.since, at, evidence: obs.reason }, opt);
      const email = rep === 'escalation'
        ? { kind: 'escalation', stage: rep, code, sms: m.sms, subject: `${ESCALATION_PREFIX} ${o.id} not acknowledged after ${escalate.max} alerts — ${m.subject}`,
          text: `NOBODY HAS ACKNOWLEDGED THIS OUTAGE after ${escalate.max} alerts. Repeat alerts stop now; only the 1 h / 6 h / daily follow-ups continue.\n\n${m.text}\n\n${ACK_HINT}` }
        : { kind: 'followup', stage: rep, code, sms: m.sms, subject: `[Alert ${n} of ${escalate.max}] ${m.subject}`, text: `${m.text}\n\n${ACK_HINT}` };
      return { state: { outage: { ...o, code, service: obs.service, reason: obs.reason, up_streak: 0, sent: [...o.sent, rep] } }, email };
    }
    const stage = followupStage(o.since, at);
    const cur = { outage: { ...o, code: obs.code || o.code, service: obs.service, reason: obs.reason, up_streak: 0 } };
    if (!stage || o.sent.includes(stage)) return { state: cur, email: null };
    cur.outage.sent = [...o.sent, stage];
    const code = obs.code || o.code;
    return { state: cur, email: { kind: 'followup', stage, code, ...message(code, 'reminder', { incidentId: o.id, startedAt: o.since, at, evidence: obs.reason }, opt) } };
  }
  if (!o) return { state: { outage: null }, email: null };
  const streak = (o.up_streak || 0) + 1;
  if (streak < RECOVERY_CHECKS) return { state: { outage: { ...o, up_streak: streak } }, email: null };
  return { state: { outage: null }, email: { kind: 'recovered', stage: 'recovered', code: o.code,
    ...message(o.code, 'recovered', { incidentId: o.id, startedAt: o.since, at, evidence: `Original problem: ${o.reason}`,
      status: `Online — health check passing (${RECOVERY_CHECKS} consecutive clean checks)` }, opt) } };
}

/**
 * Secondary signals that do not mean "the site is down" (failed production deployment, failing background job).
 * signals: { [code]: { since, id, detail } } — one alert when a signal appears, one recovery when it clears.
 * found: { [code]: detail } for this run. Returns { signals, emails: [...] }.
 */
export function decideSignals(signals = {}, found = {}, at, { site = 'https://approx-ai.vercel.app', runUrl = '' } = {}) {
  const next = {}; const emails = [];
  for (const [code, detail] of Object.entries(found)) {
    if (signals[code]) { next[code] = { ...signals[code], detail }; continue; }
    const id = incidentId(at, `GH${code.slice(-3)}`);
    next[code] = { since: at, id, detail };
    emails.push({ kind: 'alert', stage: `signal:${code}`, code, ...message(code, 'alert', { incidentId: id, startedAt: at, at, evidence: detail }, { site, runUrl }) });
  }
  for (const [code, s] of Object.entries(signals)) {
    if (found[code]) continue;
    emails.push({ kind: 'recovered', stage: `signal:${code}`, code, ...message(code, 'recovered', { incidentId: s.id, startedAt: s.since, at, evidence: `Was: ${s.detail}` }, { site, runUrl }) });
  }
  return { signals: next, emails };
}
