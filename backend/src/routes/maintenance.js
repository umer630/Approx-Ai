// Maintenance Mode API. Public: GET /api/maintenance (on/off, message, expected return — no admin identities) and
// POST /api/maintenance/pump (moves the notification queue; sends only what an admin already queued, at most once).
// Admin (admin session; every change audited): status + notification reports, switch ON/OFF, deliver, retry, test email.
import { all, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, clientIp } from '../http.js';
import crypto from 'node:crypto';
import { requireRole, rateLimit } from '../security.js';
import { verifyGithubOidc } from '../ghoidc.js';
import { maintenanceState, publicView, setMaintenance, deliver, pump, afterResponse, pendingCount, eventReport, retryEvent, mailStatus, testEmail, queueSummary, recipientCount } from '../maintenance.js';
import { HttpError } from '../http.js';
import { verifyMailProvider } from '../mail.js';
import { featureConfigStatus } from '../featurestatus.js';
import { config } from '../config.js';
import { setPlatformSetting } from '../admin.js';

// Who may call the pump: the scheduled workflow, proven by a GitHub Actions OIDC token (no stored secret), or a caller
// holding MAINTENANCE_PUMP_KEY when that optional key is set on the server.
export const PUMP_AUDIENCE = 'approx-ai-maintenance-pump';
const PUMP_REPO = () => (process.env.MAINTENANCE_PUMP_REPO || 'umer630/Approx-Ai').trim();
const PUMP_WORKFLOW = '.github/workflows/maintenance-mail-pump.yml';
const PUMP_REF = () => (process.env.MAINTENANCE_PUMP_REF || 'refs/heads/ccr-b9e70091-57vl48').trim();
async function pumpCaller(req) {
  const key = (process.env.MAINTENANCE_PUMP_KEY || '').trim(); const got = String(req.headers['x-maintenance-pump-key'] || '');
  if (key && got && got.length === key.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(key))) return 'pump_key';
  const auth = String(req.headers.authorization || '');
  if (auth.startsWith('Bearer ')) {
    try { const c = await verifyGithubOidc(auth.slice(7), { audience: PUMP_AUDIENCE, repository: PUMP_REPO(), workflowPath: PUMP_WORKFLOW, ref: PUMP_REF() }); return `github_actions:${c.run_id || '?'}`; }
    catch (e) { throw new HttpError(401, 'pump_unauthorized', `GitHub Actions identity rejected (${e.message}).`); }
  }
  throw new HttpError(401, 'pump_unauthorized', 'The maintenance pump needs a GitHub Actions identity token or the pump key.');
}

const ADMIN = ['admin', 'superadmin'];
const text = (v, name, max) => { if (v == null || v === '') return null; if (typeof v !== 'string') throw bad(`${name} must be text`); const t = v.trim(); if (t.length > max) throw bad(`${name} is too long (max ${max})`); return t || null; };

async function adminView() {
  const s = await maintenanceState({ fresh: true });
  const events = await all('SELECT id FROM maintenance_events ORDER BY created_at DESC LIMIT 6');
  return { maintenance: { on: !!s.on, message: s.message || null, return_window: s.return_window || null, since: s.since || null, ended_at: s.ended_at || null },
    mail: mailStatus(), events: await Promise.all(events.map((e) => eventReport(e.id))) };
}

let lastKick = 0;
/** Configuration (configured / missing only) plus live checks that never reveal a value: LiveKit accepts the
 * credentials, and when each worker last polled. */
