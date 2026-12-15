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
import { BY_CODE, BY_NAME, ERRORS, REGISTRY_VERSION, renderEmail, renderSms, effectivePrefs } from './alerttemplates.js';
import { sendSms, smsConfigured, smsRecipients, maskPhone } from './sms.js';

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
export const COUNTED_4XX = [400, 401, 403, 404, 429];
/** Count one 5xx answer, or one of the 4xx answers the registry watches (maintenance 503s are intentional and not counted). Never throws. */
export async function recordServerError(pathname, status, code) {
  if (code === 'maintenance' || !(status >= 500 || (COUNTED_4XX.includes(status) && String(pathname).startsWith('/api/')))) return;
  const route = String(pathname || '').replace(/\/[A-Za-z]{0,6}_[A-Za-z0-9]{6,}/g, '/:id').replace(/\/\d+(?=\/|$)/g, '/:n').replace(/\/[0-9a-f-]{20,}/gi, '/:id').slice(0, 120);
  const minute = Math.floor(now() / 60_000);
  await run(`INSERT INTO server_error_minutes (minute, route, code, n) VALUES (?,?,?,1)
    ON CONFLICT(minute, route, code) DO UPDATE SET n = n + 1`, minute, route, status < 500 ? `http_${status}` : String(code || status).slice(0, 40)).catch(() => {});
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
  const rows = (await all('SELECT route, code, SUM(n) AS n FROM server_error_minutes WHERE minute > ? GROUP BY route, code ORDER BY n DESC', since))
    .map((r) => ({ route: r.route, code: r.code, n: Number(r.n), status: /^http_4\d\d$/.test(r.code) ? Number(r.code.slice(5)) : 500 }));
  const s5 = rows.filter((r) => r.status >= 500);
  return { total: s5.reduce((a, r) => a + r.n, 0), window_min: ERROR_WINDOW_MIN, top: s5.slice(0, 10).map(({ route, code, n }) => ({ route, code, n })), rows };
}

/** AI service: reads the last real fallback-model probe (model router). No generation here, so the monitor never spends AI quota. */
async function aiHealth() {
  const row = await one("SELECT verified_detail, last_health_check FROM model_registry WHERE model_id = 'gaga-1.5'").catch(() => null);
  const d = parse(row?.verified_detail, null);
  if (!d) return { status: 'unknown' };
  return { status: d.ok ? 'ok' : 'failing', at: d.at || row.last_health_check || null, error: d.ok ? undefined : clean(d.error, 80) };
}

const SEV = { Critical: 'critical', High: 'major', Medium: 'minor', Low: 'minor', Info: 'minor' };
const limit = (e) => Math.max(1, Number(e.threshold_env && process.env[e.threshold_env]) || e.threshold || 1);
/** A problem keyed by its registry entry (fingerprint = registry code, kind = lower-case name). */
const problem = (name, title, detail, fingerprint) => {
  const e = BY_NAME[name];
  return { fingerprint: fingerprint || e.code, kind: name.toLowerCase(), code: e.code, severity: SEV[e.severity], title, detail };
};
const sumOf = (rows, f) => rows.filter(f).reduce((a, r) => a + r.n, 0);
const routesOf = (rows, f) => rows.filter(f).slice(0, 5).map((r) => ({ route: r.route, code: r.code, n: r.n }));

