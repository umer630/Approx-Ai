// Maintenance Mode API. Public: GET /api/maintenance (on/off, message, expected return — no admin identities) and
// POST /api/maintenance/pump (moves the notification queue; sends only what an admin already queued, at most once).
// Admin (admin session; every change audited): status + notification reports, switch ON/OFF, deliver, retry, test email.
import { all, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, clientIp } from '../http.js';
import { requireRole, rateLimit } from '../security.js';
import { maintenanceState, publicView, setMaintenance, deliver, pump, afterResponse, pendingCount, eventReport, retryEvent, mailStatus, testEmail } from '../maintenance.js';

const ADMIN = ['admin', 'superadmin'];
const text = (v, name, max) => { if (v == null || v === '') return null; if (typeof v !== 'string') throw bad(`${name} must be text`); const t = v.trim(); if (t.length > max) throw bad(`${name} is too long (max ${max})`); return t || null; };

async function adminView() {
  const s = await maintenanceState({ fresh: true });
  const events = await all('SELECT id FROM maintenance_events ORDER BY created_at DESC LIMIT 6');
  return { maintenance: { on: !!s.on, message: s.message || null, return_window: s.return_window || null, since: s.since || null, ended_at: s.ended_at || null },
    mail: mailStatus(), events: await Promise.all(events.map((e) => eventReport(e.id))) };
}

let lastKick = 0;
export function registerMaintenanceRoutes(r) {
  r.get('/api/maintenance', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, publicView(await maintenanceState()));
    // Visits while notices are queued keep the queue moving in the background (at most one kick per instance per 20 s).
    if (Date.now() - lastKick > 20_000) { lastKick = Date.now(); afterResponse(pendingCount().then((n) => (n ? pump() : null))); }
  });

  r.post('/api/maintenance/pump', async (req, res) => {
    await rateLimit(`maintenance-pump:${clientIp(req)}`, 30, 3600_000);
    const out = await pump({ budgetMs: 45_000 });
    sendJson(res, 200, { ok: true, ran: out.ran, reason: out.reason || null, accepted: out.accepted ?? 0, failed: out.failed ?? 0, retry: out.retry ?? 0 });
  });

  r.get('/api/admin/maintenance', async (req, res, ctx) => { requireRole(ctx, ...ADMIN); sendJson(res, 200, await adminView()); });

  // Switch ON/OFF. ON → one 'start' notice to every eligible user; OFF after ON → one 'end' ("live again") notice.
  r.put('/api/admin/maintenance', async (req, res, ctx) => {
    const a = requireRole(ctx, ...ADMIN);
    const b = await readJson(req);
    if (typeof b.on !== 'boolean') throw bad('on must be true or false');
    const out = await setMaintenance({ on: b.on, message: text(b.message, 'message', 2000), return_window: text(b.return_window, 'return_window', 120), updates: text(b.updates, 'updates', 1500) }, a);
    await audit(null, `admin:${a.id}`, b.on ? 'admin.maintenance_on' : 'admin.maintenance_off', 'maintenance', clientIp(req), { changed: out.changed, event: out.event_id });
    sendJson(res, 200, { ...(await adminView()), changed: out.changed, event_id: out.event_id });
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
