import zlib from 'node:zlib';
// Admin: model router (Lala 3.5 temporary default, Nick 4.8 transformation, fallback, Ollama gateway diagnostics).
import { one, all, run, now, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, clientIp, HttpError } from '../http.js';
import { requireRole } from '../security.js';
import { overview, advance, healthTick, registryUpsert, LALA } from '../transform.js';
import { lalaHealth, ollamaRun, lalaConfig, resetLalaHealthCache } from '../providers/ollama.js';
import { config } from '../config.js';
import { upstreamFor, upstreamHealth, streamCompletion } from '../providers/index.js';
import { getModel, modelStatus, fallbackChain, listModels } from '../models.js';
import { catalogModel, REGISTRY_FIELDS, TRAINING_STATUSES, RUNTIME_TYPES } from '../catalog.js';

/**
 * Real fallback probe: one exact-reply generation (plus one image check) through the internal fallback. From the public
 * /api/health it runs at most once per 12 hours across instances (enough to keep the "image understanding" evidence
 * under its 24-hour freshness limit) — basic health must not keep calling a paid model. Admin → API Health → "Run full
 * AI diagnostic" forces one (rate-limited there). Public output is only { configured, ok, latency_ms, checked_at, serving } — no model
 * name, provider or key. Evidence is stored in model_registry (gaga-1.5 row).
 */
/** A 32×32 solid red PNG (built here, no files). */
function redSquarePng() {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return (~c) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td)); return Buffer.concat([len, td, cr]); };
  const w = 32; const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(w, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * w); for (let y = 0; y < w; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) raw.set([230, 20, 20], y * (w * 3 + 1) + 1 + x * 3); }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
export const FALLBACK_PROBE_EVERY_MS = 12 * 3600_000;
export async function fallbackProbe({ force = false } = {}) {
  const m = await getModel('gaga-1.5');
  const up = m ? upstreamFor(m) : null;
  if (!up) return { configured: false, ok: false };
  const row = await one("SELECT verified_at, verified_detail, last_health_check FROM model_registry WHERE model_id = 'gaga-1.5'");
  let last = null; try { last = row?.verified_detail ? JSON.parse(row.verified_detail) : null; } catch { last = null; }
  if (force || !row?.last_health_check || Date.now() - row.last_health_check > FALLBACK_PROBE_EVERY_MS) {
    await registryUpsert('gaga-1.5', { display_name: 'Gaga 1.5', provider: 'external', last_health_check: Date.now() });   // claim the slot first
    // One retry: a single slow or failed call (e.g. the first one after a cold start) must not mark the fallback
    // unhealthy for the next 10 minutes. Both attempts failing is a real failure.
    for (let attempt = 1; attempt <= 2; attempt++) {
      const t0 = Date.now();
      try {
        const out = await streamCompletion({ model: m, mode: 'low', messages: [{ role: 'user', content: 'Reply exactly with: GAGA_15_OK' }] });
        last = { ok: out.text.includes('GAGA_15_OK'), ms: Date.now() - t0, at: Date.now(), attempts: attempt };
      } catch (e) { last = { ok: false, ms: Date.now() - t0, at: Date.now(), error: e.code || 'error', attempts: attempt }; }
      if (last.ok) break;
      if (attempt === 1) await new Promise((r) => setTimeout(r, 1000));
    }
    // Real image check: a generated red square; the model must name the colour (it can only if it sees the pixels).
    if (last.ok) {
      const tv = Date.now();
      try {
        const img = `data:image/png;base64,${redSquarePng().toString('base64')}`;
        const v = await streamCompletion({ model: m, mode: 'low', messages: [{ role: 'user', content: [{ type: 'text', text: 'What colour is this image? Answer with one word.' }, { type: 'image_url', image_url: { url: img } }] }] });
        last.vision = { ok: /\bred\b/i.test(v.text), ms: Date.now() - tv };
      } catch (e) { last.vision = { ok: false, ms: Date.now() - tv, error: e.code || 'error' }; }
    }
    await registryUpsert('gaga-1.5', { verified_at: last.ok ? last.at : null, verified_detail: JSON.stringify(last), health_status: last.ok ? 'healthy' : 'unhealthy', status: last.ok ? 'available' : 'unavailable' });
  }
  const lala = await lalaHealth().catch(() => ({ ok: false }));
  return { configured: true, ok: !!last?.ok, latency_ms: last?.ms ?? null, checked_at: last?.at ?? null, serving: !!last?.ok && !lala.ok, image_understanding: !!last?.vision?.ok };
}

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
    await run("UPDATE model_registry SET verified_at = NULL, verified_detail = NULL WHERE model_id = ?", LALA);   // a new mapping needs a new real check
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

