// Approx AI — isolated load-test scenarios (Grafana k6). Run ONLY through environment.mjs, which starts an isolated
// copy of the real backend on 127.0.0.1 with a scratch database and synthetic accounts, and passes these variables:
//   BASE_URL      http://127.0.0.1:<port>   (anything else is refused: this script never targets a real deployment)
//   ACCOUNTS_FILE synthetic accounts with pre-issued tokens (written by environment.mjs)
//   VUS           target virtual users for this run (10 / 25 / 50 / 100 / 250 / 500 / 1000)
//   PROFILE       step | spike | stress | soak | recovery
//   HOLD_S        seconds at the target (step/soak)
//
// Each virtual user is one synthetic person with its own account and its own client address (X-Forwarded-For,
// honoured only because the isolated server runs with APPROX_TRUST_PROXY=1), so per-person and per-IP limits apply
// to each virtual user separately, as they would for real customers.
//
// Scenario coverage (letters match the test plan in README.md):
//   A startup/homepage  B auth (session check + concurrent logins)  C registration  D AI chat (streaming, simulated
//   model)  E chat history and DB queries  F Messages  G Feature Catalogue  H file upload/download  I admin reads
//   J maintenance status  K rate limits (burst must yield 429, never 5xx)  L database health under load
import http from 'k6/http';
import { check, sleep, fail, group } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import exec from 'k6/execution';

const BASE = (__ENV.BASE_URL || '').replace(/\/$/, '');
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE)) throw new Error('This script only targets the isolated environment on 127.0.0.1 (run it via environment.mjs).');
const CAP = Math.max(1000, parseInt(__ENV.MAX_USERS || '1000', 10) || 1000);
const VUS = Math.min(CAP, Math.max(1, parseInt(__ENV.VUS || '10', 10)));
const PROFILE = (__ENV.PROFILE || 'step').toLowerCase();
const HOLD = Math.max(10, parseInt(__ENV.HOLD_S || '60', 10));
const ACC = JSON.parse(open(__ENV.ACCOUNTS_FILE));
const USERS = ACC.users;
if (USERS.length < VUS) throw new Error(`Need ${VUS} synthetic accounts, have ${USERS.length}`);

// ---- Pass/fail thresholds, defined BEFORE any run (README.md explains each) ----
export const THRESHOLDS = {
  error_rate: 0.01,        // < 1 % of requests failing (status 0 or 5xx; expected 4xx such as 429 in K are excluded)
  p95_ms: 1000,            // ordinary API requests: p95 under 1 s
  p99_ms: 2500,            // and p99 under 2.5 s
  chat_ttfb_p95_ms: 3000,  // chat first byte (simulated model, so this measures Approx itself, not the AI provider)
  timeouts: 0,             // no request may hit the 30 s client timeout
};

const STAGES = {
  step:     [{ duration: '20s', target: VUS }, { duration: `${HOLD}s`, target: VUS }, { duration: '10s', target: 0 }],
  spike:    [{ duration: '20s', target: 10 }, { duration: '10s', target: VUS }, { duration: '30s', target: VUS }, { duration: '10s', target: 10 }, { duration: '30s', target: 10 }, { duration: '5s', target: 0 }],
  stress:   [0.25, 0.5, 0.75, 1, 1.2].map((f) => [{ duration: '15s', target: Math.min(CAP, Math.ceil(VUS * f)) }, { duration: '30s', target: Math.min(CAP, Math.ceil(VUS * f)) }]).flat().concat([{ duration: '10s', target: 0 }]),
  soak:     [{ duration: '30s', target: VUS }, { duration: `${HOLD}s`, target: VUS }, { duration: '10s', target: 0 }],
  recovery: [{ duration: '15s', target: 10 }, { duration: '45s', target: 10 }, { duration: '5s', target: 0 }],
}[PROFILE];
if (!STAGES) throw new Error('PROFILE must be step, spike, stress, soak or recovery');

const m = {
  read: new Trend('ax_read_ms', true), write: new Trend('ax_write_ms', true), dbcheck: new Trend('ax_db_check_ms', true),
  chat_ttfb: new Trend('ax_chat_ttfb_ms', true), chat_total: new Trend('ax_chat_total_ms', true), dm: new Trend('ax_dm_ms', true),
  file: new Trend('ax_file_ms', true), admin: new Trend('ax_admin_ms', true), login: new Trend('ax_login_ms', true),
  signup: new Trend('ax_signup_ms', true),
};
const failed = new Rate('ax_failed');          // status 0 or >= 500 on any request
const unexpected4xx = new Counter('ax_unexpected_4xx');
const timeouts = new Counter('ax_timeouts');
const s5xx = new Counter('ax_5xx');
const limited = new Counter('ax_429');
const burst429 = new Counter('ax_burst_429');  // K: 429s that the burst is SUPPOSED to produce
const burst5xx = new Counter('ax_burst_5xx');

