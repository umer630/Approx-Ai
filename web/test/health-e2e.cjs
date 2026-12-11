// Admin → API Health in Chromium: admin signs in → every component has its own row and an honest status (Plans A/B
// "Not configured" without their settings; a worker "Running" only after a real poll) → the last successful check is
// shown → the full AI diagnostic is a separate button → dark mode, phone width, no page errors.
const { chromium } = require('playwright');
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };

(async () => {
  const adminEmail = 'owner@mailbox.dev'; const password = 'HealthTest42x';
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-hl-')), APPROX_ENV: 'test', APPROX_CONNECTOR_KEY: 'test-key-123456789', APPROX_ADMIN_EMAILS: adminEmail });
  for (const k of ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'VOICE_WORKER_KEY']) delete process.env[k];
  process.env.MEET_BOT_KEY = 'e2e-meet-bot-key-0123456789';
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: adminEmail, password }) }); supabase.confirm(adminEmail);
  await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: adminEmail, password }) });
  await db.run("UPDATE users SET role = 'superadmin' WHERE email = ?", adminEmail); await db.run('DELETE FROM rate_buckets');

  const browser = await chromium.launch(); const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const a = await ctx.newPage();
  a.on('pageerror', (e) => errs.push(String(e))); a.on('console', (m) => { if (m.type() === 'error' && !/favicon|401/.test(m.text())) errs.push(m.text()); });
  await a.goto(BASE + '/admin/login', { waitUntil: 'networkidle' });
  await a.fill('#admin-email', adminEmail); await a.fill('#admin-password', password); await a.click('button[type=submit]');
  await a.waitForSelector('a[href="/admin/health"]');
  ok('navigation has "API Health"', (await a.locator('a[href="/admin/health"]').innerText()).includes('API Health'));
  await a.click('a[href="/admin/health"]'); await a.waitForSelector('#hl-summary');
  const row = async (id) => (await a.locator(`tr[data-id="${id}"]`).innerText()).replace(/\s+/g, ' ');
  ok('core: API, database and authentication each have a row and are Operational', /Operational/.test(await row('api')) && /Operational/.test(await row('database')) && /Operational/.test(await row('auth')), await row('auth'));
  ok('internal fallback reported separately (not configured here)', /Not configured/.test(await row('fallback')), await row('fallback'));
  ok('Plan A: Not configured, names the missing settings', /Not configured.*LIVEKIT_URL/.test(await row('voice_rooms')), await row('voice_rooms'));
  ok('Plan B: configured but no worker poll → Not running (never "Running" without evidence)', /Not running/.test(await row('meet_agent')), await row('meet_agent'));
  ok('Plan C and email: separate rows; "Configured" is not shown as working', await a.locator('tr[data-id="agent_panel"]').count() === 1 && /not the same as working|Not configured/.test(await row('mail')), await row('mail'));
  ok('background workers listed (pump, load-test runner, GPU)', (await Promise.all(['worker:mail_pump', 'worker:load_test', 'worker:gpu'].map((id) => a.locator(`tr[data-id="${id}"]`).count()))).every((n) => n === 1));
  ok('last successful check shown', (await a.locator('#hl-last-ok').innerText()).trim() !== '—');

  // A real poll from the Meet agent worker (correct key) → "Running" after "Check now".
  const poll = await fetch(BASE + '/api/meet-bot/jobs', { headers: { 'x-meet-bot-key': process.env.MEET_BOT_KEY } });
  await a.getByRole('button', { name: 'Check now' }).click();
  await a.waitForFunction(() => /Running/.test(document.querySelector('tr[data-id="meet_agent"]')?.innerText || '') && !/Not running/.test(document.querySelector('tr[data-id="meet_agent"]')?.innerText || ''));
  ok('Plan B worker polled → Running', poll.status === 200 && /Running/.test(await row('meet_agent')));

  await a.click('#hl-diag'); await a.waitForSelector('#hl-diag-result');
  ok('full AI diagnostic is a separate admin action and reports honestly', /Internal fallback: not configured/.test(await a.locator('#hl-diag-result').innerText()));
  const audit = await db.one("SELECT COUNT(*) n FROM audit_logs WHERE action = 'admin.health_ai_diagnostic'");
  ok('AI diagnostic is audit-logged', audit.n >= 1);

  await a.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const bg = await a.locator('.pill.hl-st.operational').first().evaluate((e) => getComputedStyle(e).backgroundColor);
  ok('dark mode renders status pills', !!bg && bg !== 'rgba(0, 0, 0, 0)', bg);
  await a.screenshot({ path: path.join(os.tmpdir(), 'hl-dark.png'), fullPage: true });
  await a.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await a.setViewportSize({ width: 390, height: 844 });
  const overflow = await a.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok('phone width: no horizontal page scroll', overflow <= 1, String(overflow));
  await a.screenshot({ path: path.join(os.tmpdir(), 'hl-phone.png'), fullPage: true });
  ok('no page errors', errs.length === 0, errs.join(' | '));

  await browser.close(); app.close(); supabase.close();
  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} passed`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
