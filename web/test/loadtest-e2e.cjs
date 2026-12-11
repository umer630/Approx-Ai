// Load & Performance Center end to end in Chromium: admin signs in → the page shows "Not available" for metrics the
// platform cannot measure → requests a sandbox smoke test (queued, manual-start instructions since automatic dispatch is
// not configured) → a REAL k6 run (loadtest/runner.mjs + k6, when K6_BIN is set) executes it against this server while the
// page updates live → results, charts, dials and history appear → production is limited (profiles, VUs, confirmation) →
// a breakpoint run shows stage / time / endpoint / category → Stop cancels → tooltip, dark mode, phone width, no errors.
// The GitHub OIDC key is replaced by a local test key (setJwksFetcher); everything else is the real server.
//   K6_BIN=/path/to/k6 node web/test/loadtest-e2e.cjs     (without K6_BIN the k6 step is replaced by recorded runner posts)
const { chromium } = require('playwright');
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os'); const crypto = require('crypto');
const { spawn } = require('child_process');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const REAL_K6 = !!process.env.K6_BIN;

(async () => {
  const adminEmail = 'owner@mailbox.dev'; const password = 'LoadTest42x';
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-lt-')), APPROX_ENV: 'test', APPROX_CONNECTOR_KEY: 'test-key-123456789', APPROX_ADMIN_EMAILS: adminEmail });
  delete process.env.LOADTEST_GITHUB_TOKEN; delete process.env.LOADTEST_STAGING_URL;
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const { setJwksFetcher } = await import(path.join(__dirname, '../../backend/src/ghoidc.js'));
  const gh = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  setJwksFetcher(async () => [{ ...gh.publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' }]);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const token = () => { const t = Math.floor(Date.now() / 1000); const hd = b64({ alg: 'RS256', typ: 'JWT', kid: 'e2e' });
    const bd = b64({ iss: 'https://token.actions.githubusercontent.com', aud: 'approx-ai-load-test', repository: 'umer630/Approx-Ai', ref: 'refs/heads/ccr-b9e70091-57vl48',
      workflow_ref: 'umer630/Approx-Ai/.github/workflows/load-test.yml@refs/heads/ccr-b9e70091-57vl48', run_id: '9001', actor: 'e2e', iat: t, nbf: t - 5, exp: t + 300 });
    return `${hd}.${bd}.${crypto.sign('RSA-SHA256', Buffer.from(`${hd}.${bd}`), gh.privateKey).toString('base64url')}`; };
  const tokenSrv = http.createServer((q, s) => s.end(token())); await new Promise((r) => tokenSrv.listen(0, '127.0.0.1', r));
  const app = createServer(); await new Promise((r) => app.listen(REAL_K6 ? 8080 : 0, '127.0.0.1', r));   // the sandbox target is 127.0.0.1:8080
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const runnerPost = async (p, body) => (await fetch(BASE + p, { method: 'POST', headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  await db.run('DELETE FROM rate_buckets');
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: adminEmail, password }) }); supabase.confirm(adminEmail);
  await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: adminEmail, password }) });
  await db.run("UPDATE users SET role = 'superadmin' WHERE email = ?", adminEmail); await db.run('DELETE FROM rate_buckets');

  const browser = await chromium.launch(); const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const a = await ctx.newPage();
  // Console 400 = the intended refusal of the unconfirmed production test below; anything else counts as an error.
  a.on('pageerror', (e) => errs.push(String(e))); a.on('console', (m) => { if (m.type() === 'error' && !/favicon|401|status of 400/.test(m.text())) errs.push(m.text()); });
  await a.goto(BASE + '/admin/login', { waitUntil: 'networkidle' });
  await a.fill('#admin-email', adminEmail); await a.fill('#admin-password', password); await a.click('button[type=submit]');
  await a.waitForSelector('a[href="/admin/load"]');
  ok('navigation has "Load & Performance"', (await a.locator('a[href="/admin/load"]').innerText()).includes('Load & Performance'));
  await a.click('a[href="/admin/load"]'); await a.waitForSelector('#lt-form');
  let txt = await a.locator('.lt').innerText();
  ok('no invented metrics: CPU/memory and DB pool say "Not available"; no capacity claimed', /CPU \/ memory\s*Not available/.test(txt) && /DB connections \/ pool\s*Not available/.test(txt) && /Max VUs within limits\s*Not tested/.test(txt), txt.slice(0, 400));
  ok('virtual users are described as simulated clients, not people', /simulated clients, not people/.test(txt));

  // production limits in the form
  await a.selectOption('#lt-target', 'production');
  const prodProfiles = await a.locator('#lt-profile option').evaluateAll((o) => o.map((x) => x.value));
  ok('production offers only smoke and load, max 25 VUs, typed confirmation + window', prodProfiles.join() === 'smoke,load' && (await a.getAttribute('#lt-vus', 'max')) === '25' && await a.locator('#lt-confirm').count() === 1);
  await a.click('#lt-submit'); await a.getByRole('button', { name: 'Schedule' }).last().click();
  await a.waitForSelector('#lt-request-result .lt-err');
  ok('production test without the typed confirmation is refused by the server', /Type RUN PRODUCTION TEST/.test(await a.locator('#lt-request-result').innerText()));
  ok('staging is shown as not configured (disabled)', await a.locator('#lt-target option[value="staging"]').evaluate((o) => o.disabled && /not configured/.test(o.textContent)));

  // sandbox smoke request
  await a.selectOption('#lt-target', 'sandbox'); await a.selectOption('#lt-profile', 'smoke');
  await a.fill('#lt-vus', '2'); await a.fill('#lt-duration', '35'); await a.click('#lt-submit');
  await a.waitForSelector('#lt-request-result code');
  const runId = (await a.locator('#lt-request-result code').first().innerText()).trim();
  ok('sandbox smoke test queued; manual start instructions shown (automatic start not configured)', /^lt_[0-9a-f]{16}$/.test(runId) && /Actions → load-test/.test(await a.locator('#lt-request-result').innerText()), runId);
  await a.waitForSelector('.lt-run .pill.lt-st.queued');
  ok('the queued test is shown with a Cancel button', await a.locator('#lt-cancel').count() === 1);

  // the runner executes it
  if (REAL_K6) {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-run-'));
    const env = { ...process.env, APPROX_API_URL: BASE, LOADTEST_TOKEN_URL: `http://127.0.0.1:${tokenSrv.address().port}/`, LOADTEST_WORKDIR: work, RUN_ID: runId, PROGRESS_MS: '4000', SERVER_PID: String(process.pid) };
    delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
    const runner = (cmd) => new Promise((res) => { const p = spawn(process.execPath, [path.join(__dirname, '../../loadtest/runner.mjs'), cmd], { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); p.on('exit', (code) => res({ code, out })); });
    const c = await runner('claim'); ok('runner claimed the queued test', c.code === 0 && /Load test claimed/.test(c.out), c.out.slice(-300));
    const ex = runner('execute');
    await a.waitForSelector('.lt-run .pill.lt-st.running', { timeout: 20000 });
    await a.waitForFunction(() => /live · as of/.test(document.querySelector('.lt-tiles')?.innerText || ''), null, { timeout: 30000 });
    ok('while k6 runs, the page shows live virtual users / req/s (auto-refresh)', true);
    const e = await ex; ok('real k6 run finished and reported (passed)', e.code === 0 && /Load test passed/.test(e.out), e.out.slice(-500));
  } else {
    const cl = await runnerPost('/api/loadtest/claim', { run_id: runId });
    const t0 = Date.now(); const ser = [0, 5, 10, 15, 20, 25, 30].map((s, i) => ({ t: t0 + s * 1000, s, vus: Math.min(2, i + 1), rps: 2.4, avg: 3 + i, p95: 6 + i, p99: 8 + i, err: 0, n: 12, stage: '2/2 · Hold at 2 VU' }));
    await runnerPost(`/api/loadtest/runs/${cl.run.id}/progress`, { series: ser.slice(0, 3) });
    await a.waitForFunction(() => /live · as of/.test(document.querySelector('.lt-tiles')?.innerText || ''), null, { timeout: 15000 });
    ok('while the runner reports, the page shows live values (auto-refresh)', true);
    await runnerPost(`/api/loadtest/runs/${cl.run.id}/result`, { outcome: 'passed', summary: { requests: 84, rps_avg: 2.4, rps_peak: 2.6, avg_ms: 4.2, p95_ms: 9.1, p99_ms: 11, err_pct: 0, max_vus: 2, duration_s: 35, thresholds_ok: true,
      endpoints: { liveness: { n: 30, err: 0, avg: 1.2, p95: 2 }, database: { n: 28, err: 0, avg: 4, p95: 7 } }, errors: {} }, series: ser, breakpoint: { found: false } });
  }
  await a.waitForSelector('.lt-run .pill.lt-st.passed', { timeout: 20000 });
  txt = await a.locator('.lt').innerText();
  ok('results: passed, measured capacity shown only for the sandbox', /Max VUs within limits\s*2 VUs/.test(txt) && /staging Not tested · production Not tested/.test(txt), txt.slice(0, 600));
  ok('charts: load, requests/s, response time, error rate (SVG)', await a.locator('.lt-chart svg').count() >= 4);
  ok('dials: load utilization ring, speedometer, error budget', await a.locator('.lt-ring').count() === 2 && await a.locator('.lt-gauge').count() === 1 && /Within limits/.test(await a.locator('.lt-dials').innerText()));
  ok('per-endpoint table with the real paths', /\/healthz/.test(await a.locator('.lt-endpoints').innerText()));
  ok('history lists the test', (await a.locator('#lt-history tbody tr').count()) === 1);
  // hover tooltip on the response-time chart
  const rt = a.locator('.lt-chart', { hasText: 'Response time' }).locator('.lt-hit');
  await rt.scrollIntoViewIfNeeded(); const bb = await rt.boundingBox(); await rt.hover({ position: { x: bb.width * 0.6, y: bb.height / 2 } });
  const tipDbg = await a.locator('.lt-chart', { hasText: 'Response time' }).evaluate((el) => ({ hidden: el.querySelector('.lt-tip').hidden, svgs: el.querySelectorAll('svg').length, text: el.querySelector('.lt-tip').innerText }));
  ok('hovering a chart shows a crosshair tooltip with p95 / p99', /p95/.test(await a.locator('.lt-chart', { hasText: 'Response time' }).locator('.lt-tip').innerText()) && await a.locator('.lt-chart', { hasText: 'Response time' }).locator('.lt-tip').isVisible(), JSON.stringify(tipDbg));
  await a.screenshot({ path: path.join(os.tmpdir(), 'lt-passed.png'), fullPage: true });

  // a breakpoint run (recorded runner posts: the k6 analysis itself is covered by backend/test/loadtest.test.js)
  const bp = await runnerPost('/api/loadtest/claim', { sandbox: { target: 'sandbox', profile: 'breakpoint', vus: 80, duration_s: 150 } });
  const t1 = Date.now(); const bser = Array.from({ length: 14 }, (_, i) => ({ t: t1 + i * 5000, s: i * 5, vus: 3 + i * 3, rps: 4 + i * 3, avg: i < 12 ? 20 + i : 600, p95: i < 12 ? 40 + i * 3 : 842, p99: i < 12 ? 60 + i * 3 : 900, err: i < 12 ? 0 : 12.7, n: 40, stage: '1/1 · Rise steadily to 80 VUs' }));
  await runnerPost(`/api/loadtest/runs/${bp.run.id}/result`, { outcome: 'aborted', abort_reason: 'threshold: error rate 12.7% above the 10% limit (1/1 · Rise steadily to 80 VUs)',
    summary: { requests: 2000, rps_avg: 20, avg_ms: 90, p95_ms: 720, p99_ms: 900, err_pct: 3.9, max_vus: 42, duration_s: 70, thresholds_ok: false, endpoints: { liveness: { n: 700, err: 80, avg: 50, p95: 800 } }, errors: { server_5xx: 80 } },
    series: bser, breakpoint: { found: true, at: t1 + 60000, offset_s: 60, stage: '1/1 · Rise steadily to 80 VUs', vus: 39, endpoint: 'liveness', category: 'server_5xx', err_pct: 12.7, p95_ms: 842, max_vus_ok: 36 } });
  await a.reload(); await a.waitForSelector('#lt-breakpoint');
  const bpt = await a.locator('#lt-breakpoint').innerText();
  ok('breakpoint card: stage, time, VUs, failing endpoint, error category, last level within limits', /Rise steadily to 80 VUs/.test(bpt) && /1:00 into the test/.test(bpt) && /\/healthz/.test(bpt) && /Server errors \(5xx\)/.test(bpt) && /Highest VUs within limits\s*36/.test(bpt), bpt);
  ok('every dial states its status in words, not color alone', await a.locator('.lt-dials .lt-status').count() === 3 && (await a.locator('.lt-dials .lt-status').allInnerTexts()).every((x) => /Within limits|Near the limit|Over the limit/.test(x)));
  ok('capacity = highest level measured within limits (36 on sandbox)', /Max VUs within limits\s*36 VUs/.test(await a.locator('.lt-tiles').innerText()));

  // Stop / cancel from the page
  await a.selectOption('#lt-profile', 'load'); await a.fill('#lt-vus', '5'); await a.fill('#lt-duration', '60'); await a.click('#lt-submit');
  await a.waitForSelector('.lt-run .pill.lt-st.queued'); await a.click('#lt-cancel'); await a.getByRole('button', { name: 'Stop test' }).last().click();
  await a.waitForSelector('.lt-run .pill.lt-st.cancelled', { timeout: 10000 });
  ok('Cancel stops a queued test', true);
  ok('history keeps all three tests', (await a.locator('#lt-history tbody tr').count()) === 3);
  // history row opens that test
  await a.locator('#lt-history tbody tr', { hasText: 'smoke' }).click(); await a.waitForSelector('.lt-run .pill.lt-st.passed');
  ok('clicking a history row shows that test', /Smoke test on sandbox/.test(await a.locator('.lt-run h2').innerText()));

  // dark mode uses its own chart steps; phone width has no horizontal scroll
  await a.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  ok('dark mode uses the dark palette steps', (await a.evaluate(() => getComputedStyle(document.querySelector('.lt')).getPropertyValue('--lt-s1').trim())) === '#338ced');
  await a.screenshot({ path: path.join(os.tmpdir(), 'lt-dark.png'), fullPage: true });
  await a.setViewportSize({ width: 390, height: 800 }); await a.waitForTimeout(400);
  ok('phone width: table cells keep their column names (cards)', await a.locator('#lt-history tbody td[data-label="Status"]').count() === 3);
  ok('phone width: no horizontal page scroll', await a.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), String(await a.evaluate(() => document.documentElement.scrollWidth)));
  await a.screenshot({ path: path.join(os.tmpdir(), 'lt-phone.png'), fullPage: true });
  ok('no page errors', errs.length === 0, errs.join(' | '));

  await browser.close(); app.close(); tokenSrv.close(); supabase.close();
  const failed = results.filter(([, p]) => !p).length;
  console.log(`\n${results.length - failed}/${results.length} passed${REAL_K6 ? ' (real k6 run)' : ''}`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
