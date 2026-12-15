// Incidents & Alerts end to end in Chromium (real server, mock mail provider): superadmin adds an emergency contact →
// the confirmation email's link shows a button and confirms only on click → real 5xx answers are detected by "Run check
// now" → ONE incident and ONE alert to the confirmed contact, with diagnostics → the alert's emergency link, opened while
// signed out, goes through admin sign-in back to the confirmation page → confirming switches Maintenance Mode ON with the
// user notice held (no user emailed) → the link cannot be reused → readiness report, root-cause notes, phone width.
const { chromium } = require('playwright');
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };

(async () => {
  const adminEmail = 'owner@mailbox.dev'; const password = 'IncidentTest42x';
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-ic-')), APPROX_ENV: 'test', APPROX_CONNECTOR_KEY: 'test-key-123456789', APPROX_ADMIN_EMAILS: adminEmail, INCIDENT_5XX_THRESHOLD: '3' });
  const mails = [];
  const provider = await new Promise((r) => { const s = http.createServer(async (rq, rs) => { const b = []; for await (const c of rq) b.push(c); const j = JSON.parse(Buffer.concat(b).toString());
    mails.push({ to: j.to[0], subject: j.subject, text: j.text }); rs.writeHead(200, { 'content-type': 'application/json' }); rs.end(JSON.stringify({ id: `msg_${mails.length}` })); }); s.listen(0, '127.0.0.1', () => r(s)); });
  Object.assign(process.env, { MAIL_TRANSPORT: 'http', MAIL_HTTP_ENDPOINT: `http://127.0.0.1:${provider.address().port}/emails`, MAIL_HTTP_API_KEY: 'k', MAIL_FROM: 'Approx AI <alerts@approx.test>' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const { config } = await import(path.join(__dirname, '../../backend/src/config.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const { recordServerError } = await import(path.join(__dirname, '../../backend/src/incidents.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  Object.assign(config.mail, { transport: 'http', httpEndpoint: process.env.MAIL_HTTP_ENDPOINT, httpApiKey: 'k', from: process.env.MAIL_FROM }); config.publicUrl = BASE;
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: adminEmail, password }) }); supabase.confirm(adminEmail);
  await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: adminEmail, password }) });
  await db.run("UPDATE users SET role = 'superadmin' WHERE email = ?", adminEmail); await db.run('DELETE FROM rate_buckets');

  const browser = await chromium.launch(); const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const a = await ctx.newPage();
  a.on('pageerror', (e) => errs.push(String(e))); a.on('console', (m) => { if (m.type() === 'error' && !/favicon|401|status of 410/.test(m.text())) errs.push(m.text()); });
  const login = async () => { await a.fill('#admin-email', adminEmail); await a.fill('#admin-password', password); await a.click('button[type=submit]'); };
  await a.goto(BASE + '/admin/login', { waitUntil: 'networkidle' }); await login();
  await a.waitForSelector('a[href="/admin/incidents"]');
  await a.click('a[href="/admin/incidents"]'); await a.waitForSelector('#ic-readiness .adm-table');
  ok('readiness report shown, production capacity "unknown" (no capacity claimed)', /Capacity is unknown/.test(await a.locator('tr[data-id="capacity_production"]').innerText()));
  { const hc = await a.locator('#ic-health').innerText(); const nav = await a.locator('a[href="/admin/incidents"]').innerText();
    ok('Emergency Alerts & Monitoring: nav label, overall status and the four components shown', /Emergency Alerts & Monitoring/.test(nav) && /System health/.test(hc) && /(Online|Degraded|Down)/.test(hc)
      && ['Backend', 'Database', 'Authentication', 'AI service'].every((x) => hc.includes(x)) && /Alert e-mails:/.test(hc), hc.slice(0, 300)); }
  ok('no contacts and no incidents yet', await a.locator('#ic-no-contacts').count() === 1 && await a.locator('#ic-none').count() === 1);

  await a.fill('#ic-new-email', 'oncall@ops.dev'); await a.fill('#ic-new-name', 'On-call'); await a.click('.ic-form button[type=submit]');
  await a.waitForSelector('tr[data-contact]');
  let row = await a.locator('tr[data-contact]').innerText();
  ok('contact added: masked address, waiting for confirmation', /o\*\*\*@ops\.dev/.test(row) && /Waiting for confirmation/.test(row) && !(await a.content()).includes('oncall@ops.dev'), row);
  const vm = mails.find((m) => m.to === 'oncall@ops.dev');
  ok('confirmation email accepted by the provider', !!vm && /confirm/i.test(vm.subject));
  const link = /(http\S+verify\?token=\S+)/.exec(vm.text)[1];
  const p2 = await ctx.newPage(); await p2.goto(link);
  ok('opening the link shows a confirm button and does not confirm by itself', await p2.locator('button[type=submit]').count() === 1 && (await db.one("SELECT status FROM emergency_contacts")).status === 'pending');
  await p2.click('button[type=submit]'); await p2.waitForSelector('h1');
  ok('clicking confirms the address', /Address confirmed/.test(await p2.locator('h1').innerText()) && (await db.one("SELECT status FROM emergency_contacts")).status === 'active');
  await p2.close();

  // Registry with per-code switches, and the superadmin "Send test alert" (to verified contacts only).
  await a.reload(); await a.waitForSelector('#ic-registry-table');
  ok('error registry: 27+ predefined codes with e-mail and SMS switches', await a.locator('#ic-registry-table tbody tr').count() >= 27
    && await a.locator('#ic-registry-table input[data-ch="email"]').count() >= 27);
  await a.fill('#ic-reg-search', 'database connection');
  ok('registry search filters rows', await a.locator('#ic-registry-table tbody tr:not([hidden])').count() === 1);
  await a.fill('#ic-reg-search', '');
  await a.locator('input[data-code="APPROX-ERR-017"][data-ch="email"]').check(); await new Promise((r) => setTimeout(r, 400));
  ok('switching a code on is saved server-side', JSON.parse((await db.one("SELECT value FROM platform_settings WHERE key = 'alert_prefs'")).value)['APPROX-ERR-017'].email === true);
  const mt = mails.length;
  await a.selectOption('#ic-test-code', 'APPROX-ERR-002'); await a.click('#ic-test-send'); await a.waitForSelector('#ic-last-test li');
  const tr = await a.locator('#ic-last-test').innerText();
  ok('Send test alert: provider-accepted, to the confirmed contact only, address hidden', mails.length === mt + 1 && mails.at(-1).to === 'oncall@ops.dev'
    && /TEST — APPROX-ERR-002/.test(mails.at(-1).subject) && /accepted by provider/.test(tr) && !tr.includes('oncall@ops.dev'), tr);
  ok('SMS shown as not configured (nothing sent, nothing charged)', /Not configured/.test(await a.locator('#ic-sms').innerText()));
  for (let i = 0; i < 4; i++) await recordServerError('/api/chat/chat_abcdef123456', 500, 'TypeError');
  await a.reload(); await a.waitForSelector('#ic-check');
  await a.click('#ic-check'); await a.waitForSelector('tr[data-incident]');
  const alerts = mails.filter((m) => /\[Approx AI (HIGH|CRITICAL)\] APPROX-ERR-003/.test(m.subject));
  ok('5xx spike detected → one incident, one alert to the confirmed contact', await a.locator('tr[data-incident]').count() === 1 && alerts.length === 1 && alerts[0].to === 'oncall@ops.dev', JSON.stringify(mails.map((m) => m.subject)));
  await a.click('tr[data-incident]'); await a.waitForSelector('#ic-root-cause');
  const det = await a.locator('#ic-detail').innerText();
  ok('incident detail: failing endpoint diagnostics and provider-accepted alert (not "delivered")', /\/api\/chat\/:id — TypeError × 4/.test(det) && /accepted by the provider/.test(det) && /inbox delivery is not confirmed/.test(det), det.slice(0, 500));
  await a.fill('#ic-root-cause', 'Null session in chat route'); await a.click('#ic-save');
  await a.waitForFunction(() => !!document.querySelector('#ic-root-cause'));
  await new Promise((r) => setTimeout(r, 400));
  ok('root cause saved', (await db.one('SELECT root_cause FROM incidents')).root_cause === 'Null session in chat route');
  await a.click('#ic-check'); await new Promise((r) => setTimeout(r, 500));
  ok('no duplicate alert on the next check while the incident is open', mails.filter((m) => /\[Approx AI (HIGH|CRITICAL)\] APPROX-ERR-003/.test(m.subject)).length === 1);

  // Emergency link while signed out → sign in → back to the confirmation page.
  const elink = /(http\S+\/admin\/emergency\?token=\S+)/.exec(alerts[0].text)[1];
  await ctx.clearCookies();
  await a.goto(elink, { waitUntil: 'networkidle' }); await a.waitForSelector('#admin-email');
  ok('emergency link needs an administrator sign-in', /\/admin\/login/.test(a.url()));
  await login(); await a.waitForSelector('#em-confirm');
  ok('after sign-in the admin lands on the emergency confirmation (token kept out of the URL)', a.url().endsWith('/admin/emergency') && /OFF/.test(await a.locator('#em-now').innerText()));
  const usersMailedBefore = mails.length;
  await a.click('#em-confirm'); await a.getByRole('button', { name: 'Switch ON' }).last().click();
  await a.waitForSelector('#em-result .alert.ok');
  const m = await (await fetch(BASE + '/api/maintenance')).json();
  const queued = await db.one("SELECT COUNT(*) n FROM maintenance_deliveries WHERE status = 'queued'");
  ok('confirming switches Maintenance Mode ON; no user email queued or sent', m.on === true && queued.n === 0 && mails.length === usersMailedBefore);
  ok('emergency switch is audit-logged', (await db.one("SELECT COUNT(*) n FROM audit_logs WHERE action = 'emergency.maintenance_on'")).n === 1);
  await a.goto(elink, { waitUntil: 'networkidle' }); await a.waitForSelector('#em-state');
  ok('the link cannot be used twice', /already been used/.test(await a.locator('#em-state').innerText()));
  await a.goto(BASE + '/admin/maintenance', { waitUntil: 'networkidle' }); await a.waitForSelector('.mt-event');
  ok('Maintenance page marks the notice as held (not emailed to users)', await a.locator('[data-held]').count() === 1);

  await a.goto(BASE + '/admin/incidents', { waitUntil: 'networkidle' }); await a.waitForSelector('tr[data-incident]');
  await a.setViewportSize({ width: 390, height: 844 });
  const overflow = await a.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok('phone width: no horizontal page scroll', overflow <= 1, String(overflow));
  await a.screenshot({ path: path.join(os.tmpdir(), 'ic-phone.png'), fullPage: true });
  ok('no page errors', errs.length === 0, errs.join(' | '));

  await browser.close(); app.close(); supabase.close(); provider.close();
  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} passed`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
