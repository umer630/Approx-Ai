// Maintenance Mode (backend-controlled, permanent). The state is stored in platform_settings ('maintenance'), so it
// survives deployments, restarts and refreshes, and every server instance reads it (cached for a few seconds).
//
// While ON: every client API request gets 503 {error.code:'maintenance'} (with Retry-After when a return time is set),
// except health checks, the public status endpoint, sign-out, the admin API (separate branch in server.js), and
// requests from signed-in administrators. The web app shows a maintenance page when it sees that response. No data is
// touched: accounts, chats and files stay as they are.
//
// Notifications: switching ON creates one 'start' event and switching OFF (after ON) one 'end' event. Each event gets
// exactly one delivery row per user (PRIMARY KEY (event_id, user_id)), so nobody can get the same notice twice. Rows
// are delivered in batches, inside the admin's requests (serverless functions cannot run after responding), and the
// admin panel keeps calling /deliver until nothing is left. Failed sends are retried with backoff up to MAX_ATTEMPTS.
// A row counts as "sent" only when the mail provider accepted it (SMTP 250 / HTTP 2xx) — never on the outbox
// transport, which delivers nothing.
import { one, all, run, now } from './db.js';
import { HttpError, newId } from './http.js';
import { platformSetting, setPlatformSetting } from './admin.js';
import { sendMail, mailConfigured, appLink } from './mail.js';
import { config } from './config.js';

const KEY = 'maintenance';
const CACHE_MS = 5000;
export const MAX_ATTEMPTS = 4;
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000];
const CLAIM_STALE_MS = 3 * 60_000;
const ADMIN_ROLES = new Set(['admin', 'superadmin']);
// Client API paths that stay open during maintenance (health, the public status, sign-out).
const OPEN = new Set(['/healthz', '/api/health', '/api/maintenance', '/api/auth/logout', '/api/version']);

let cache = { at: 0, state: null };
const OFF = { on: false };

export async function maintenanceState({ fresh = false } = {}) {
  if (!fresh && cache.state && Date.now() - cache.at < CACHE_MS) return cache.state;
  let s = OFF;
  try { s = { ...OFF, ...JSON.parse((await platformSetting(KEY, '{}')) || '{}') }; } catch { s = OFF; }
  cache = { at: Date.now(), state: s };
  return s;
}
export const resetMaintenanceCache = () => { cache = { at: 0, state: null }; };

/** Public view (no admin identities). */
export const publicView = (s) => ({ on: !!s.on, message: s.on ? s.message || null : null, return_window: s.on ? s.return_window || null : null, since: s.on ? s.since || null : null });

