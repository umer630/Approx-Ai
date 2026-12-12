// Admin → Feature Catalogue and release calendar (admin session + CSRF; ordinary users get 401/403).
import { audit } from '../db.js';
import { readJson, sendJson, clientIp } from '../http.js';
import { requireRole } from '../security.js';
import * as fc from '../featurecatalog.js';

const ADMIN = ['admin', 'superadmin'];
export function registerFeatureRoutes(r) {
  r.get('/api/admin/features', async (req, res, ctx, p, url) => {
    requireRole(ctx, ...ADMIN);
    const q = (k) => String(url.searchParams.get(k) || '').trim().slice(0, 100);
    sendJson(res, 200, { ...(await fc.listFeatures({ q: q('q'), category: q('category'), approval: q('approval'), release: q('release') })),
      options: { categories: fc.CATEGORIES, priorities: fc.PRIORITIES, approval: fc.APPROVAL, impl: fc.IMPL, tests: fc.TESTS, promotion: fc.PROMOTION },
      program: fc.programSummary() });
  });
  r.post('/api/admin/features', async (req, res, ctx) => {
    const a = requireRole(ctx, ...ADMIN);
    const f = await fc.createFeature(await readJson(req), a.email || `admin:${a.id}`);
    await audit(a.id, `admin:${a.id}`, 'feature.create', f.id, clientIp(req), { name: f.name });
    sendJson(res, 201, { feature: f });
  });
  r.patch('/api/admin/features/:id', async (req, res, ctx, p) => {
    const a = requireRole(ctx, ...ADMIN);
    const b = await readJson(req);
    const f = await fc.updateFeature(p.id, b, a.email || `admin:${a.id}`);
    await audit(a.id, `admin:${a.id}`, 'feature.update', f.id, clientIp(req), { fields: Object.keys(b) });
    sendJson(res, 200, { feature: f });
  });
  r.get('/api/admin/release-calendar', async (req, res, ctx, p, url) => {
    requireRole(ctx, ...ADMIN);
    sendJson(res, 200, await fc.releaseCalendar({ from: Number(url.searchParams.get('from')) || 0, limit: Number(url.searchParams.get('limit')) || 40 }));
  });
  r.get('/api/admin/release-history', async (req, res, ctx) => {
    requireRole(ctx, ...ADMIN);
    sendJson(res, 200, { features: await fc.releaseHistory() });
  });
}
