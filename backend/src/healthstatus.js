// Admin → API Health: one honest status per component. Basic checks never run a generation on a paid AI model:
// the database is a SELECT 1, model endpoints are a GET /models (or /health) that costs no tokens, and the internal
// fallback's generation test is shown from its stored evidence. The full AI diagnostic (real generations) runs only
// when an administrator asks for it.
//
// Every status is one of: operational · configured · running · not_configured · not_running · not_verified · error
// ("operational" only with fresh evidence of a real connection; a configured key alone is "configured").
import { one, all, now } from './db.js';
import { config, VERSIONS } from './config.js';
import { supabaseConfigured } from './supabase.js';
import { mailConfigured } from './mail.js';
import { featureConfigStatus } from './featurestatus.js';

const WORKER_FRESH_MS = 3 * 60_000;            // a polling worker is "running" if it asked for work within 3 minutes
const PUMP_FRESH_MS = 30 * 60_000;              // the scheduled pump runs every 10 minutes (GitHub may delay it)
const SEEN_WRITE_EVERY_MS = 60_000;
const LAST_OK_KEY = 'health.last_ok';

// ---------------------------------------------------------------- worker heartbeats (from their real polls)
const seenWritten = new Map();
/** Record that a worker (voice_worker / meet_agent) polled the API. At most one write per minute per instance. */
export async function workerSeen(kind) {
  const t = now();
  if (t - (seenWritten.get(kind) || 0) < SEEN_WRITE_EVERY_MS) return;
  seenWritten.set(kind, t);
  await (await import('./db.js')).run(`INSERT INTO platform_settings (key,value,updated_by,updated_at) VALUES (?,?, 'worker', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, `worker.${kind}.seen`, String(t), t).catch(() => {});
}
export const resetWorkerSeen = () => seenWritten.clear();
const setting = async (key) => one('SELECT value, updated_at FROM platform_settings WHERE key = ?', key).catch(() => null);

const ago = (ms) => { if (ms == null) return null; const s = Math.round(ms / 1000); return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };
const item = (id, name, group, status, detail, extra = {}) => ({ id, name, group, status, detail, ...extra });

async function timed(fn) { const t0 = performance.now(); try { const v = await fn(); return { ok: true, v, ms: Math.round(performance.now() - t0) }; } catch (e) { return { ok: false, e, ms: Math.round(performance.now() - t0) }; } }

async function databaseItem() {
  const r = await timed(() => one('SELECT 1 AS x'));
  if (r.ok) return item('database', 'Database', 'core', 'operational', `SELECT 1 answered in ${r.ms} ms`, { latency_ms: r.ms });
  const nc = r.e?.code === 'database_not_configured';
  return item('database', 'Database', 'core', nc ? 'not_configured' : 'error', nc ? 'No database is configured' : `Query failed: ${String(r.e?.message || r.e).slice(0, 200)}`, { latency_ms: r.ms });
}

async function authItem() {
  if (!supabaseConfigured()) return item('auth', 'Authentication (Supabase)', 'core', 'not_configured', 'SUPABASE_URL / publishable key are not set');
  // Supabase Auth's public health endpoint: free, no user data, no secret beyond the publishable key.
  const r = await timed(async () => {
    const res = await fetch(`${config.supabase.url.replace(/\/$/, '')}/auth/v1/health`, { headers: { apikey: config.supabase.publishableKey }, signal: AbortSignal.timeout(5000) });
    return res.status;
  });
  if (r.ok && r.v === 200) return item('auth', 'Authentication (Supabase)', 'core', 'operational', `Supabase Auth health answered 200 in ${r.ms} ms`, { latency_ms: r.ms });
  return item('auth', 'Authentication (Supabase)', 'core', 'error', r.ok ? `Supabase Auth health answered HTTP ${r.v}` : `Supabase Auth not reachable: ${r.e?.name || 'error'}`, { latency_ms: r.ms });
}

async function modelItems() {
  const { listModels } = await import('./models.js');
  const { upstreamHealth } = await import('./providers/index.js');
  const { catalogModel } = await import('./catalog.js');
  const out = []; const seen = new Set();
  for (const m of await listModels()) {
    if (seen.has(m.family) || m.id === 'gaga-1.5') continue;
    seen.add(m.family);
    const h = await upstreamHealth(m).catch((e) => ({ configured: true, reachable: false, error: e.name }));   // GET /models or /health: no tokens
    const name = catalogModel(m.id)?.display_name || m.name || m.id;
    const st = !h.configured ? 'not_configured' : h.reachable ? 'operational' : 'error';
    out.push(item(`model:${m.id}`, `AI model: ${name}`, 'ai', st,
      !h.configured ? 'No serving endpoint is configured' : h.reachable ? `Endpoint answered (${h.status || 'ok'}) — reachability check, no generation` : `Endpoint not reachable${h.error ? ` (${h.error})` : h.status ? ` (${h.status})` : ''}`));
  }
  return out;
}

async function fallbackItem() {
  const { getModel } = await import('./models.js');
  const { upstreamFor } = await import('./providers/index.js');
  const m = await getModel('gaga-1.5').catch(() => null);
  if (!m || !upstreamFor(m)) return item('fallback', 'Internal fallback model', 'ai', 'not_configured', 'No internal fallback is configured');
  const row = await one("SELECT verified_detail FROM model_registry WHERE model_id = 'gaga-1.5'").catch(() => null);
  let last = null; try { last = row?.verified_detail ? JSON.parse(row.verified_detail) : null; } catch { last = null; }
  if (!last?.at) return item('fallback', 'Internal fallback model', 'ai', 'not_verified', 'Configured; no generation test recorded yet (run the full AI diagnostic)');
  const age = now() - last.at;
  const st = !last.ok ? 'error' : age > 24 * 3600_000 ? 'not_verified' : 'operational';
  return item('fallback', 'Internal fallback model', 'ai', st,
    last.ok ? `Last generation test passed ${ago(age)} (${last.ms} ms)${st === 'not_verified' ? ' — older than 24 h' : ''}` : `Last generation test failed ${ago(age)}: ${last.error || 'wrong reply'}`,
    { checked_at: last.at });
}

function planStatus(p) { return p.ready_on_server ? 'configured' : 'not_configured'; }
const missingOf = (p) => Object.entries(p.variables).filter(([, v]) => v === 'missing').map(([k]) => k);

async function featureItems() {
  const f = featureConfigStatus();
  const voiceSeen = await setting('worker.voice_worker.seen');
  const meetSeen = await setting('worker.meet_agent.seen');
  const t = now();
  const workerState = (row) => (row ? (t - Number(row.value) < WORKER_FRESH_MS ? 'running' : 'not_running') : 'not_running');
  const out = [];

  // Plan A — Voice Rooms: LiveKit + voice worker.
  const a = f.plan_a_voice_rooms; const aw = workerState(voiceSeen);
  const aMissing = missingOf(a);
  const lk = aMissing.length ? null : await (await import('./routes/voicerooms.js')).livekitProbe().catch(() => null);
  const lkBad = lk && lk.state !== 'connected';
  out.push(item('voice_rooms', 'Voice Rooms (Plan A)', 'features',
    aMissing.length ? 'not_configured' : lkBad ? 'error' : aw === 'running' ? 'running' : 'not_running',
    aMissing.length ? `Missing: ${aMissing.join(', ')}` : lkBad ? lk.detail : aw === 'running' ? `Room server connected; voice worker polled ${ago(t - Number(voiceSeen.value))}. A real two-person room has not been verified here.` : `Room server connected, but no voice worker has polled ${voiceSeen ? `since ${ago(t - Number(voiceSeen.value))}` : 'yet'}`,
    { missing: aMissing, livekit_url_is_wss: a.livekit_url_is_wss, livekit: lk ? lk.state : 'not_checked' }));
  // Plan B — Google Meet agent: MEET_BOT_KEY + meet-agent worker on the owner's machine.
  const b = f.plan_b_meet_agent; const bw = workerState(meetSeen); const bMissing = missingOf(b);
  out.push(item('meet_agent', 'Google Meet agent (Plan B)', 'features',
    bMissing.length ? 'not_configured' : bw === 'running' ? 'running' : 'not_running',
    bMissing.length ? `Missing: ${bMissing.join(', ')}` : bw === 'running' ? `Configured; Meet agent worker polled ${ago(t - Number(meetSeen.value))}. No real Meet call verified here.` : `Configured, but no Meet agent worker has polled ${meetSeen ? `since ${ago(t - Number(meetSeen.value))}` : 'yet'}`,
    { missing: bMissing }));
  // Plan C — agent panel + audio bridge: runs inside the API (no worker), uses the speech/model keys.
  const c = f.plan_c_panel_audio_bridge; const cMissing = missingOf(c);
  out.push(item('agent_panel', 'Multi-agent panel & audio bridge (Plan C)', 'features', cMissing.length ? 'not_configured' : 'configured',
    cMissing.length ? `Missing: ${cMissing.join(', ')}` : 'Speech-to-text, voice and model keys are configured. Real speech round-trip not verified by this check.',
    { missing: cMissing }));
  // Outgoing mail: configuration only here; SMTP sign-in is checked by the pump workflow / test email.
  out.push(item('mail', 'Outgoing email', 'features', mailConfigured() ? 'configured' : 'not_configured',
    mailConfigured() ? `Transport ${config.mail.transport}. Configured is not the same as working — use Maintenance → Send a test email or the pump's mail check.` : 'No mail transport configured'));
  return out;
}

async function workerItems() {
  const t = now(); const out = [];
  const pumpRow = await setting('maintenance.pump');
  out.push(item('worker:mail_pump', 'Maintenance email pump (GitHub Actions, every 10 min)', 'workers',
    pumpRow ? (t - pumpRow.updated_at < PUMP_FRESH_MS ? 'running' : 'not_running') : 'not_verified',
    pumpRow ? `Last pump ${ago(t - pumpRow.updated_at)}` : 'No pump run recorded yet', { last_seen_at: pumpRow?.updated_at ?? null }));
  const lt = await one("SELECT MAX(COALESCE(finished_at, last_progress_at, claimed_at)) AS at FROM loadtest_runs WHERE claimed_at IS NOT NULL").catch(() => null);
  out.push(item('worker:load_test', 'Load-test runner (GitHub Actions, on demand)', 'workers', lt?.at ? 'configured' : 'not_verified',
    lt?.at ? `Last runner report ${ago(t - lt.at)}. Runs only when a test is started.` : 'No load-test run reported yet. Runs only when a test is started.', { last_seen_at: lt?.at ?? null }));
  const gpu = await one('SELECT COUNT(*) AS n, MAX(last_seen_at) AS at FROM gpu_workers').catch(() => null);
  const gpuOnline = await one('SELECT COUNT(*) AS n FROM gpu_workers WHERE last_seen_at > ?', t - 120_000).catch(() => null);
  out.push(item('worker:gpu', 'GPU / media workers', 'workers', !gpu?.n ? 'not_configured' : gpuOnline?.n ? 'running' : 'not_running',
    !gpu?.n ? 'No GPU worker has ever registered' : gpuOnline?.n ? `${gpuOnline.n} online` : `None online (last seen ${ago(t - gpu.at)})`));
  return out;
}

/** The whole dashboard. Lightweight: no generation on a paid model. */
export async function healthOverview() {
  const started = now();
  const core = [item('api', 'Application / API', 'core', 'operational', `Answering (version ${VERSIONS.backend}, ${config.serverless ? 'serverless' : 'server'})`, { build_id: config.buildId || null })];
  const [db, auth] = await Promise.all([databaseItem(), authItem()]);
  core.push(db, auth);
  const dbOk = db.status === 'operational';
  const ai = dbOk ? [...await modelItems().catch((e) => [item('models', 'AI models', 'ai', 'error', `Check failed: ${e.message}`)]), await fallbackItem().catch((e) => item('fallback', 'Internal fallback model', 'ai', 'error', e.message))] : [];
  const features = dbOk ? await featureItems() : [];
  const workers = dbOk ? await workerItems() : [];
  const items = [...core, ...ai, ...features, ...workers];
  const failing = items.filter((x) => x.status === 'error');
  const coreOk = core.every((x) => x.status === 'operational');
  const { run } = await import('./db.js');
  if (coreOk && dbOk) {
    await run(`INSERT INTO platform_settings (key,value,updated_by,updated_at) VALUES (?,?,'system',?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, LAST_OK_KEY, String(started), started).catch(() => {});
  }
  const lastOk = coreOk ? started : Number((await setting(LAST_OK_KEY))?.value || 0) || null;
  return { checked_at: started, overall: !coreOk ? 'error' : failing.length ? 'degraded' : 'ok', last_successful_check_at: lastOk,
    errors: failing.map((x) => ({ id: x.id, name: x.name, detail: x.detail })), items,
    note: 'Basic checks run no AI generation. "Configured" means the settings exist; it is not proof the service works. The full AI diagnostic runs real generations (small cost) and is started only by an administrator.' };
}

/** Full AI diagnostic: real generation tests (the fallback's text + image check). Admin-triggered only. */
export async function fullAiDiagnostic() {
  const { fallbackProbe } = await import('./routes/modelrouter.js');
  const fb = await fallbackProbe({ force: true }).catch((e) => ({ configured: false, ok: false, error: e.message }));
  return { ran_at: now(), fallback: fb };
}