/** Lightweight checks → list of problems ({fingerprint, kind, code, severity, title, detail}). No AI generation. */
async function runChecks() {
  const t0 = performance.now();
  await one('SELECT 1 AS x');                                    // if this throws, the caller answers 503 (database down)
  const dbMs = Math.round(performance.now() - t0);
  const [auth, errors, ai] = await Promise.all([supabaseHealth(), recentErrors(), aiHealth()]);
  const problems = [];
  const prev = await one("SELECT detail FROM incident_checks WHERE source != 'admin_preview' ORDER BY id DESC LIMIT 1");
  const pd = parse(prev?.detail, {});
  // Authentication: two consecutive failures before an incident (one slow answer is not an outage).
  if (!['ok', 'not_configured'].includes(auth.status) && prev && !['ok', 'not_configured'].includes(pd.auth?.status)) {
    problems.push({ ...problem('AUTHENTICATION_FAILURE', 'Sign-in service (Supabase Auth) is not answering', { auth, consecutive_failures: 2 }), fingerprint: 'auth_unavailable', kind: 'auth_unavailable' });
  }
  // AI service: two consecutive failing probes (the probe itself already retries the provider).
  if (ai.status === 'failing' && pd.ai?.status === 'failing') {
    problems.push({ ...problem('AI_PROVIDER_FAILURE', 'AI service is not answering (fallback model probe failing)', { ai, consecutive_failures: 2 }), fingerprint: 'ai_unavailable', kind: 'ai_unavailable' });
  }
  const slow = limit(BY_NAME.DATABASE_SLOW_QUERIES);
  if (dbMs > slow && Number(pd.db_ms) > slow) problems.push(problem('DATABASE_SLOW_QUERIES', `Database round-trip ${dbMs} ms (limit ${slow} ms), twice in a row`, { db_ms: dbMs, previous_ms: pd.db_ms, limit_ms: slow }));
  const rssMb = Math.round(process.memoryUsage().rss / 1048576), memLimit = limit(BY_NAME.SERVER_RESOURCE_EXHAUSTION);
  if (rssMb > memLimit) problems.push(problem('SERVER_RESOURCE_EXHAUSTION', `Server process memory ${rssMb} MB (limit ${memLimit} MB)`, { rss_mb: rssMb, limit_mb: memLimit }));
  // Server errors: the API as a whole; below that threshold, a feature-specific incident (uploads, chat) so a failing
  // feature is still reported. One cause → one incident, never both.
  const rows = errors.rows;
  if (errors.total >= errorThreshold()) {
    problems.push({ ...problem('API_SERVER_ERROR', `${errors.total} server errors (5xx) in the last ${ERROR_WINDOW_MIN} minutes`, { errors: { total: errors.total, window_min: ERROR_WINDOW_MIN, top: errors.top }, threshold: errorThreshold() }, 'server_errors'),
      kind: 'server_errors', severity: errors.total >= errorThreshold() * 5 ? 'critical' : 'major' });
  } else {
    for (const name of ['FILE_UPLOAD_FAILURE', 'CHAT_MESSAGE_FAILURE']) {
      const e = BY_NAME[name], f = (r) => r.status >= 500 && e.route_prefixes.some((p) => r.route.startsWith(p)), n = sumOf(rows, f);
      if (n >= limit(e)) problems.push(problem(name, `${n} server errors on ${e.service.toLowerCase()} in the last ${ERROR_WINDOW_MIN} minutes`, { errors: { total: n, top: routesOf(rows, f) } }));
    }
  }
  const attack = BY_NAME.SECURITY_SIGN_IN_ATTACK, af = (r) => attack.statuses.includes(r.status) && attack.route_prefixes.some((p) => r.route.startsWith(p)), an = sumOf(rows, af);
  if (an >= limit(attack)) problems.push(problem('SECURITY_SIGN_IN_ATTACK', `${an} failed or rate-limited sign-in requests in ${ERROR_WINDOW_MIN} minutes`, { errors: { total: an, top: routesOf(rows, af) } }));
  for (const e of ERRORS.filter((x) => x.status)) {
    const f = (r) => r.status === e.status && !(e.exclude_routes || []).includes(r.route), n = sumOf(rows, f);
    if (n >= limit(e)) problems.push(problem(e.name, `${n} HTTP ${e.status} answers in the last ${ERROR_WINDOW_MIN} minutes`, { errors: { total: n, top: routesOf(rows, f) }, threshold: limit(e) }));
  }
  return { ok: !problems.length, db_ms: dbMs, rss_mb: rssMb, auth, ai, errors, problems };
}

// ---------------------------------------------------------------- incidents
const incidentView = (i, extra = {}) => ({ id: i.id, kind: i.kind, code: incidentCode(i), error_name: BY_CODE[incidentCode(i)]?.name, severity: i.severity, title: i.title, detail: parse(i.detail, {}), status: i.status,
  opened_at: i.opened_at, last_seen_at: i.last_seen_at, resolved_at: i.resolved_at, resolved_by: i.resolved_by, recovery_checks: i.recovery_checks,
  root_cause: i.root_cause, notes: i.notes, maintenance_activated_at: i.maintenance_activated_at, maintenance_activated_by: i.maintenance_activated_by, ...extra });

