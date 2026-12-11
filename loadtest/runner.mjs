// Approx load-test runner, used by .github/workflows/load-test.yml.
//   node runner.mjs claim    → asks the server for the run (or requests a sandbox run); writes run.json and step outputs.
//   node runner.mjs execute  → runs k6 with the server's settings, streams progress, aborts on bad windows / admin cancel /
//                              time limit, then reports measured results. Never invents a number.
// Auth: a GitHub Actions OIDC token (audience approx-ai-load-test), fetched fresh for each call. No stored secret.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { Aggregator, findBreakpoint, shouldAbort, publicSeries } from './lib.mjs';

const API = (process.env.APPROX_API_URL || 'https://approx-ai.vercel.app').replace(/\/$/, '');
const WORK = process.env.LOADTEST_WORKDIR || process.cwd();
const RUN_FILE = path.join(WORK, 'run.json');
const OUT_FILE = path.join(WORK, 'k6-out.json');
const K6 = process.env.K6_BIN || 'k6';
const PROGRESS_MS = Number(process.env.PROGRESS_MS || 10_000);

const log = (...a) => console.log(...a);
const ghOut = (k, v) => { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };
const summaryMd = (s) => { if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${s}\n`); };
const annotate = (level, title, msg) => log(`::${level} title=${title}::${msg}`);

async function token() {
  if (process.env.ACTIONS_ID_TOKEN_REQUEST_URL) {
    const r = await fetch(`${process.env.ACTIONS_ID_TOKEN_REQUEST_URL}&audience=approx-ai-load-test`, { headers: { authorization: `bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` }, signal: AbortSignal.timeout(20_000) });
    const v = (await r.json()).value; if (!v) throw new Error('no OIDC token'); log(`::add-mask::${v}`); return v;
  }
  if (process.env.LOADTEST_TOKEN_URL) return (await (await fetch(process.env.LOADTEST_TOKEN_URL)).text()).trim();   // local tests only
  throw new Error('No GitHub Actions identity available');
}

/** POST with retries on network / 5xx / 429 (3 attempts). Throws on 4xx (a configuration problem). */
async function post(p, body) {
  for (let attempt = 1; ; attempt++) {
    let r; let txt = '';
    try {
      r = await fetch(API + p, { method: 'POST', headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
      txt = await r.text();
      if (r.ok) return JSON.parse(txt);
      if (r.status < 500 && r.status !== 429) throw Object.assign(new Error(`HTTP ${r.status}: ${txt.slice(0, 300)}`), { fatal: true });
    } catch (e) { if (e.fatal || attempt >= 3) throw e; }
    if (attempt >= 3) throw new Error(`HTTP ${r?.status}: ${txt.slice(0, 300)}`);
    await new Promise((res) => setTimeout(res, attempt * 5000));
  }
}

async function claim() {
  const body = {};
  if (process.env.RUN_ID) body.run_id = process.env.RUN_ID;
  else if (process.env.SANDBOX_PROFILE) {
    body.sandbox = { target: 'sandbox', profile: process.env.SANDBOX_PROFILE, vus: Number(process.env.SANDBOX_VUS), duration_s: Number(process.env.SANDBOX_DURATION_S),
      ...(Number(process.env.SANDBOX_RPS_CAP) > 0 ? { rps_cap: Number(process.env.SANDBOX_RPS_CAP) } : {}) };
  }
  const r = await post('/api/loadtest/claim', body);
  if (!r.run) { annotate('notice', 'No load test to run', r.reason); ghOut('target', 'none'); summaryMd(`### Load test\nNothing to run: \`${r.reason}\``); return; }
  fs.writeFileSync(RUN_FILE, JSON.stringify(r.run, null, 2));
  ghOut('target', r.run.target); ghOut('run_id', r.run.id);
  annotate('notice', 'Load test claimed', JSON.stringify({ id: r.run.id, target: r.run.target, profile: r.run.profile, max_vus: r.run.max_vus, duration_s: r.run.duration_s, rps_cap: r.run.rps_cap, thresholds: r.run.thresholds }));
}

