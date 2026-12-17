// Approx AI — isolated load-testing environment and staged runner.
//
// Starts the REAL Approx backend (backend/src/server.js, the same code Vercel runs) on 127.0.0.1 with:
//   * its own scratch libSQL database (a new temporary file every run; never a libsql:// URL — refused below),
//   * synthetic accounts only (<n>@example.test), created through the real sign-up / sign-in API,
//   * a Supabase Auth test double (backend/test/fake-supabase.js) — no real accounts, no real email,
//   * MAIL_TRANSPORT=outbox (mail is stored, never sent) and the labelled simulated model (APPROX_DEV_PROVIDER=1),
//     so no AI provider is called and nothing is charged,
// then runs scenarios.k6.js at 10 → 25 → 50 → 100 → 250 → 500 virtual users, moving up only when the previous stage
// passes every threshold, followed by spike, stress, recovery and (optionally) soak runs. Finally it checks data
// integrity and that the synthetic test data was cleaned up, and writes results/<timestamp>/report.json + report.md.
//
// What this does NOT measure (stated in every report): Vercel's serverless platform, Turso's network latency and the
// real AI provider. Those need the staging deployment (README.md, "Staging"). Numbers here are for one Node process
// on the machine that runs the test, with the load generator on the same machine.
//
//   node loadtest/isolated/environment.mjs                 # full staged run (~25 min)
//   LEVELS=10,25 node loadtest/isolated/environment.mjs    # only some stages
//   EXTRA=none   node loadtest/isolated/environment.mjs    # skip spike/stress/recovery/soak
//   SOAK_S=1800  node loadtest/isolated/environment.mjs    # add a 30-minute soak at 50 users
//   K6_BIN=/path/to/k6                                       # default: k6 on PATH
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const K6 = process.env.K6_BIN || 'k6';
// MAX_USERS raises the 1,000-user ceiling for a breaking-point run on a machine you have sized for it.
const MAX_USERS = Math.max(1000, parseInt(process.env.MAX_USERS || '1000', 10) || 1000);
// BULK_ROWS fills the scratch database with synthetic filler rows first (bulk-seed.mjs).
const BULK_ROWS = Math.max(0, parseInt(process.env.BULK_ROWS || '0', 10) || 0);
const LEVELS = (process.env.LEVELS || '10,25,50,100,250,500').split(',').map((x) => parseInt(x, 10)).filter((x) => x > 0 && x <= MAX_USERS);
const HOLD_S = parseInt(process.env.HOLD_S || '60', 10);
const EXTRA = (process.env.EXTRA || 'spike,stress,recovery').split(',').filter((x) => x && x !== 'none');
const SOAK_S = parseInt(process.env.SOAK_S || '0', 10);
const N_USERS = Math.max(...LEVELS, 10) + 10;