async function alertRows(id) {
  const rows = await all('SELECT contact_id, kind, email, status, provider_message_id, provider_response, created_at, sent_at FROM incident_alerts WHERE incident_id = ? ORDER BY created_at', id);
  const fu = await all("SELECT contact_id, 'followup:' || stage AS kind, email, status, provider_message_id, provider_response, created_at, sent_at FROM incident_followups WHERE incident_id = ? ORDER BY created_at", id).catch(() => []);
  return [...rows, ...fu].map((r) => ({ ...r, email: maskEmail(r.email), accepted: r.status === 'sent', delivered: null }));
}

/** Registry code of an incident (new incidents store it; older rows are mapped from their kind). */
export const incidentCode = (inc) => inc.code || ERROR_CODES[inc.kind]?.code || BY_NAME[String(inc.kind || '').toUpperCase()]?.code || 'APPROX-ERR-001';

/** Evidence line for the e-mail: failing endpoints, service answers, build. Never contains secrets or customer data. */
function evidence(inc) {
  const d = parse(inc.detail, {});
  return [inc.title,
    d.errors?.top?.length ? `failing endpoints: ${d.errors.top.slice(0, 5).map((t) => `${t.route} (${t.code} ×${t.n})`).join(', ')}` : null,
    d.ai ? `AI service: ${d.ai.status}${d.ai.error ? ` (${d.ai.error})` : ''}` : null,
    d.auth ? `sign-in service: ${d.auth.status}${d.auth.error ? ` (${d.auth.error})` : ''}` : null,
    d.db_ms != null ? `database ${d.db_ms} ms` : null, d.rss_mb != null ? `memory ${d.rss_mb} MB` : null,
    `build ${config.buildId || 'unknown'}`].filter(Boolean).join('; ');
}

/** The registry e-mail for one incident event, plus the single-use emergency link on first alerts. */
function incidentEmail(inc, kind, { link = null, at = now() } = {}) {
  const m = renderEmail(incidentCode(inc), kind, { incidentId: inc.id, startedAt: inc.opened_at, at: kind === 'recovered' ? (inc.resolved_at || at) : at,
    evidence: evidence(inc), source: 'Approx AI in-app monitor', site: appLink('').replace(/\/$/, ''),
    status: kind === 'recovered' ? `Online — ${inc.resolved_by === 'recovery_monitor' || !inc.resolved_by ? `${RECOVERY_CHECKS} consecutive clean checks` : 'resolved by an administrator'}` : undefined });
  const text = m.text + (link ? `\n\nEmergency action — switch Approx AI to Maintenance Mode (administrator sign-in and confirmation required; single use, expires in 30 minutes):\n${link}` : '')
    + '\n\n— Approx AI Emergency Alerts & Monitoring';
  const e = BY_CODE[incidentCode(inc)], sev = inc.severity === 'critical' ? 'CRITICAL' : String(e?.severity || inc.severity).toUpperCase();
  const tag = { recovered: 'Approx AI recovered', reminder: `Approx AI ${sev} — still ongoing`, test: 'Approx AI test' }[kind] || `Approx AI ${sev}`;
  return { subject: `[${tag}] ${e.code} — ${e.name.replace(/_/g, ' ')}`, text };
}

/** Registry codes for the in-app incident kinds (kept for older rows and the external monitor test). */
export const ERROR_CODES = Object.fromEntries(Object.entries({ server_errors: 'API_SERVER_ERROR', auth_unavailable: 'AUTHENTICATION_FAILURE', ai_unavailable: 'AI_PROVIDER_FAILURE' })
  .map(([k, n]) => [k, { code: BY_NAME[n].code, name: n, severity: BY_NAME[n].severity }]));
export const SERVICE_NAMES = { auth_unavailable: 'Sign-in service', server_errors: 'Approx AI API', ai_unavailable: 'AI service', database_unavailable: 'Database', app_down: 'Approx AI application' };
export { formatDuration } from './alerttemplates.js';
export function recoveryBody(inc) { return incidentEmail(inc, 'recovered').text; }

