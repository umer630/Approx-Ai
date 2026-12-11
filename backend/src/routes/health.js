// Admin → API Health. GET is the lightweight dashboard (no AI generation); POST /diagnostics runs the full AI diagnostic
// (real generations through the internal fallback) — admin-only, rate-limited and audited.
import { audit } from '../db.js';
import { sendJson, clientIp } from '../http.js';
import { requireRole, rateLimit } from '../security.js';
import { healthOverview, fullAiDiagnostic } from '../healthstatus.js';

const ADMIN = ['admin', 'superadmin'];
export function registerHealthRoutes(r) {
  r.get('/api/admin/health', async (req, res, ctx) => {
    requireRole(ctx, ...ADMIN); res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, await healthOverview());
  });
  r.post('/api/admin/health/diagnostics', async (req, res, ctx) => {
    const a = requireRole(ctx, ...ADMIN);
    await rateLimit(`admin-ai-diag:${a.id}`, 6, 3600_000);
    const out = await fullAiDiagnostic();
    await audit(null, `admin:${a.id}`, 'admin.health_ai_diagnostic', 'health', clientIp(req), { ok: !!out.fallback?.ok });
    sendJson(res, 200, out);
  });
}
