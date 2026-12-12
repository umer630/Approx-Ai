// Admin → Feature Catalogue in Chromium against the real server: admin sign-in → programme totals (1,253 Tue/Fri slots) →
// search/filter → edit (approve, priority, release) → production refused until staging tests pass → calendar and history
// → phone width; an ordinary signed-in user cannot read the catalogue API.
const { chromium } = require('playwright');
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  const adminEmail = 'owner@mailbox.dev'; const password = 'FeatureTest42x';
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-fc-')), APPROX_ENV: 'test', APPROX_CONNECTOR_KEY: 'test-key-123456789', APPROX_ADMIN_EMAILS: adminEmail, MAIL_TRANSPORT: 'outbox' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const J = { 'content-type': 'application/json' };
  for (const e of [adminEmail, 'plain@example.com']) { await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: J, body: JSON.stringify({ email: e, password }) }); supabase.confirm(e); }
  await fetch(BASE + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ email: adminEmail, password }) });
  await db.run("UPDATE users SET role = 'superadmin' WHERE email = ?", adminEmail); await db.run('DELETE FROM rate_buckets');
  const browser = await chromium.launch(); const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const a = await ctx.newPage();
  a.on('pageerror', (e) => errs.push(String(e)));
  await a.goto(BASE + '/admin/login', { waitUntil: 'networkidle' });
  await a.fill('#admin-email', adminEmail); await a.fill('#admin-password', password); await a.click('button[type=submit]');
  await a.waitForSelector('a[href="/admin/features"]'); await a.click('a[href="/admin/features"]'); await a.waitForSelector('.fc-table');
  ok('programme shows 627 Tuesdays, 626 Fridays, 1253 slots', /1253/.test(await a.locator('#fc-total').innerText()) && /627/.test(await a.locator('#fc-program').innerText()) && /626/.test(await a.locator('#fc-program').innerText()));
  ok('catalogue lists the seeded proposals', (await a.locator('.fc-table tbody tr').count()) >= 183);
  await a.screenshot({ path: path.join(S, 'feature-catalogue-desktop.png') });
  await a.fill('input[aria-label="Search features"]', 'D3'); await a.waitForTimeout(700);
  ok('search by release id narrows the list', (await a.locator('.fc-table tbody tr').count()) >= 1 && (await a.locator('.fc-table tbody tr').first().innerText()).includes('D3'));
  await a.fill('input[aria-label="Search features"]', ''); await a.waitForTimeout(700);
  await a.locator('.fc-table tbody tr', { hasText: 'D1\t' }).first().click().catch(async () => a.locator('.fc-table tbody tr').first().click());
  await a.waitForSelector('.fc-panel');
  const id = await a.evaluate(() => document.querySelector('.fc-panel .small.muted').textContent.split(' ')[0]);
  await a.selectOption('.fc-panel select[name=promotion]', 'approved_for_production'); await a.click('.fc-panel .btn.primary');
  await a.waitForSelector('.fc-panel .alert.error:not(.hidden)');
  ok('production approval refused before approval + passed staging tests', /staging tests passed/.test(await a.locator('.fc-panel .alert.error').innerText()));
  await a.selectOption('.fc-panel select[name=approval]', 'approved'); await a.selectOption('.fc-panel select[name=priority]', 'high');
  await a.selectOption('.fc-panel select[name=test_status]', 'passed'); await a.fill('.fc-panel input[name=release_id]', 'D7');
  await a.click('.fc-panel .btn.primary'); await a.waitForSelector('.fc-panel', { state: 'detached' });
  const row = await db.one('SELECT approval, priority, test_status, promotion, release_id FROM feature_catalog WHERE id = ?', id);
  ok('approve + priority + release + passed tests + production approval saved together', row.approval === 'approved' && row.priority === 'high' && row.test_status === 'passed' && row.promotion === 'approved_for_production' && row.release_id === 'D7', JSON.stringify(row));
  await a.click('.fc-tab:has-text("Release calendar")'); await a.waitForSelector('.fc-slot');
  ok('calendar shows Tue/Fri slots starting at D1', (await a.locator('.fc-slot').first().innerText()).includes('D1') && (await a.locator('.fc-slot').first().innerText()).includes('Tue 2026-12-15'));
  await a.click('.fc-tab:has-text("Release history")'); await a.waitForTimeout(500);
  ok('release history lists the production-approved feature', (await a.locator('.adm-table').innerText()).includes('Approved for production'));
  await a.setViewportSize({ width: 412, height: 860 }); await a.click('.fc-tab:has-text("Catalogue")'); await a.waitForSelector('.fc-table');
  const sw = await a.evaluate(() => document.documentElement.scrollWidth);
  ok('phone: no page-wide horizontal scroll (table scrolls inside its box)', sw <= 412, String(sw));
  await a.screenshot({ path: path.join(S, 'feature-catalogue-phone.png') });
  // An ordinary user's own session cannot read the admin API.
  const u = await browser.newContext(); const up = await u.newPage();
  await up.goto(BASE + '/#/login', { waitUntil: 'networkidle' }).catch(() => {});
  const st = await up.evaluate(async (b) => { await fetch(b + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'plain@example.com', password: 'FeatureTest42x' }) }); return (await fetch(b + '/api/admin/features')).status; }, BASE);
  ok('ordinary user gets 401 from the catalogue API', st === 401, String(st));
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); supabase.close?.();
  const pass = results.filter((r) => r[1]).length; console.log(`\n${pass}/${results.length} passed`); process.exit(pass === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
