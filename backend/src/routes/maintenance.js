// Maintenance Mode API. Public: GET /api/maintenance (on/off, message, expected return — no admin identities).
// Admin (admin session; every change audited): status + notification reports, switch ON/OFF, keep delivering, retry.
import { all, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, clientIp } from '../http.js';
import { requireRole } from '../security.js';
import { maintenanceState, publicView, setMaintenance, deliver, eventReport, retryEvent, mailStatus } from '../maintenance.js';

const ADMIN = ['admin', 'superadmin'];
const text = (v, name, max) => { if (v == null || v === '') return null; if (typeof v !== 'string') throw bad(`${name} must be text`); const t = v.trim(); if (t.length > max) throw bad(`${name} is too long (max ${max})`); return t || null; };

async function adminView() {
  const s = await maintenanceState({ fresh: true });
  const events = await all('SELECT id FROM maintenance_events ORDER BY created_at DESC LIMIT 6');
  return { maintenance: { on: !!s.on, message: s.message || null, return_window: s.return_window || null, since: s.since || null, ended_at: s.ended_at || null },
    mail: mailStatus(), events: await Promise.all(events.map((e) => eventReport(e.id))) };
}

export function registerMaintenanceRoutes(r) {
  r.get('/api/maintenance', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, publicView(await maintenanceState()));
  });

  r.get('/api/admin/maintenance', async (req, res, ctx) => { requireRole(ctx, ...ADMIN); sendJson(res, 200, await adminView()); });

  // Switch ON/OFF. ON → one 'start' notice to every eligible user; OFF after ON → one 'end' ("live again") notice.
  r.put('/api/admin/maintenance', async (req, res, ctx) => {
    const a = requireRole(ctx, ...ADMIN);
    const b = await readJson(req);
    if (typeof b.on !== 'boolean') throw bad('on must be true or false');
    const out = await setMaintenance({ on: b.on, message: text(b.message, 'message', 600), return_window: text(b.return_window, 'return_window', 120), updates: text(b.updates, 'updates', 1500) }, a);
    await audit(null, `admin:${a.id}`, b.on ? 'admin.maintenance_on' : 'admin.maintenance_off', 'maintenance', clientIp(req), { changed: out.changed, event: out.event_id });
    if (out.event_id) await deliver({ eventId: out.event_id, budgetMs: 15_000 });
    sendJson(res, 200, { ...(await adminView()), changed: out.changed, event_id: out.event_id });
  });

  // Keep delivering queued / retry-due notices (the admin panel calls this until nothing is left).
  r.post('/api/admin/maintenance/deliver', async (req, res, ctx) => {
    requireRole(ctx, ...ADMIN);
    const run = await deliver({ budgetMs: 40_000 });
    sendJson(res, 200, { ...(await adminView()), run });
  });

  r.post('/api/admin/maintenance/events/:id/retry', async (req, res, ctx, p) => {
    const a = requireRole(ctx, ...ADMIN);
    if (!(await eventReport(p.id))) throw notFound('Notification event not found');
    const requeued = await retryEvent(p.id);
    await audit(null, `admin:${a.id}`, 'admin.maintenance_retry', p.id, clientIp(req), { requeued });
    await deliver({ eventId: p.id, budgetMs: 15_000 });
    sendJson(res, 200, { ...(await adminView()), requeued });
  });
}
