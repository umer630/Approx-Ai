// Admin: model router (Lala 3.5 temporary default, Nick 4.8 transformation, fallback, Ollama gateway diagnostics).
import { one, all, run, now, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, clientIp, HttpError } from '../http.js';
import { requireRole } from '../security.js';
import { overview, advance, healthTick, registryUpsert, LALA } from '../transform.js';
import { lalaHealth, ollamaRun, lalaConfig, resetLalaHealthCache } from '../providers/ollama.js';
import { config } from '../config.js';
import { upstreamFor, upstreamHealth, streamCompletion } from '../providers/index.js';
import { getModel } from '../models.js';

/** Gaga 1.5 (internal emergency fallback) — admin diagnostics only. */
async function gagaStatus(lala) {
  const m = await getModel('gaga-1.5');
  if (!m) return { state: 'NOT_REGISTERED' };
  const up = upstreamFor(m);
  if (!up) return { state: 'NOT_CONFIGURED', detail: 'GAGA_API_KEY / GEMINI_API_KEY is not set on the server' };
  const h = await upstreamHealth(m);
  const state = m.available === 0 ? 'DISABLED' : lala.ok ? 'DISQUALIFIED' : h.reachable ? 'ACTIVE_FALLBACK' : 'UNREACHABLE';
  return { state, reachable: !!h.reachable, upstream_model: up.name,
    detail: state === 'DISQUALIFIED' ? 'Lala 3.5 is healthy — Gaga 1.5 is not used' : state === 'ACTIVE_FALLBACK' ? 'Lala 3.5 is unavailable — Gaga 1.5 answers ordinary traffic' : h.status || '' };
}

const TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,100}(:[A-Za-z0-9._-]{1,60})?$/;
let lastTick = 0;
/** Opportunistic health tick (at most once a minute) — recovery checks without a frequent cron. */
export async function maybeTick() {
  if (Date.now() - lastTick < 60_000) return;
  lastTick = Date.now();
  try { await healthTick(); } catch { /* never break the caller */ }
}