/** Gate for client API requests (called after the session is resolved). */
export async function enforceMaintenance(pathname, auth) {
  if (OPEN.has(pathname)) return;
  const s = await maintenanceState();
  if (!s.on) return;
  if (auth?.user && ADMIN_ROLES.has(auth.user.role) && auth.kind !== 'api_key') return;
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

// ------------------------------------------------------------------ events
/** Creates the event and one delivery row per user (eligible → queued / blocked when no provider; others → skipped). */
async function createEvent(kind, s, by) {
  const id = newId('mev_'); const t = now(); const ready = mailConfigured();
  await run(`INSERT INTO maintenance_events (id,kind,message,return_window,updates,created_by,created_at,provider_ready)
    VALUES (?,?,?,?,?,?,?,?)`, id, kind, s.message || null, s.return_window || null, kind === 'end' ? s.updates || null : null, by, t, ready ? 1 : 0);
  const users = await all('SELECT id, email, status, approval_status, email_verified FROM users ORDER BY created_at');
  let eligible = 0; let skipped = 0;
  for (let i = 0; i < users.length; i += 50) {
    const chunk = users.slice(i, i + 50);
    const rows = chunk.map((u) => {
      const why = ineligible(u);
      if (why) skipped++; else eligible++;
      return [id, u.id, u.email, why ? 'skipped' : ready ? 'queued' : 'blocked', why || (ready ? null : 'no_mail_provider'), t];
    });
    await run(`INSERT OR IGNORE INTO maintenance_deliveries (event_id,user_id,email,status,last_error,created_at) VALUES ${rows.map(() => '(?,?,?,?,?,?)').join(',')}`, ...rows.flat());
  }
  await run('UPDATE maintenance_events SET total_users = ?, eligible = ?, skipped = ? WHERE id = ?', users.length, eligible, skipped, id);
  return id;
}

const transient = (st) => /^failed_(network|429|5\d\d|smtp_(4\d\d|E[A-Z]+|error))$/.test(st);

/** Delivers queued / due-for-retry rows until the time budget runs out. Returns counts for this run. */
export async function deliver({ eventId = null, budgetMs = 20_000, concurrency = 4 } = {}) {
  const until = Date.now() + budgetMs; const done = { sent: 0, failed: 0, retry: 0 };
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
      let st;
      try { st = await sendMail(row.email, m.subject, m.body); } catch { st = 'failed_network'; }
      const attempts = row.attempts + 1;
      if (st === 'sent') { await run("UPDATE maintenance_deliveries SET status = 'sent', last_status = ?, last_error = NULL, sent_at = ? WHERE event_id = ? AND user_id = ?", st, now(), row.event_id, row.user_id); done.sent++; }
      else if (transient(st) && attempts < MAX_ATTEMPTS) {
        await run("UPDATE maintenance_deliveries SET status = 'queued', last_status = ?, last_error = ?, next_at = ? WHERE event_id = ? AND user_id = ?", st, st, now() + RETRY_MS[Math.min(attempts - 1, RETRY_MS.length - 1)], row.event_id, row.user_id); done.retry++;
      } else {
        await run("UPDATE maintenance_deliveries SET status = 'failed', last_status = ?, last_error = ? WHERE event_id = ? AND user_id = ?", st, st === 'stored' ? 'no_mail_provider' : st, row.event_id, row.user_id); done.failed++;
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

/** Re-queues failed and blocked rows of an event (e.g. after the mail provider was configured). Sent rows are never resent. */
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
  const recentFailures = (await all("SELECT email, last_error, attempts FROM maintenance_deliveries WHERE event_id = ? AND status = 'failed' ORDER BY claimed_at DESC LIMIT 10", id))
    .map((x) => ({ to: maskEmail(x.email), error: x.last_error, attempts: x.attempts }));
  const retrying = (await one("SELECT COUNT(*) n FROM maintenance_deliveries WHERE event_id = ? AND status = 'queued' AND attempts > 0", id)).n;
  return { id: ev.id, kind: ev.kind, created_at: ev.created_at, finished_at: ev.finished_at, return_window: ev.return_window, message: ev.message, updates: ev.updates,
    provider_ready: !!ev.provider_ready, registered_users: ev.total_users, eligible: ev.eligible,
    queued: (counts.queued || 0) + (counts.sending || 0), retrying, sent: counts.sent || 0, failed: counts.failed || 0, blocked: counts.blocked || 0, skipped: counts.skipped || 0,
    reasons, recent_failures: recentFailures };
}

/** Switch maintenance ON/OFF. Creates at most one notification event per real transition. */
export async function setMaintenance({ on, message = null, return_window = null, updates = null }, admin) {
  const cur = await maintenanceState({ fresh: true });
  const by = `admin:${admin.id}`;
  let eventId = null;
  if (on) {
    const next = { on: true, message, return_window, since: cur.on ? cur.since : now(), by, event_id: cur.on ? cur.event_id : null };
    if (!cur.on) next.event_id = await createEvent('start', next, by);
    await setPlatformSetting(KEY, JSON.stringify(next), admin.id);
    eventId = cur.on ? null : next.event_id;
  } else {
    if (cur.on) eventId = await createEvent('end', { message, updates, return_window: null }, by);
    await setPlatformSetting(KEY, JSON.stringify({ on: false, ended_at: cur.on ? now() : cur.ended_at || null, by, last_event_id: eventId || cur.last_event_id || null }), admin.id);
  }
  resetMaintenanceCache();
  return { state: await maintenanceState({ fresh: true }), event_id: eventId, changed: cur.on !== !!on };
}

export const mailStatus = () => ({ configured: mailConfigured(), transport: config.mail.transport });
