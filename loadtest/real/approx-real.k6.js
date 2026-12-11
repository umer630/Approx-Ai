// Approx AI — real-infrastructure load test (Grafana k6), run by an operator from their own computer.
//
// It talks to a real Approx deployment (staging or, with approval, production): real sign-in (Supabase), real API,
// real Turso database reads and writes. Nothing is mocked. Safety rules built in:
//   * Only the TEST accounts in your accounts file are used; each signs in ONCE (setup), then many virtual users
//     share those sessions (sign-in is rate-limited per IP: 30 per 15 min).
//   * Writes are test-only: a project named "loadtest-…" is created and deleted again by the same virtual user.
//     Real users' data is never read or changed (every request is scoped to the signed-in test account).
//   * No email is sent by any request in the mix. (A test account's FIRST sign-in from this tool can send that
//     test account one "New sign-in" security email; staging should run with MAIL_TRANSPORT=outbox.)
//   * Chat (real AI model calls, costs money) is OFF unless CHAT=1, and then limited to CHAT_RATE per minute.
//   * Hard ceilings: at most 100 virtual users, at most 20 minutes, and the test aborts itself when errors pass
//     ABORT_ERR_PCT (default 5%) or p95 passes ABORT_P95_MS (default 3000 ms). Ctrl+C stops it at once.
//
// Usage (see README.md in this folder):
//   k6 run -e BASE_URL=https://<staging>.vercel.app -e ACCOUNTS_FILE=accounts.json -e USERS=30 -e PROFILE=ramp approx-real.k6.js
import http from 'k6/http';
import { check, sleep, fail } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import exec from 'k6/execution';