/** CPU % and resident memory of the sandbox server process, read from /proc (real values; sandbox only). */
function infraSampler(pid) {
  if (!pid || !fs.existsSync(`/proc/${pid}/stat`)) return null;
  const hz = Number(execFileSync('getconf', ['CLK_TCK']).toString().trim()) || 100;
  const samples = []; let last = null;
  const read = () => {
    try {
      const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
      const ticks = Number(st[11]) + Number(st[12]); const rss = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1];
      const t = Date.now();
      if (last) samples.push({ t, cpu_pct: Math.round(((ticks - last.ticks) / hz / ((t - last.t) / 1000)) * 1000) / 10, rss_mb: rss ? Math.round(Number(rss) / 102.4) / 10 : null });
      last = { t, ticks };
    } catch { /* process ended */ }
  };
  read();
  const timer = setInterval(read, 5000);
  return { stop: () => clearInterval(timer), data: () => ({ source: 'sandbox_server_process', note: 'The sandbox copy of the backend on the GitHub runner (CPU % of one core).', samples }) };
}

async function execute() {
  if (!fs.existsSync(RUN_FILE)) { log('No claimed run.'); return 0; }
  const run = JSON.parse(fs.readFileSync(RUN_FILE, 'utf8'));
  const th = run.thresholds;
  const cfgFile = path.join(WORK, 'k6-config.json');
  fs.writeFileSync(cfgFile, JSON.stringify(run));
  let version = null; try { version = execFileSync(K6, ['version']).toString().split('\n')[0].trim(); } catch { /* reported as null */ }
  const agg = new Aggregator({ durationS: run.duration_s, stages: run.stages });
  const infra = run.target === 'sandbox' ? infraSampler(Number(process.env.SERVER_PID)) : null;
  try { fs.unlinkSync(OUT_FILE); } catch { /* none */ }

  const k6 = spawn(K6, ['run', '--quiet', '--no-usage-report', '--out', `json=${OUT_FILE}`, '-e', `CONFIG_FILE=${cfgFile}`, path.join(path.dirname(new URL(import.meta.url).pathname), 'approx.k6.js')], { stdio: ['ignore', 'inherit', 'inherit'] });
  const exited = new Promise((res) => k6.on('exit', (code, sig) => res({ code, sig })));
  let abortReason = null; let offset = 0; let rest = '';
  const stop = (why) => { if (abortReason) return; abortReason = why; annotate('warning', 'Stopping the load test', why); k6.kill('SIGINT'); setTimeout(() => k6.kill('SIGKILL'), 20_000).unref(); };
  // Hard time limit: the planned duration plus 90 s.
  const hard = setTimeout(() => stop(`time limit: still running ${run.duration_s + 90} s after start`), (run.duration_s + 90) * 1000);
  const readNew = () => {
    if (!fs.existsSync(OUT_FILE)) return;
    const fd = fs.openSync(OUT_FILE, 'r'); const size = fs.fstatSync(fd).size;
    if (size > offset) { const buf = Buffer.alloc(size - offset); fs.readSync(fd, buf, 0, buf.length, offset); offset = size; const lines = (rest + buf.toString('utf8')).split('\n'); rest = lines.pop(); lines.forEach((l) => agg.add(l)); }
    fs.closeSync(fd);
  };
  let done = false;
  const loop = (async () => {
    while (!done) {
      await new Promise((r) => setTimeout(r, PROGRESS_MS)); if (done) break;
      readNew();
      const complete = agg.series({ complete: true });
      const why = shouldAbort(complete, th); if (why) stop(`threshold: ${why}`);
      try {
        const r = await post(`/api/loadtest/runs/${run.id}/progress`, { series: publicSeries(agg.series()), infra: infra?.data() });
        if (r.abort) stop(r.reason === 'cancelled_by_admin' ? 'cancelled by an administrator' : `server: ${r.reason}`);
      } catch (e) { log(`progress not recorded: ${e.message}`); }
    }
  })();
  const { code, sig } = await exited; done = true; clearTimeout(hard); infra?.stop(); await loop;
  readNew(); if (rest) agg.add(rest);

  const series = agg.series(); const summary = agg.summary();
  const bp = findBreakpoint(series, th);
  const withinLimits = summary.err_pct <= th.abort_err_pct && (summary.p95_ms ?? Infinity) <= th.abort_p95_ms;
  let outcome; let reason = abortReason;
  if (abortReason) outcome = 'aborted';
  else if (code === 99) { outcome = 'aborted'; reason = 'k6 threshold crossed (whole-test error rate or p95)'; }
  else if (code === 0 && summary.requests > 0 && withinLimits && !bp.found) outcome = 'passed';
  else { outcome = 'failed'; reason = code !== 0 ? `k6 exited with code ${code}${sig ? ` (${sig})` : ''}` : !summary.requests ? 'no requests were measured' : bp.found ? 'a threshold was crossed during the test' : 'results above the limits'; }
  summary.thresholds_ok = outcome === 'passed'; summary.k6_version = version;
  const res = await post(`/api/loadtest/runs/${run.id}/result`, { outcome, abort_reason: reason, summary, series: publicSeries(series), breakpoint: bp, infra: infra?.data() });

  annotate(outcome === 'passed' ? 'notice' : 'warning', `Load test ${res.status}`, JSON.stringify({ id: run.id, target: run.target, profile: run.profile, requests: summary.requests,
    rps_avg: summary.rps_avg, avg_ms: summary.avg_ms, p95_ms: summary.p95_ms, p99_ms: summary.p99_ms, err_pct: summary.err_pct, max_vus: summary.max_vus, max_vus_ok: res.max_vus_ok, reason }));
  if (bp.found) annotate('warning', 'Breakpoint', JSON.stringify(bp));
  summaryMd([`### Load test ${run.id} — ${res.status}`, `Target: **${run.target}** · profile **${run.profile}** · up to ${run.max_vus} virtual users (simulated clients) · ${run.duration_s} s · cap ${run.rps_cap} req/s`, '',
    '| requests | avg req/s | avg ms | p95 ms | p99 ms | errors % | peak VUs | highest VUs within limits |', '|---|---|---|---|---|---|---|---|',
    `| ${summary.requests} | ${summary.rps_avg} | ${summary.avg_ms} | ${summary.p95_ms} | ${summary.p99_ms} | ${summary.err_pct} | ${summary.max_vus} | ${res.max_vus_ok ?? '—'} |`, '',
    reason ? `Stopped / failed because: ${reason}` : 'All thresholds held.', bp.found ? `Breakpoint: ${bp.stage}, ${bp.vus} VUs, endpoint ${bp.endpoint}, ${bp.category}` : ''].join('\n'));
  return outcome === 'passed' ? 0 : 1;
}

const cmd = process.argv[2];
try {
  if (cmd === 'claim') await claim();
  else if (cmd === 'execute') {
    try { process.exitCode = await execute(); } catch (e) {
      // k6 could not start or the runner broke: report the run as failed with the reason rather than leaving it "running".
      if (fs.existsSync(RUN_FILE)) {
        const run = JSON.parse(fs.readFileSync(RUN_FILE, 'utf8'));
        await post(`/api/loadtest/runs/${run.id}/result`, { outcome: 'failed', abort_reason: `runner error: ${e.message}`.slice(0, 200), summary: null, series: [] }).catch(() => {});
      }
      throw e;
    }
  }
  else { console.error('usage: runner.mjs claim|execute'); process.exitCode = 2; }
} catch (e) { annotate('error', 'Load runner error', e.message.replace(/\s+/g, ' ').slice(0, 400)); process.exitCode = 1; }