// ---------- safety: this environment can only ever be local ----------
for (const k of ['APPROX_DB_URL', 'APPROX_DB_AUTH_TOKEN', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'MAIL_SMTP_PASS', 'GEMINI_API_KEY']) {
  if (process.env[k]) { console.error(`Refusing to start: ${k} is set in this shell. The isolated environment must not see real credentials.`); process.exit(2); }
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.join(here, 'results', stamp);
fs.mkdirSync(outDir, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-isolated-'));
Object.assign(process.env, {
  APPROX_DATA_DIR: dataDir, APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', MAIL_TRANSPORT: 'outbox', APPROX_TRUST_PROXY: '1',
  APPROX_CONNECTOR_KEY: 'isolated-loadtest-key-not-a-secret', APPROX_ADMIN_EMAILS: 'admin@example.test',
  QUOTA_WINDOW_LIMIT: '100000',   // the chat quota is a product rule, not a capacity limit; K tests the IP limits instead
});
const { startFakeSupabase } = await import(path.join(root, 'backend/test/fake-supabase.js'));
const sb = await startFakeSupabase();
Object.assign(process.env, { SUPABASE_URL: sb.url, SUPABASE_PUBLISHABLE_KEY: sb.publishableKey, SUPABASE_SECRET_KEY: sb.secretKey });
const { createServer } = await import(path.join(root, 'backend/src/server.js'));
const db = await import(path.join(root, 'backend/src/db.js'));
// SERVER_PROCS > 1 runs several copies of the app behind one port (node:cluster), like serverless instances
// sharing one database. The default (1) is a single process, as before.
let bulk = null;
if (BULK_ROWS) {
  await db.getDb();                                       // schema + migrations first, then the filler rows
  db.close();                                             // one connection at a time: the seed runs in its own process
  const file = process.env.APPROX_DB_FILE || path.join(dataDir, 'approx.db');
  console.log(`Filling the scratch database with ${BULK_ROWS.toLocaleString('en-US')} synthetic rows`);
  const code = await new Promise((r) => spawn(process.execPath, ['--no-warnings', path.join(here, 'bulk-seed.mjs'), file, String(BULK_ROWS)], { stdio: 'inherit' }).on('exit', r));
  if (code !== 0) throw new Error(`bulk seed failed (${code})`);
  bulk = JSON.parse(fs.readFileSync(`${file}.bulk.json`, 'utf8'));
  await db.getDb();
}
const PROCS = Math.max(1, Math.min(os.cpus().length, parseInt(process.env.SERVER_PROCS || '1', 10) || 1));
let BASE; let stopApp = () => {};
if (PROCS === 1) {
  const app = createServer();
  stopApp = () => { app.close(); app.closeAllConnections?.(); };
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${app.address().port}`;
} else {
  await db.getDb();                                       // schema + migrations once, before the copies start
  const probe = (await import('node:net')).createServer();
  const port = await new Promise((r) => probe.listen(0, '127.0.0.1', () => r(probe.address().port)));
  await new Promise((r) => probe.close(r));
  const cluster = (await import('node:cluster')).default;
  cluster.setupPrimary({ exec: path.join(here, 'worker.mjs'), args: [String(port)], silent: false });
  await Promise.all(Array.from({ length: PROCS }, () => new Promise((r, j) => { const w = cluster.fork(process.env); w.once('message', (m) => m === 'listening' && r()); w.once('exit', (c) => j(new Error(`app process exited ${c}`))); })));
  stopApp = () => { for (const w of Object.values(cluster.workers)) w.kill(); };
  process.on('exit', stopApp);
  BASE = `http://127.0.0.1:${port}`;
}
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
log(`Isolated environment on ${BASE} (${PROCS} app process${PROCS > 1 ? 'es' : ''}); scratch database in ${dataDir}`);

// ---------- synthetic data ----------
const post = (p, body, ip) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) });
const users = [];
for (let i = 1; i <= N_USERS; i++) {
  const u = { email: `lt${String(i).padStart(4, '0')}@example.test`, password: `Synthetic-${i}-Passw0rd!` };
  const ip = `10.200.${i >> 8}.${i & 255}`;
  const s = await post('/api/auth/signup', u, ip); if (s.status !== 202) throw new Error(`synthetic signup ${i}: ${s.status}`);
  sb.confirm(u.email);
  const l = await post('/api/auth/login', { ...u, client: 'mobile' }, ip); if (l.status !== 200) throw new Error(`synthetic login ${i}: ${l.status}`);
  u.token = (await l.json()).token;
  users.push(u);
}
const admin = { email: 'admin@example.test', password: 'Synthetic-Admin-Passw0rd!' };
await post('/api/auth/signup', admin, '10.250.0.1'); sb.confirm(admin.email);
await db.run("UPDATE users SET role = 'superadmin', email_verified = 1 WHERE email = ?", admin.email);
const al = await post('/api/admin/auth/login', admin, '10.250.0.1');
if (al.status !== 200) throw new Error(`synthetic admin login: ${al.status}`);
admin.cookie = al.headers.get('set-cookie').split(';')[0];
// A little history per person so reads are not against empty tables.
for (const u of users.slice(0, Math.min(users.length, 120))) {
  const h = { authorization: `Bearer ${u.token}`, 'content-type': 'application/json' };
  for (let c = 0; c < 2; c++) await fetch(BASE + '/api/chats', { method: 'POST', headers: h, body: JSON.stringify({ title: `history ${c}` }) });
  await fetch(BASE + '/api/projects', { method: 'POST', headers: h, body: JSON.stringify({ name: `history project` }) });
}
await db.run('DELETE FROM rate_buckets');   // seeding must not eat the limits the test exercises
const accountsFile = path.join(outDir, 'accounts.json');   // synthetic only; deleted at the end
fs.writeFileSync(accountsFile, JSON.stringify({ users, admin }));
const baseline = await counts();
log(`Seeded ${users.length} synthetic people + 1 admin`);

