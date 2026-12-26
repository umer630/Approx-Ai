import { catalogModel } from './catalog.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config, VERSIONS } from './config.js';
import { getDb } from './db.js';
import { Router, sendJson, sendError, securityHeaders, applyCors, newId, notFound, HttpError } from './http.js';
import { resolveAuth, enforceCsrf, enforceSameOrigin } from './security.js';
const TOKEN_AUTH_PATHS = new Set(['/api/auth/forgot-password', '/api/auth/reset-password', '/api/auth/verify-email',
  '/api/auth/resend-verification', '/api/auth/confirm-email-change', '/api/emergency-contacts/verify']);
// Sign-in / sign-up / sign-out: authorised by the credentials in the body (or ending the caller's own session), so they
// are checked by origin (enforceSameOrigin), never by the old session cookie's CSRF token.
const CREDENTIAL_PATHS = new Set(['/api/auth/login', '/api/auth/signup', '/api/auth/google', '/api/auth/google/handoff', '/api/auth/handoff', '/api/auth/logout']);
import { resolveAdmin, enforceAdminCsrf, enforceAccountStatus } from './admin.js';
import { enforceMaintenance } from './maintenance.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerFileRoutes } from './routes/files.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerWorkspaceRoutes } from './routes/workspace.js';
import { registerDeveloperRoutes } from './routes/developer.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerPlatformRoutes } from './routes/platform.js';
import { registerMeRoutes } from './routes/me.js';
import { registerAdminPanelRoutes } from './routes/adminpanel.js';
import { registerFab500xRoutes } from './routes/fab500x.js';
import { registerSessionRoutes } from './routes/sessions.js';
import { registerWorkSessionRoutes } from './routes/worksessions.js';
import { registerHubRoutes } from './routes/hub.js';
import { registerCodeEnvRoutes } from './routes/codeenv.js';
import { registerModelRouterRoutes, registerRegistryRoutes } from './routes/modelrouter.js';
import { registerReleaseRoutes } from './routes/releases.js';
import { registerConnectorRoutes } from './routes/connectors.js';
import { registerMcpRoutes } from './routes/mcp.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerMeetRoutes } from './routes/meet.js';
import { registerMeetAgentRoutes } from './routes/meetagents.js';
import { registerVoiceRoomRoutes } from './routes/voicerooms.js';
import { registerDmRoutes } from './routes/dm.js';
import { registerMeetBotRoutes } from './routes/meetbot.js';
import { registerMaintenanceRoutes } from './routes/maintenance.js';
import { registerLoadtestRoutes } from './routes/loadtest.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerDbMoveRoutes } from './routes/dbmove.js';
import { registerIncidentRoutes } from './routes/incidents.js';
import { registerFeatureRoutes } from './routes/features.js';
import { registerVoiceRoutes } from './routes/voice.js';
import { registerDocRoutes } from './routes/docs.js';
import { registerPluginRoutes } from './routes/plugins.js';
import { registerMediaWorkerRoutes } from './routes/mediaworker.js';
import { registerTaskRoutes } from './routes/tasks.js';
import { registerCharacterRoutes } from './routes/characters.js';
import { registerHelperRoutes } from './routes/helpers.js';
import { registerSectionRoutes } from './routes/sections.js';
import { registerSocialRoutes } from './routes/social.js';
import { registerWidgetRoutes } from './routes/widgets.js';
import { registerApproxBotRoutes } from './routes/approxbot.js';
import { bindIdempotency, releaseIdempotency } from './quota.js';
import { backendStatus } from './providers/index.js';
import { listModels } from './models.js';
import { getActive, startRegistryWatcher } from './registry.js';
import { lifecycleOf } from './lifecycle.js';

export function buildRouter() {
  const r = new Router();
  r.get('/healthz', async (req, res) => sendJson(res, 200, { ok: true }));
  r.get('/api/version', async (req, res) => sendJson(res, 200, {
    product: 'Approx AI', company: 'Approx Technology', versions: VERSIONS, build_id: config.buildId,
    models: Object.fromEntries(await Promise.all((await listModels()).filter((m) => catalogModel(m.id)?.selector_visibility !== false).map(async (m) => {
      const lc = await lifecycleOf(m.id);
      return [m.id, { backend: backendStatus(m), active_version: config.registry.source === 'inference' ? null : (getActive(m.id)?.version ?? null), lifecycle_state: lc?.state ?? null }];
    }))),
  }));
  registerAuthRoutes(r);
  registerVoiceRoutes(r);
  registerChatRoutes(r);
  registerMeRoutes(r);
  registerFab500xRoutes(r);
  registerSessionRoutes(r);
  registerWorkSessionRoutes(r);
  registerHubRoutes(r);
  registerCodeEnvRoutes(r);
  registerModelRouterRoutes(r);
  registerRegistryRoutes(r);
  registerReleaseRoutes(r);
  registerConnectorRoutes(r);
  registerMcpRoutes(r);
  registerAgentRoutes(r);
  registerMeetRoutes(r);
  registerMeetAgentRoutes(r);
  registerVoiceRoomRoutes(r);
  registerDmRoutes(r);
  registerMeetBotRoutes(r);
  registerMaintenanceRoutes(r);
  registerLoadtestRoutes(r);
  registerHealthRoutes(r);
  registerIncidentRoutes(r);
  registerFeatureRoutes(r);
  registerFileRoutes(r);
  registerDocRoutes(r);
  registerPluginRoutes(r);
  registerMediaWorkerRoutes(r);
  registerTaskRoutes(r);
  registerCharacterRoutes(r);
  registerHelperRoutes(r);
  registerSectionRoutes(r);
  registerSocialRoutes(r);
  registerWidgetRoutes(r);
  registerApproxBotRoutes(r);
  registerAccountRoutes(r);
  registerWorkspaceRoutes(r);
  registerDeveloperRoutes(r);
  registerAdminPanelRoutes(r);
  registerAdminRoutes(r);
  registerPlatformRoutes(r);
  registerDbMoveRoutes(r);
  return r;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };

