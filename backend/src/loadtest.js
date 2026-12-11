// Load & Performance Center (Phase 1). Load tests run with Grafana k6 inside GitHub Actions (.github/workflows/load-test.yml),
// never inside the app. The server only stores requests, enforces limits and keeps the measured results.
//
// Safety, enforced here (the dashboard only mirrors it):
//  • Targets: 'sandbox' = a throwaway copy of the backend started inside the GitHub runner (aggressive profiles belong
//    here or on staging); 'staging' = LOADTEST_STAGING_URL (must not be production); 'production' = small smoke/load
//    tests only, superadmin only, typed confirmation and an authorised time window.
//  • Hard caps per target on virtual users, duration and request rate, and a monthly request budget for real hosts.
//  • Abort thresholds (error rate, p95 latency) stop the run; the runner also stops when an admin cancels.
//  • Only Approx's own read-only endpoints are hit (no third-party APIs, no writes, no customer data, no email).
// Virtual users are simulated clients, never "users"; no capacity is claimed beyond what a passed run measured.
import crypto from 'node:crypto';
import { one, all, run, now } from './db.js';
import { HttpError, bad } from './http.js';
import { config } from './config.js';

export const PROFILES = {
  smoke: 'Smoke — 1–2 virtual users, checks everything answers',
  load: 'Normal load — ramp up, hold, ramp down',
  stress: 'Stress — four rising steps to the maximum',
  spike: 'Spike — sudden jump to the maximum and back, then recovery',
  soak: 'Soak / endurance — hold a steady load for a long time',
  breakpoint: 'Breakpoint — rise steadily until a threshold breaks',
};
const ALL = Object.keys(PROFILES);
export const LIMITS = {
  sandbox: { label: 'CI sandbox (a copy of the backend inside the GitHub runner)', max_vus: 300, max_duration_s: 1800, max_rps: 1000, abort_err_pct: 10, abort_p95_ms: 2000, profiles: ALL },
  staging: { label: 'Staging', max_vus: 200, max_duration_s: 1800, soak_max_duration_s: 3600, max_rps: 200, abort_err_pct: 5, abort_p95_ms: 3000, profiles: ALL },
  production: { label: 'Production (small tests only)', max_vus: 25, max_duration_s: 600, max_rps: 20, abort_err_pct: 2, abort_p95_ms: 1500, profiles: ['smoke', 'load'],
    max_window_s: 7200, confirm_phrase: 'RUN PRODUCTION TEST' },
};
export const MIN_DURATION_S = 30;
// The only paths a test requests: Approx's own read-only endpoints. /api/health is excluded (it can call an AI model),
// as is /api/maintenance (a visit can move the notice queue).
export const ENDPOINTS = [
  { name: 'page', path: '/', weight: 2 },
  { name: 'liveness', path: '/healthz', weight: 3 },
  { name: 'database', path: '/api/health/db', weight: 3 },
  { name: 'version', path: '/api/version', weight: 2 },
];
export const SANDBOX_URL = 'http://127.0.0.1:8080';
const QUEUE_TTL_MS = 24 * 3600_000;
const PROGRESS_STALE_MS = 10 * 60_000;
const env = (k) => (process.env[k] || '').trim();
export const monthlyBudget = () => Math.max(0, parseInt(env('LOADTEST_MONTHLY_REQUEST_BUDGET') || '200000', 10) || 0);

export function stagingUrl() {
  const u = env('LOADTEST_STAGING_URL'); if (!u) return null;
  try {
    const x = new URL(u); const prod = config.publicUrl ? new URL(config.publicUrl).host : 'approx-ai.vercel.app';
    if (x.protocol !== 'https:' || x.host === prod || x.host === 'approx-ai.vercel.app') return null;
    return x.origin;
  } catch { return null; }
}
export const productionUrl = () => (config.publicUrl || 'https://approx-ai.vercel.app').replace(/\/$/, '');