const BASE = (__ENV.BASE_URL || '').replace(/\/$/, '');
if (!/^https?:\/\//.test(BASE)) throw new Error('Set BASE_URL, e.g. -e BASE_URL=https://approx-staging.vercel.app');
const USERS = Math.min(100, Math.max(1, parseInt(__ENV.USERS || '30', 10)));            // hard cap: 100
const PROFILE = (__ENV.PROFILE || 'ramp').toLowerCase();
const HOLD_MIN = Math.min(15, Math.max(1, parseFloat(__ENV.HOLD_MIN || (PROFILE === 'sustain' ? '10' : '3'))));
const ABORT_ERR = parseFloat(__ENV.ABORT_ERR_PCT || '5') / 100;
const ABORT_P95 = parseInt(__ENV.ABORT_P95_MS || '3000', 10);
const CHAT = __ENV.CHAT === '1'; const CHAT_RATE = Math.min(10, Math.max(1, parseInt(__ENV.CHAT_RATE || '2', 10)));
const WRITES = __ENV.WRITES !== '0';
const PRODUCTION = /approx-ai\.vercel\.app/.test(BASE);
if (PRODUCTION && __ENV.I_HAVE_APPROVAL !== 'RUN PRODUCTION TEST') throw new Error('This is the production site. Add -e I_HAVE_APPROVAL="RUN PRODUCTION TEST" only with the owner\'s approval and a scheduled window.');
if (PRODUCTION && USERS > 30 && __ENV.ALLOW_PROD_ABOVE_30 !== '1') throw new Error('Production is limited to 30 users unless -e ALLOW_PROD_ABOVE_30=1 (owner approval).');

const ACCOUNTS = JSON.parse(open(__ENV.ACCOUNTS_FILE || './accounts.json'));   // [{ "email": "...", "password": "..." }, ...]
const ADMIN = ACCOUNTS.admin || null; const CLIENTS = Array.isArray(ACCOUNTS) ? ACCOUNTS : ACCOUNTS.users;
if (!CLIENTS || !CLIENTS.length) throw new Error('accounts.json needs at least one test user (see accounts.example.json)');
const UA = 'ApproxAI-LoadTest/2 (k6; operator)';   // fixed, so a test account sees "new device" at most once

// Profiles (durations in seconds): all three ramp gradually. "stress" climbs in steps to USERS and holds each step.
// QUICK=1 shrinks every stage to 10 s — only for checking that the script and accounts work, not for measuring.
const HOLD = Math.round(HOLD_MIN * 60);
const RAW = {
  ramp:    [[120, Math.ceil(USERS / 2)], [120, USERS], [HOLD, USERS], [60, 0]],
  sustain: [[180, USERS], [HOLD, USERS], [60, 0]],
  stress:  [0.3, 0.5, 0.75, 1].flatMap((f) => [[60, Math.ceil(USERS * f)], [120, Math.ceil(USERS * f)]]).concat([[60, 0]]),
}[PROFILE];
if (!RAW) throw new Error('PROFILE must be ramp, sustain or stress');
const STAGES = RAW.map(([sec, target]) => ({ duration: `${__ENV.QUICK === '1' ? 10 : sec}s`, target }));
const TOTAL_S = STAGES.reduce((a, x) => a + parseInt(x.duration, 10), 0);
if (TOTAL_S > 1200) throw new Error(`This run would last ${Math.round(TOTAL_S / 60)} min; the limit is 20 min (lower HOLD_MIN).`);

const t = {
  read: new Trend('approx_read_ms', true), write: new Trend('approx_write_ms', true), db: new Trend('approx_db_check_ms', true),
  admin: new Trend('approx_admin_read_ms', true), chat_first_byte: new Trend('approx_chat_first_byte_ms', true),
};
const timeouts = new Counter('approx_timeouts'); const limited = new Counter('approx_rate_limited_429');
const maint = new Counter('approx_maintenance_503'); const server5xx = new Counter('approx_server_errors_5xx');
const apiFailed = new Rate('approx_api_failed');

export const options = {
  scenarios: {
    users: { executor: 'ramping-vus', startVUs: 0, stages: STAGES, gracefulRampDown: '20s', gracefulStop: '20s', exec: 'user' },
    ...(CHAT ? { chat: { executor: 'constant-arrival-rate', rate: CHAT_RATE, timeUnit: '1m', duration: `${TOTAL_S}s`, preAllocatedVUs: 2, maxVUs: 4, exec: 'chat' } } : {}),
    ...(ADMIN ? { admin: { executor: 'constant-vus', vus: 1, duration: `${TOTAL_S}s`, exec: 'admin' } } : {}),
  },
  userAgent: UA,
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
  setupTimeout: '120s',
  thresholds: {
    http_req_failed: [{ threshold: `rate<${ABORT_ERR}`, abortOnFail: true, delayAbortEval: '30s' }],
    http_req_duration: [{ threshold: `p(95)<${ABORT_P95}`, abortOnFail: true, delayAbortEval: '30s' }],
    approx_api_failed: [`rate<${ABORT_ERR}`],
  },
};

function classify(res) {
  if (res.error_code === 1050 || res.status === 0) timeouts.add(1);
  if (res.status === 429) limited.add(1);
  if (res.status === 503) maint.add(1);
  if (res.status >= 500) server5xx.add(1);
  apiFailed.add(res.status === 0 || res.status >= 400);
}
const H = (tok) => ({ headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'x-approx-load-test': 'operator' }, timeout: '15s' });

