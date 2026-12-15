// Emergency incident response.
//
// • Alert contacts: up to 12 administrator / developer addresses, added by a superadmin. Each address must confirm a
//   single-use link (24 h) before it receives alerts. Addresses are masked everywhere in the admin UI and audit log.
// • Detection: the incident monitor (GitHub Actions every 5 minutes, or an admin's "Run check now") runs lightweight
//   checks — database round-trip, Supabase Auth health, server 5xx errors per minute (maintenance 503s excluded). No AI
//   generation. A problem opens ONE incident per fingerprint; while it stays open it is updated, never re-alerted.
// • Alerts: one email per incident × active contact (primary key), with the provider's answer recorded. Each alert
//   carries a single-use, 30-minute emergency link to switch Maintenance Mode ON — the link opens a confirmation page
//   that needs an administrator sign-in and an explicit POST (admin CSRF); the token is consumed atomically and audited.
//   The emergency switch does NOT email users: its user notice is held until an administrator sends it.
// • Recovery: an incident resolves after 2 consecutive clean checks (or an admin resolves it), and contacts get one
//   "recovered" email. Nothing here ever stops, restarts, resets or deletes the database.
import crypto from 'node:crypto';
import { one, all, run, now, audit } from './db.js';
import { HttpError, newId } from './http.js';
import { config } from './config.js';
import { sendMailDetailed, appLink } from './mail.js';
import { supabaseConfigured } from './supabase.js';
import { maskEmail } from './maintenance.js';

export const MAX_CONTACTS = 12;
export const VERIFY_TTL_MS = 24 * 3600_000;
export const EMERGENCY_TTL_MS = 30 * 60_000;
export const RECOVERY_CHECKS = 2;
const ERROR_WINDOW_MIN = 5;
const errorThreshold = () => Math.max(1, Number(process.env.INCIDENT_5XX_THRESHOLD) || 20);
const VALID = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const token = () => crypto.randomBytes(32).toString('base64url');
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const clean = (v, max) => (v == null ? null : String(v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) || null);

// ---------------------------------------------------------------- server-error counting (crash detection)
/** Count one 5xx answer (maintenance 503s are intentional and not counted). Never throws. */
export async function recordServerError(pathname, status, code) {
  if (status < 500 || code === 'maintenance') return;
  const route = String(pathname || '').replace(/\/[A-Za-z]{0,6}_[A-Za-z0-9]{6,}/g, '/:id').replace(/\/\d+(?=\/|$)/g, '/:n').replace(/\/[0-9a-f-]{20,}/gi, '/:id').slice(0, 120);
  const minute = Math.floor(now() / 60_000);
  await run(`INSERT INTO server_error_minutes (minute, route, code, n) VALUES (?,?,?,1)
    ON CONFLICT(minute, route, code) DO UPDATE SET n = n + 1`, minute, route, String(code || status).slice(0, 40)).catch(() => {});
}

// ---------------------------------------------------------------- contacts
const contactView = (c) => ({ id: c.id, email: maskEmail(c.email), name: c.name, role: c.role, status: c.status, verified_at: c.verified_at,
  verify_expires_at: c.status === 'pending' ? c.verify_expires_at : null, verify_sent_at: c.verify_sent_at, verify_send_status: c.verify_send_status,
  created_at: c.created_at, updated_at: c.updated_at });
export async function listContacts() { return (await all('SELECT * FROM emergency_contacts ORDER BY created_at, rowid')).map(contactView); }

async function sendVerification(c) {
  const t = token(); const ts = now();
  await run('UPDATE emergency_contacts SET verify_token_hash = ?, verify_expires_at = ?, updated_at = ? WHERE id = ?', sha(t), ts + VERIFY_TTL_MS, ts, c.id);
  const link = appLink(`/api/emergency-contacts/verify?token=${encodeURIComponent(t)}`);
  const r = await sendMailDetailed(c.email, 'Approx AI: confirm your emergency alert address',
    `An Approx AI administrator added this address to the emergency alert contacts${c.name ? ` (${c.name})` : ''}.\n\n`
    + `Confirm it here within 24 hours to start receiving critical outage alerts:\n${link}\n\n`
    + 'If you did not expect this, ignore this email — the address stays inactive.\n\n— Approx AI');
  await run('UPDATE emergency_contacts SET verify_sent_at = ?, verify_send_status = ? WHERE id = ?', now(), r.status, c.id);
  return { status: r.status, accepted: r.status === 'sent', provider_response: r.response || null };
}