export const options = {
  scenarios: {
    users: { executor: 'ramping-vus', startVUs: 0, stages: STAGES, gracefulRampDown: '15s', gracefulStop: '15s', exec: 'person' },
    burst: { executor: 'shared-iterations', vus: 1, iterations: 1, startTime: '15s', maxDuration: '60s', exec: 'burst' },
    admin: { executor: 'constant-vus', vus: 1, duration: `${STAGES.reduce((a, s) => a + parseInt(s.duration, 10), 0)}s`, exec: 'admin' },
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max', 'count'],
  thresholds: {
    ax_failed: [`rate<${THRESHOLDS.error_rate}`],
    'http_req_duration{kind:api}': [`p(95)<${THRESHOLDS.p95_ms}`, `p(99)<${THRESHOLDS.p99_ms}`],
    ax_chat_ttfb_ms: [`p(95)<${THRESHOLDS.chat_ttfb_p95_ms}`],
    ax_timeouts: [`count<=${THRESHOLDS.timeouts}`],
    ax_burst_5xx: ['count==0'],
    ax_burst_429: ['count>0'],   // the per-IP sign-in limit must actually engage
  },
  setupTimeout: '60s',
};

const ipOf = (n) => `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
function hdr(u, extra = {}) {
  return { headers: Object.assign({ authorization: `Bearer ${u.token}`, 'content-type': 'application/json', 'x-forwarded-for': u.ip }, extra), timeout: '30s', tags: { kind: 'api' } };
}
function note(r, trend, { expect4xx = false } = {}) {
  if (r.status === 0) { timeouts.add(r.error_code === 1050 ? 1 : 0); failed.add(1); return false; }
  if (r.status >= 500) { s5xx.add(1); failed.add(1); return false; }
  failed.add(0);
  if (r.status === 429) limited.add(1);
  else if (r.status >= 400 && !expect4xx) unexpected4xx.add(1);
  if (trend) trend.add(r.timings.duration);
  return r.status < 400;
}

export function setup() {
  const h = http.get(`${BASE}/api/health`);
  if (h.status !== 200) fail(`isolated server not healthy (${h.status})`);
  return { run: Date.now().toString(36) };
}

// One synthetic person. Weights approximate a real session: mostly reading, some writing, an occasional AI reply.
export function person(d) {
  const n = exec.vu.idInTest;                       // stable per virtual user
  const u = Object.assign({ ip: ipOf(1000 + n) }, USERS[(n - 1) % USERS.length]);
  const it = exec.vu.iterationInScenario;
  const peer = USERS[n % USERS.length];

  group('A homepage', () => {
    note(http.get(`${BASE}/`, { headers: { 'x-forwarded-for': u.ip }, tags: { kind: 'static' } }));
    note(http.get(`${BASE}/api/health`, { headers: { 'x-forwarded-for': u.ip }, tags: { kind: 'api' } }), m.read);
  });
  group('B session + J maintenance', () => {
    note(http.get(`${BASE}/api/auth/me`, hdr(u)), m.read);
    note(http.get(`${BASE}/api/maintenance`, { headers: { 'x-forwarded-for': u.ip }, tags: { kind: 'api' } }), m.read);
  });
  group('E history', () => {
    const r = http.get(`${BASE}/api/chats`, hdr(u)); note(r, m.read);
    const list = r.status === 200 ? (r.json('chats') || []) : [];
    if (list.length) note(http.get(`${BASE}/api/chats/${list[it % list.length].id}`, hdr(u)), m.read);
    note(http.get(`${BASE}/api/projects`, hdr(u)), m.read);
  });
  group('L database', () => { note(http.get(`${BASE}/api/health/db`, { headers: { 'x-forwarded-for': u.ip }, tags: { kind: 'api' } }), m.dbcheck); });
  group('F messages', () => {
    note(http.get(`${BASE}/api/dm/unread`, hdr(u)), m.dm);
    if (it % 2 === 0) {
      const c = http.post(`${BASE}/api/dm/conversations`, JSON.stringify({ email: peer.email }), hdr(u));
      if (note(c, m.dm)) {
        const id = c.json('conversation.id');
        note(http.post(`${BASE}/api/dm/conversations/${id}/messages`, JSON.stringify({ content: `load test ${d.run} ${it}`, client_id: `lt-${d.run}-${n}-${it}` }), hdr(u)), m.dm);
        note(http.get(`${BASE}/api/dm/conversations/${id}/messages`, hdr(u)), m.dm);
      }
    }
  });
  if (it % 3 === 0) group('E write (project create + delete)', () => {
    const c = http.post(`${BASE}/api/projects`, JSON.stringify({ name: `loadtest-${d.run}-${n}-${it}` }), hdr(u));
    if (note(c, m.write)) note(http.del(`${BASE}/api/projects/${c.json('project.id')}`, null, hdr(u)), m.write);
  });
  if (it % 4 === 1) group('H files', () => {
    const f = http.post(`${BASE}/api/files`, `synthetic file ${d.run} ${n} ${it}\n`.repeat(40), hdr(u, { 'content-type': 'text/plain', 'x-filename': `lt-${n}-${it}.txt` }));
    if (note(f, m.file)) {
      const id = f.json('file.id');
      note(http.get(`${BASE}/api/files/${id}/download`, hdr(u)), m.file);
      note(http.del(`${BASE}/api/files/${id}`, null, hdr(u)), m.file);
    }
  });
  if (it % 5 === 2) group('D chat', () => {
    const c = http.post(`${BASE}/api/chats`, JSON.stringify({ title: `loadtest-${d.run}` }), hdr(u));
    if (note(c, m.write)) {
      const id = c.json('chat.id');
      const r = http.post(`${BASE}/api/chats/${id}/messages`, JSON.stringify({ content: 'Reply with one short sentence.' }), hdr(u));
      if (note(r)) { m.chat_ttfb.add(r.timings.waiting); m.chat_total.add(r.timings.duration); check(r, { 'chat streamed': (x) => String(x.body).includes('data:') }); }
      note(http.del(`${BASE}/api/chats/${id}?purge=1`, null, hdr(u)), m.write);
    }
  });
  if (it % 10 === 3) group('B concurrent login', () => {
    const r = http.post(`${BASE}/api/auth/login`, JSON.stringify({ email: u.email, password: u.password, client: 'mobile' }), { headers: { 'content-type': 'application/json', 'x-forwarded-for': u.ip }, timeout: '30s', tags: { kind: 'api' } });
    note(r, m.login, { expect4xx: true });
  });
  if (it % 25 === 4) group('C registration', () => {
    const email = `lt-signup-${d.run}-${n}-${it}@example.test`;
    const r = http.post(`${BASE}/api/auth/signup`, JSON.stringify({ email, password: 'Synthetic-Passw0rd!' }), { headers: { 'content-type': 'application/json', 'x-forwarded-for': u.ip }, timeout: '30s', tags: { kind: 'api' } });
    note(r, m.signup, { expect4xx: true }); check(r, { 'signup accepted or limited': (x) => x.status === 202 || x.status === 429 });
  });
  sleep(1 + Math.random() * 2);   // think time
}

// K: 40 sign-ins from one address within a second. The limit (30 per 15 min per IP) must answer 429, never 5xx.
export function burst() {
  const u = USERS[0]; const ip = '10.240.0.1';
  const reqs = Array.from({ length: 40 }, () => ['POST', `${BASE}/api/auth/login`, JSON.stringify({ email: u.email, password: 'wrong-password' }), { headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, timeout: '30s', tags: { kind: 'burst' } }]);
  for (const r of http.batch(reqs)) { if (r.status === 429) burst429.add(1); if (r.status >= 500 || r.status === 0) burst5xx.add(1); }
}

// G + I: one administrator keeps the dashboard open (Feature Catalogue, overview, health) during the run.
export function admin() {
  const a = ACC.admin; const h = { headers: { cookie: a.cookie, 'x-forwarded-for': '10.250.0.1' }, timeout: '30s', tags: { kind: 'api' } };
  for (const p of ['/api/admin/features', '/api/admin/overview', '/api/admin/health']) note(http.get(BASE + p, h), m.admin);
  sleep(5);
}

export function handleSummary(data) {
  return { [__ENV.SUMMARY_FILE || 'summary.json']: JSON.stringify(data) };
}