/** k6 'ramping-vus' stages for a profile; integer seconds that add up to the duration. Each stage has a readable name. */
export function stagesFor(profile, maxVus, durationS) {
  const D = durationS; const V = maxVus; const sec = (f) => Math.max(1, Math.round(D * f));
  const fit = (st) => { const sum = st.reduce((a, s) => a + s.duration_s, 0); st[st.length - 1].duration_s += D - sum; if (st[st.length - 1].duration_s < 1) throw bad('Duration is too short for this profile'); return st; };
  const S = (duration_s, target, name) => ({ duration_s, target, name });
  switch (profile) {
    case 'smoke': { const v = Math.min(V, 2); return fit([S(Math.min(10, sec(0.2)), v, `Start ${v} VU`), S(0, v, `Hold at ${v} VU`)]); }
    case 'load': return fit([S(sec(0.2), V, `Ramp up to ${V} VUs`), S(sec(0.6), V, `Hold at ${V} VUs`), S(0, 0, 'Ramp down')]);
    case 'stress': {
      const st = []; const step = 0.9 / 4;
      for (let i = 1; i <= 4; i++) { const t = Math.max(1, Math.round((V * i) / 4)); st.push(S(sec(step * 0.3), t, `Step ${i}: ramp to ${t} VUs`), S(sec(step * 0.7), t, `Step ${i}: hold at ${t} VUs`)); }
      st.push(S(0, 0, 'Ramp down')); return fit(st);
    }
    case 'spike': {
      const base = Math.max(1, Math.round(V * 0.1));
      return fit([S(sec(0.2), base, `Warm up to ${base} VUs`), S(Math.max(5, sec(0.05)), V, `Spike to ${V} VUs`), S(sec(0.15), V, `Hold spike at ${V} VUs`),
        S(Math.max(5, sec(0.05)), base, `Drop to ${base} VUs`), S(sec(0.35), base, 'Recovery'), S(0, 0, 'Ramp down')]);
    }
    case 'soak': return fit([S(sec(0.1), V, `Ramp up to ${V} VUs`), S(sec(0.85), V, `Hold at ${V} VUs`), S(0, 0, 'Ramp down')]);
    case 'breakpoint': return fit([S(0, V, `Rise steadily to ${V} VUs`)]);
    default: throw bad('Unknown test profile');
  }
}

const int = (v, name) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw bad(`${name} must be a whole number of at least 1`); return n; };

/** Validates a request against the target's hard limits. Returns the normalised run spec (throws 400 / 403 / 409). */
export function validateRequest(b, { role = 'admin' } = {}) {
  const target = b.target; const L = LIMITS[target];
  if (!L) throw bad('target must be sandbox, staging or production');
  const profile = String(b.profile || '');
  if (!PROFILES[profile]) throw bad('Unknown test profile');
  if (!L.profiles.includes(profile)) throw new HttpError(400, 'profile_not_allowed', `The ${profile} profile is not allowed on ${target}. Use staging or the sandbox for aggressive tests.`);
  const vus = int(b.vus, 'Virtual users'); const duration = int(b.duration_s, 'Duration');
  const maxDur = profile === 'soak' && L.soak_max_duration_s ? L.soak_max_duration_s : L.max_duration_s;
  if (vus > L.max_vus) throw new HttpError(400, 'over_limit', `At most ${L.max_vus} virtual users on ${target}.`);
  if (duration < MIN_DURATION_S || duration > maxDur) throw new HttpError(400, 'over_limit', `Duration must be ${MIN_DURATION_S}–${maxDur} seconds on ${target}.`);
  const rps = b.rps_cap == null ? Math.min(L.max_rps, Math.max(1, vus * 2)) : int(b.rps_cap, 'Request-rate cap');
  if (rps > L.max_rps) throw new HttpError(400, 'over_limit', `The request-rate cap on ${target} is at most ${L.max_rps} per second.`);
  let url; let windowStart = null; let windowEnd = null;
  if (target === 'sandbox') url = SANDBOX_URL;
  if (target === 'staging') { url = stagingUrl(); if (!url) throw new HttpError(409, 'staging_not_configured', 'No staging target is configured (LOADTEST_STAGING_URL, an https URL that is not production).'); }
  if (target === 'production') {
    if (role !== 'superadmin') throw new HttpError(403, 'superadmin_required', 'Only a superadmin can schedule a production test.');
    if (b.confirm !== L.confirm_phrase) throw new HttpError(400, 'confirmation_required', `Type ${L.confirm_phrase} to confirm a production test.`);
    windowStart = Number(b.window_start); windowEnd = Number(b.window_end);
    if (!Number.isFinite(windowStart) || !Number.isFinite(windowEnd)) throw bad('A production test needs an authorised time window (start and end).');
    if (windowStart < now() - 60_000 || windowStart > now() + 7 * 86400_000) throw bad('The window must start now or within the next 7 days.');
    if (windowEnd <= windowStart || windowEnd - windowStart > L.max_window_s * 1000) throw bad(`The window must be at most ${L.max_window_s / 3600} hours long.`);
    if (windowEnd - windowStart < duration * 1000) throw bad('The window is shorter than the test.');
    url = productionUrl();
  }
  const stages = stagesFor(profile, vus, duration);
  return { target, profile, url, vus, duration, rps, windowStart, windowEnd, stages,
    thresholds: { abort_err_pct: L.abort_err_pct, abort_p95_ms: L.abort_p95_ms, request_timeout_s: 10 }, budget: rps * duration };
}

