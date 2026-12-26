// Maintenance Mode (backend-controlled, permanent). The state is stored in platform_settings ('maintenance'), so it
// survives deployments, restarts and refreshes, and every server instance reads it (cached for a few seconds).
//
// While ON: every client API request gets 503 {error.code:'maintenance'} (with Retry-After), for every session —
// including administrators' client-app sessions — except health checks, the public status endpoint, the queue pump and
// sign-out. The admin dashboard uses the separate admin API (/api/admin/*, admin session cookie) and keeps working.
// The web app shows its maintenance page on that response and re-checks the status every minute, so open tabs switch
// too. No data is touched: accounts, chats and files stay as they are.
//
// Notifications: switching ON creates one 'start' event and switching OFF (after ON) one 'end' event. Each event gets
// exactly one delivery row per registered user (PRIMARY KEY (event_id, user_id)), so nobody gets the same notice twice.
// Delivery runs in the background: after the admin's request (Vercel waitUntil), on visits to the status endpoint, on
// a scheduled GitHub Action (POST /api/maintenance/pump) and while the admin report is open. A lease makes sure only one
// runner sends at a time. Failed sends are retried with backoff up to MAX_ATTEMPTS.
//
// Counting is honest: 'accepted' = the mail provider accepted the message (SMTP 250 / HTTP 2xx) and gave a message id.
// That is NOT delivery to the inbox; 'delivered' is only reported from provider delivery confirmations (none are
// available over SMTP, so it stays "not tracked").
import { one, all, run, now } from './db.js';
import { HttpError, newId } from './http.js';
import { platformSetting, setPlatformSetting } from './admin.js';
import { sendMailDetailed, mailConfigured, appLink } from './mail.js';
import { sb } from './supabase.js';
import { config } from './config.js';

const KEY = 'maintenance';
const PUMP_KEY = 'maintenance.pump';
const CACHE_MS = 5000;
export const MAX_ATTEMPTS = 4;
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000];
const CLAIM_STALE_MS = 3 * 60_000;
const PUMP_LEASE_MS = 55_000;
// Client API paths that stay open during maintenance.
const OPEN = new Set(['/healthz', '/api/health', '/api/health/db', '/api/maintenance', '/api/maintenance/pump', '/api/auth/logout', '/api/version']);

let cache = { at: 0, state: null };
const OFF = { on: false };

// failClosed: when the database cannot be read at all, the gate and the public status treat Maintenance Mode as ON
// (26 Dec 2026 incident: a missing database credential made the stored ON setting unreadable, and the app showed errors
// instead of the maintenance page). A failed read is never cached, so the real setting is used again as soon as the
// database answers. Admin and incident logic keep the plain read (failClosed false).
export async function maintenanceState({ fresh = false, failClosed = false } = {}) {
  if (!fresh && cache.state && Date.now() - cache.at < CACHE_MS) return cache.state;
  let raw;
  try { raw = await platformSetting(KEY, '{}'); } catch (e) {
    if (!failClosed) return OFF;
    // No database configured at all: that answer is already a closed 503 and says what is wrong — keep it.
    if (/^(preview_)?database_not_configured$/.test(e?.code || '')) throw e;
    return { ...OFF, on: true, unreadable: true };
  }
  let s = OFF;
  try { s = { ...OFF, ...JSON.parse(raw || '{}') }; } catch { s = OFF; }
  cache = { at: Date.now(), state: s };
  return s;
}
export const resetMaintenanceCache = () => { cache = { at: 0, state: null }; };

/** Public view (no admin identities). */
export const publicView = (s) => ({ on: !!s.on, message: s.on ? s.message || null : null, return_window: s.on ? s.return_window || null : null, since: s.on ? s.since || null : null });

/** Gate for client API requests (called after the session is resolved). No session bypasses it. */
export async function enforceMaintenance(pathname) {
  if (OPEN.has(pathname)) return;
  // The load-test runner (GitHub Actions identity, no user session) reports results even during maintenance.
  if (pathname === '/api/loadtest/claim' || /^\/api\/loadtest\/runs\/[\w-]+\/(progress|result)$/.test(pathname)) return;
  // The incident monitor and emergency-contact confirmations must work during an outage or maintenance.
  if (pathname === '/api/incidents/monitor' || pathname === '/api/emergency-contacts/verify') return;
  // The database backup copy (routes/dbmove.js) must run while the app is closed for maintenance: it reads the live
  // database and writes only the separate backup database, and it answers 404 to any caller without the move token.
  if (pathname === '/api/ops/db-move') return;
  const s = await maintenanceState({ failClosed: true });
  if (!s.on) return;
  throw new HttpError(503, 'maintenance', 'Approx AI is temporarily undergoing scheduled maintenance. Your account and data are safe.',
    { maintenance: publicView(s), retryAfter: 300 });
}

