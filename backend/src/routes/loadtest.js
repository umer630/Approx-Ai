// Load & Performance Center routes.
//  Admin (admin session): GET /api/admin/loadtest, GET /api/admin/loadtest/runs/:id, POST /api/admin/loadtest/runs,
//                         POST /api/admin/loadtest/runs/:id/cancel.
//  Runner (only .github/workflows/load-test.yml on the production branch, proven by a GitHub Actions OIDC token):
//                         POST /api/loadtest/claim, /api/loadtest/runs/:id/progress, /api/loadtest/runs/:id/result.
import { readJson, sendJson, notFound, clientIp, HttpError } from '../http.js';
import { requireRole, rateLimit } from '../security.js';
import { audit } from '../db.js';
import { verifyGithubOidc } from '../ghoidc.js';
import { overview, getRun, createRun, cancelRun, claimRun, recordProgress, recordResult, dispatchRun, repo, runnerRef } from '../loadtest.js';

export const LOADTEST_AUDIENCE = 'approx-ai-load-test';
const WORKFLOW = '.github/workflows/load-test.yml';
const ADMIN = ['admin', 'superadmin'];

async function runner(req) {
  const auth = String(req.headers.authorization || '');
  if (!auth.startsWith('Bearer ')) throw new HttpError(401, 'runner_unauthorized', 'Load-test runner endpoints need a GitHub Actions identity token.');
  try {
    const c = await verifyGithubOidc(auth.slice(7), { audience: LOADTEST_AUDIENCE, repository: repo(), workflowPath: WORKFLOW, ref: runnerRef() });
    return { actor: String(c.actor || 'github').replace(/[^\w-]/g, '').slice(0, 40), runUrl: c.run_id ? `https://github.com/${repo()}/actions/runs/${String(c.run_id).replace(/\D/g, '')}` : null };
  } catch (e) { throw new HttpError(401, 'runner_unauthorized', `GitHub Actions identity rejected (${e.message}).`); }
}
const readBig = (req) => readJson(req, 1_500_000);

export function registerLoadtestRoutes(r) {
  r.get('/api/admin/loadtest', async (req, res, ctx) => { requireRole(ctx, ...ADMIN); res.setHeader('Cache-Control', 'no-store'); sendJson(res, 200, await overview()); });
  r.get('/api/admin/loadtest/runs/:id', async (req, res, ctx, p) => {
    requireRole(ctx, ...ADMIN); const x = await getRun(p.id); if (!x) throw notFound('Load test not found'); sendJson(res, 200, x);
  });
  r.post('/api/admin/loadtest/runs', async (req, res, ctx) => {
    const a = requireRole(ctx, ...ADMIN);
    await rateLimit(`loadtest-request:${a.id}`, 20, 3600_000);
    const b = await readJson(req);
    const x = await createRun(b, `admin:${a.id}`, { role: a.role });
    await audit(null, `admin:${a.id}`, 'admin.loadtest_requested', x.id, clientIp(req),
      { target: x.target, profile: x.profile, vus: x.max_vus, duration_s: x.duration_s, rps_cap: x.rps_cap, window_start: x.window_start, window_end: x.window_end });
    sendJson(res, 201, { run: x, dispatch: await dispatchRun(x.id) });
  });
  r.post('/api/admin/loadtest/runs/:id/cancel', async (req, res, ctx, p) => {
    const a = requireRole(ctx, ...ADMIN);
    const x = await cancelRun(p.id);
    await audit(null, `admin:${a.id}`, 'admin.loadtest_cancelled', p.id, clientIp(req), { status: x.status });
    sendJson(res, 200, x);
  });

  r.post('/api/loadtest/claim', async (req, res) => {
    await rateLimit(`loadtest-runner:${clientIp(req)}`, 600, 3600_000);
    const who = await runner(req); const b = await readJson(req);
    sendJson(res, 200, await claimRun({ runId: b.run_id ? String(b.run_id).slice(0, 40) : null, sandboxRequest: b.sandbox || null, runnerUrl: who.runUrl, actor: who.actor }));
  });
  r.post('/api/loadtest/runs/:id/progress', async (req, res, ctx, p) => {
    await rateLimit(`loadtest-runner:${clientIp(req)}`, 600, 3600_000);
    await runner(req); sendJson(res, 200, await recordProgress(p.id, await readBig(req)));
  });
  r.post('/api/loadtest/runs/:id/result', async (req, res, ctx, p) => {
    await rateLimit(`loadtest-runner:${clientIp(req)}`, 600, 3600_000);
    await runner(req); const x = await recordResult(p.id, await readBig(req));
    sendJson(res, 200, { id: x.id, status: x.status, max_vus_ok: x.max_vus_ok, total_requests: x.total_requests });
  });
}
