// Load & Performance Center (Phase 1): server-enforced limits, production safeguards, runner authentication (GitHub
// OIDC, load-test workflow only), one test at a time, claim → progress → result, cancellation, stale runners, result
// sanitising (no "passed" without passing data), measured capacity only, and the k6 output analysis.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { req, makeUser, asAdmin, close, db } from './helpers.js';
import { setJwksFetcher } from '../src/ghoidc.js';
import { stagesFor, LIMITS, PROFILES } from '../src/loadtest.js';
import { Aggregator, findBreakpoint, shouldAbort, category, publicSeries } from '../../loadtest/lib.mjs';

const gh = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
setJwksFetcher(async () => [{ ...gh.publicKey.export({ format: 'jwk' }), kid: 'lt-kid', alg: 'RS256', use: 'sig' }]);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function ghToken(over = {}) {
  const t = Math.floor(Date.now() / 1000);
  const c = { iss: 'https://token.actions.githubusercontent.com', aud: 'approx-ai-load-test', repository: 'umer630/Approx-Ai', ref: 'refs/heads/ccr-b9e70091-57vl48',
    workflow_ref: 'umer630/Approx-Ai/.github/workflows/load-test.yml@refs/heads/ccr-b9e70091-57vl48', run_id: '42', actor: 'octo', iat: t, nbf: t - 5, exp: t + 300, ...over };
  const h = b64({ alg: 'RS256', typ: 'JWT', kid: 'lt-kid' }); const b = b64(c);
  return `${h}.${b}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${b}`), gh.privateKey).toString('base64url')}`;
}
const R = (path, body, over) => req('POST', path, { headers: { authorization: `Bearer ${ghToken(over)}` }, body });
let ADMIN; let SUPER; let USER;
const H = 3600_000;

test('setup', async () => {
  USER = await makeUser(); ADMIN = await asAdmin(await makeUser(), 'admin'); SUPER = await asAdmin(await makeUser(), 'superadmin');
  delete process.env.LOADTEST_STAGING_URL; delete process.env.LOADTEST_GITHUB_TOKEN;
});

test('stages: every profile adds up to the duration and peaks at the requested virtual users', () => {
  for (const p of Object.keys(PROFILES)) for (const [v, d] of [[2, 30], [25, 600], [200, 1800], [7, 97]]) {
    if (p === 'spike' && d < 60) { assert.throws(() => stagesFor(p, v, d), /too short/); continue; }   // a spike needs room to recover
    const st = stagesFor(p, v, d);
    assert.equal(st.reduce((a, s) => a + s.duration_s, 0), d, `${p} ${v} ${d}`);
    assert.ok(st.every((s) => s.duration_s >= 1 && s.name));
    assert.equal(Math.max(...st.map((s) => s.target)), p === 'smoke' ? Math.min(v, 2) : v);
  }
  assert.equal(stagesFor('breakpoint', 50, 120).length, 1);
});

test('only admins see or request tests; normal sessions are refused', async () => {
  assert.equal((await req('GET', '/api/admin/loadtest', { token: USER.token })).status, 401);
  assert.equal((await req('POST', '/api/admin/loadtest/runs', { token: USER.token, body: { target: 'sandbox', profile: 'smoke', vus: 1, duration_s: 30 } })).status, 401);
  const o = (await req('GET', '/api/admin/loadtest', { token: ADMIN.token })).data;
  assert.deepEqual([o.targets.staging.available, o.dispatch.configured, o.runs.length, o.capacity.production], [false, false, 0, null]);
  assert.match(o.infrastructure.cpu_memory, /^Not available/); assert.match(o.infrastructure.db_connections, /^Not available/);
  assert.ok(o.endpoints.every((e) => !/\/api\/(health|maintenance)$/.test(e.path)));   // no model-calling or queue-moving endpoints
});

test('hard limits per target; aggressive profiles and anything big are refused on production', async () => {
  const post = (body, who = ADMIN) => req('POST', '/api/admin/loadtest/runs', { token: who.token, body });
  assert.equal((await post({ target: 'sandbox', profile: 'stress', vus: LIMITS.sandbox.max_vus + 1, duration_s: 60 })).data.error.code, 'over_limit');
  assert.equal((await post({ target: 'sandbox', profile: 'load', vus: 5, duration_s: 10 })).data.error.code, 'over_limit');
  assert.equal((await post({ target: 'sandbox', profile: 'load', vus: 5, duration_s: 60, rps_cap: 5000 })).data.error.code, 'over_limit');
  assert.equal((await post({ target: 'staging', profile: 'load', vus: 5, duration_s: 60 })).data.error.code, 'staging_not_configured');
  process.env.LOADTEST_STAGING_URL = 'https://approx-ai.vercel.app';      // production is never accepted as "staging"
  assert.equal((await post({ target: 'staging', profile: 'load', vus: 5, duration_s: 60 })).data.error.code, 'staging_not_configured');
  delete process.env.LOADTEST_STAGING_URL;
  const win = { window_start: Date.now(), window_end: Date.now() + H };
  assert.equal((await post({ target: 'production', profile: 'smoke', vus: 1, duration_s: 60, confirm: 'RUN PRODUCTION TEST', ...win })).data.error.code, 'superadmin_required');
  assert.equal((await post({ target: 'production', profile: 'stress', vus: 5, duration_s: 60, confirm: 'RUN PRODUCTION TEST', ...win }, SUPER)).data.error.code, 'profile_not_allowed');
  assert.equal((await post({ target: 'production', profile: 'load', vus: 26, duration_s: 60, confirm: 'RUN PRODUCTION TEST', ...win }, SUPER)).data.error.code, 'over_limit');
  assert.equal((await post({ target: 'production', profile: 'load', vus: 5, duration_s: 60, ...win }, SUPER)).data.error.code, 'confirmation_required');
  assert.equal((await post({ target: 'production', profile: 'load', vus: 5, duration_s: 60, confirm: 'RUN PRODUCTION TEST' }, SUPER)).status, 400);           // no window
  assert.equal((await post({ target: 'production', profile: 'load', vus: 5, duration_s: 60, confirm: 'RUN PRODUCTION TEST', window_start: Date.now(), window_end: Date.now() + 3 * H }, SUPER)).status, 400);
  assert.equal((await req('GET', '/api/admin/loadtest', { token: ADMIN.token })).data.runs.length, 0);   // nothing was created
});

test('runner endpoints accept only the load-test workflow on the production branch', async () => {
  assert.equal((await req('POST', '/api/loadtest/claim', { body: {} })).status, 401);
  for (const over of [{ workflow_ref: 'umer630/Approx-Ai/.github/workflows/maintenance-mail-pump.yml@refs/heads/ccr-b9e70091-57vl48' }, { aud: 'approx-ai-maintenance-pump' },
    { ref: 'refs/heads/feature' }, { repository: 'someone/else', workflow_ref: 'someone/else/.github/workflows/load-test.yml@refs/heads/ccr-b9e70091-57vl48' }])
    assert.equal((await R('/api/loadtest/claim', {}, over)).status, 401);
  assert.deepEqual((await R('/api/loadtest/claim', {})).data, { run: null, reason: 'nothing_queued' });
  // A workflow run may request a sandbox test, never staging / production.
  assert.equal((await R('/api/loadtest/claim', { sandbox: { target: 'production', profile: 'smoke', vus: 1, duration_s: 30 } })).status, 403);
});

test('production: queued with an authorised window; claimed only inside it; one test at a time; within the monthly budget', async () => {
  const later = Date.now() + 2 * H;
  const c = await req('POST', '/api/admin/loadtest/runs', { token: SUPER.token, body: { target: 'production', profile: 'smoke', vus: 2, duration_s: 60, confirm: 'RUN PRODUCTION TEST', window_start: later, window_end: later + H } });
  assert.equal(c.status, 201); assert.equal(c.data.run.status, 'queued'); assert.equal(c.data.run.target_url, 'https://approx-ai.vercel.app');
  assert.deepEqual(c.data.dispatch, { dispatched: false, reason: 'not_configured' });
  assert.equal(c.data.run.rps_cap, 4); assert.equal(c.data.run.request_budget, 240);
  assert.deepEqual((await R('/api/loadtest/claim', { run_id: c.data.run.id })).data, { run: null, reason: 'outside_authorised_window' });
  const busy = await req('POST', '/api/admin/loadtest/runs', { token: ADMIN.token, body: { target: 'sandbox', profile: 'smoke', vus: 1, duration_s: 30 } });
  assert.equal(busy.data.error.code, 'test_in_progress');
  const audit = await db.one("SELECT action FROM audit_log WHERE action = 'admin.loadtest_requested' ORDER BY created_at DESC LIMIT 1").catch(() => null);
  if (audit) assert.equal(audit.action, 'admin.loadtest_requested');
  assert.equal((await req('POST', `/api/admin/loadtest/runs/${c.data.run.id}/cancel`, { token: ADMIN.token })).data.status, 'cancelled');
  process.env.LOADTEST_MONTHLY_REQUEST_BUDGET = '100';
  const over = await req('POST', '/api/admin/loadtest/runs', { token: SUPER.token, body: { target: 'production', profile: 'smoke', vus: 2, duration_s: 60, confirm: 'RUN PRODUCTION TEST', window_start: Date.now(), window_end: Date.now() + H } });
  assert.equal(over.data.error.code, 'budget_exceeded');
  delete process.env.LOADTEST_MONTHLY_REQUEST_BUDGET;
});

const bucket = (s, vus, n, err, p95) => ({ t: 1e12 + s * 1000, s, vus, rps: n / 5, avg: p95 / 2, p95, p99: p95 * 1.2, err, n, stage: '1/1 · Rise' });

test('claim → progress → result: stored measured data; "passed" is never accepted without passing numbers', async () => {
  const cl = (await R('/api/loadtest/claim', { sandbox: { target: 'sandbox', profile: 'load', vus: 10, duration_s: 60 } })).data;
  assert.equal(cl.run.target, 'sandbox'); assert.equal(cl.run.target_url, 'http://127.0.0.1:8080'); assert.equal(cl.run.stages.length, 3);
  assert.equal(cl.run.thresholds.abort_err_pct, 10);
  assert.deepEqual((await R('/api/loadtest/claim', {})).data, { run: null, reason: 'another_test_running' });
  const pr = await R(`/api/loadtest/runs/${cl.run.id}/progress`, { series: [bucket(0, 3, 20, 0, 12), bucket(5, 6, 40, 0, 15)], infra: { source: 'sandbox_server_process', samples: [{ t: Date.now(), cpu_pct: 12.5, rss_mb: 80 }] } });
  assert.deepEqual(pr.data, { abort: false, reason: null });
  const live = (await req('GET', '/api/admin/loadtest', { token: ADMIN.token })).data.active;
  assert.equal(live.id, cl.run.id); assert.equal(live.series.length, 2); assert.equal(live.infra.samples[0].cpu_pct, 12.5);
  // A runner claiming "passed" with failing numbers is recorded as failed.
  const bad = await R(`/api/loadtest/runs/${cl.run.id}/result`, { outcome: 'passed', summary: { requests: 100, err_pct: 30, thresholds_ok: false, max_vus: 10 }, series: [], breakpoint: { found: false } });
  assert.equal(bad.data.status, 'failed'); assert.equal(bad.data.max_vus_ok, null);
  assert.equal((await R(`/api/loadtest/runs/${cl.run.id}/result`, { outcome: 'passed' })).status, 409);   // no second result
});

test('a real pass sets the measured capacity; a breakpoint run records the last level within limits', async () => {
  const a = (await R('/api/loadtest/claim', { sandbox: { target: 'sandbox', profile: 'load', vus: 20, duration_s: 60 } })).data.run;
  const ok = await R(`/api/loadtest/runs/${a.id}/result`, { outcome: 'passed', summary: { requests: 900, rps_avg: 15, avg_ms: 4, p95_ms: 9, p99_ms: 14, err_pct: 0, max_vus: 20, duration_s: 60, thresholds_ok: true,
    endpoints: { liveness: { n: 300, err: 0, avg: 2, p95: 5 }, evil: { n: 1 } }, errors: {} }, series: [bucket(0, 5, 50, 0, 8), bucket(5, 20, 80, 0, 9)], breakpoint: { found: false } });
  assert.deepEqual([ok.data.status, ok.data.max_vus_ok, ok.data.total_requests], ['passed', 20, 900]);
  const b = (await R('/api/loadtest/claim', { sandbox: { target: 'sandbox', profile: 'breakpoint', vus: 80, duration_s: 120 } })).data.run;
  await R(`/api/loadtest/runs/${b.id}/result`, { outcome: 'aborted', abort_reason: 'threshold: error rate 12% above the 10% limit', summary: { requests: 2000, err_pct: 4, max_vus: 42, thresholds_ok: false },
    series: [bucket(60, 34, 200, 1, 300), bucket(65, 37, 210, 12.7, 840)],
    breakpoint: { found: true, at: 1e12, offset_s: 65, stage: '1/1 · Rise steadily to 80 VUs', vus: 37, endpoint: 'liveness', category: 'server_5xx', err_pct: 12.7, p95_ms: 842, max_vus_ok: 34 } });
  const x = (await req('GET', `/api/admin/loadtest/runs/${b.id}`, { token: ADMIN.token })).data;
  assert.deepEqual([x.status, x.max_vus_ok, x.breakpoint.path, x.breakpoint.category, x.breakpoint.vus], ['aborted', 34, '/healthz', 'server_5xx', 37]);
  const o = (await req('GET', '/api/admin/loadtest', { token: ADMIN.token })).data;
  assert.equal(o.capacity.sandbox.max_vus_ok, 34 > 20 ? 34 : 20);     // highest level measured within limits on the sandbox
  assert.equal(o.capacity.production, null); assert.equal(o.capacity.staging, null);   // never claimed for hosts that were not tested
  assert.equal(o.last.id, b.id); assert.ok(!('evil' in (await req('GET', `/api/admin/loadtest/runs/${a.id}`, { token: ADMIN.token })).data.summary.endpoints));
});

test('admin cancel reaches the runner; a silent runner is marked failed (runner_lost)', async () => {
  const c = (await R('/api/loadtest/claim', { sandbox: { target: 'sandbox', profile: 'soak', vus: 5, duration_s: 300 } })).data.run;
  assert.equal((await req('POST', `/api/admin/loadtest/runs/${c.id}/cancel`, { token: ADMIN.token })).data.cancel_requested, true);
  assert.deepEqual((await R(`/api/loadtest/runs/${c.id}/progress`, { series: [] })).data, { abort: true, reason: 'cancelled_by_admin' });
  assert.equal((await R(`/api/loadtest/runs/${c.id}/result`, { outcome: 'aborted', summary: { requests: 10 }, series: [] })).data.status, 'cancelled');
  const d = (await R('/api/loadtest/claim', { sandbox: { target: 'sandbox', profile: 'smoke', vus: 1, duration_s: 30 } })).data.run;
  await db.run('UPDATE loadtest_runs SET last_progress_at = ? WHERE id = ?', Date.now() - 11 * 60_000, d.id);
  const x = (await req('GET', `/api/admin/loadtest/runs/${d.id}`, { token: ADMIN.token })).data;
  assert.equal(x.status, 'running');   // until the next overview / claim expires it
  await req('GET', '/api/admin/loadtest', { token: ADMIN.token });
  const y = (await req('GET', `/api/admin/loadtest/runs/${d.id}`, { token: ADMIN.token })).data;
  assert.equal(y.status, 'failed'); assert.match(y.abort_reason, /^runner_lost/);
});

test('maintenance: health/db and the runner stay reachable; admin keeps the dashboard', async () => {
  await req('PUT', '/api/admin/maintenance', { token: SUPER.token, body: { on: true } });
  try {
    const h = await req('GET', '/api/health/db'); assert.equal(h.status, 200); assert.equal(h.data.database, 'ok'); assert.ok(h.data.latency_ms >= 0);
    assert.deepEqual((await R('/api/loadtest/claim', {})).data, { run: null, reason: 'nothing_queued' });
    assert.equal((await req('GET', '/api/admin/loadtest', { token: ADMIN.token })).status, 200);
    assert.equal((await req('GET', '/api/auth/me', { token: USER.token })).status, 503);
  } finally { await req('PUT', '/api/admin/maintenance', { token: SUPER.token, body: { on: false } }); }
});

// ---- k6 output analysis (loadtest/lib.mjs) ----
const point = (t, metric, value, tags = {}) => JSON.stringify({ type: 'Point', metric, data: { time: new Date(t).toISOString(), value, tags } });
test('analysis: buckets, percentiles, error categories, breakpoint and live abort', () => {
  assert.equal(category({ expected_response: 'true', status: '200' }), null);
  assert.deepEqual(['0:1050', '0:1211', '429', '503', '404'].map((x) => { const [status, code] = x.split(':'); return category({ expected_response: 'false', status, error_code: code }); }),
    ['timeout', 'network', 'rate_limited_429', 'server_5xx', 'client_4xx']);
  const a = new Aggregator({ durationS: 120, stages: [{ duration_s: 120, target: 60, name: 'Rise' }], bucketS: 10 });
  const t0 = Date.UTC(2026, 11, 11, 12);
  for (let s = 0; s < 120; s++) {
    const vus = Math.ceil(s / 2); a.add(point(t0 + s * 1000, 'vus', vus));
    for (let i = 0; i < 10; i++) {
      const broken = s >= 80;                                    // from 80 s: 30% 503s on liveness and slow responses
      const fail = broken && i < 3;
      a.add(point(t0 + s * 1000 + i, 'http_req_duration', broken ? 2500 + i : 10 + i, { name: i % 2 ? 'liveness' : 'database', status: fail ? '503' : '200', expected_response: fail ? 'false' : 'true' }));
    }
  }
  a.add('not json'); a.add('{"type":"Metric"}');
  const ser = a.series(); const sum = a.summary();
  assert.equal(ser.length, 12); assert.equal(sum.requests, 1200); assert.equal(sum.max_vus, 60);
  assert.equal(ser[0].rps, 10); assert.equal(ser[0].err, 0); assert.equal(ser[0].p95, 19);
  assert.equal(ser[8].err, 30); assert.equal(sum.errors.server_5xx, 120); assert.equal(sum.err_pct, 10);
  const th = { abort_err_pct: 10, abort_p95_ms: 2000 };
  const bp = findBreakpoint(ser, th);
  assert.deepEqual([bp.found, bp.offset_s, bp.vus, bp.category, bp.max_vus_ok, bp.endpoint], [true, 80, 45, 'server_5xx', 40, 'database']);
  assert.match(bp.stage, /^1\/1 · Rise/);
  assert.match(shouldAbort(ser, th), /error rate 30% above the 10% limit/);
  assert.equal(shouldAbort(ser.slice(0, 8), th), null);
  // One bad window followed by a good one is noise, not a breakpoint.
  const blip = ser.slice(0, 8).map((b, i) => (i === 5 ? { ...b, err: 50 } : b));
  assert.equal(findBreakpoint(blip, th).found, false);
  assert.ok(publicSeries(ser).every((b) => !('_cats' in b)));
});

after(close);