// ------------------------------------------------------------------ recipients
const TEST_DOMAIN = /@(example\.(com|org|net)|[^@]+\.(test|invalid|local|example))$/i;
const VALID = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const maskEmail = (e) => { const [u, d] = String(e).split('@'); return d ? `${u.slice(0, 1)}***@${d}` : '***'; };

/** Why a user does not get service notices (null = eligible). */
export function ineligible(u) {
  if (u.status !== 'active') return 'account_not_active';
  if (['rejected', 'disabled'].includes(u.approval_status || 'approved')) return 'account_blocked';
  if (!VALID.test(u.email || '')) return 'invalid_email';
  if (TEST_DOMAIN.test(u.email)) return 'test_address';
  if (!u.email_verified) return 'email_not_verified';
  return null;
}

/**
 * Brings local email verification up to date from Supabase Auth (the source of truth): someone who confirmed their
 * address but has not signed in since is still unverified locally. Needs SUPABASE_SECRET_KEY; otherwise skipped.
 * Returns how many accounts were updated, or null when Supabase could not be read.
 */
/** Emails confirmed in Supabase (lower case), or null when Supabase cannot be asked. Reads only. */
async function supabaseConfirmed() {
  if (!config.supabase.secretKey || !config.supabase.url) return null;
  const confirmed = new Set();
  try {
    for (let page = 1; page <= 50; page++) {
      const r = await sb.adminListUsers(page, 1000);
      const users = Array.isArray(r) ? r : r?.users || [];
      for (const u of users) if (u.email && (u.email_confirmed_at || u.confirmed_at)) confirmed.add(String(u.email).toLowerCase());
      if (users.length < 1000) break;
    }
  } catch { return null; }
  return confirmed;
}
export async function syncVerificationFromSupabase() {
  const confirmed = await supabaseConfirmed();
  if (!confirmed) return null;
  let n = 0;
  for (const u of await all('SELECT id, email FROM users WHERE email_verified = 0')) {
    if (confirmed.has(String(u.email).toLowerCase())) { await run('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?', now(), u.id); n++; }
  }
  return n;
}

// ------------------------------------------------------------------ email content (no greeting of any kind)
function emailFor(ev) {
  const login = (() => { try { return appLink('/'); } catch { return config.publicUrl || 'https://approx-ai.vercel.app'; } })();
  if (ev.kind === 'start') {
    return { subject: 'Approx AI is temporarily unavailable for maintenance',
      body: ['Approx AI is temporarily undergoing scheduled maintenance, so the app is not available right now.',
        ev.return_window ? `Expected return: ${ev.return_window}.` : 'We will email you as soon as Approx AI is available again.',
        ev.message ? `\n${ev.message}` : '',
        '\nYour account, chats and files are safe. Nothing is deleted during maintenance.',
        '\nYou are receiving this service notice because you have an Approx AI account.',
        '\n— The Approx AI team'].filter(Boolean).join('\n') };
  }
  return { subject: 'Approx AI is live again',
    body: ['Maintenance is complete and Approx AI is LIVE again.',
      `\nYou can sign in and check the app now: ${login}`,
      ev.updates ? `\nWhat is new:\n${ev.updates}` : '\nNew updates are available — sign in to see what has changed.',
      ev.message ? `\n${ev.message}` : '',
      '\nYour account, chats and files are as you left them.',
      '\nYou are receiving this service notice because you have an Approx AI account.',
      '\n— The Approx AI team'].filter(Boolean).join('\n') };
}

/** How many users a notice would go to right now (same rule as createEvent). */
// Read-only: a user confirmed in Supabase counts as verified (createEvent writes that refresh when a notice is created).
export async function recipientCount() {
  const confirmed = await supabaseConfirmed();
  const users = (await all('SELECT id, email, status, approval_status, email_verified FROM users'))
    .map((u) => (!u.email_verified && confirmed?.has(String(u.email).toLowerCase()) ? { ...u, email_verified: 1 } : u));
  const eligible = users.filter((u) => !ineligible(u)).length;
  return { eligible, skipped: users.length - eligible, total: users.length, mail_configured: mailConfigured() };
}