export async function addContact({ email, name, role }, admin) {
  const e = String(email || '').trim().toLowerCase();
  if (!VALID.test(e) || e.length > 200) throw new HttpError(400, 'invalid_email', 'Enter a valid email address.');
  const n = (await one("SELECT COUNT(*) n FROM emergency_contacts WHERE status != 'disabled'")).n;
  if (n >= MAX_CONTACTS) throw new HttpError(409, 'too_many_contacts', `At most ${MAX_CONTACTS} emergency contacts.`);
  if (await one('SELECT id FROM emergency_contacts WHERE email = ?', e)) throw new HttpError(409, 'contact_exists', 'This address is already a contact.');
  const id = newId('ec_'); const ts = now();
  await run(`INSERT INTO emergency_contacts (id,email,name,role,status,created_by,created_at,updated_at) VALUES (?,?,?,?,'pending',?,?,?)`,
    id, e, clean(name, 80), clean(role, 80), `admin:${admin.id}`, ts, ts);
  const send = await sendVerification(await one('SELECT * FROM emergency_contacts WHERE id = ?', id));
  return { contact: contactView(await one('SELECT * FROM emergency_contacts WHERE id = ?', id)), verification: send };
}

export async function updateContact(id, { email, name, role, status }) {
  const c = await one('SELECT * FROM emergency_contacts WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'not_found', 'Contact not found');
  const ts = now(); let verification = null;
  if (name !== undefined || role !== undefined) await run('UPDATE emergency_contacts SET name = ?, role = ?, updated_at = ? WHERE id = ?', name !== undefined ? clean(name, 80) : c.name, role !== undefined ? clean(role, 80) : c.role, ts, id);
  if (status === 'disabled' && c.status !== 'disabled') await run("UPDATE emergency_contacts SET status = 'disabled', verify_token_hash = NULL, updated_at = ? WHERE id = ?", ts, id);
  if (status === 'enabled' && c.status === 'disabled') {
    const n = (await one("SELECT COUNT(*) n FROM emergency_contacts WHERE status != 'disabled'")).n;
    if (n >= MAX_CONTACTS) throw new HttpError(409, 'too_many_contacts', `At most ${MAX_CONTACTS} emergency contacts.`);
    // Re-enabling requires confirming the address again.
    await run("UPDATE emergency_contacts SET status = 'pending', verified_at = NULL, updated_at = ? WHERE id = ?", ts, id);
    verification = await sendVerification(await one('SELECT * FROM emergency_contacts WHERE id = ?', id));
  }
  if (email !== undefined) {
    const e = String(email || '').trim().toLowerCase();
    if (e !== c.email) {
      if (!VALID.test(e) || e.length > 200) throw new HttpError(400, 'invalid_email', 'Enter a valid email address.');
      if (await one('SELECT id FROM emergency_contacts WHERE email = ? AND id != ?', e, id)) throw new HttpError(409, 'contact_exists', 'This address is already a contact.');
      // A changed address is a new address: inactive until it is confirmed.
      await run("UPDATE emergency_contacts SET email = ?, status = 'pending', verified_at = NULL, updated_at = ? WHERE id = ?", e, ts, id);
      verification = await sendVerification(await one('SELECT * FROM emergency_contacts WHERE id = ?', id));
    }
  }
  return { contact: contactView(await one('SELECT * FROM emergency_contacts WHERE id = ?', id)), verification };
}

export async function resendVerification(id) {
  const c = await one('SELECT * FROM emergency_contacts WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'not_found', 'Contact not found');
  if (c.status !== 'pending') throw new HttpError(409, 'not_pending', 'Only a contact waiting for confirmation can be sent a new link.');
  return { contact: contactView(c), verification: await sendVerification(c) };
}

export async function removeContact(id) {
  const c = await one('SELECT * FROM emergency_contacts WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'not_found', 'Contact not found');
  await run('DELETE FROM emergency_contacts WHERE id = ?', id);
  return { removed: true, email: maskEmail(c.email) };
}

/** Confirms an address from its emailed link. Single use; expires after 24 h. */
export async function verifyContact(t) {
  const c = t ? await one('SELECT * FROM emergency_contacts WHERE verify_token_hash = ?', sha(t)) : null;
  if (!c || c.status !== 'pending') return { ok: false, reason: 'invalid' };
  if (c.verify_expires_at < now()) return { ok: false, reason: 'expired' };
  const r = await run("UPDATE emergency_contacts SET status = 'active', verified_at = ?, verify_token_hash = NULL, updated_at = ? WHERE id = ? AND verify_token_hash = ?", now(), now(), c.id, sha(t));
  if (!r.changes) return { ok: false, reason: 'invalid' };
  await audit(null, 'contact', 'emergency_contact.verified', c.id, null, { email: maskEmail(c.email) });
  return { ok: true, email: maskEmail(c.email) };
}

// ---------------------------------------------------------------- checks
async function supabaseHealth() {
  if (!supabaseConfigured()) return { status: 'not_configured' };
  const t0 = Date.now();
  try {
    const r = await fetch(`${config.supabase.url.replace(/\/$/, '')}/auth/v1/health`, { headers: { apikey: config.supabase.publishableKey }, signal: AbortSignal.timeout(6000) });
    return { status: r.status === 200 ? 'ok' : `http_${r.status}`, ms: Date.now() - t0 };
  } catch (e) { return { status: 'unreachable', error: e.name, ms: Date.now() - t0 }; }
}

async function recentErrors() {
  const since = Math.floor(now() / 60_000) - ERROR_WINDOW_MIN;
  const rows = await all('SELECT route, code, SUM(n) AS n FROM server_error_minutes WHERE minute > ? GROUP BY route, code ORDER BY n DESC LIMIT 10', since);
  return { total: rows.reduce((a, r) => a + Number(r.n), 0), window_min: ERROR_WINDOW_MIN, top: rows.map((r) => ({ route: r.route, code: r.code, n: Number(r.n) })) };
}

/** AI service: reads the last real fallback-model probe (model router). No generation here, so the monitor never spends AI quota. */
async function aiHealth() {
  const row = await one("SELECT verified_detail, last_health_check FROM model_registry WHERE model_id = 'gaga-1.5'").catch(() => null);
  const d = parse(row?.verified_detail, null);
  if (!d) return { status: 'unknown' };
  return { status: d.ok ? 'ok' : 'failing', at: d.at || row.last_health_check || null, error: d.ok ? undefined : clean(d.error, 80) };
}

/** Lightweight checks → list of problems ({fingerprint, kind, severity, title, detail}). No AI generation. */
async function runChecks() {
  const t0 = performance.now();
  await one('SELECT 1 AS x');                                    // if this throws, the caller answers 503 (database down)
  const dbMs = Math.round(performance.now() - t0);
  const [auth, errors, ai] = await Promise.all([supabaseHealth(), recentErrors(), aiHealth()]);
  const problems = [];
  const prev = await one("SELECT detail FROM incident_checks WHERE source != 'admin_preview' ORDER BY id DESC LIMIT 1");
  const prevAuthBad = prev ? !['ok', 'not_configured'].includes(parse(prev.detail, {}).auth?.status) : false;
  // Authentication: two consecutive failures before an incident (one slow answer is not an outage).
  if (!['ok', 'not_configured'].includes(auth.status) && prevAuthBad) {
    problems.push({ fingerprint: 'auth_unavailable', kind: 'auth_unavailable', severity: 'critical', title: 'Sign-in service (Supabase Auth) is not answering',
      detail: { auth, consecutive_failures: 2 } });
  }
  // AI service: two consecutive failing probes (the probe itself already retries the provider).
  const prevAiBad = prev ? parse(prev.detail, {}).ai?.status === 'failing' : false;
  if (ai.status === 'failing' && prevAiBad) {
    problems.push({ fingerprint: 'ai_unavailable', kind: 'ai_unavailable', severity: 'major', title: 'AI service is not answering (fallback model probe failing)',
      detail: { ai, consecutive_failures: 2 } });
  }
  if (errors.total >= errorThreshold()) {
    problems.push({ fingerprint: 'server_errors', kind: 'server_errors', severity: errors.total >= errorThreshold() * 5 ? 'critical' : 'major',
      title: `${errors.total} server errors (5xx) in the last ${ERROR_WINDOW_MIN} minutes`, detail: { errors, threshold: errorThreshold() } });
  }
  return { ok: !problems.length, db_ms: dbMs, auth, ai, errors, problems };
}

// ---------------------------------------------------------------- incidents
const incidentView = (i, extra = {}) => ({ id: i.id, kind: i.kind, severity: i.severity, title: i.title, detail: parse(i.detail, {}), status: i.status,
  opened_at: i.opened_at, last_seen_at: i.last_seen_at, resolved_at: i.resolved_at, resolved_by: i.resolved_by, recovery_checks: i.recovery_checks,
  root_cause: i.root_cause, notes: i.notes, maintenance_activated_at: i.maintenance_activated_at, maintenance_activated_by: i.maintenance_activated_by, ...extra });

async function alertRows(id) {
  const rows = await all('SELECT contact_id, kind, email, status, provider_message_id, provider_response, created_at, sent_at FROM incident_alerts WHERE incident_id = ? ORDER BY created_at', id);
  const fu = await all("SELECT contact_id, 'followup:' || stage AS kind, email, status, provider_message_id, provider_response, created_at, sent_at FROM incident_followups WHERE incident_id = ? ORDER BY created_at", id).catch(() => []);
  return [...rows, ...fu].map((r) => ({ ...r, email: maskEmail(r.email), accepted: r.status === 'sent', delivered: null }));
}

function alertBody(inc, link) {
  const d = parse(inc.detail, {});
  const lines = [
    codeLine(inc.kind), `Incident: ${inc.id}`, `Severity: ${inc.severity}`, `What: ${inc.title}`, `Detected: ${new Date(inc.opened_at).toISOString()}`,
    d.errors?.top?.length ? `Failing endpoints: ${d.errors.top.slice(0, 5).map((t) => `${t.route} (${t.code} ×${t.n})`).join(', ')}` : null,
    d.ai ? `AI service: ${d.ai.status}${d.ai.error ? ` (${d.ai.error})` : ''}` : null,
    d.auth ? `Sign-in service: ${d.auth.status}${d.auth.error ? ` (${d.auth.error})` : ''}` : null,
    `Build: ${config.buildId || 'unknown'}`,
  ].filter(Boolean);
  return `${lines.join('\n')}\n\n`
    + (link ? `Emergency action — switch Approx AI to Maintenance Mode (administrator sign-in and confirmation required; single use, expires in 30 minutes):\n${link}\n\n` : '')
    + 'Nothing has been switched off automatically. The database is never stopped or reset by this system.\n'
    + `Incident history: ${appLink('/admin/incidents')}\n\n— Approx AI incident monitor`;
}

/** Registry codes (monitoring/error-registry.json; a test keeps these identical) for the in-app incident kinds. */
export const ERROR_CODES = {
  server_errors: { code: 'APPROX-ERR-003', name: 'API_SERVER_ERROR', severity: 'High' },
  auth_unavailable: { code: 'APPROX-ERR-006', name: 'AUTHENTICATION_FAILURE', severity: 'Critical' },
  ai_unavailable: { code: 'APPROX-ERR-004', name: 'AI_PROVIDER_FAILURE', severity: 'High' },
};
const codeLine = (kind) => (ERROR_CODES[kind] ? `${ERROR_CODES[kind].code}: ${ERROR_CODES[kind].name} (${ERROR_CODES[kind].severity})` : null);
export const SERVICE_NAMES = { auth_unavailable: 'Sign-in service', server_errors: 'Approx AI API', ai_unavailable: 'AI service', database_unavailable: 'Database', app_down: 'Approx AI application' };
export function formatDuration(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return [d && `${d} d`, h && `${h} h`, `${mm} min`].filter(Boolean).join(' ');
}
export function recoveryBody(inc, status = 'Online — all monitor checks passing') {
  const end = inc.resolved_at || now();
  return [codeLine(inc.kind), `Service: ${SERVICE_NAMES[inc.kind] || inc.kind}`, `What happened: ${inc.title}`, `Incident: ${inc.id}`,
    `Incident started: ${new Date(inc.opened_at).toISOString()}`, `Recovered: ${new Date(end).toISOString()}`,
    `Outage duration: ${formatDuration(end - inc.opened_at)}`, `Current status: ${status}`,
    `Resolved by: ${inc.resolved_by === 'recovery_monitor' || !inc.resolved_by ? `${RECOVERY_CHECKS} consecutive clean checks` : 'an administrator'}`].filter(Boolean).join('\n')
    + `\n\nIncident history: ${appLink('/admin/incidents')}\n\n— Approx AI incident monitor`;
}

/** Follow-up stage for an incident that is still open: '1h', '6h', then one per day ('d1', 'd2', …). null = none due yet. */
export function followupStage(openedAt, at = now()) {
  const h = (at - openedAt) / 3600_000;
  if (h >= 24) return `d${Math.floor(h / 24)}`;
  if (h >= 6) return '6h';
  if (h >= 1) return '1h';
  return null;
}

/** Controlled reminders while an incident stays open: at most one e-mail per contact per stage (primary key dedupe). */
async function sendFollowups(inc, at = now()) {
  const stage = followupStage(inc.opened_at, at);
  const out = { stage, accepted: 0, failed: 0, already: 0 };
  if (!stage) return out;
  for (const c of await all("SELECT * FROM emergency_contacts WHERE status = 'active' ORDER BY created_at")) {
    const ins = await run(`INSERT OR IGNORE INTO incident_followups (incident_id, contact_id, stage, email, status, created_at) VALUES (?,?,?,?, 'sending', ?)`, inc.id, c.id, stage, c.email, at);
    if (!ins.changes) { out.already++; continue; }
    const body = `STILL ONGOING — open for ${formatDuration(at - inc.opened_at)}.\n\n${alertBody(inc, null)}`;
    const r = await sendMailDetailed(c.email, `[Approx AI ${inc.severity.toUpperCase()} — still ongoing] ${inc.title}`, body).catch((e) => ({ status: 'failed_error', response: e.message }));
    await run('UPDATE incident_followups SET status = ?, provider_message_id = ?, provider_response = ?, sent_at = ? WHERE incident_id = ? AND contact_id = ? AND stage = ?',
      r.status, r.messageId || null, r.response ? String(r.response).slice(0, 300) : null, r.status === 'sent' ? now() : null, inc.id, c.id, stage);
    if (r.status === 'sent') out.accepted++; else out.failed++;
  }
  return out;
}

async function sendAlerts(inc, kind) {
  const contacts = await all("SELECT * FROM emergency_contacts WHERE status = 'active' ORDER BY created_at");
  const out = { contacts: contacts.length, accepted: 0, failed: 0, already: 0 };
  for (const c of contacts) {
    const ins = await run(`INSERT OR IGNORE INTO incident_alerts (incident_id, contact_id, kind, email, status, created_at) VALUES (?,?,?,?, 'sending', ?)`, inc.id, c.id, kind, c.email, now());
    if (!ins.changes) { out.already++; continue; }      // one alert per incident × contact × kind
    let link = null;
    if (kind === 'alert') {
      const t = token();
      await run('INSERT INTO emergency_tokens (id, token_hash, incident_id, contact_id, action, created_at, expires_at) VALUES (?,?,?,?,?,?,?)',
        newId('etk_'), sha(t), inc.id, c.id, 'maintenance_on', now(), now() + EMERGENCY_TTL_MS);
      link = appLink(`/admin/emergency?token=${encodeURIComponent(t)}`);
    }
    const ec = ERROR_CODES[inc.kind] ? `${ERROR_CODES[inc.kind].code} ${ERROR_CODES[inc.kind].name}: ` : '';
    const subject = kind === 'alert' ? `[Approx AI ${inc.severity.toUpperCase()}] ${ec}${inc.title}` : `[Approx AI recovered] ${ec}${inc.title}`;
    const body = kind === 'alert' ? alertBody(inc, link) : recoveryBody(inc);
    const r = await sendMailDetailed(c.email, subject, body).catch((e) => ({ status: 'failed_error', response: e.message }));
    await run('UPDATE incident_alerts SET status = ?, provider_message_id = ?, provider_response = ?, sent_at = ? WHERE incident_id = ? AND contact_id = ? AND kind = ?',
      r.status, r.messageId || null, r.response ? String(r.response).slice(0, 300) : null, r.status === 'sent' ? now() : null, inc.id, c.id, kind);
    if (r.status === 'sent') out.accepted++; else out.failed++;
  }
  return out;
}

/**
 * One monitor tick: run the checks, record them, open / update / resolve incidents and send alerts.
 * `source`: 'monitor' (GitHub Actions) or 'admin'.
 */
export async function monitorTick({ source = 'monitor' } = {}) {
  const c = await runChecks();
  const ts = now();
  await run('INSERT INTO incident_checks (at, source, ok, detail) VALUES (?,?,?,?)', ts, source, c.ok ? 1 : 0,
    JSON.stringify({ db_ms: c.db_ms, auth: c.auth, ai: c.ai, errors_total: c.errors.total, errors_top: c.errors.top.slice(0, 5), problems: c.problems.map((p) => p.fingerprint) }));
  await run('DELETE FROM incident_checks WHERE at < ?', ts - 30 * 24 * 3600_000);
  await run('DELETE FROM server_error_minutes WHERE minute < ?', Math.floor(ts / 60_000) - 24 * 60);
  const opened = []; const updated = []; const resolved = [];
  const seen = new Set(c.problems.map((p) => p.fingerprint));
  for (const p of c.problems) {
    const cur = await one("SELECT * FROM incidents WHERE fingerprint = ? AND status = 'open'", p.fingerprint);
    if (cur) {
      await run('UPDATE incidents SET last_seen_at = ?, recovery_checks = 0, detail = ?, severity = ?, title = ? WHERE id = ?', ts, JSON.stringify(p.detail), cur.severity === 'critical' ? 'critical' : p.severity, p.title, cur.id);
      updated.push({ id: cur.id, followups: await sendFollowups(cur, ts) });
    } else {
      const id = newId('inc_');
      await run(`INSERT INTO incidents (id, fingerprint, kind, severity, title, detail, status, opened_at, last_seen_at) VALUES (?,?,?,?,?,?, 'open', ?, ?)`,
        id, p.fingerprint, p.kind, p.severity, p.title, JSON.stringify(p.detail), ts, ts);
      await audit(null, 'incident_monitor', 'incident.opened', id, null, { kind: p.kind, severity: p.severity });
      const inc = await one('SELECT * FROM incidents WHERE id = ?', id);
      opened.push({ id, alerts: await sendAlerts(inc, 'alert') });
    }
  }
  // Recovery monitoring: open incidents whose problem is absent count clean checks; RECOVERY_CHECKS in a row resolve it.
  for (const inc of await all("SELECT * FROM incidents WHERE status = 'open'")) {
    if (seen.has(inc.fingerprint)) continue;
    const n = inc.recovery_checks + 1;
    if (n >= RECOVERY_CHECKS) {
      await run("UPDATE incidents SET status = 'resolved', resolved_at = ?, resolved_by = 'recovery_monitor', recovery_checks = ? WHERE id = ?", ts, n, inc.id);
      await audit(null, 'incident_monitor', 'incident.recovered', inc.id, null, { clean_checks: n });
      resolved.push({ id: inc.id, alerts: await sendAlerts({ ...inc, resolved_at: ts }, 'recovered') });
    } else await run('UPDATE incidents SET recovery_checks = ? WHERE id = ?', n, inc.id);
  }
  return { checked_at: ts, ok: c.ok, database_ms: c.db_ms, auth: c.auth.status, ai: c.ai.status, errors_5xx: c.errors.total, problems: c.problems.map((p) => p.fingerprint), opened, updated, resolved };
}

export async function listIncidents({ limit = 50 } = {}) {
  const rows = await all('SELECT * FROM incidents ORDER BY opened_at DESC LIMIT ?', Math.min(200, limit));
  return Promise.all(rows.map(async (i) => incidentView(i, { alerts: await alertRows(i.id) })));
}
export async function getIncident(id) {
  const i = await one('SELECT * FROM incidents WHERE id = ?', id);
  if (!i) throw new HttpError(404, 'not_found', 'Incident not found');
  const checks = await all('SELECT at, source, ok, detail FROM incident_checks WHERE at >= ? AND at <= ? ORDER BY at', i.opened_at - 30 * 60_000, (i.resolved_at || now()) + 30 * 60_000);
  const tokens = await all('SELECT created_at, expires_at, used_at, used_by, result FROM emergency_tokens WHERE incident_id = ? ORDER BY created_at', id);
  return incidentView(i, { alerts: await alertRows(id), checks: checks.map((x) => ({ ...x, ok: !!x.ok, detail: parse(x.detail, {}) })),
    emergency_links: tokens.map((t) => ({ created_at: t.created_at, expires_at: t.expires_at, used_at: t.used_at, used_by: t.used_by, result: t.result })) });
}
export async function updateIncident(id, { root_cause, notes, resolve }, admin) {
  const i = await one('SELECT * FROM incidents WHERE id = ?', id);
  if (!i) throw new HttpError(404, 'not_found', 'Incident not found');
  if (root_cause !== undefined || notes !== undefined) {
    await run('UPDATE incidents SET root_cause = ?, notes = ? WHERE id = ?', root_cause !== undefined ? clean(root_cause, 2000) : i.root_cause, notes !== undefined ? String(notes || '').trim().slice(0, 8000) || null : i.notes, id);
  }
  let alerts = null;
  if (resolve && i.status === 'open') {
    const ts = now();
    await run("UPDATE incidents SET status = 'resolved', resolved_at = ?, resolved_by = ? WHERE id = ?", ts, `admin:${admin.id}`, id);
    alerts = await sendAlerts({ ...i, resolved_at: ts }, 'recovered');
  }
  return { incident: await getIncident(id), recovery_alerts: alerts };
}

export async function recentChecks({ hours = 24 } = {}) {
  const rows = await all('SELECT at, source, ok, detail FROM incident_checks WHERE at > ? ORDER BY at', now() - hours * 3600_000);
  return rows.map((x) => { const d = parse(x.detail, {}); return { at: x.at, source: x.source, ok: !!x.ok, db_ms: d.db_ms ?? null, auth: d.auth?.status ?? null, errors_5xx: d.errors_total ?? 0, problems: d.problems || [] }; });
}

// ---------------------------------------------------------------- emergency maintenance link
async function tokenRow(t) {
  const row = t ? await one('SELECT * FROM emergency_tokens WHERE token_hash = ?', sha(t)) : null;
  if (!row) return { state: 'invalid' };
  if (row.used_at) return { state: 'used', row };
  if (row.expires_at < now()) return { state: 'expired', row };
  return { state: 'valid', row };
}
export async function previewEmergency(t) {
  const { state, row } = await tokenRow(t);
  if (!row) return { state };
  const i = await one('SELECT * FROM incidents WHERE id = ?', row.incident_id);
  const { maintenanceState } = await import('./maintenance.js');
  const m = await maintenanceState({ fresh: true });
  return { state, action: row.action, expires_at: row.expires_at, used_at: row.used_at, maintenance_on: !!m.on,
    incident: i ? { id: i.id, title: i.title, severity: i.severity, status: i.status, opened_at: i.opened_at } : null };
}
/** Consumes the token (atomically, once) and switches Maintenance Mode ON with the user notice held. */
export async function useEmergency(t, admin, ip) {
  const { state, row } = await tokenRow(t);
  if (state !== 'valid') {
    await audit(admin.id, `admin:${admin.id}`, 'emergency.maintenance_refused', row?.incident_id || null, ip, { reason: state });
    throw new HttpError(state === 'invalid' ? 404 : 410, `token_${state}`, state === 'used' ? 'This emergency link has already been used.' : state === 'expired' ? 'This emergency link has expired.' : 'This emergency link is not valid.');
  }
  const claim = await run('UPDATE emergency_tokens SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?', now(), `admin:${admin.id}`, row.id, now());
  if (!claim.changes) throw new HttpError(410, 'token_used', 'This emergency link has already been used.');
  const { setMaintenance, maintenanceState } = await import('./maintenance.js');
  const before = await maintenanceState({ fresh: true });
  let result;
  if (before.on) result = 'already_on';
  else {
    await setMaintenance({ on: true, message: null, hold_notice: true }, admin);
    result = 'maintenance_on';
  }
  await run('UPDATE emergency_tokens SET result = ? WHERE id = ?', result, row.id);
  if (result === 'maintenance_on') await run('UPDATE incidents SET maintenance_activated_at = ?, maintenance_activated_by = ? WHERE id = ?', now(), `admin:${admin.id}`, row.incident_id);
  await audit(admin.id, `admin:${admin.id}`, 'emergency.maintenance_on', row.incident_id, ip, { result });
  return { result, incident_id: row.incident_id };
}

// ---------------------------------------------------------------- production readiness report
export async function readinessReport() {
  const { healthOverview } = await import('./healthstatus.js');
  const { capacity } = await import('./loadtest.js');
  const h = await healthOverview();
  const byId = Object.fromEntries(h.items.map((x) => [x.id, x]));
  const cap = await capacity().catch(() => ({}));
  const openInc = await all("SELECT id, title, severity FROM incidents WHERE status = 'open'");
  const contacts = await one("SELECT SUM(status = 'active') a, SUM(status = 'pending') p FROM emergency_contacts");
  const mailCheck = await one("SELECT value, updated_at FROM platform_settings WHERE key = 'mail.last_check'").catch(() => null);
  const mc = mailCheck ? parse(mailCheck.value, null) : null;
  const lastMonitor = await one("SELECT at FROM incident_checks WHERE source = 'monitor' ORDER BY id DESC LIMIT 1");
  const lastLt = await one("SELECT id, target, profile, status, finished_at, max_vus_ok FROM loadtest_runs WHERE status IN ('passed','failed','aborted') ORDER BY finished_at DESC LIMIT 1");
  const item = (id, label, status, detail, blocking = false) => ({ id, label, status, detail, blocking });
  const items = [
    item('core', 'API, database and sign-in', ['api', 'database', 'auth'].every((k) => byId[k]?.status === 'operational') ? 'pass' : 'fail',
      ['api', 'database', 'auth'].map((k) => `${byId[k]?.name}: ${byId[k]?.status}`).join(' · '), true),
    item('incidents', 'No open incidents', openInc.length ? 'fail' : 'pass', openInc.length ? openInc.map((i) => `${i.id} (${i.severity}): ${i.title}`).join(' · ') : 'None open', true),
    item('mail', 'Email sign-in verified', !mc ? 'unknown' : mc.ok ? 'pass' : 'fail',
      !mc ? 'No mail sign-in check recorded yet (run the pump workflow with check_mail).' : mc.ok ? `Sign-in accepted ${new Date(mc.at).toISOString()}` : `Last check failed: ${mc.code || 'error'} (${new Date(mc.at).toISOString()})`, true),
    item('monitor', 'Incident monitor running', lastMonitor && now() - lastMonitor.at < 30 * 60_000 ? 'pass' : 'fail',
      lastMonitor ? `Last monitor check ${new Date(lastMonitor.at).toISOString()}` : 'No monitor check recorded yet'),
    item('contacts', 'Verified emergency contacts', Number(contacts?.a || 0) > 0 ? 'pass' : 'fail', `${Number(contacts?.a || 0)} active, ${Number(contacts?.p || 0)} waiting for confirmation (max ${MAX_CONTACTS})`),
    item('capacity_production', 'Measured production capacity', cap.production ? 'pass' : 'unknown',
      cap.production ? `${cap.production.max_vus_ok} virtual users within limits (test ${cap.production.run_id})` : 'No production load test has been run (needs separate authorization). Capacity is unknown.'),
    item('capacity_sandbox', 'Sandbox load test', lastLt ? (lastLt.status === 'passed' ? 'pass' : 'warn') : 'unknown',
      lastLt ? `Last: ${lastLt.target} ${lastLt.profile} ${lastLt.status}${lastLt.max_vus_ok ? `, ${lastLt.max_vus_ok} virtual users within limits` : ''}` : 'No load test yet'),
    ...['voice_rooms', 'meet_agent', 'agent_panel'].map((k) => item(k, byId[k]?.name || k, ['running', 'operational'].includes(byId[k]?.status) ? 'pass' : byId[k]?.status === 'configured' ? 'warn' : 'fail', `${byId[k]?.status}: ${byId[k]?.detail}`)),
  ];
  const blocking = items.filter((x) => x.blocking && x.status !== 'pass');
  return { generated_at: now(), ready: blocking.length === 0, blocking: blocking.map((x) => x.label), items,
    note: 'Ready means the blocking checks pass. It is not a claim about how many users the service can handle — only a measured load test establishes capacity.' };
}

// ---------------------------------------------------------------- System Health & Alerts (admin dashboard)
const STALE_MS = 30 * 60_000;
/**
 * One read-only summary for the admin "System Health & Alerts" page. Uses the latest recorded monitor check (no new
 * probes, no AI generation) so opening the page never costs quota. Contact addresses are masked.
 */
export async function systemHealth() {
  const last = await one("SELECT at, source, ok, detail FROM incident_checks WHERE source != 'admin_preview' ORDER BY id DESC LIMIT 1");
  const lastOk = await one("SELECT at, source FROM incident_checks WHERE ok = 1 AND source != 'admin_preview' ORDER BY id DESC LIMIT 1");
  const d = parse(last?.detail, {});
  const active = (await all("SELECT * FROM incidents WHERE status = 'open' ORDER BY opened_at DESC")).map((i) => incidentView(i));
  const history = (await all("SELECT * FROM incidents ORDER BY opened_at DESC LIMIT 20")).map((i) => incidentView(i));
  const mail = await one(`SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS accepted,
    SUM(CASE WHEN status NOT IN ('sent','sending') THEN 1 ELSE 0 END) AS failed, MAX(sent_at) AS last_accepted_at
    FROM (SELECT status, sent_at FROM incident_alerts UNION ALL SELECT status, sent_at FROM incident_followups)`);
  const contacts = await one("SELECT COUNT(*) AS n FROM emergency_contacts WHERE status = 'active'");
  const comp = (s) => (s == null ? 'unknown' : ['ok', 'not_configured'].includes(s) ? (s === 'ok' ? 'ok' : 'not_configured') : 'failing');
  const components = {
    backend: 'ok',                                        // this request was answered by the backend
    database: 'ok',                                       // and it read the database to build this page
    auth: comp(d.auth?.status),
    ai: d.ai?.status === 'failing' ? 'failing' : d.ai?.status === 'ok' ? 'ok' : 'unknown',
  };
  const stale = !last || Date.now() - last.at > STALE_MS;
  const critical = active.some((i) => i.severity === 'critical');
  const status = critical ? 'down' : active.length || Object.values(components).includes('failing') ? 'degraded' : 'online';
  return {
    status, monitor_stale: stale, components,
    last_check: last ? { at: last.at, source: last.source, ok: !!last.ok, database_ms: d.db_ms ?? null, errors_5xx: d.errors_total ?? null } : null,
    last_successful_check_at: lastOk?.at || null,
    active_incidents: active, alert_history: history,
    email: { active_contacts: Number(contacts?.n || 0), total: Number(mail?.total || 0), accepted: Number(mail?.accepted || 0), failed: Number(mail?.failed || 0),
      last_accepted_at: mail?.last_accepted_at || null, note: 'Accepted = the mail provider accepted the message; inbox delivery is not confirmed.' },
    external_monitor: 'GitHub Actions "incident-monitor" checks /api/health from outside every 5 minutes and e-mails EMERGENCY_ALERT_TO even when this server is down.',
  };
}
