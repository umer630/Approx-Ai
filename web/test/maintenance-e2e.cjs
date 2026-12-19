// Maintenance Mode end to end in Chromium: the admin turns it ON in the Admin Dashboard → a signed-in user and a visitor
// get the maintenance page (no greeting, expected return shown) and the API answers 503 → health stays up → the admin
// keeps access → every eligible user gets exactly one notice from the (mock) mail provider, report counts match →
// OFF → the app is back and one "live again" notice per eligible user. MOCK: the mail provider (Resend-compatible).
//   node web/test/maintenance-e2e.cjs
const { chromium } = require('playwright');
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
const BAD = /peace be upon|assalam|salaam|\bsalam\b|allah hafiz|khuda hafiz|namaste|shalom|god bless|insha.?allah|eid mubarak/i;

(async () => {
  const mails = [];
  const provider = http.createServer(async (rq, rs) => { const b = []; for await (const c of rq) b.push(c); mails.push(JSON.parse(Buffer.concat(b).toString())); rs.writeHead(200, { 'content-type': 'application/json' }); rs.end('{"id":"m"}'); });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const N = 12; const adminEmail = 'owner@mailbox.dev';
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-mt-')), APPROX_ENV: 'test', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    MAIL_TRANSPORT: 'http', MAIL_HTTP_ENDPOINT: `http://127.0.0.1:${provider.address().port}/emails`, MAIL_HTTP_API_KEY: 'test', MAIL_FROM: 'Approx AI <no-reply@approx.test>', APPROX_ADMIN_EMAILS: adminEmail });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const password = 'Maintain42x';
  const signup = async (email, confirm = true) => { await db.run("DELETE FROM rate_buckets WHERE key LIKE 'signup%' OR key LIKE 'login%'"); await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); if (confirm) supabase.confirm(email); };
  for (let i = 0; i < N; i++) await signup(`person${i}@mailbox.dev`);
  await signup(adminEmail);
  await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: adminEmail, password }) });
  await db.run("DELETE FROM rate_buckets");
  for (let i = 0; i < N; i++) await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `person${i}@mailbox.dev`, password }) });
  await db.run("UPDATE users SET role = 'superadmin' WHERE email = ?", adminEmail);
  await signup('notverified@mailbox.dev', false);
  const registered = (await db.one('SELECT COUNT(*) n FROM users')).n;
  await db.run('DELETE FROM rate_buckets');

  const browser = await chromium.launch(); const errs = [];
  const userCtx = await browser.newContext(); const u = await userCtx.newPage(); u.on('pageerror', (e) => errs.push(String(e)));
  await u.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
  await u.fill('#email', 'person0@mailbox.dev'); await u.fill('#password', password); await u.getByRole('button', { name: 'Sign in' }).click(); await u.waitForSelector('#prompt');
  ok('user is in the app while maintenance is off', await u.locator('#prompt').count() === 1);

  const adminCtx = await browser.newContext(); const a = await adminCtx.newPage(); a.on('pageerror', (e) => errs.push(String(e)));
  await a.goto(BASE + '/admin/login', { waitUntil: 'networkidle' });
  await a.fill('#admin-email', adminEmail); await a.fill('#admin-password', password); await a.click('button[type=submit]');
  await a.waitForSelector('#adm-maint-banner');
  ok('admin dashboard shows the status (OFF)', (await a.locator('#adm-maint-banner').innerText()).includes('OFF'));
  await a.click('a[href="/admin/maintenance"]'); await a.waitForSelector('#mt-on');
  // Default: "Notify users by email" is unchecked → ON and OFF queue and send nothing.
  const mails0 = mails.length;   // mail sent before this point (not maintenance notices)
  ok('"Notify users by email" is present and unchecked by default', await a.locator('#mt-notify').count() === 1 && !(await a.locator('#mt-notify').isChecked()) && /Turn ON \(no emails\)/.test(await a.locator('#mt-on').innerText()));
  await a.click('#mt-on');
  const quietDlg = await a.locator('.sheet').last().innerText();
  await a.getByRole('button', { name: 'Turn ON (no emails)' }).last().click();
  await a.waitForSelector('#mt-off', { timeout: 30000 });
  await a.waitForTimeout(3500);   // one delivery tick of the admin page
  const evQuiet = (await db.one('SELECT COUNT(*) n FROM maintenance_events')).n; const dlQuiet = (await db.one('SELECT COUNT(*) n FROM maintenance_deliveries')).n;
  ok('unchecked: confirmation says no emails; ON with zero events, zero deliveries, zero emails', /No emails will be sent or queued/.test(quietDlg) && evQuiet === 0 && dlQuiet === 0 && mails.length === mails0, JSON.stringify({ evQuiet, dlQuiet, mails: mails.length - mails0 }));
  ok('unchecked: the gate still works (503 to the user API)', (await u.evaluate(async () => (await fetch('/api/chats', { credentials: 'same-origin' })).status)) === 503);
  await a.click('#mt-off'); await a.getByRole('button', { name: 'Turn OFF (reopen) (no emails)' }).last().click();
  await a.waitForSelector('#mt-on', { timeout: 30000 }); await a.waitForTimeout(3500);
  ok('unchecked: OFF also queues and sends nothing', (await db.one('SELECT COUNT(*) n FROM maintenance_events')).n === 0 && mails.length === mails0);
  await u.reload({ waitUntil: 'networkidle' });
  // Checked: the confirmation names the server's recipient count before anything is queued.
  await a.fill('#mt-return', 'about 2 hours');
  await a.check('#mt-notify');
  ok('checked: button reads "Turn ON and notify users"', /Turn ON and notify users/.test(await a.locator('#mt-on').innerText()));
  await a.click('#mt-on'); await a.waitForSelector('.sheet');
  const dlg = await a.locator('.sheet').last().innerText();
  ok(`checked: confirmation shows the recipient count (${N + 1}) before sending`, dlg.includes(`email ${N + 1} users`) && /1 account is skipped/.test(dlg) && mails.length === mails0, dlg);
  await a.getByRole('button', { name: 'Cancel' }).last().click(); await a.waitForTimeout(500);
  ok('checked + Cancel: still OFF, nothing queued', (await a.locator('#mt-state').innerText()) === 'OFF' && (await db.one('SELECT COUNT(*) n FROM maintenance_events')).n === 0);
  await a.check('#mt-notify'); await a.click('#mt-on');
  await a.getByRole('button', { name: `Turn ON and email ${N + 1} users` }).last().click();
  await a.waitForSelector('#mt-off', { timeout: 30000 });
  ok('admin switched Maintenance Mode ON (state pill ON)', (await a.locator('#mt-state').innerText()) === 'ON');
  await until(() => mails.length >= mails0 + N + 1, 30000);
  await a.waitForTimeout(500);
  const notice = mails.filter((m) => m.subject === 'Approx AI is temporarily unavailable for maintenance');
  ok(`every eligible user got exactly one maintenance email (${N + 1} of ${registered} registered; unverified skipped)`, notice.length === N + 1 && new Set(notice.map((m) => m.to[0])).size === N + 1 && !notice.some((m) => m.to[0].startsWith('notverified')), String(notice.length));
  ok('email copy: no greeting, expected return, data safe', notice.every((m) => !BAD.test(m.text)) && /Expected return: about 2 hours/.test(notice[0].text) && /safe/.test(notice[0].text));
  await a.reload(); await a.waitForSelector('.mt-event[data-kind="start"]');
  const rep = await a.locator('.mt-event[data-kind="start"]').innerText();
  ok('admin report shows real counts (eligible / sent / skipped)', rep.includes(`Eligible\n${N + 1}`) && rep.includes(`Accepted by provider\n${N + 1}`) && rep.includes('Delivered\nnot tracked') && rep.includes('Skipped\n1'), rep.replace(/\n/g, ' | '));

  // user side: the already-open tab switches by itself (status re-check), without a reload
  await u.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await u.waitForSelector('#maintenance-page', { timeout: 15000 });
  ok('an already-open tab switches to the maintenance page without a reload', true);
  await u.reload(); await u.waitForSelector('#maintenance-page', { timeout: 15000 });
  ok('refreshing does not restore access', await u.locator('#prompt').count() === 0);
  const page = await u.locator('#maintenance-page').innerText();
  ok('signed-in user sees the maintenance page with the expected return', page.includes('Approx AI is temporarily undergoing scheduled maintenance.') && page.includes('about 2 hours') && /safe/.test(page));
  ok('maintenance page has no greeting of any kind', !BAD.test(page) && !/good (morning|afternoon|evening)|hello|welcome/i.test(page));
  const visitor = await (await browser.newContext()).newPage(); await visitor.goto(BASE + '/', { waitUntil: 'networkidle' });
  ok('a visitor (signed out) sees the maintenance page too', await visitor.locator('#maintenance-page').count() === 1);
  const api503 = await u.evaluate(async () => (await fetch('/api/chats', { credentials: 'same-origin' })).status);
  ok('app API answers 503 to the user', api503 === 503);
  const adminApp = await (await browser.newContext()).newPage();
  await adminApp.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
  ok('the admin\'s own CLIENT app is blocked too (no bypass)', await adminApp.locator('#maintenance-page').count() === 1
    && await adminApp.evaluate(async ([e, pw]) => (await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: e, password: pw }) })).status, [adminEmail, password]) === 503);
  ok('health checks stay up', (await fetch(BASE + '/api/health')).status === 200 && (await fetch(BASE + '/healthz')).status === 200);
  await a.click('a[href="/admin/clients"]'); await a.waitForSelector('table');
  ok('admin keeps dashboard access during maintenance', await a.locator('table tbody tr').count() >= N);
  await a.click('a[href="/admin"]'); await a.waitForSelector('#adm-maint-banner');
  ok('dashboard banner says ON', (await a.locator('#adm-maint-banner').innerText()).includes('ON'));

  await a.click('a[href="/admin/maintenance"]'); await a.waitForSelector('#mt-test-send');
  await a.fill('#mt-test-to', 'owner@mailbox.dev'); await a.click('#mt-test-send'); await a.waitForSelector('#mt-test-result .alert');
  ok('admin test email shows the provider answer (accepted + message id)', /Accepted · sent · message id m/.test(await a.locator('#mt-test-result').innerText()), await a.locator('#mt-test-result').innerText());
  mails.splice(mails.findIndex((m) => m.subject === 'Approx AI test email'), 1);
  // reopen
  await a.click('a[href="/admin/maintenance"]'); await a.waitForSelector('#mt-off');
  await a.fill('#mt-updates', '- Multi-agent meeting panel with voice');
  await a.check('#mt-notify'); await a.click('#mt-off'); await a.getByRole('button', { name: `Turn OFF and email ${N + 1} users` }).last().click();
  await a.waitForSelector('#mt-on', { timeout: 30000 });
  await until(() => mails.filter((m) => m.subject === 'Approx AI is live again').length >= N + 1, 30000);
  const live = mails.filter((m) => m.subject === 'Approx AI is live again');
  ok('every eligible user got exactly one "live again" email', live.length === N + 1 && new Set(live.map((m) => m.to[0])).size === N + 1, String(live.length));
  ok('"live again" copy: LIVE, sign-in link, the admin\'s verified updates, no greeting', /LIVE again/.test(live[0].text) && /http:\/\/|https:\/\//.test(live[0].text) && /Multi-agent meeting panel/.test(live[0].text) && !BAD.test(live[0].text));
  await u.click('#maint-retry'); await u.waitForSelector('#prompt', { timeout: 15000 });
  ok('after OFF the user is back in the app', await u.locator('#prompt').count() === 1);
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); provider.close(); supabase.close?.();
  const failed = results.filter((x) => !x[1]); console.log(`\n${results.length - failed.length}/${results.length} passed`); process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