function serveStatic(req, res, pathname) {
  const root = config.webDir;
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const full = path.resolve(root, '.' + rel);
  if (!full.startsWith(root + path.sep)) return false; // traversal guard
  let file = full;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (fs.existsSync(path.join(full, 'index.html'))) file = path.join(full, 'index.html');
    else if (!path.extname(rel)) file = path.join(root, rel.startsWith('/developers') ? 'developers/index.html' : rel === '/admin' || rel.startsWith('/admin/') ? 'admin/index.html' : 'index.html'); // SPA fallback
    else return false;
  }
  securityHeaders(res);
  const ext = path.extname(file);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
  fs.createReadStream(file).pipe(res);
  return true;
}

/** The request handler shared by the long-running server and the serverless (Vercel) function. */
export function createHandler() {
  const router = buildRouter();
  return async (req, res) => {
    const requestId = 'req_' + newId();
    res.setHeader('X-Request-Id', requestId);
    try {
      const url = new URL(req.url, 'http://local');
      const isApi = url.pathname.startsWith('/api/') || url.pathname === '/healthz';
      if (!isApi) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
        if (serveStatic(req, res, url.pathname)) return;
        throw notFound();
      }
      securityHeaders(res);
      applyCors(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      // Method override for clients whose HTTP stack lacks PATCH (POST → PATCH only; CSRF still applies).
      const method = req.method === 'POST' && String(req.headers['x-http-method-override'] || '').toUpperCase() === 'PATCH' ? 'PATCH' : req.method;
      const m = router.match(method, url.pathname);
      if (m === 'method') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
      if (!m) throw notFound('Unknown endpoint');
      let ctx;
      if (url.pathname.startsWith('/api/admin/')) {
        // Admin API: client sessions are never resolved here. Only an admin session (cookie scoped to /api/admin) or a
        // scoped API key (Authorization: Bearer apx_…, for the training worker / CI) can authenticate.
        const bearer = String(req.headers.authorization || '');
        const auth = bearer.startsWith('Bearer apx_') ? await resolveAuth(req) : null;
        ctx = { requestId, auth, admin: await resolveAdmin(req) };
        enforceAdminCsrf(req, ctx.admin);
      } else {
        // If the session cannot be resolved because the database is unreadable, answer with the maintenance gate
        // (fail-closed, 503 maintenance) rather than a raw 500; otherwise the original error stands.
        ctx = { requestId, auth: await resolveAuth(req).catch(async (e) => { await enforceMaintenance(url.pathname); throw e; }) };
        // Email-token endpoints are authorised by the one-time token from the email (or need no identity at all), never
        // by the session cookie — so a signed-in browser opening a reset / verification link must not fail the cookie
        // CSRF check. Every other cookie-authenticated write still requires the CSRF token.
        if (CREDENTIAL_PATHS.has(url.pathname)) enforceSameOrigin(req);
        else if (!TOKEN_AUTH_PATHS.has(url.pathname)) await enforceCsrf(req, ctx.auth);
        if (ctx.auth?.renewCookie) res.setHeader('Set-Cookie', ctx.auth.renewCookie);   // sliding session renewal
        enforceAccountStatus(url.pathname, ctx.auth);   // pending / suspended / rejected / disabled accounts
        await enforceMaintenance(url.pathname);   // Maintenance Mode: 503 for every client session (admins use /api/admin)
      }
      // A client retry with the same Idempotency-Key is counted once in usage (quota.js); bound for this request only.
      if (ctx.auth && req.headers['idempotency-key']) bindIdempotency(requestId, String(req.headers['idempotency-key']));
      try { for (const h of m.route.handlers) await h(req, res, ctx, m.params, url); } finally { releaseIdempotency(requestId); }
    } catch (err) {
      sendError(res, err, requestId);
      // Crash and error-spike detection for the incident monitor: count 5xx answers (maintenance 503s excluded) and, on the
      // API only, the 4xx answers the alert registry watches (400/401/403/404/429). Never throws.
      const status = err instanceof HttpError ? err.status : 500;
      const path = new URL(req.url, 'http://local').pathname;
      if (status >= 400) {
        (await import('./incidents.js')).recordServerError(path, status, err?.code || err?.name).catch(() => {});
      }
    }
  };
}

export function createServer() {
  getDb().catch(() => {});
  return http.createServer(createHandler());
}

if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  const server = createServer();
  await startRegistryWatcher();
  server.requestTimeout = 900_000; // large artifact uploads
  server.headersTimeout = 30_000;
  server.listen(config.port, config.host, () => {
    console.log(`Approx AI backend ${VERSIONS.backend} (${config.env}) listening on http://${config.host}:${config.port}`);
    if (config.devProvider) console.warn('WARNING: development simulator provider is enabled — responses are NOT from a real model.');
  });
}