async function liveConfigStatus() {
  const f = featureConfigStatus();
  const { livekitProbe } = await import('./voicerooms.js');
  const { platformSetting } = await import('../admin.js');
  const seen = async (k) => { const v = await platformSetting(`worker.${k}.seen`).catch(() => null); return v ? new Date(Number(v)).toISOString() : null; };
  f.plan_a_voice_rooms.livekit = await livekitProbe({ fresh: true }).catch((e) => ({ state: 'error', detail: e.message }));
  f.plan_a_voice_rooms.voice_worker_last_poll = await seen('voice_worker');
  f.plan_b_meet_agent.meet_agent_last_poll = await seen('meet_agent');
  return f;
}
export function registerMaintenanceRoutes(r) {
  r.get('/api/maintenance', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, publicView(await maintenanceState({ failClosed: true })));
    // Visits while notices are queued keep the queue moving in the background (at most one kick per instance per 20 s).
    if (Date.now() - lastKick > 20_000) { lastKick = Date.now(); afterResponse(pendingCount().then((n) => (n ? pump() : null))); }
  });

  // One delivery batch for the scheduled workflow. Never sends anything an admin did not queue; each notice at most once.
  r.post('/api/maintenance/pump', async (req, res) => {
    await rateLimit(`maintenance-pump:${clientIp(req)}`, 120, 3600_000);
    const caller = await pumpCaller(req);
    const started = Date.now();
    // ?check_mail=1: also confirm the provider accepts our sign-in (no message is sent). Used by manual runs.
    const qs = new URL(req.url, 'http://x').searchParams;
    const wantTest = qs.get('test_email') === '1'; const retryId = (qs.get('retry_event') || '').trim();
    const mailCheck = (qs.get('check_mail') === '1' || wantTest || retryId) ? await verifyMailProvider() : undefined;
    // Remember the last sign-in result (ok + code only) for Admin → Incidents → readiness report.
    if (mailCheck) await setPlatformSetting('mail.last_check', JSON.stringify({ ok: !!mailCheck.ok, checked: !!mailCheck.checked, code: mailCheck.code || null, at: Date.now() }), 'pump').catch(() => {});
    // Manual runs only, and only once the provider has accepted our sign-in in THIS request:
    //  test_email=1   → one test message to the configured admin address (never an address from the request).
    //  retry_event=ID → re-queue that event's failed / blocked notices; accepted ones are never re-sent.
    let testResult; let retry;
    if (wantTest || retryId) {
      if (!mailCheck?.ok) {
        testResult = wantTest ? { skipped: 'mail_sign_in_not_ok' } : undefined; retry = retryId ? { skipped: 'mail_sign_in_not_ok' } : undefined;
      } else {
        if (wantTest) {
          await rateLimit('maintenance-pump-test-email', 3, 3600_000);
          const to = config.bootstrapSuperadminEmail || config.mail.smtp.user;
          testResult = to ? await testEmail(to) : { skipped: 'no_admin_address_configured' };
        }
        if (retryId) {
          if (!/^mev_[a-z0-9]+$/i.test(retryId) || !(await eventReport(retryId))) throw new HttpError(404, 'event_not_found', 'No such maintenance event.');
          retry = { event: retryId, requeued: await retryEvent(retryId) };
        }
      }
    }
    // deliver=0: report only (e.g. a configuration-status run) — nothing is sent even if notices are queued.
    const out = qs.get('deliver') === '0' ? { ran: false, reason: 'delivery_skipped_by_request' } : await pump({ budgetMs: 40_000 });
    const result = { ok: true, caller: caller.split(':')[0], ran: out.ran, reason: out.reason || null,
      batch: { accepted: out.accepted ?? 0, failed: out.failed ?? 0, retry_scheduled: out.retry ?? 0, ms: Date.now() - started },
      remaining_queued: await pendingCount(), events: await queueSummary(), maintenance_on: (await maintenanceState({ fresh: true })).on, ...(mailCheck ? { mail_check: mailCheck } : {}), ...(testResult ? { test_email: testResult } : {}), ...(retry ? { retry } : {}), ...(qs.get('config_status') === '1' ? { config_status: await liveConfigStatus() } : {}) };
    console.log(JSON.stringify({ event: 'maintenance_pump', caller, ...result.batch, ran: result.ran, reason: result.reason, remaining: result.remaining_queued, mail_check: mailCheck?.code, test_email: testResult?.status || testResult?.skipped, retry_requeued: retry?.requeued }));
    sendJson(res, 200, result);
  });

  r.get('/api/admin/maintenance', async (req, res, ctx) => { requireRole(ctx, ...ADMIN); sendJson(res, 200, await adminView()); });
  // Recipient count for the confirmation shown before a notice is sent (numbers only, never addresses).
  r.get('/api/admin/maintenance/recipients', async (req, res, ctx) => { requireRole(ctx, ...ADMIN); sendJson(res, 200, await recipientCount()); });

  // Switch ON/OFF. ON → one 'start' notice to every eligible user; OFF after ON → one 'end' ("live again") notice.
  r.put('/api/admin/maintenance', async (req, res, ctx) => {
    const a = requireRole(ctx, ...ADMIN);
    const b = await readJson(req);
    if (typeof b.on !== 'boolean') throw bad('on must be true or false');
    if (b.notify !== undefined && typeof b.notify !== 'boolean') throw bad('notify must be true or false');
    // Email notice only when the admin ticked "Notify users by email" AND confirmed the exact recipient count shown to
    // them. Missing / false → no event, nothing queued.
    const notify = b.notify === true;
    if (notify && (!Number.isInteger(b.confirm_recipients) || b.confirm_recipients < 0)) {
      const n = (await recipientCount()).eligible;
      throw new HttpError(409, 'confirm_recipients', `Confirm the number of recipients: ${n} user${n === 1 ? '' : 's'} would be emailed.`);
    }
    const out = await setMaintenance({ on: b.on, notify, confirm_recipients: notify ? b.confirm_recipients : undefined,
      message: text(b.message, 'message', 2000), return_window: text(b.return_window, 'return_window', 120), updates: text(b.updates, 'updates', 1500) }, a);
    // Every request is audited with its outcome: notified / silent / no_change / rejected_count / rejected_concurrent.
    await audit(null, `admin:${a.id}`, b.on ? 'admin.maintenance_on' : 'admin.maintenance_off', 'maintenance', clientIp(req), {
      outcome: out.outcome, changed: out.changed, event: out.event_id, notify,
      confirmed_recipients: notify ? b.confirm_recipients : null, recipients: out.outcome === 'notified' || out.outcome === 'rejected_count' ? out.recipients : null });
    if (out.outcome === 'rejected_count') {
      throw new HttpError(409, 'confirm_recipients', `The number of recipients changed: ${out.recipients} user${out.recipients === 1 ? '' : 's'} would be emailed now. Nothing was changed or sent; confirm the new number.`);
    }
    if (out.outcome === 'rejected_concurrent') {
      throw new HttpError(409, 'maintenance_concurrent', `Another request already switched Maintenance Mode ${b.on ? 'ON' : 'OFF'}. This request changed nothing and sent nothing.`);
    }
    sendJson(res, 200, { ...(await adminView()), changed: out.changed, event_id: out.event_id, outcome: out.outcome });
    if (out.event_id) afterResponse(pump());
  });

  // Deliver now (the admin report calls this while open; the background pump does the same without the page).
  r.post('/api/admin/maintenance/deliver', async (req, res, ctx) => {
    requireRole(ctx, ...ADMIN);
    const out = await pump({ budgetMs: 40_000 });
    sendJson(res, 200, { ...(await adminView()), run: out });
  });

  r.post('/api/admin/maintenance/events/:id/retry', async (req, res, ctx, p) => {
    const a = requireRole(ctx, ...ADMIN);
    if (!(await eventReport(p.id))) throw notFound('Notification event not found');
    const requeued = await retryEvent(p.id);
    await audit(null, `admin:${a.id}`, 'admin.maintenance_retry', p.id, clientIp(req), { requeued });
    await deliver({ eventId: p.id, budgetMs: 12_000 });
    sendJson(res, 200, { ...(await adminView()), requeued });
  });

  // One test email to an address the admin enters (default: their own). Shows the provider's exact answer.
  r.post('/api/admin/maintenance/test-email', async (req, res, ctx) => {
    const a = requireRole(ctx, ...ADMIN);
    await rateLimit(`maintenance-test-email:${a.id}`, 10, 3600_000);
    const b = await readJson(req);
    const out = await testEmail(String(b.to || a.email || '').trim());
    await audit(null, `admin:${a.id}`, 'admin.test_email', null, clientIp(req), { accepted: out.accepted, status: out.status });
    sendJson(res, 200, out);
  });
}