export function registerModelRouterRoutes(r) {
  r.get('/api/admin/model-router', async (req, res, ctx) => {
    requireRole(ctx, 'admin', 'superadmin');
    const lala = await lalaHealth();
    const c = await lalaConfig();
    // Gateway candidates: connected devices of administrators (the agent reports their Ollama status).
    const devices = await all(`SELECT d.id, d.name, d.hostname, d.platform, d.last_seen_at, d.ollama_status, d.ollama_checked_at, u.email owner
      FROM devices d JOIN users u ON u.id = d.user_id WHERE d.status = 'connected' AND u.role IN ('admin','superadmin') ORDER BY d.last_seen_at DESC`);
    sendJson(res, 200, {
      ...(await overview()),
      lala: { ...lala, direct_url_configured: !!c.direct, gateway_device_id: c.device?.id || null },
      gaga: await gagaStatus(lala),
      fallback_order: ['nick-4.8', 'hike-6.5', 'fab (granted accounts only)', 'lala-3.5', 'gaga-1.5'],
      gateways: devices.map((d) => ({ id: d.id, name: d.name, hostname: d.hostname, platform: d.platform, owner: d.owner,
        online: !!d.last_seen_at && now() - d.last_seen_at < 45_000, ollama: d.ollama_status ? JSON.parse(d.ollama_status) : null, ollama_checked_at: d.ollama_checked_at })),
      recent_jobs: await all('SELECT id, op, model_tag, status, error, length(text) chars, created_at, started_at, finished_at FROM inference_jobs ORDER BY created_at DESC LIMIT 10'),
    });
  });

  // Map Lala 3.5 to an installed Ollama tag on a gateway device (or direct mode). The tag must be one Ollama reports.
  r.post('/api/admin/model-router/lala', async (req, res, ctx) => {
    const admin = requireRole(ctx, 'superadmin', 'admin');
    const b = await readJson(req);
    const tag = String(b.model_tag || '').trim();
    if (!TAG_RE.test(tag)) throw bad('model_tag must be an Ollama tag such as llama3.2:3b');
    let deviceId = null;
    if (b.device_id) {
      const d = await one(`SELECT d.* FROM devices d JOIN users u ON u.id = d.user_id WHERE d.id = ? AND d.status = 'connected' AND u.role IN ('admin','superadmin')`, String(b.device_id));
      if (!d) throw notFound('Gateway device not found (it must be a connected device of an administrator)');
      const tags = d.ollama_status ? (JSON.parse(d.ollama_status).tags || []).map((x) => x.name) : [];
      if (!tags.includes(tag)) throw new HttpError(409, 'tag_not_installed', `${tag} is not installed on ${d.name} (installed: ${tags.join(', ') || 'none reported'})`);
      deviceId = d.id;
    } else if (!(process.env.APPROX_OLLAMA_URL)) throw bad('device_id is required (APPROX_OLLAMA_URL is not set on this server)');
    await registryUpsert(LALA, { model_tag: tag, gateway_device_id: deviceId, provider: 'ollama', fallback_enabled: 1 });
    resetLalaHealthCache();
    await audit(admin.id, admin.id, 'model.lala_mapped', LALA, clientIp(req), { model_tag: tag, device_id: deviceId });
    sendJson(res, 200, { status: 'mapped', health: await lalaHealth() });
  });

  // Real tests against Ollama: non-streaming chat, streaming chat (deltas counted), load and unload.
  r.post('/api/admin/model-router/lala/test', async (req, res, ctx) => {
    requireRole(ctx, 'admin', 'superadmin');
    const b = await readJson(req);
    if (b.op === 'gaga') {
      // Real check of the internal fallback (admin only): exact reply from the hosted model.
      const t0 = Date.now(); const m = await getModel('gaga-1.5');
      try {
        if (!m || !upstreamFor(m)) throw new HttpError(503, 'not_configured', 'Gaga 1.5 has no server key configured');
        const out = await streamCompletion({ model: m, mode: 'low', messages: [{ role: 'user', content: 'Reply exactly with: GAGA_15_OK' }] });
        const ok = out.text.includes('GAGA_15_OK');
        return sendJson(res, 200, { ok, op: 'gaga', ms: Date.now() - t0, text: out.text.slice(0, 300), ...(ok ? {} : { error: { code: 'unexpected_reply', status: 200, message: 'Unexpected reply' } }) });
      } catch (e) { return sendJson(res, 200, { ok: false, op: 'gaga', ms: Date.now() - t0, error: { code: e.code || 'error', status: e.status || 500, message: e.message } }); }
    }
    if (b.op === 'verify') {
      // Real check: the exact reply can only come from a model that actually ran on the gateway's Ollama.
      const t0 = Date.now(); const c = await lalaConfig();
      try {
        const out = await ollamaRun({ op: 'chat', messages: [{ role: 'user', content: 'Reply exactly with: LALA_35_OLLAMA_OK' }], params: { max_tokens: 20, temperature: 0 } });
        const ok = out.text.includes('LALA_35_OLLAMA_OK');
        const detail = JSON.stringify({ ok, model_tag: c.model_tag, device: c.device?.name || (c.direct ? 'direct' : null), ollama_version: c.report?.version || null, ms: Date.now() - t0, reply: out.text.slice(0, 200) });
        await run('UPDATE model_registry SET verified_at = ?, verified_detail = ? WHERE model_id = ?', ok ? now() : null, detail, LALA);
        resetLalaHealthCache();
        return sendJson(res, 200, { ok, op: 'verify', ms: Date.now() - t0, text: out.text.slice(0, 500), model_tag: c.model_tag, device: c.device?.name || null, ollama_version: c.report?.version || null,
          ...(ok ? {} : { error: { code: 'unexpected_reply', status: 200, message: 'Ollama answered, but not with LALA_35_OLLAMA_OK — the mapped model may not follow instructions.' } }) });
      } catch (e) {
        await run('UPDATE model_registry SET verified_at = NULL, verified_detail = ? WHERE model_id = ?', JSON.stringify({ ok: false, error: e.code || e.message }), LALA);
        resetLalaHealthCache();
        return sendJson(res, 200, { ok: false, op: 'verify', ms: Date.now() - t0, error: { code: e.code || 'error', status: e.status || 500, message: e.message } });
      }
    }
    const op = ['chat', 'stream', 'load', 'unload'].includes(b.op) ? b.op : 'chat';
    const t0 = Date.now();
    let deltas = 0;
    try {
      const out = await ollamaRun({ op: op === 'stream' ? 'chat' : op, messages: [{ role: 'user', content: String(b.prompt || 'Reply with one short sentence: what is 2+2?').slice(0, 500) }],
        params: { max_tokens: 64, temperature: 0.2 }, onDelta: op === 'stream' ? () => { deltas++; } : undefined });
      sendJson(res, 200, { ok: true, op, ms: Date.now() - t0, text: out.text.slice(0, 2000), deltas: op === 'stream' ? deltas : undefined, usage: out.usage });
    } catch (e) {
      sendJson(res, 200, { ok: false, op, ms: Date.now() - t0, error: { code: e.code || 'error', status: e.status || 500, message: e.message } });
    }
  });

  r.post('/api/admin/model-router/advance', async (req, res, ctx) => {
    const admin = requireRole(ctx, 'superadmin', 'admin');
    const s = await advance(admin.email || admin.id);
    sendJson(res, 200, { state: s.state, gate_error: s.gate_error });
  });
  r.post('/api/admin/model-router/health', async (req, res, ctx) => {
    requireRole(ctx, 'admin', 'superadmin');
    const s = await healthTick();
    sendJson(res, 200, { state: s.state, fallback_active: !!s.fallback_active, nick_health: s.nick_health });
  });
}

export { config };
