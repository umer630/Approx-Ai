// Emergency alert templates, shared by the in-app incident monitor (incidents.js), the independent GitHub monitor
// (scripts/monitor) and the admin page. Pure: no database, no network, no secrets. Every code in errorregistry.json has
// its own subject, e-mail body and one-way SMS text built from its registry entry.
import { createRequire } from 'node:module';

const reg = createRequire(import.meta.url)('./errorregistry.json');
export const REGISTRY_VERSION = reg.version;
export const ERRORS = reg.errors;
export const BY_CODE = Object.fromEntries(ERRORS.map((e) => [e.code, e]));
export const BY_NAME = Object.fromEntries(ERRORS.map((e) => [e.name, e]));
export const SEVERITIES = ['Critical', 'High', 'Medium', 'Low', 'Info'];

const iso = (t) => new Date(t).toISOString();
export function formatDuration(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return [d && `${d} d`, h && `${h} h`, `${mm} min`].filter(Boolean).join(' ');
}
const spaced = (name) => name.replace(/_/g, ' ');
const oneLine = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * Build the administrator e-mail for one incident event.
 * kind: 'alert' | 'reminder' | 'recovered' | 'test'
 * ctx: { incidentId, startedAt, at, evidence, source, site, status }
 */
export function renderEmail(code, kind, ctx = {}) {
  const e = BY_CODE[code] || BY_CODE['APPROX-ERR-001'];
  const at = ctx.at || Date.now(), started = ctx.startedAt || at, site = (ctx.site || 'https://approx-ai.vercel.app').replace(/\/$/, '');
  const prefix = { alert: '', reminder: `STILL ONGOING (${formatDuration(at - started)}) — `, recovered: 'RECOVERED — ', test: 'TEST — ' }[kind] ?? '';
  const subject = `${prefix}${e.code} — ${spaced(e.name)}`;
  const opening = {
    alert: `Approx AI has detected a ${e.severity.toLowerCase()}-severity problem: ${e.description}`,
    reminder: `This problem is still ongoing after ${formatDuration(at - started)}: ${e.description}`,
    recovered: `This problem is resolved. ${BY_CODE['APPROX-ERR-027'].description}`,
    test: 'This is a TEST of the Approx AI emergency alert system. Nothing is wrong; no action is needed.',
  }[kind] || e.description;
  const lines = [
    opening, '',
    `Error: ${e.name}`, `Code: ${e.code}`, `Severity: ${e.severity}`, `Affected service: ${e.service}`,
    `Incident ID: ${ctx.incidentId || 'n/a'}`,
    `Detected: ${iso(started)}`,
    kind === 'recovered' ? `Recovered: ${iso(at)}` : `Time of this message: ${iso(at)}`,
    kind === 'recovered' ? `Outage duration: ${formatDuration(at - started)}` : null,
    `Status: ${kind === 'recovered' ? (ctx.status || 'Healthy — all monitored checks passing') : kind === 'test' ? 'Test only' : (ctx.status || 'Under investigation')}`,
    ctx.evidence ? `Evidence: ${oneLine(ctx.evidence, 600)}` : null,
    `How it was detected: ${e.detection}`,
    kind === 'recovered' ? null : `Recommended action: ${e.action}`,
    kind === 'recovered' || kind === 'test' ? null : `Possible customer impact: ${e.severity === 'Critical' ? 'customers probably cannot use Approx AI.' : e.severity === 'High' ? 'part of Approx AI may not work for customers.' : 'little or no direct customer impact expected.'}`,
    '', `Admin: ${site}/admin/incidents`, `Detected by: ${ctx.source || 'Approx AI monitor'}`,
    'Nothing has been switched off automatically. The database is never stopped or reset by the monitor.',
  ].filter((l) => l !== null);
  return { subject, text: lines.join('\n') };
}

/** One-way SMS text (≤ 160 characters where possible; never contains links with tokens or personal data). */
export function renderSms(code, kind) {
  const e = BY_CODE[code] || BY_CODE['APPROX-ERR-001'];
  if (kind === 'recovered') return `Approx AI: ${spaced(e.name).toLowerCase()} has recovered. All monitored health checks are passing.`.slice(0, 160);
  if (kind === 'test') return 'Approx AI: test of the emergency SMS alerts. Nothing is wrong.';
  const state = e.severity === 'Critical' ? 'is currently DOWN or failing' : 'has a problem';
  return `Approx AI Alert (${e.severity}): your application ${state}. Error: ${e.name} (${e.code}).${kind === 'reminder' ? ' Still ongoing.' : ''}`.slice(0, 160);
}

/** Effective notification settings: registry defaults overridden by the admin's saved preferences. */
export function effectivePrefs(saved = {}) {
  return Object.fromEntries(ERRORS.map((e) => {
    const s = saved[e.code] || {};
    return [e.code, { email: typeof s.email === 'boolean' ? s.email : e.email_default, sms: typeof s.sms === 'boolean' ? s.sms : e.sms_default }];
  }));
}
