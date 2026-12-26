// Home greeting in the real web app: neutral, local-time only, the signed-in person's own profile name — checked after
// refresh, after sign-out, and for a different person signing in on the same browser. Two time zones.
//   S=<screenshot dir> node web/test/greeting-e2e.cjs
const { chromium } = require('playwright');
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
const BANNED = /peace be upon|salam|assalam|alaikum|bless|namaste|shalom|insha|bismillah|allah|amen/i;
(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-greet-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const users = [{ email: `ga_${Date.now()}@example.com`, name: 'Sara Ahmed' }, { email: `gb_${Date.now()}@example.com`, name: 'Leo Martin' }];
  for (const u of users) { await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: 'Greeting42x' }) }); supabase.confirm(u.email); }
  const browser = await chromium.launch(); const errs = [];
  // Owner requirement (26 Dec 2026): Good Morning / Afternoon / Evening by the person's LOCAL hour (05–12 / 12–17 / else).
  const expected = (h) => (h >= 5 && h < 12 ? 'Good Morning' : h >= 12 && h < 17 ? 'Good Afternoon' : 'Good Evening');
  for (const tz of ['Asia/Karachi', 'America/Los_Angeles']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, timezoneId: tz });
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(String(e)));
    const signIn = async (u) => {
      await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
      await p.fill('#email', u.email); await p.fill('#password', 'Greeting42x'); await p.getByRole('button', { name: 'Sign in' }).click(); await p.waitForSelector('#prompt');
      // The one-time "Welcome to the new look" sheet would cover the menu: mark it seen, as its Close button does.
      await p.evaluate(async () => { const t = (await (await fetch('/api/auth/me')).json()).csrf_token; await fetch('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: JSON.stringify({ prefs: { layout_tour_seen: true } }) }); });
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForSelector('#prompt');
    };
    const greet = async () => { await p.waitForSelector('.welcome h1.greet'); return (await p.locator('.welcome h1.greet').innerText()).trim(); };
    const hour = async () => p.evaluate(() => new Date().getHours());
    // Person A: set their profile name in Settings' API (the same call the Profile screen makes).
    await signIn(users[0]);
    const csrf = await p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrf_token);
    for (const [i, u] of users.entries()) if (i === 0) await p.evaluate(async ([t, n]) => fetch('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: JSON.stringify({ display_name: n }) }), [csrf, u.name]);
    await p.reload({ waitUntil: 'networkidle' });
    const g1 = await greet(); const want1 = `${expected(await hour())}, Sara`;
    ok(`[${tz}] greeting = approved wording + profile first name ("${g1}")`, g1 === want1, `want "${want1}"`);
    await p.reload({ waitUntil: 'networkidle' });
    ok(`[${tz}] same after refresh`, await greet() === g1);
    await p.screenshot({ path: path.join(S, `greet-${tz.replace('/', '-')}.png`) });
    // Sign out through the app, then person B signs in on the same browser: B's name, never A's.
    await p.evaluate(() => { location.hash = '#/settings'; }); await p.getByText('Sign out', { exact: true }).last().click();
    const confirm = p.getByRole('button', { name: 'Sign out' }).last(); if (await confirm.isVisible().catch(() => false)) await confirm.click().catch(() => {});
    await p.waitForFunction(() => /login|welcome/.test(location.hash) || !!document.querySelector('#email, .auth'), null, { timeout: 10000 });
    ok(`[${tz}] sign-out leaves the signed-in home`, await p.locator('.welcome h1.greet').count() === 0);
    await signIn(users[1]);
    const csrf2 = await p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrf_token);
    await p.evaluate(async ([t, n]) => fetch('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: JSON.stringify({ display_name: n }) }), [csrf2, users[1].name]);
    await p.reload({ waitUntil: 'networkidle' });
    const g2 = await greet();
    ok(`[${tz}] another person signing in sees their own name ("${g2}")`, g2 === `${expected(await hour())}, Leo` && !/Sara/.test(g2));
    // Person A again: back to A's name.
    await p.evaluate(async () => { const t = (await (await fetch('/api/auth/me')).json()).csrf_token; await fetch('/api/auth/logout', { method: 'POST', headers: { 'x-csrf-token': t } }); });
    await signIn(users[0]);
    ok(`[${tz}] sign-in again → own name again`, await greet() === `${expected(await hour())}, Sara`);
    await ctx.close();
  }
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); supabase.close?.();
  const failed = results.filter(([, c]) => !c).length; console.log(`\n${results.length - failed}/${results.length} passed`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