export function setup() {
  const hz = http.get(`${BASE}/api/health/db`, { timeout: '15s' });
  if (hz.status !== 200) fail(`Health check failed (${hz.status}). Is ${BASE} up?`);
  const probe = http.get(`${BASE}/api/maintenance`, { timeout: '15s' });
  if (probe.status === 200 && probe.json('maintenance.on') === true) fail('Maintenance Mode is ON at this URL: every user API answers 503, so the test would measure nothing. Use staging.');
  const tokens = [];
  for (const a of CLIENTS) {
    const r = http.post(`${BASE}/api/auth/login`, JSON.stringify({ email: a.email, password: a.password, client: 'mobile' }), { headers: { 'content-type': 'application/json' }, timeout: '20s' });
    if (r.status !== 200) fail(`Sign-in failed for test account #${tokens.length + 1} (HTTP ${r.status} ${r.json('error') || ''}). Check accounts.json; the account must be verified and approved.`);
    tokens.push(r.json('token'));
    sleep(1);   // stay far under the sign-in rate limit
  }
  let admin = null;
  if (ADMIN) {
    const body = { email: ADMIN.email, password: ADMIN.password }; if (__ENV.ADMIN_MFA) body.mfa_code = __ENV.ADMIN_MFA;
    const r = http.post(`${BASE}/api/admin/auth/login`, JSON.stringify(body), { headers: { 'content-type': 'application/json' }, timeout: '20s' });
    if (r.status !== 200) fail(`Admin sign-in failed (HTTP ${r.status}).`);
    admin = { cookie: `approx_admin=${r.cookies.approx_admin[0].value}` };
  }
  const run = `${Date.now().toString(36)}`;
  console.log(`Target ${BASE} | profile ${PROFILE} | up to ${USERS} virtual users | ${tokens.length} test account(s) | writes ${WRITES ? 'on' : 'off'} | chat ${CHAT ? CHAT_RATE + '/min' : 'off'} | admin ${admin ? 'on' : 'off'} | run ${run}`);
  return { tokens, admin, run };
}

const READS = [['me', '/api/auth/me'], ['chats', '/api/chats'], ['projects', '/api/projects'], ['notifications', '/api/notifications'], ['usage', '/api/usage'], ['settings', '/api/settings'], ['models', '/api/models']];

export function user(d) {
  const tok = d.tokens[(exec.vu.idInTest - 1) % d.tokens.length];
  // 1) A page load: 3 reads, as the web app does when a user opens it.
  for (let i = 0; i < 3; i++) {
    const [name, path] = READS[(exec.vu.iterationInScenario * 3 + i + exec.vu.idInTest) % READS.length];
    const r = http.get(BASE + path, Object.assign(H(tok), { tags: { name } })); classify(r); t.read.add(r.timings.duration);
    check(r, { [`${name} 200`]: (x) => x.status === 200 });
  }
  // 2) The server's own database round-trip check (real Turso query).
  const db = http.get(`${BASE}/api/health/db`, { tags: { name: 'health_db' }, timeout: '15s' }); classify(db); t.db.add(db.timings.duration);
  // 3) Every 3rd iteration: a real write + delete of test data owned by the test account.
  if (WRITES && exec.vu.iterationInScenario % 3 === 0) {
    const c = http.post(`${BASE}/api/projects`, JSON.stringify({ name: `loadtest-${d.run}-${exec.vu.idInTest}-${exec.vu.iterationInScenario}`, description: 'Load-test data; deleted automatically' }), Object.assign(H(tok), { tags: { name: 'project_create' } }));
    classify(c); t.write.add(c.timings.duration);
    if (check(c, { 'project create 201': (x) => x.status === 201 })) {
      const del = http.del(`${BASE}/api/projects/${c.json('project.id')}`, null, Object.assign(H(tok), { tags: { name: 'project_delete' } }));
      classify(del); t.write.add(del.timings.duration); check(del, { 'project delete 2xx': (x) => x.status >= 200 && x.status < 300 });
    }
  }
  sleep(2 + Math.random() * 3);   // think time: a real person reads before clicking again
}

