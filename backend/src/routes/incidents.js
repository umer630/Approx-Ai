// Emergency contacts, incidents, the incident monitor and the emergency maintenance link.
// Admin (admin session, CSRF): incidents, checks, readiness report, emergency link preview/use. Contacts are managed by
// superadmins only. Public: the contact's confirmation link (token-authorised) and the monitor (GitHub Actions OIDC).
import { audit } from '../db.js';
import { readJson, sendJson, bad, clientIp, HttpError } from '../http.js';
import { requireRole, rateLimit } from '../security.js';
import { verifyGithubOidc } from '../ghoidc.js';
import * as inc from '../incidents.js';

const ADMIN = ['admin', 'superadmin'];
export const MONITOR_AUDIENCE = 'approx-ai-incident-monitor';
const REPO = () => (process.env.MAINTENANCE_PUMP_REPO || 'umer630/Approx-Ai').trim();
const REF = () => (process.env.MAINTENANCE_PUMP_REF || 'refs/heads/ccr-b9e70091-57vl48').trim();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(res, status, title, body) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · Approx AI</title><style>body{font:16px/1.5 system-ui,sans-serif;background:#f6f7f9;color:#1d2330;margin:0;display:grid;place-items:center;min-height:100vh;padding:16px}
main{background:#fff;border:1px solid #e3e6eb;border-radius:14px;padding:28px;max-width:440px;width:100%}h1{font-size:20px;margin:0 0 10px}button{font:inherit;font-weight:600;padding:10px 18px;border-radius:10px;border:0;background:#1d6fd8;color:#fff;cursor:pointer}
@media (prefers-color-scheme:dark){body{background:#121418;color:#e8eaee}main{background:#1b1e24;border-color:#2c3139}}</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`);
}

export function registerIncidentRoutes(r) {
  // ------------------------------------------------ contacts (superadmin)
  r.get('/api/admin/emergency-contacts', async (req, res, ctx) => {
    requireRole(ctx, ...ADMIN);
    sendJson(res, 200, { max: inc.MAX_CONTACTS, contacts: await inc.listContacts() });
  });
  r.post('/api/admin/emergency-contacts', async (req, res, ctx) => {
    const a = requireRole(ctx, 'superadmin'); await rateLimit(`ec-add:${a.id}`, 30, 3600_000);
    const b = await readJson(req);
    const out = await inc.addContact(b, a);
    await audit(a.id, `admin:${a.id}`, 'emergency_contact.added', out.contact.id, clientIp(req), { email: out.contact.email, verification: out.verification.status });
    sendJson(res, 201, out);
  });
  r.patch('/api/admin/emergency-contacts/:id', async (req, res, ctx, p) => {
    const a = requireRole(ctx, 'superadmin'); const b = await readJson(req);
    if (b.status !== undefined && !['disabled', 'enabled'].includes(b.status)) throw bad('status must be disabled or enabled');
    const out = await inc.updateContact(p.id, b);
    await audit(a.id, `admin:${a.id}`, 'emergency_contact.updated', p.id, clientIp(req), { fields: Object.keys(b).filter((k) => ['email', 'name', 'role', 'status'].includes(k)), email: out.contact.email });
    sendJson(res, 200, out);
  });
  r.post('/api/admin/emergency-contacts/:id/resend', async (req, res, ctx, p) => {
    const a = requireRole(ctx, 'superadmin'); await rateLimit(`ec-resend:${p.id}`, 5, 3600_000);
    const out = await inc.resendVerification(p.id);
    await audit(a.id, `admin:${a.id}`, 'emergency_contact.verification_resent', p.id, clientIp(req), { status: out.verification.status });
    sendJson(res, 200, out);
  });
  r.delete('/api/admin/emergency-contacts/:id', async (req, res, ctx, p) => {
    const a = requireRole(ctx, 'superadmin');
    const out = await inc.removeContact(p.id);
    await audit(a.id, `admin:${a.id}`, 'emergency_contact.removed', p.id, clientIp(req), { email: out.email });
    sendJson(res, 200, out);
  });
  // The contact's confirmation link: GET shows a button (mail scanners that open links do not confirm), POST confirms.
  r.get('/api/emergency-contacts/verify', async (req, res, ctx, p, url) => {
    const t = url.searchParams.get('token') || '';
    page(res, 200, 'Confirm emergency alert address', `<p>Confirm that this address should receive Approx AI critical outage alerts.</p>
<form method="post" action="/api/emergency-contacts/verify"><input type="hidden" name="token" value="${esc(t)}"><button type="submit">Confirm address</button></form>`);
  });
  r.post('/api/emergency-contacts/verify', async (req, res) => {
    await rateLimit(`ec-verify:${clientIp(req)}`, 30, 3600_000);
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 4096) throw bad('Too large'); chunks.push(c); }
    const raw = Buffer.concat(chunks).toString();
    let t = '';
    try { t = String(req.headers['content-type'] || '').includes('json') ? String(JSON.parse(raw).token || '') : new URLSearchParams(raw).get('token') || ''; } catch { t = ''; }
    const v = await inc.verifyContact(t);
    if (v.ok) return page(res, 200, 'Address confirmed', `<p>${esc(v.email)} will now receive Approx AI emergency alerts.</p>`);
    page(res, v.reason === 'expired' ? 410 : 400, 'Link not valid', `<p>${v.reason === 'expired' ? 'This confirmation link has expired.' : 'This confirmation link is not valid or was already used.'} Ask an Approx AI administrator to send a new one.</p>`);
  });

  // ------------------------------------------------ Emergency Alerts & Monitoring: registry, per-code toggles, test alert
  r.get('/api/admin/alerts/registry', async (req, res, ctx) => {
    requireRole(ctx, ...ADMIN); res.setHeader('Cache-Control', 'no-store');
    const { REGISTRY_VERSION, ERRORS } = await import('../alerttemplates.js');
    sendJson(res, 200, { version: REGISTRY_VERSION, errors: ERRORS, prefs: await inc.alertPrefs() });
  });
  r.patch('/api/admin/alerts/prefs', async (req, res, ctx) => {
    const a = requireRole(ctx, 'superadmin'); const b = await readJson(req);
    sendJson(res, 200, { prefs: await inc.setAlertPrefs(b.prefs, a) });
  });
  r.post('/api/admin/alerts/test', async (req, res, ctx) => {
    const a = requireRole(ctx, 'superadmin'); await rateLimit(`alert-test:${a.id}`, 5, 3600_000);
    const b = await readJson(req);
    sendJson(res, 200, await inc.sendTestAlert(a, { code: b.code ? String(b.code) : undefined, sms: b.sms === true }));
  });

  // ------------------------------------------------ incidents (admin)
  r.get('/api/admin/incidents', async (req, res, ctx) => {
    requireRole(ctx, ...ADMIN); res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, { incidents: await inc.listIncidents(), checks: await inc.recentChecks({ hours: 24 }), threshold_5xx: Math.max(1, Number(process.env.INCIDENT_5XX_THRESHOLD) || 20), recovery_checks: inc.RECOVERY_CHECKS });
  });
  r.get('/api/admin/incidents/:id', async (req, res, ctx, p) => { requireRole(ctx, ...ADMIN); sendJson(res, 200, await inc.getIncident(p.id)); });
  r.patch('/api/admin/incidents/:id', async (req, res, ctx, p) => {
    const a = requireRole(ctx, ...ADMIN); const b = await readJson(req);
    const out = await inc.updateIncident(p.id, { root_cause: b.root_cause, notes: b.notes, resolve: !!b.resolve }, a);
    await audit(a.id, `admin:${a.id}`, b.resolve ? 'incident.resolved' : 'incident.updated', p.id, clientIp(req), {});
    sendJson(res, 200, out);
  });
  r.post('/api/admin/incidents/check', async (req, res, ctx) => {
    const a = requireRole(ctx, ...ADMIN); await rateLimit(`incident-check:${a.id}`, 20, 3600_000);
    sendJson(res, 200, await inc.monitorTick({ source: 'admin' }));
  });
  r.get('/api/admin/system-health', async (req, res, ctx) => { requireRole(ctx, ...ADMIN); res.setHeader('Cache-Control', 'no-store'); sendJson(res, 200, await inc.systemHealth()); });
  r.get('/api/admin/readiness', async (req, res, ctx) => { requireRole(ctx, ...ADMIN); res.setHeader('Cache-Control', 'no-store'); sendJson(res, 200, await inc.readinessReport()); });

  // ------------------------------------------------ emergency maintenance link (admin sign-in + explicit POST)
  r.post('/api/admin/emergency/preview', async (req, res, ctx) => {
    requireRole(ctx, ...ADMIN); const b = await readJson(req);
    sendJson(res, 200, await inc.previewEmergency(String(b.token || '')));
  });
  r.post('/api/admin/emergency/maintenance', async (req, res, ctx) => {
    const a = requireRole(ctx, ...ADMIN); await rateLimit(`emergency-use:${a.id}`, 10, 3600_000);
    const b = await readJson(req);
    if (b.confirm !== true) throw bad('Confirmation required');
    sendJson(res, 200, await inc.useEmergency(String(b.token || ''), a, clientIp(req)));
  });

  // ------------------------------------------------ monitor (GitHub Actions OIDC, incident-monitor.yml)
  r.post('/api/incidents/monitor', async (req, res) => {
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('Bearer ')) throw new HttpError(401, 'monitor_unauthorized', 'The incident monitor needs a GitHub Actions identity token.');
    try { await verifyGithubOidc(auth.slice(7), { audience: MONITOR_AUDIENCE, repository: REPO(), workflowPath: '.github/workflows/incident-monitor.yml', ref: REF() }); }
    catch (e) { throw new HttpError(401, 'monitor_unauthorized', `GitHub Actions identity rejected (${e.message}).`); }
    await rateLimit('incident-monitor', 120, 3600_000);
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, await inc.monitorTick({ source: 'monitor' }));
  });
}