// ------------------------------------------------------------------ events
/** Creates the event and one delivery row per user (eligible → queued / blocked when no provider; others → skipped). */
// snapshot: { users, synced } taken by setMaintenance when the admin confirmed a count, so the delivery rows are exactly
// the users that were counted (an account created a moment later is not added behind the admin's back).
async function createEvent(kind, s, by, { hold = false, id = newId('mev_'), snapshot = null } = {}) {
  const t = now(); const ready = mailConfigured();
  const synced = snapshot ? snapshot.synced : await syncVerificationFromSupabase();
  await run(`INSERT INTO maintenance_events (id,kind,message,return_window,updates,created_by,created_at,provider_ready,verification_synced)
    VALUES (?,?,?,?,?,?,?,?,?)`, id, kind, s.message || null, s.return_window || null, kind === 'end' ? s.updates || null : null, by, t, ready ? 1 : 0, synced);
  const users = snapshot ? snapshot.users : await all('SELECT id, email, status, approval_status, email_verified FROM users ORDER BY created_at');
  let eligible = 0; let skipped = 0;
  for (let i = 0; i < users.length; i += 50) {
    const chunk = users.slice(i, i + 50);
    const rows = chunk.map((u) => {
      const why = ineligible(u);
      if (why) skipped++; else eligible++;
      // hold: an emergency switch (from an incident alert) records the notice but does not email users until an
      // administrator sends it (Retry on the event re-queues held rows).
      return [id, u.id, u.email, why ? 'skipped' : hold ? 'blocked' : ready ? 'queued' : 'blocked', why || (hold ? 'held_until_admin_sends' : ready ? null : 'no_mail_provider'), t];
    });
    await run(`INSERT OR IGNORE INTO maintenance_deliveries (event_id,user_id,email,status,last_error,created_at) VALUES ${rows.map(() => '(?,?,?,?,?,?)').join(',')}`, ...rows.flat());
  }
  await run('UPDATE maintenance_events SET total_users = ?, eligible = ?, skipped = ? WHERE id = ?', users.length, eligible, skipped, id);
  return id;
}

// Provider answers worth retrying: network errors, rate limits, 5xx, SMTP 4xx / connection errors. Authentication
// failures (535 / EAUTH) and 5xx SMTP rejections are permanent until the configuration is fixed.
const transient = (st) => /^failed_(network|429|5\d\d|smtp_(4\d\d|ECONNECTION|ETIMEDOUT|ESOCKET|EDNS|error))$/.test(st);
const explain = (st, response) => {
  if (st === 'stored') return 'no_mail_provider';
  if (/^failed_smtp_(535|534|EAUTH)/.test(st)) return `smtp_auth_failed: the SMTP server rejected the sign-in (for Gmail, the App Password is wrong or revoked)${response ? ` — ${response}` : ''}`.slice(0, 300);
  if (/^failed_smtp_(550|552|553|554)/.test(st)) return `rejected_by_smtp: ${response || st}`.slice(0, 300);
  return response ? `${st}: ${response}`.slice(0, 300) : st;
};