const monthStart = () => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
/** Requests budgeted this month on real hosts (staging + production; the sandbox runs on GitHub's runner). Upper bound. */
export async function budgetUsed() {
  return (await one("SELECT COALESCE(SUM(CASE WHEN total_requests IS NOT NULL THEN total_requests ELSE request_budget END), 0) n FROM loadtest_runs WHERE target != 'sandbox' AND created_at >= ? AND status NOT IN ('cancelled','expired')", monthStart())).n;
}

export async function createRun(b, by, { role = 'admin' } = {}) {
  const s = validateRequest(b, { role });
  await expireStale();
  const active = await one("SELECT id, status FROM loadtest_runs WHERE status IN ('queued','running') LIMIT 1");
  if (active) throw new HttpError(409, 'test_in_progress', `Another test is ${active.status} (${active.id}). Wait for it or cancel it first.`);
  if (s.target !== 'sandbox') {
    const used = await budgetUsed(); const cap = monthlyBudget();
    if (used + s.budget > cap) throw new HttpError(409, 'budget_exceeded', `This test could send up to ${s.budget.toLocaleString('en')} requests; ${used.toLocaleString('en')} of this month's ${cap.toLocaleString('en')} are already budgeted.`);
  }
  const id = `lt_${crypto.randomBytes(8).toString('hex')}`;
  await run(`INSERT INTO loadtest_runs (id,target,target_url,profile,max_vus,duration_s,rps_cap,request_budget,thresholds,stages,status,requested_by,created_at,window_start,window_end)
    VALUES (?,?,?,?,?,?,?,?,?,?,'queued',?,?,?,?)`, id, s.target, s.url, s.profile, s.vus, s.duration, s.rps, s.budget, JSON.stringify(s.thresholds), JSON.stringify(s.stages), by, now(), s.windowStart, s.windowEnd);
  return getRun(id);
}

/** Queued runs past their window / day expire; running runs whose runner went quiet are marked failed (runner_lost). */
export async function expireStale() {
  const t = now();
  await run("UPDATE loadtest_runs SET status = 'expired', finished_at = ? WHERE status = 'queued' AND (created_at < ? OR (window_end IS NOT NULL AND window_end < ?))", t, t - QUEUE_TTL_MS, t);
  await run("UPDATE loadtest_runs SET status = 'failed', abort_reason = 'runner_lost: no progress from the runner for 10 minutes', finished_at = ? WHERE status = 'running' AND COALESCE(last_progress_at, claimed_at) < ?", t, t - PROGRESS_STALE_MS);
}