// ---------------------------------------------------------------- model registry management (admin)
// Add / edit / remove registry entries. Web and Android render whatever /api/models returns, so a change here shows up
// in both apps on their next model-list request — no app or UI code change. Secrets are never stored here: an
// admin-added model's endpoint and key come from server environment variables (APPROX_MODEL_<ID>_URL / _KEY / _NAME).

const ID_RE = /^[a-z0-9][a-z0-9.-]{1,40}$/;
const TIERS = ['default', 'advanced', 'premium', 'restricted'];
const ACCESS = ['standard', 'advanced', 'restricted'];
function registryPatch(b) {
  const meta = {};
  if (b.description !== undefined) meta.description = String(b.description).slice(0, 300);
  if (b.training_status !== undefined) { if (!TRAINING_STATUSES.includes(b.training_status)) throw bad(`training_status must be one of ${TRAINING_STATUSES.join(', ')}`); meta.training_status = b.training_status; }
  if (b.runtime_type !== undefined) { if (!RUNTIME_TYPES.includes(b.runtime_type)) throw bad(`runtime_type must be one of ${RUNTIME_TYPES.join(', ')}`); meta.runtime_type = b.runtime_type; }
  for (const k of ['selector_visibility', 'router_enabled']) if (b[k] !== undefined) meta[k] = !!b[k];
  if (b.fallback_priority !== undefined) meta.fallback_priority = b.fallback_priority === null || b.fallback_priority === '' ? null : Math.max(1, Math.min(999, Math.round(Number(b.fallback_priority)) || 0)) || null;
  if (b.access !== undefined) { if (!ACCESS.includes(b.access)) throw bad(`access must be one of ${ACCESS.join(', ')}`); meta.access = b.access; }
  if (b.role !== undefined) meta.role = b.role ? String(b.role).toLowerCase().replace(/[^a-z-]/g, '').slice(0, 40) : undefined;
  if (b.capabilities !== undefined) meta.capabilities = (Array.isArray(b.capabilities) ? b.capabilities : String(b.capabilities).split(',')).map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, 20);
  return meta;
}
async function registryView() {
  await listModels();   // refresh the in-memory registry
  const rows = await all('SELECT id, name, tier, enabled, available, source, meta FROM models ORDER BY rowid');
  return Promise.all(rows.map(async (r) => {
    const c = catalogModel(r.id) || {};
    const st = await modelStatus({ ...r, family: c.family || r.id }).catch((e) => ({ status: 'unknown', reason: e.message }));
    const ENV = r.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    return { id: r.id, display_name: r.name, source: r.source || 'catalog', tier: r.tier, enabled: !!r.enabled, available: r.available !== 0,
      description: c.description || '', training_status: c.training_status || null, runtime_type: c.runtime_type || null, selector_visibility: c.selector_visibility !== false,
      router_enabled: c.router_enabled !== false, fallback_priority: c.fallback_priority ?? null, access: c.access || null, role: c.role || null, capabilities: c.capabilities || [],
      status: st.status, status_reason: st.reason, inference_env: r.source === 'admin' ? `APPROX_MODEL_${ENV}_URL (+ _KEY, _NAME)` : null };
  }));
}