// ---------- resource sampling (single process: the server itself; SERVER_PROCS > 1: the whole machine) ----------
const samples = [];
let lastCpu = process.cpuUsage(); let lastT = process.hrtime.bigint();
const machineTimes = () => os.cpus().reduce((a, c) => { const t = c.times; const tot = t.user + t.nice + t.sys + t.idle + t.irq; return { busy: a.busy + tot - t.idle, total: a.total + tot }; }, { busy: 0, total: 0 });
let lastMachine = machineTimes();
const sampler = setInterval(async () => {
  const c = process.cpuUsage(); const t = process.hrtime.bigint();
  let cpuPct = ((c.user - lastCpu.user + c.system - lastCpu.system) / 1000) / (Number(t - lastT) / 1e6) * 100;
  lastCpu = c; lastT = t;
  if (PROCS > 1) {                                        // several app processes: report the whole machine (all cores, k6 included), 100 % = every core busy
    const m = machineTimes(); const busy = m.busy - lastMachine.busy, total = m.total - lastMachine.total;
    lastMachine = m; cpuPct = total > 0 ? (busy / total) * 100 : 0;
  }
  const t0 = performance.now(); await db.one('SELECT 1 AS ok'); const dbMs = performance.now() - t0;
  samples.push({ t: Date.now(), cpu_pct: +cpuPct.toFixed(1), rss_mb: +(process.memoryUsage().rss / 1048576).toFixed(1), heap_mb: +(process.memoryUsage().heapUsed / 1048576).toFixed(1), db_ms: +dbMs.toFixed(2) });
}, 1000);

async function counts() {
  const one = async (sql) => (await db.one(sql)).n;
  return {
    users: await one('SELECT COUNT(*) n FROM users'),
    loadtest_projects: await one("SELECT COUNT(*) n FROM projects WHERE name LIKE 'loadtest-%'"),
    loadtest_chats: await one("SELECT COUNT(*) n FROM chats WHERE title LIKE 'loadtest-%' AND deleted_at IS NULL"),
    files: await one('SELECT COUNT(*) n FROM files'),
    dm_messages: await one('SELECT COUNT(*) n FROM dm_messages'),
  };
}

function runK6(profile, vus, holdS) {
  const summary = path.join(outDir, `${profile}-${vus}vu.summary.json`);
  const args = ['run', '--quiet', '--no-usage-report', '-e', `BASE_URL=${BASE}`, '-e', `ACCOUNTS_FILE=${accountsFile}`, '-e', `VUS=${vus}`, '-e', `PROFILE=${profile}`,
    '-e', `HOLD_S=${holdS}`, '-e', `SUMMARY_FILE=${summary}`, '-e', `MAX_USERS=${MAX_USERS}`, path.join(here, 'scenarios.k6.js')];
  const from = samples.length;
  return new Promise((resolve) => {
    const p = spawn(K6, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stdout.on('data', () => {}); p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (code) => {
      let data = null; try { data = JSON.parse(fs.readFileSync(summary, 'utf8')); } catch { /* k6 failed before summary */ }
      resolve(summarize(profile, vus, code, data, samples.slice(from), err));
    });
  });
}