/** Delivers queued / due-for-retry rows until the time budget runs out. Returns counts for this run. */
export async function deliver({ eventId = null, budgetMs = 20_000, concurrency = config.mail.transport === 'smtp' ? 2 : 4 } = {}) {
  const until = Date.now() + budgetMs; const done = { accepted: 0, failed: 0, retry: 0 };
  // Rows stuck in 'sending' (an instance died mid-send) go back to the queue.
  await run("UPDATE maintenance_deliveries SET status = 'queued' WHERE status = 'sending' AND claimed_at < ?", now() - CLAIM_STALE_MS);
  const events = new Map();
  // Workers start at different rows (random offset) so they rarely race for the same one; the claim below decides.
  const pick = (offset) => one(`SELECT event_id, user_id, email, attempts FROM maintenance_deliveries
    WHERE status = 'queued' AND (next_at IS NULL OR next_at <= ?) ${eventId ? 'AND event_id = ?' : ''} ORDER BY created_at LIMIT 1 OFFSET ?`, now(), ...(eventId ? [eventId] : []), offset);
  const next = async () => (await pick(Math.floor(Math.random() * concurrency))) || pick(0);
  const worker = async () => {
    while (Date.now() < until) {
      const row = await next(); if (!row) return;
      // Claim: only one instance / worker may send a given row.
      const c = await run("UPDATE maintenance_deliveries SET status = 'sending', claimed_at = ?, attempts = attempts + 1 WHERE event_id = ? AND user_id = ? AND status = 'queued'", now(), row.event_id, row.user_id);
      if (!c.changes) continue;
      if (!events.has(row.event_id)) events.set(row.event_id, await one('SELECT * FROM maintenance_events WHERE id = ?', row.event_id));
      const ev = events.get(row.event_id); const m = emailFor(ev);
      let r;
      try { r = await sendMailDetailed(row.email, m.subject, m.body); } catch (e) { r = { status: 'failed_network', response: e?.name || null }; }
      const attempts = row.attempts + 1; const st = r.status;
      if (st === 'sent') {
        await run("UPDATE maintenance_deliveries SET status = 'sent', last_status = ?, last_error = NULL, provider_message_id = ?, provider_response = ?, sent_at = ? WHERE event_id = ? AND user_id = ?",
          st, r.messageId || null, r.response || null, now(), row.event_id, row.user_id);
        done.accepted++;
      } else if (transient(st) && attempts < MAX_ATTEMPTS) {
        await run("UPDATE maintenance_deliveries SET status = 'queued', last_status = ?, last_error = ?, provider_response = ?, next_at = ? WHERE event_id = ? AND user_id = ?",
          st, explain(st, r.response), r.response || null, now() + RETRY_MS[Math.min(attempts - 1, RETRY_MS.length - 1)], row.event_id, row.user_id);
        done.retry++;
      } else {
        await run("UPDATE maintenance_deliveries SET status = 'failed', last_status = ?, last_error = ?, provider_response = ? WHERE event_id = ? AND user_id = ?",
          st, explain(st, r.response), r.response || null, row.event_id, row.user_id);
        done.failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  for (const id of events.keys()) await finishIfDone(id);
  return done;
}

async function finishIfDone(id) {
  const left = await one("SELECT COUNT(*) n FROM maintenance_deliveries WHERE event_id = ? AND status IN ('queued','sending')", id);
  if (!left.n) await run('UPDATE maintenance_events SET finished_at = COALESCE(finished_at, ?) WHERE id = ?', now(), id);
}

/** Counts across events that are still being delivered (and the latest one) — numbers only, never addresses. */
export async function queueSummary() {
  const rows = await all(`SELECT e.id, e.kind, e.finished_at, d.status, COUNT(*) n, SUM(CASE WHEN d.status = 'queued' AND d.attempts > 0 THEN 1 ELSE 0 END) retrying
    FROM maintenance_events e JOIN maintenance_deliveries d ON d.event_id = e.id
    WHERE e.finished_at IS NULL OR e.id = (SELECT id FROM maintenance_events ORDER BY created_at DESC LIMIT 1) GROUP BY e.id, d.status`);
  const ev = {};
  for (const r of rows) {
    const x = (ev[r.id] ||= { event: r.id, kind: r.kind, finished: !!r.finished_at, queued: 0, retrying: 0, accepted: 0, failed: 0, blocked: 0, skipped: 0 });
    if (r.status === 'queued' || r.status === 'sending') { x.queued += r.n; x.retrying += r.retrying || 0; }
    else if (r.status === 'sent') x.accepted += r.n; else x[r.status] = r.n;
  }
  // Why rows failed / were skipped: short status codes with counts (e.g. failed_smtp_535: 6) — never addresses.
  const ids = Object.keys(ev);
  if (ids.length) {
    const rs = await all(`SELECT event_id, status, CASE WHEN status = 'failed' THEN COALESCE(last_status, 'unknown') ELSE COALESCE(last_error, 'unknown') END code, COUNT(*) n
      FROM maintenance_deliveries WHERE event_id IN (${ids.map(() => '?').join(',')}) AND status IN ('failed','skipped','blocked') GROUP BY event_id, status, code`, ...ids);
    for (const r of rs) {
      const code = String(r.code).split(/[:\s]/)[0].replace(/[^\w.-]/g, '').slice(0, 40) || 'unknown';
      (ev[r.event_id].reasons ||= {})[`${r.status}:${code}`] = r.n;
    }
  }
  return Object.values(ev).map((x) => ({ ...x, reasons: x.reasons || {}, delivered: 'not_tracked' }));
}

export const pendingCount = async () => (await one("SELECT COUNT(*) n FROM maintenance_deliveries WHERE status IN ('queued','sending')")).n;

/**
 * One background delivery run, if no other runner holds the lease (so the SMTP server sees one sender at a time).
 * Safe to trigger from anywhere: it only sends rows an administrator's ON/OFF already queued, at most once each.
 */
export async function pump({ budgetMs = 40_000 } = {}) {
  if (!(await pendingCount())) return { ran: false, reason: 'nothing_queued' };
  const t = now();
  await run("INSERT OR IGNORE INTO platform_settings (key,value,updated_by,updated_at) VALUES (?, '0', 'system', ?)", PUMP_KEY, t);
  const lease = await run('UPDATE platform_settings SET value = ?, updated_at = ? WHERE key = ? AND CAST(value AS INTEGER) < ?', String(t + PUMP_LEASE_MS), t, PUMP_KEY, t);
  if (!lease.changes) return { ran: false, reason: 'another_runner_active' };
  try { return { ran: true, ...(await deliver({ budgetMs: Math.min(budgetMs, PUMP_LEASE_MS - 10_000) })) }; }
  finally { await run("UPDATE platform_settings SET value = '0', updated_at = ? WHERE key = ?", now(), PUMP_KEY); }
}

/** Keep working after the response (Vercel functions: waitUntil); elsewhere the promise simply runs on. */
export function afterResponse(promise) {
  const p = Promise.resolve(promise).catch((e) => console.error('[maintenance] background delivery failed:', e?.message || e));
  try { globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(p); } catch { /* not on Vercel */ }
  return p;
}

/** Re-queues failed and blocked rows of an event (e.g. after the mail provider was fixed). Accepted rows are never resent. */
export async function retryEvent(id) {
  if (!mailConfigured()) throw new HttpError(409, 'mail_not_configured', 'No email provider is configured on the server, so nothing can be delivered.');
  const r = await run("UPDATE maintenance_deliveries SET status = 'queued', attempts = 0, next_at = NULL WHERE event_id = ? AND status IN ('failed','blocked')", id);
  await run('UPDATE maintenance_events SET finished_at = NULL, provider_ready = 1 WHERE id = ?', id);
  return r.changes;
}

/** Report for one event: real counts from the delivery rows, failure reasons, masked examples. No recipient list. */
export async function eventReport(id) {
  const ev = await one('SELECT * FROM maintenance_events WHERE id = ?', id);
  if (!ev) return null;
  const counts = Object.fromEntries((await all('SELECT status, COUNT(*) n FROM maintenance_deliveries WHERE event_id = ? GROUP BY status', id)).map((x) => [x.status, x.n]));
  const reasons = await all("SELECT status, COALESCE(last_error, 'unknown') reason, COUNT(*) n FROM maintenance_deliveries WHERE event_id = ? AND status IN ('failed','skipped','blocked') GROUP BY status, reason ORDER BY n DESC", id);
  const recentFailures = (await all("SELECT email, last_error, attempts FROM maintenance_deliveries WHERE event_id = ? AND (status = 'failed' OR (status = 'queued' AND attempts > 0)) ORDER BY claimed_at DESC LIMIT 10", id))
    .map((x) => ({ to: maskEmail(x.email), error: x.last_error, attempts: x.attempts }));
  const retrying = (await one("SELECT COUNT(*) n FROM maintenance_deliveries WHERE event_id = ? AND status = 'queued' AND attempts > 0", id)).n;
  const withId = (await one("SELECT COUNT(*) n FROM maintenance_deliveries WHERE event_id = ? AND status = 'sent' AND provider_message_id IS NOT NULL", id)).n;
  return { id: ev.id, kind: ev.kind, created_at: ev.created_at, finished_at: ev.finished_at, return_window: ev.return_window, message: ev.message, updates: ev.updates,
    provider_ready: !!ev.provider_ready, verification_synced: ev.verification_synced, registered_users: ev.total_users, eligible: ev.eligible,
    queued: (counts.queued || 0) + (counts.sending || 0), retrying, accepted: counts.sent || 0, accepted_with_message_id: withId,
    delivered: null, delivered_note: 'Inbox delivery is not confirmed by SMTP; only provider acceptance is counted.',
    failed: counts.failed || 0, blocked: counts.blocked || 0, skipped: counts.skipped || 0, reasons, recent_failures: recentFailures };
}

/** Switch maintenance ON/OFF. Creates at most one notification event per real transition.
 *
 * notify: false switches without creating any notification event or delivery row, so no email is queued or sent
 * (Admin → Maintenance "Notify users by email", unchecked by default). The admin API always passes it explicitly; the
 * default true keeps the emergency switch (incidents.js), which records a held notice, unchanged.
 * confirm_recipients: the count the admin confirmed. The recipients are snapshotted, compared with it, and the event
 * is created from that same snapshot, so the confirmed count and the delivery rows cannot differ.
 *
 * Returns { outcome, state, event_id, changed, recipients } where outcome is one of
 *   'notified'            transition made and one notification event created (recipients = eligible users in it)
 *   'silent'              transition made, no notification event (notify false)
 *   'no_change'           already in the requested state; nothing created
 *   'rejected_count'      confirmed count did not match the snapshot; nothing changed (recipients = actual count)
 *   'rejected_concurrent' another request made this transition while this one was in flight; nothing created here
 */
export async function setMaintenance({ on, message = null, return_window = null, updates = null, hold_notice = false, notify = true, confirm_recipients }, admin) {
  const by = `admin:${admin.id}`;
  let lostRace = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const raw = (await one('SELECT value FROM platform_settings WHERE key = ?', KEY))?.value ?? null;
    let cur = OFF; try { cur = { ...OFF, ...JSON.parse(raw || '{}') }; } catch { cur = OFF; }
    const transition = cur.on !== !!on;
    if (!transition) {
      resetMaintenanceCache();
      if (lostRace) return { outcome: 'rejected_concurrent', state: await maintenanceState({ fresh: true }), event_id: null, changed: false, recipients: null };
      // Already in the requested state: ON keeps its note / return time up to date; no event in either case.
      if (on) await setPlatformSetting(KEY, JSON.stringify({ ...cur, message, return_window, by }), admin.id);
      resetMaintenanceCache();
      return { outcome: 'no_change', state: await maintenanceState({ fresh: true }), event_id: null, changed: false, recipients: null };
    }
    let snapshot = null; let recipients = null;
    if (notify) {
      const synced = await syncVerificationFromSupabase();
      const users = await all('SELECT id, email, status, approval_status, email_verified FROM users ORDER BY created_at');
      snapshot = { users, synced };
      recipients = users.filter((u) => !ineligible(u)).length;
      if (confirm_recipients !== undefined && confirm_recipients !== recipients) {
        return { outcome: 'rejected_count', state: cur, event_id: null, changed: false, recipients };
      }
    }
    // A real transition is claimed with a compare-and-set on the stored state, so concurrent requests (two admins,
    // a double click, two server instances) cannot both create a notice: only the request whose write lands creates
    // the event; the others re-read, find the transition already made and are reported as rejected_concurrent.
    const eventId = notify ? newId('mev_') : null;
    const next = on
      ? { on: true, message, return_window, since: now(), by, event_id: eventId }
      : { on: false, ended_at: now(), by, last_event_id: eventId || cur.last_event_id || null };
    const t = now();
    const claimed = raw === null
      ? await run('INSERT INTO platform_settings (key,value,updated_by,updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO NOTHING', KEY, JSON.stringify(next), admin.id, t)
      : await run('UPDATE platform_settings SET value = ?, updated_by = ?, updated_at = ? WHERE key = ? AND value = ?', JSON.stringify(next), admin.id, t, KEY, raw);
    if (!claimed.changes) { lostRace = true; continue; }
    if (eventId) {
      if (on) await createEvent('start', next, by, { hold: hold_notice, id: eventId, snapshot });
      else await createEvent('end', { message, updates, return_window: null }, by, { id: eventId, snapshot });
    }
    resetMaintenanceCache();
    return { outcome: eventId ? 'notified' : 'silent', state: await maintenanceState({ fresh: true }), event_id: eventId, changed: true, recipients };
  }
  throw new HttpError(409, 'maintenance_busy', 'Maintenance Mode is being changed by another request. Reload and try again.');
}

/** A single test message to one address chosen by the admin; returns the provider's exact answer. */
export async function testEmail(to) {
  if (!VALID.test(to || '')) throw new HttpError(400, 'invalid_email', 'Enter a valid email address.');
  const r = await sendMailDetailed(to, 'Approx AI test email', 'This is a test message from the Approx AI admin dashboard, to check that service emails can be sent.\n\n— The Approx AI team');
  return { to: maskEmail(to), transport: config.mail.transport, configured: mailConfigured(), accepted: r.status === 'sent', status: r.status,
    message_id: r.messageId || null, provider_response: r.response || null, explanation: r.status === 'sent' ? 'Accepted by the provider. Check the inbox (and spam folder) to confirm delivery.' : explain(r.status, r.response) };
}

export const mailStatus = () => ({ configured: mailConfigured(), transport: config.mail.transport, from_domain: (/@([^>\s]+)/.exec(config.mail.from) || [])[1] || null,
  supabase_sync: !!config.supabase.secretKey });