export function registerRegistryRoutes(r) {
  r.get('/api/admin/model-registry', async (req, res, ctx) => {
    requireRole(ctx, 'admin', 'superadmin');
    sendJson(res, 200, { models: await registryView(), fallback_chain: fallbackChain(), fields: REGISTRY_FIELDS, training_statuses: TRAINING_STATUSES, runtime_types: RUNTIME_TYPES });
  });
  r.post('/api/admin/model-registry', async (req, res, ctx) => {
    const a = requireRole(ctx, 'superadmin');
    const b = await readJson(req);
    const id = String(b.id || '').trim().toLowerCase();
    if (!ID_RE.test(id)) throw bad('id must look like nova-2.0 (lowercase letters, digits, dots, hyphens)');
    if (await one('SELECT id FROM models WHERE id = ?', id)) throw new HttpError(409, 'exists', `${id} is already in the registry`);
    const name = String(b.display_name || '').trim().slice(0, 40);
    if (name.length < 2) throw bad('display_name is required');
    const tier = TIERS.includes(b.tier) ? b.tier : 'default';
    const meta = registryPatch({ training_status: 'not_trained', runtime_type: 'openai-compatible', selector_visibility: true, router_enabled: true, ...b });
    await run("INSERT INTO models (id, name, family, tier, description, history_training_allowed, meta, source) VALUES (?,?,?,?,?,0,?,'admin')",
      id, name, id.split('-')[0], tier, meta.description || name, JSON.stringify(meta));
    await audit(a.id, a.id, 'admin.registry_add', id, clientIp(req), { name, tier });
    sendJson(res, 201, { model: (await registryView()).find((x) => x.id === id) });
  });
  r.patch('/api/admin/model-registry/:id', async (req, res, ctx, p) => {
    const a = requireRole(ctx, 'superadmin');
    const row = await one('SELECT * FROM models WHERE id = ?', p.id);
    if (!row) throw notFound('Model not found');
    const b = await readJson(req);
    let meta = {}; try { meta = JSON.parse(row.meta || '{}'); } catch { meta = {}; }
    const next = Object.fromEntries(Object.entries({ ...meta, ...registryPatch(b) }).filter(([, v]) => v !== undefined && v !== null));
    if (b.display_name !== undefined && row.source === 'admin') await run('UPDATE models SET name = ? WHERE id = ?', String(b.display_name).trim().slice(0, 40) || row.name, row.id);
    if (b.description !== undefined && row.source === 'admin') await run('UPDATE models SET description = ? WHERE id = ?', String(b.description).slice(0, 300) || row.description, row.id);
    if (b.tier !== undefined && TIERS.includes(b.tier) && row.source === 'admin') await run('UPDATE models SET tier = ? WHERE id = ?', b.tier, row.id);
    if (b.available !== undefined) await run('UPDATE models SET available = ? WHERE id = ?', b.available ? 1 : 0, row.id);
    await run('UPDATE models SET meta = ? WHERE id = ?', JSON.stringify(next), row.id);
    await audit(a.id, a.id, 'admin.registry_edit', row.id, clientIp(req), { fields: Object.keys(b).slice(0, 20) });
    sendJson(res, 200, { model: (await registryView()).find((x) => x.id === row.id) });
  });
  r.delete('/api/admin/model-registry/:id', async (req, res, ctx, p) => {
    const a = requireRole(ctx, 'superadmin');
    const row = await one('SELECT id, source FROM models WHERE id = ?', p.id);
    if (!row) throw notFound('Model not found');
    if (row.source !== 'admin') throw new HttpError(409, 'catalog_model', 'Built-in models cannot be removed — disable them or hide them from the selector instead');
    if ((await one('SELECT COUNT(*) n FROM chats WHERE model_id = ?', row.id)).n) {
      await run("UPDATE models SET enabled = 0, meta = json_set(meta, '$.selector_visibility', json('false')) WHERE id = ?", row.id);   // chats keep their history
    } else {
      await run('DELETE FROM model_access WHERE model_id = ?', row.id);
      await run('DELETE FROM models WHERE id = ?', row.id);
    }
    await audit(a.id, a.id, 'admin.registry_remove', row.id, clientIp(req));
    sendJson(res, 200, { status: 'removed' });
  });
  // Real test of any registry model through the normal provider path (short prompt, no user data).
  r.post('/api/admin/model-registry/:id/test', async (req, res, ctx, p) => {
    requireRole(ctx, 'admin', 'superadmin');
    const m = await getModel(p.id);
    if (!m) throw notFound('Model not found or disabled');
    const t0 = Date.now();
    try {
      const out = await streamCompletion({ model: m, mode: 'low', messages: [{ role: 'user', content: 'Reply with one short sentence: are you working?' }] });
      sendJson(res, 200, { ok: !!out.text.trim(), ms: Date.now() - t0, text: out.text.slice(0, 300) });
    } catch (e) { sendJson(res, 200, { ok: false, ms: Date.now() - t0, error: { code: e.code || 'error', status: e.status || 500, message: e.message } }); }
  });
}