// ---------------------------------------------------------------- notification preferences (admin toggles)
export async function alertPrefs() {
  const row = await one("SELECT value FROM platform_settings WHERE key = 'alert_prefs'").catch(() => null);
  return effectivePrefs(parse(row?.value, {}));
}
export async function setAlertPrefs(changes, admin) {
  const row = await one("SELECT value FROM platform_settings WHERE key = 'alert_prefs'");
  const saved = parse(row?.value, {});
  for (const [code, v] of Object.entries(changes || {})) {
    if (!BY_CODE[code] || typeof v !== 'object' || !v) throw new HttpError(400, 'bad_code', `Unknown alert code ${String(code).slice(0, 40)}`);
    saved[code] = { ...(saved[code] || {}), ...(typeof v.email === 'boolean' ? { email: v.email } : {}), ...(typeof v.sms === 'boolean' ? { sms: v.sms } : {}) };
  }
  await run(`INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES ('alert_prefs', ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`, JSON.stringify(saved), `admin:${admin.id}`, now());
  await audit(admin.id, `admin:${admin.id}`, 'alerts.prefs_changed', null, null, { codes: Object.keys(changes || {}) });
  return alertPrefs();
}

/** Follow-up stage for an incident that is still open: '1h', '6h', then one per day ('d1', 'd2', …). null = none due yet. */
export function followupStage(openedAt, at = now()) {
  const h = (at - openedAt) / 3600_000;
  if (h >= 24) return `d${Math.floor(h / 24)}`;
  if (h >= 6) return '6h';
  if (h >= 1) return '1h';
  return null;
}

const mailResult = (p) => p.catch((e) => ({ status: 'failed_error', response: e.message }));
const short = (r) => (r.response ? String(r.response).slice(0, 300) : null);

/** Controlled reminders while an incident stays open: at most one e-mail per contact per stage (primary key dedupe). */
async function sendFollowups(inc, at = now()) {
  const stage = followupStage(inc.opened_at, at);
  const out = { stage, accepted: 0, failed: 0, already: 0, skipped: 0 };
  if (!stage) return out;
  if (!(await alertPrefs())[incidentCode(inc)]?.email) { out.skipped = 1; return out; }
  const m = incidentEmail(inc, 'reminder', { at });
  for (const c of await all("SELECT * FROM emergency_contacts WHERE status = 'active' ORDER BY created_at")) {
    const ins = await run(`INSERT OR IGNORE INTO incident_followups (incident_id, contact_id, stage, email, status, created_at) VALUES (?,?,?,?, 'sending', ?)`, inc.id, c.id, stage, c.email, at);
    if (!ins.changes) { out.already++; continue; }
    const r = await mailResult(sendMailDetailed(c.email, m.subject, m.text));
    await run('UPDATE incident_followups SET status = ?, provider_message_id = ?, provider_response = ?, sent_at = ? WHERE incident_id = ? AND contact_id = ? AND stage = ?',
      r.status, r.messageId || null, short(r), r.status === 'sent' ? now() : null, inc.id, c.id, stage);
    if (r.status === 'sent') out.accepted++; else out.failed++;
  }
  return out;
}

/** One-way SMS for an incident event (alert / recovered) when the admin enabled SMS for its code and SMS is configured. */
async function sendIncidentSms(inc, event) {
  const code = incidentCode(inc);
  if (!smsConfigured() || !(await alertPrefs())[code]?.sms) return { configured: smsConfigured(), sent: 0, failed: 0 };
  const out = { configured: true, sent: 0, failed: 0, already: 0 };
  const text = renderSms(code, event);
  for (const to of smsRecipients()) {
    const ins = await run("INSERT OR IGNORE INTO incident_sms (incident_id, event, recipient, status, created_at) VALUES (?,?,?, 'sending', ?)", inc.id, event, maskPhone(to), now());
    if (!ins.changes) { out.already++; continue; }
    const r = await sendSms(to, text);
    await run('UPDATE incident_sms SET status = ?, provider_message_id = ?, provider_response = ?, sent_at = ? WHERE incident_id = ? AND event = ? AND recipient = ?',
      r.status, r.messageId || null, short(r), r.status === 'sent' ? now() : null, inc.id, event, maskPhone(to));
    if (r.status === 'sent') out.sent++; else out.failed++;
  }
  return out;
}