/** The runner asks for work. Returns the run spec to execute, or { run: null, reason }. */
export async function claimRun({ runId = null, sandboxRequest = null, runnerUrl = null, actor = 'github' } = {}) {
  await expireStale();
  if (await one("SELECT id FROM loadtest_runs WHERE status = 'running' LIMIT 1")) return { run: null, reason: 'another_test_running' };
  let r;
  if (sandboxRequest) {
    // A manual workflow run may request a SANDBOX test itself (it only loads the runner's own copy of the backend).
    if (sandboxRequest.target !== 'sandbox') throw new HttpError(403, 'admin_required', 'Only an administrator can request staging or production tests (Admin → Load & Performance).');
    r = await createRun(sandboxRequest, `github:${actor}`);
  } else if (runId) {
    r = await getRun(runId); if (!r) return { run: null, reason: 'not_found' };
  } else {
    r = await one("SELECT id FROM loadtest_runs WHERE status = 'queued' ORDER BY created_at LIMIT 1"); if (r) r = await getRun(r.id);
  }
  if (!r || r.status !== 'queued') return { run: null, reason: r ? `run_is_${r.status}` : 'nothing_queued' };
  if (r.target === 'production' && (now() < r.window_start || now() > r.window_end)) return { run: null, reason: 'outside_authorised_window' };
  if (r.target === 'staging' && r.target_url !== stagingUrl()) return { run: null, reason: 'staging_target_changed' };
  const c = await run("UPDATE loadtest_runs SET status = 'running', claimed_at = ?, started_at = ?, last_progress_at = ?, runner_url = ? WHERE id = ? AND status = 'queued'", now(), now(), now(), runnerUrl, r.id);
  if (!c.changes) return { run: null, reason: 'claimed_elsewhere' };
  const x = await getRun(r.id);
  return { run: { id: x.id, target: x.target, target_url: x.target_url, profile: x.profile, max_vus: x.max_vus, duration_s: x.duration_s, rps_cap: x.rps_cap,
    stages: x.stages, thresholds: x.thresholds, endpoints: ENDPOINTS } };
}