function summarize(profile, vus, code, data, res, err) {
  const v = (k, s) => data?.metrics?.[k]?.values?.[s] ?? null;
  const api = 'http_req_duration{kind:api}';
  const r = {
    profile, target_vus: vus, k6_exit: code, peak_vus: v('vus_max', 'max'),
    requests: v('http_reqs', 'count'), rps: v('http_reqs', 'rate') && +v('http_reqs', 'rate').toFixed(1),
    api_ms: { avg: v(api, 'avg'), med: v(api, 'med'), p95: v(api, 'p(95)'), p99: v(api, 'p(99)'), max: v(api, 'max') },
    chat_ttfb_ms: { med: v('ax_chat_ttfb_ms', 'med'), p95: v('ax_chat_ttfb_ms', 'p(95)'), count: v('ax_chat_ttfb_ms', 'count') },
    chat_total_ms: { med: v('ax_chat_total_ms', 'med'), p95: v('ax_chat_total_ms', 'p(95)') },
    by_area_p95_ms: Object.fromEntries(['ax_read_ms', 'ax_write_ms', 'ax_db_check_ms', 'ax_dm_ms', 'ax_file_ms', 'ax_admin_ms', 'ax_login_ms', 'ax_signup_ms'].map((k) => [k.slice(3, -3), v(k, 'p(95)')])),
    error_rate: v('ax_failed', 'rate'), http_5xx: v('ax_5xx', 'count') || 0, timeouts: v('ax_timeouts', 'count') || 0,
    http_429: v('ax_429', 'count') || 0, unexpected_4xx: v('ax_unexpected_4xx', 'count') || 0,
    burst_429: v('ax_burst_429', 'count') || 0, burst_5xx: v('ax_burst_5xx', 'count') || 0,
    server_cpu_pct: res.length ? { avg: +(res.reduce((a, x) => a + x.cpu_pct, 0) / res.length).toFixed(1), max: Math.max(...res.map((x) => x.cpu_pct)) } : null,
    server_rss_mb_max: res.length ? Math.max(...res.map((x) => x.rss_mb)) : null,
    db_probe_ms: res.length ? { avg: +(res.reduce((a, x) => a + x.db_ms, 0) / res.length).toFixed(2), max: Math.max(...res.map((x) => x.db_ms)) } : null,
    thresholds: data ? Object.fromEntries(Object.entries(data.metrics).filter(([, x]) => x.thresholds).map(([k, x]) => [k, Object.values(x.thresholds).every((t) => t.ok !== false)])) : null,
  };
  r.passed = code === 0 && !!data && Object.values(r.thresholds).every(Boolean);
  if (!data) r.k6_error = err.slice(-1500);
  for (const k of ['avg', 'med', 'p95', 'p99', 'max']) if (r.api_ms[k] !== null) r.api_ms[k] = +r.api_ms[k].toFixed(1);
  return r;
}

// ---------- staged runs ----------
const results = [];
let maxPassed = 0;
for (const vus of LEVELS) {
  log(`Stage ${vus} virtual users (step, hold ${HOLD_S}s) …`);
  const r = await runK6('step', vus, HOLD_S); results.push(r);
  log(`  ${r.passed ? 'PASS' : 'FAIL'}  ${r.rps} req/s, p95 ${r.api_ms.p95} ms, p99 ${r.api_ms.p99} ms, errors ${((r.error_rate || 0) * 100).toFixed(2)} %, ${PROCS > 1 ? "machine" : "server"} CPU max ${r.server_cpu_pct?.max} %`);
  if (!r.passed) { log(`  Stopping the ladder: ${vus} users did not pass.`); break; }
  maxPassed = vus;
}
const peak = Math.max(maxPassed, 10);
for (const x of EXTRA) {
  const vus = x === 'recovery' ? 10 : x === 'stress' ? Math.min(500, Math.max(peak, 50)) : peak;
  log(`${x} run (${vus} virtual users) …`);
  const r = await runK6(x, vus, HOLD_S); results.push(r);
  log(`  ${r.passed ? 'PASS' : 'FAIL'}  ${r.rps} req/s, p95 ${r.api_ms.p95} ms, errors ${((r.error_rate || 0) * 100).toFixed(2)} %`);
}
if (SOAK_S > 0) { log(`soak run (50 users, ${SOAK_S}s) …`); results.push(await runK6('soak', 50, SOAK_S)); }