async function sendAlerts(inc, kind) {
  const contacts = await all("SELECT * FROM emergency_contacts WHERE status = 'active' ORDER BY created_at");
  const out = { contacts: contacts.length, accepted: 0, failed: 0, already: 0, skipped: 0 };
  out.sms = await sendIncidentSms(inc, kind).catch((e) => ({ error: String(e.message).slice(0, 120) }));
  if (!(await alertPrefs())[incidentCode(inc)]?.email) { out.skipped = contacts.length; return out; }   // admin switched e-mail off for this code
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
    const m = incidentEmail(inc, kind, { link });
    const r = await mailResult(sendMailDetailed(c.email, m.subject, m.text));
    await run('UPDATE incident_alerts SET status = ?, provider_message_id = ?, provider_response = ?, sent_at = ? WHERE incident_id = ? AND contact_id = ? AND kind = ?',
      r.status, r.messageId || null, short(r), r.status === 'sent' ? now() : null, inc.id, c.id, kind);
    if (r.status === 'sent') out.accepted++; else out.failed++;
  }
  return out;
}

export const MAX_ATTEMPTS = 3;
const STUCK_MS = 10 * 60_000;
/**
 * Retry alert / recovery / reminder e-mails the provider did not accept (or that were interrupted mid-send), up to
 * MAX_ATTEMPTS per row, for 24 hours. A retried first alert has no emergency link (the admin page has the switch).
 */
export async function retryFailedAlerts(at = now(), { olderThan = at } = {}) {
  const out = { retried: 0, accepted: 0, failed: 0 };
  const cond = `attempts < ${MAX_ATTEMPTS} AND created_at > ? AND created_at < ? AND (status NOT IN ('sent','sending','stored') OR (status = 'sending' AND created_at < ?))`;
  const rows = [
    ...(await all(`SELECT 'alert' AS t, incident_id, contact_id, kind AS k, email FROM incident_alerts WHERE ${cond} LIMIT 50`, at - 24 * 3600_000, olderThan, at - STUCK_MS)),
    ...(await all(`SELECT 'followup' AS t, incident_id, contact_id, stage AS k, email FROM incident_followups WHERE ${cond} LIMIT 50`, at - 24 * 3600_000, olderThan, at - STUCK_MS)),
  ];
  for (const r of rows) {
    const inc = await one('SELECT * FROM incidents WHERE id = ?', r.incident_id);
    if (!inc) continue;
    const m = incidentEmail(inc, r.t === 'followup' ? 'reminder' : r.k, { at });
    const res = await mailResult(sendMailDetailed(r.email, m.subject, m.text));
    const table = r.t === 'alert' ? 'incident_alerts' : 'incident_followups', kcol = r.t === 'alert' ? 'kind' : 'stage';
    await run(`UPDATE ${table} SET status = ?, provider_message_id = ?, provider_response = ?, sent_at = ?, attempts = attempts + 1 WHERE incident_id = ? AND contact_id = ? AND ${kcol} = ?`,
      res.status, res.messageId || null, short(res), res.status === 'sent' ? now() : null, r.incident_id, r.contact_id, r.k);
    out.retried++; if (res.status === 'sent') out.accepted++; else out.failed++;
  }
  return out;
}

/** Admin "Send test alert": the registry template for `code` to every verified contact (and SMS if asked and configured). */
export async function sendTestAlert(admin, { code = 'APPROX-ERR-001', sms = false } = {}) {
  if (!BY_CODE[code]) throw new HttpError(400, 'bad_code', 'Unknown alert code');
  const contacts = await all("SELECT * FROM emergency_contacts WHERE status = 'active' ORDER BY created_at");
  if (!contacts.length) throw new HttpError(409, 'no_contacts', 'Add and confirm at least one emergency contact first.');
  const at = now(), id = `TEST-${new Date(at).toISOString().replace(/\D/g, '').slice(0, 12)}`;
  const m = renderEmail(code, 'test', { incidentId: id, at, source: `admin test by ${admin.email ? maskEmail(admin.email) : admin.id}`, site: appLink('').replace(/\/$/, '') });
  const results = [];
  for (const c of contacts) {
    const r = await mailResult(sendMailDetailed(c.email, `[Approx AI] ${m.subject}`, `${m.text}\n\n— Approx AI Emergency Alerts & Monitoring`));
    results.push({ channel: 'email', to: hideEmail(c.email), status: r.status, accepted: r.status === 'sent', provider_message_id: r.messageId || null, provider_response: short(r) });
  }
  if (sms) {
    if (!smsConfigured()) results.push({ channel: 'sms', status: 'not_configured', accepted: false });
    else for (const to of smsRecipients()) {
      const r = await sendSms(to, renderSms(code, 'test'));
      results.push({ channel: 'sms', to: maskPhone(to), status: r.status, accepted: r.status === 'sent', provider_message_id: r.messageId || null, provider_response: short(r) });
    }
  }
  const record = { at, id, code, by: `admin:${admin.id}`, results };
  await run(`INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES ('alerts.last_test', ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`, JSON.stringify(record), `admin:${admin.id}`, at);
  await audit(admin.id, `admin:${admin.id}`, 'alerts.test_sent', id, null, { code, accepted: results.filter((x) => x.accepted).length, total: results.length });
  return { ...record, note: 'Accepted = the provider accepted the message. Inbox / handset delivery is not confirmed.' };
}