// ---- results: everything is coerced to numbers / short strings and size-capped before it is stored ----
const n = (v, d = null) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
const str = (v, max = 120) => (v == null ? null : String(v).replace(/[^\w .:/()%<>=+,'@-]/g, '').slice(0, max));
const CATS = ['server_5xx', 'maintenance_503', 'rate_limited_429', 'client_4xx', 'timeout', 'network', 'latency'];
const cleanBucket = (b) => ({ t: n(b.t), s: n(b.s), vus: n(b.vus, 0), rps: n(b.rps, 0), avg: n(b.avg), p95: n(b.p95), p99: n(b.p99), err: n(b.err, 0), n: n(b.n, 0), stage: str(b.stage, 80) });
export function cleanSeries(series) { return (Array.isArray(series) ? series : []).slice(-800).map(cleanBucket).filter((b) => b.t != null); }
function cleanSummary(x) {
  if (!x || typeof x !== 'object') return null;
  const eps = {}; for (const e of ENDPOINTS) { const v = x.endpoints?.[e.name]; if (v) eps[e.name] = { n: n(v.n, 0), err: n(v.err, 0), avg: n(v.avg), p95: n(v.p95) }; }
  const errors = {}; for (const c of CATS) if (n(x.errors?.[c])) errors[c] = n(x.errors[c]);
  return { requests: n(x.requests, 0), rps_avg: n(x.rps_avg, 0), rps_peak: n(x.rps_peak, 0), avg_ms: n(x.avg_ms), p95_ms: n(x.p95_ms), p99_ms: n(x.p99_ms),
    err_pct: n(x.err_pct, 0), max_vus: n(x.max_vus, 0), duration_s: n(x.duration_s, 0), thresholds_ok: !!x.thresholds_ok, k6_version: str(x.k6_version, 90), endpoints: eps, errors };
}
function cleanBreakpoint(x) {
  if (!x || !x.found) return null;
  return { found: true, at: n(x.at), offset_s: n(x.offset_s), stage: str(x.stage, 80), vus: n(x.vus), endpoint: ENDPOINTS.some((e) => e.name === x.endpoint) ? x.endpoint : null,
    path: ENDPOINTS.find((e) => e.name === x.endpoint)?.path || null, category: CATS.includes(x.category) ? x.category : 'latency', err_pct: n(x.err_pct), p95_ms: n(x.p95_ms), max_vus_ok: n(x.max_vus_ok) };
}
function cleanInfra(x) {
  if (!x || typeof x !== 'object' || !Array.isArray(x.samples)) return null;
  return { source: str(x.source, 60), note: str(x.note, 200), samples: x.samples.slice(-800).map((p) => ({ t: n(p.t), cpu_pct: n(p.cpu_pct), rss_mb: n(p.rss_mb) })).filter((p) => p.t != null) };
}

export async function recordProgress(id, body) {
  const r = await one('SELECT status, cancel_requested FROM loadtest_runs WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'not_found', 'No such load test.');
  if (r.status !== 'running') return { abort: true, reason: `run_is_${r.status}` };
  await run('UPDATE loadtest_runs SET series = ?, infra = COALESCE(?, infra), last_progress_at = ? WHERE id = ?', JSON.stringify(cleanSeries(body.series)),
    body.infra ? JSON.stringify(cleanInfra(body.infra)) : null, now(), id);
  return { abort: !!r.cancel_requested, reason: r.cancel_requested ? 'cancelled_by_admin' : null };
}

export async function recordResult(id, body) {
  const r = await one('SELECT * FROM loadtest_runs WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'not_found', 'No such load test.');
  if (r.status !== 'running') throw new HttpError(409, 'not_running', `This test is ${r.status}.`);
  const summary = cleanSummary(body.summary); const bp = cleanBreakpoint(body.breakpoint);
  let status = ['passed', 'failed', 'aborted'].includes(body.outcome) ? body.outcome : 'failed';
  if (status === 'passed' && (!summary || !summary.thresholds_ok || !summary.requests)) status = 'failed';   // never "passed" without measured, passing data
  const cancelled = r.cancel_requested && status === 'aborted';
  const maxOk = status === 'passed' ? summary.max_vus : bp?.max_vus_ok ?? null;
  await run(`UPDATE loadtest_runs SET status = ?, finished_at = ?, summary = ?, series = ?, breakpoint = ?, infra = COALESCE(?, infra), abort_reason = ?, max_vus_ok = ?, total_requests = ?, last_progress_at = ? WHERE id = ?`,
    cancelled ? 'cancelled' : status, now(), JSON.stringify(summary), JSON.stringify(cleanSeries(body.series)), bp ? JSON.stringify(bp) : null,
    body.infra ? JSON.stringify(cleanInfra(body.infra)) : null, cancelled ? 'cancelled_by_admin' : str(body.abort_reason, 200), maxOk, summary?.requests ?? null, now(), id);
  return getRun(id);
}

const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
export async function getRun(id, { full = true } = {}) {
  const r = await one('SELECT * FROM loadtest_runs WHERE id = ?', id); if (!r) return null;
  const o = { ...r, cancel_requested: !!r.cancel_requested, thresholds: parse(r.thresholds), stages: parse(r.stages), summary: parse(r.summary), breakpoint: parse(r.breakpoint),
    limits_label: LIMITS[r.target]?.label };
  if (full) { o.series = parse(r.series) || []; o.infra = parse(r.infra); } else { delete o.series; delete o.infra; }
  return o;
}

export async function cancelRun(id) {
  const r = await one('SELECT status FROM loadtest_runs WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'not_found', 'No such load test.');
  if (r.status === 'queued') await run("UPDATE loadtest_runs SET status = 'cancelled', finished_at = ?, abort_reason = 'cancelled_by_admin' WHERE id = ?", now(), id);
  else if (r.status === 'running') await run('UPDATE loadtest_runs SET cancel_requested = 1 WHERE id = ?', id);
  else throw new HttpError(409, 'not_active', `This test is already ${r.status}.`);
  return getRun(id);
}

/** Highest virtual-user level a run on each target held while every threshold passed — measured, never estimated. */
export async function capacity() {
  const out = {};
  for (const t of Object.keys(LIMITS)) {
    const r = await one("SELECT id, max_vus_ok, finished_at, profile FROM loadtest_runs WHERE target = ? AND max_vus_ok IS NOT NULL AND status IN ('passed','failed','aborted') ORDER BY max_vus_ok DESC, finished_at DESC LIMIT 1", t);
    out[t] = r ? { max_vus_ok: r.max_vus_ok, run_id: r.id, at: r.finished_at, profile: r.profile } : null;
  }
  return out;
}

export async function overview() {
  await expireStale();
  const runs = await all('SELECT id FROM loadtest_runs ORDER BY created_at DESC LIMIT 50');
  const list = await Promise.all(runs.map((r) => getRun(r.id, { full: false })));
  const activeRow = await one("SELECT id FROM loadtest_runs WHERE status IN ('running','queued') ORDER BY created_at DESC LIMIT 1");
  const lastRow = await one("SELECT id FROM loadtest_runs WHERE status IN ('passed','failed','aborted','cancelled') AND summary IS NOT NULL ORDER BY finished_at DESC LIMIT 1");
  const st = stagingUrl();
  return {
    profiles: PROFILES, limits: LIMITS, endpoints: ENDPOINTS, min_duration_s: MIN_DURATION_S,
    targets: { sandbox: { available: true, host: 'runner (127.0.0.1)' }, staging: { available: !!st, host: st ? new URL(st).host : null },
      production: { available: true, host: new URL(productionUrl()).host } },
    dispatch: { configured: !!env('LOADTEST_GITHUB_TOKEN'), workflow_url: `https://github.com/${repo()}/actions/workflows/load-test.yml` },
    budget: { month_used: await budgetUsed(), month_limit: monthlyBudget() },
    capacity: await capacity(),
    infrastructure: {
      cpu_memory: 'Not available on Vercel: serverless functions do not expose CPU or memory to the app. Sandbox runs report the runner process.',
      db_connections: 'Not available: the database is reached over HTTP (libSQL), so there is no connection pool to count.',
    },
    active: activeRow ? await getRun(activeRow.id) : null,
    last: lastRow ? await getRun(lastRow.id) : null,
    runs: list,
  };
}

export const repo = () => (env('LOADTEST_REPO') || env('MAINTENANCE_PUMP_REPO') || 'umer630/Approx-Ai');
export const runnerRef = () => (env('LOADTEST_REF') || env('MAINTENANCE_PUMP_REF') || 'refs/heads/ccr-b9e70091-57vl48');

/** Starts the workflow for a queued run when LOADTEST_GITHUB_TOKEN (actions: write) is set; otherwise the admin starts it in GitHub. */
export async function dispatchRun(id) {
  const token = env('LOADTEST_GITHUB_TOKEN');
  if (!token) return { dispatched: false, reason: 'not_configured' };
  try {
    const r = await fetch(`https://api.github.com/repos/${repo()}/actions/workflows/load-test.yml/dispatches`, { method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'approx-ai-loadtest' },
      body: JSON.stringify({ ref: runnerRef().replace(/^refs\/heads\//, ''), inputs: { run_id: id } }) });
    return r.status === 204 ? { dispatched: true } : { dispatched: false, reason: `github_${r.status}` };
  } catch (e) { return { dispatched: false, reason: `network_${e.name}` }; }
}