// Real AI reply (costs model tokens). Short prompt; the chat is purged afterwards.
export function chat(d) {
  const tok = d.tokens[exec.scenario.iterationInTest % d.tokens.length];
  const c = http.post(`${BASE}/api/chats`, JSON.stringify({ title: `loadtest-${d.run}` }), Object.assign(H(tok), { tags: { name: 'chat_create' } }));
  classify(c); if (c.status !== 201) return;
  const id = c.json('chat.id');
  const m = http.post(`${BASE}/api/chats/${id}/messages`, JSON.stringify({ content: 'Reply with the single word: ok' }), Object.assign(H(tok), { tags: { name: 'chat_message' }, timeout: '60s' }));
  classify(m); t.chat_first_byte.add(m.timings.waiting); check(m, { 'chat reply 200': (x) => x.status === 200 });
  const del = http.del(`${BASE}/api/chats/${id}?purge=1`, null, Object.assign(H(tok), { tags: { name: 'chat_delete' } })); classify(del);
}

// Admin dashboard reads (one admin, every ~10 s), the same calls the dashboard makes.
export function admin(d) {
  for (const [name, path] of [['admin_overview', '/api/admin/overview'], ['admin_health', '/api/admin/health'], ['admin_clients', '/api/admin/clients']]) {
    const r = http.get(BASE + path, { headers: { cookie: d.admin.cookie }, tags: { name }, timeout: '15s' }); classify(r); t.admin.add(r.timings.duration);
    check(r, { [`${name} 200`]: (x) => x.status === 200 });
  }
  sleep(10);
}

export function handleSummary(data) {
  const m = (k, s) => (data.metrics[k] && data.metrics[k].values[s] !== undefined ? data.metrics[k].values[s] : null);
  const ms = (v) => (v === null ? '—' : `${Math.round(v)} ms`);
  const lines = [
    `Approx AI load test — ${BASE} — profile ${PROFILE}, up to ${USERS} virtual users`,
    `Peak virtual users reached : ${m('vus_max', 'max') ?? '—'}`,
    `Requests                   : ${m('http_reqs', 'count')}  (${(m('http_reqs', 'rate') || 0).toFixed(1)} per second)`,
    `Response time (all)        : avg ${ms(m('http_req_duration', 'avg'))}, p95 ${ms(m('http_req_duration', 'p(95)'))}, p99 ${ms(m('http_req_duration', 'p(99)'))}, max ${ms(m('http_req_duration', 'max'))}`,
    `  reads                    : avg ${ms(m('approx_read_ms', 'avg'))}, p95 ${ms(m('approx_read_ms', 'p(95)'))}`,
    `  writes (create+delete)   : avg ${ms(m('approx_write_ms', 'avg'))}, p95 ${ms(m('approx_write_ms', 'p(95)'))}`,
    `  database check           : avg ${ms(m('approx_db_check_ms', 'avg'))}, p95 ${ms(m('approx_db_check_ms', 'p(95)'))}`,
    `  admin reads              : avg ${ms(m('approx_admin_read_ms', 'avg'))}, p95 ${ms(m('approx_admin_read_ms', 'p(95)'))}`,
    `  chat (time to first byte): avg ${ms(m('approx_chat_first_byte_ms', 'avg'))}, p95 ${ms(m('approx_chat_first_byte_ms', 'p(95)'))}`,
    `Error rate                 : ${((m('http_req_failed', 'rate') || 0) * 100).toFixed(2)} %`,
    `Timeouts / 429 / 503 / 5xx : ${m('approx_timeouts', 'count') ?? 0} / ${m('approx_rate_limited_429', 'count') ?? 0} / ${m('approx_maintenance_503', 'count') ?? 0} / ${m('approx_server_errors_5xx', 'count') ?? 0}`,
    `Aborted by a safety limit  : ${Object.values(data.metrics).some((x) => x.thresholds && Object.values(x.thresholds).some((v) => v.ok === false)) ? 'YES (see thresholds above)' : 'no'}`,
    'CPU / memory               : not measurable from outside on Vercel serverless (see README: where to look).',
  ];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return { stdout: '\n' + lines.join('\n') + '\n', [`approx-${PROFILE}-${USERS}vu-${stamp}.json`]: JSON.stringify(data, null, 1), [`approx-${PROFILE}-${USERS}vu-${stamp}.txt`]: lines.join('\n') + '\n' };
}