/**
 * One monitor tick: run the checks, record them, open / update / resolve incidents and send alerts.
 * `source`: 'monitor' (GitHub Actions) or 'admin'.
 */
export async function monitorTick({ source = 'monitor' } = {}) {
  const c = await runChecks();
  const ts = now();
  await run('INSERT INTO incident_checks (at, source, ok, detail) VALUES (?,?,?,?)', ts, source, c.ok ? 1 : 0,
    JSON.stringify({ db_ms: c.db_ms, rss_mb: c.rss_mb, auth: c.auth, ai: c.ai, errors_total: c.errors.total, errors_top: c.errors.top.slice(0, 5), problems: c.problems.map((p) => p.fingerprint), codes: c.problems.map((p) => p.code) }));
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
      await run(`INSERT INTO incidents (id, fingerprint, kind, severity, title, detail, status, opened_at, last_seen_at, code) VALUES (?,?,?,?,?,?, 'open', ?, ?, ?)`,
        id, p.fingerprint, p.kind, p.severity, p.title, JSON.stringify(p.detail), ts, ts, p.code || null);
      await audit(null, 'incident_monitor', 'incident.opened', id, null, { kind: p.kind, code: p.code, severity: p.severity });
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
  // Retries only rows from earlier ticks, so a refused send waits one monitor interval (5 min) before the next attempt.
  const retries = await retryFailedAlerts(ts, { olderThan: ts }).catch((e) => ({ error: String(e.message).slice(0, 120) }));
  return { checked_at: ts, ok: c.ok, database_ms: c.db_ms, auth: c.auth.status, ai: c.ai.status, errors_5xx: c.errors.total, problems: c.problems.map((p) => p.fingerprint),
    codes: c.problems.map((p) => p.code), opened, updated, resolved, retries };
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
/** Summary pages show neither the mailbox nor the domain of a contact: o***@o***.dev */
const hideEmail = (e) => { const [u, d = ''] = String(e).split('@'); const tld = d.includes('.') ? d.slice(d.lastIndexOf('.')) : ''; return `${u.slice(0, 1)}***@${d.slice(0, 1)}***${tld}`; };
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
    failed_attempts: (await all(`SELECT incident_id, kind, email, status, provider_response, attempts, created_at FROM incident_alerts WHERE status NOT IN ('sent','sending','stored')
      UNION ALL SELECT incident_id, 'followup:' || stage, email, status, provider_response, attempts, created_at FROM incident_followups WHERE status NOT IN ('sent','sending','stored')
      ORDER BY created_at DESC LIMIT 20`)).map((r) => ({ ...r, email: hideEmail(r.email), retrying: r.attempts < MAX_ATTEMPTS })),
    recovery_notifications: (await all(`SELECT a.incident_id, i.title, a.email, a.status, a.sent_at, a.created_at FROM incident_alerts a JOIN incidents i ON i.id = a.incident_id
      WHERE a.kind = 'recovered' ORDER BY a.created_at DESC LIMIT 20`)).map((r) => ({ ...r, email: hideEmail(r.email), accepted: r.status === 'sent' })),
    sms: { configured: smsConfigured(), recipients: smsRecipients().map(maskPhone), provider: smsConfigured() ? 'twilio' : null,
      recent: await all('SELECT incident_id, event, recipient, status, provider_response, created_at FROM incident_sms ORDER BY created_at DESC LIMIT 20').catch(() => []) },
    last_test: parse((await one("SELECT value FROM platform_settings WHERE key = 'alerts.last_test'"))?.value, null),
    registry: { version: REGISTRY_VERSION, errors: ERRORS, prefs: await alertPrefs() },
  };
}