// ---------- recovery comparison, integrity and cleanup ----------
const first = results.find((r) => r.profile === 'step' && r.target_vus === 10);
const rec = results.find((r) => r.profile === 'recovery');
const recovery = first && rec ? { baseline_p95_ms: first.api_ms.p95, after_load_p95_ms: rec.api_ms.p95, recovered: rec.passed && rec.api_ms.p95 <= Math.max(first.api_ms.p95 * 1.5, first.api_ms.p95 + 20) } : null;
const after = await counts();
const integrity = {
  synthetic_signups_created: after.users - baseline.users,
  loadtest_projects_left: after.loadtest_projects, loadtest_chats_left: after.loadtest_chats,
  files_left_vs_baseline: after.files - baseline.files, dm_messages_written: after.dm_messages - baseline.dm_messages,
  dm_duplicates: (await db.one('SELECT COUNT(*) n FROM (SELECT conversation_id, sender_id, client_id, COUNT(*) c FROM dm_messages GROUP BY 1,2,3 HAVING c > 1)')).n,
  dm_cross_access_rows: (await db.one('SELECT COUNT(*) n FROM dm_messages m WHERE NOT EXISTS (SELECT 1 FROM dm_participants p WHERE p.conversation_id = m.conversation_id AND p.user_id = m.sender_id)')).n,
  real_email_sent: 0, real_ai_calls: 0,
};
clearInterval(sampler);
const report = {
  generated: new Date().toISOString(), environment: { kind: 'isolated-local', base: BASE, node: process.version, cpus: os.cpus().length, mem_gb: +(os.totalmem() / 2 ** 30).toFixed(1), synthetic_users: users.length,
    note: 'Real Approx backend code; scratch libSQL file database; Supabase test double; simulated model; load generator on the same machine. Not a measurement of Vercel, Turso or the AI provider.' },
  thresholds: { error_rate: '< 1 %', api_p95_ms: '< 1000', api_p99_ms: '< 2500', chat_ttfb_p95_ms: '< 3000', timeouts: 0, rate_limit_burst: '429, never 5xx' },
  bulk_data: bulk, max_passed_vus: maxPassed, results, recovery, integrity,
};
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
const row = (r) => `| ${r.profile} | ${r.target_vus} | ${r.passed ? 'PASS' : 'FAIL'} | ${r.rps ?? '—'} | ${r.api_ms.med ?? '—'} | ${r.api_ms.p95 ?? '—'} | ${r.api_ms.p99 ?? '—'} | ${((r.error_rate || 0) * 100).toFixed(2)} % | ${r.http_5xx} | ${r.timeouts} | ${r.chat_ttfb_ms.p95 === null ? '—' : Math.round(r.chat_ttfb_ms.p95)} | ${r.server_cpu_pct?.max ?? '—'} % | ${r.server_rss_mb_max ?? '—'} | ${r.db_probe_ms?.max ?? '—'} |`;
fs.writeFileSync(path.join(outDir, 'report.md'), [
  `# Isolated load test — ${report.generated}`, '', report.environment.note, '',
  `Machine: ${report.environment.cpus} CPUs, ${report.environment.mem_gb} GB, Node ${report.environment.node}. Synthetic people: ${users.length}.`, '',
  '| Run | Users | Result | req/s | median ms | p95 ms | p99 ms | errors | 5xx | timeouts | chat TTFB p95 ms | server CPU max | RSS MB max | DB probe max ms |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|', ...results.map(row), '',
  `Highest stage passed: **${maxPassed} virtual users** (in this environment only).`, '',
  `Recovery: ${recovery ? JSON.stringify(recovery) : 'not run'}`, '', `Integrity: ${JSON.stringify(integrity)}`, '',
].join('\n'));
fs.rmSync(accountsFile, { force: true });
log(`Report: ${path.join(outDir, 'report.md')}`);
stopApp(); sb.close();
fs.rmSync(dataDir, { recursive: true, force: true });
process.exit(0);
