// "Continue with GitHub" in a real browser against the real server (fake Supabase, stand-in GitHub on a different site,
// so the trip is cross-site as with github.com): button shown, round trip signs in, errors explained, Google and email
// options untouched, and no GitHub connector is connected by signing in.   S=<screenshot dir> node web/test/github-signin-e2e.cjs
const { chromium } = require('playwright');
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  let BASE = ''; let deny = false;
  const gh = http.createServer(async (rq, rs) => {
    const u = new URL(rq.url, 'http://x'); for await (const _ of rq) { /* drain */ }
    const json = (j, code = 200) => { rs.writeHead(code, { 'content-type': 'application/json' }); rs.end(JSON.stringify(j)); };
    if (u.pathname === '/authorize') {
      const st = encodeURIComponent(u.searchParams.get('state'));
      rs.writeHead(302, { location: deny ? `${BASE}/api/auth/github/callback?error=access_denied&state=${st}` : `${BASE}/api/auth/github/callback?code=e2e-code&state=${st}` }); return rs.end();
    }
    if (u.pathname === '/token') return json({ access_token: 'gh-e2e-token' });
    if (rq.headers.authorization !== 'Bearer gh-e2e-token') return json({}, 401);
    if (u.pathname === '/api/user') return json({ id: 777001, login: 'octo-e2e', name: 'Octo E2E' });
    if (u.pathname === '/api/user/emails') return json([{ email: 'octo-e2e@gh.example', primary: true, verified: true }]);
    json({}, 404);
  });
  await new Promise((r) => gh.listen(0, '127.0.0.1', r));
  const O = `http://localhost:${gh.address().port}`;   // "localhost" ≠ "127.0.0.1": a different site, like github.com
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-ghs-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1',
    GITHUB_SIGNIN_CLIENT_ID: 'e2e-client', GITHUB_SIGNIN_CLIENT_SECRET: 'e2e-secret',
    GITHUB_SIGNIN_AUTHORIZE_URL: `${O}/authorize`, GITHUB_SIGNIN_TOKEN_URL: `${O}/token`, GITHUB_SIGNIN_API_URL: `${O}/api` });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${app.address().port}`;
  const browser = await chromium.launch();
  for (const vp of [{ name: 'phone', width: 412, height: 860 }, { name: 'desktop', width: 1280, height: 860 }]) {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e))); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await p.route('https://accounts.google.com/gsi/**', (r) => r.abort());
    await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
    const btn = p.locator('#continue-github');
    ok(`${vp.name}: Continue with GitHub is shown`, await btn.isVisible());
    ok(`${vp.name}: Continue with Email is still shown`, await p.locator('#continue-email').isVisible());
    ok(`${vp.name}: GitHub logo loads`, await p.locator('#continue-github img').evaluate((i) => i.complete && i.naturalWidth > 0));
    await p.waitForTimeout(1500); await p.screenshot({ path: path.join(S, `github-signin-${vp.name}.png`) });
    await p.goto(BASE + '/#/signup', { waitUntil: 'networkidle' });
    ok(`${vp.name}: shown on the create-account screen too`, await p.locator('#continue-github').waitFor({ timeout: 5000 }).then(() => true, () => false) && /Create your Approx account/.test(await p.locator('.auth-card').innerText()));
    if (vp.name === 'phone') {
      deny = true;
      await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
      await p.locator('#continue-github').click(); await p.waitForURL(/auth_error=github_denied/);
      await p.waitForTimeout(300);
      ok('cancelled on GitHub: clear message, not signed in', /cancelled/.test(await p.locator('.auth-card').innerText()));
      deny = false;
    }
    await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
    await p.locator('#continue-github').click();
    await p.waitForSelector('#prompt', { timeout: 15000 });
    const me = await p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user);
    ok(`${vp.name}: GitHub round trip signs in to the app`, me?.email === 'octo-e2e@gh.example', JSON.stringify(me));
    const cookies = await ctx.cookies(BASE);
    ok(`${vp.name}: nonce cookie cleared after sign-in`, !cookies.some((c) => c.name === 'approx_gh_nonce' && c.value));
    const dir = await p.evaluate(async () => (await (await fetch('/api/connectors')).json()).directory);
    ok(`${vp.name}: GitHub connector not connected by sign-in`, dir.find((c) => c.id === 'github')?.status !== 'connected');
    ok(`${vp.name}: no page errors`, errs.filter((e) => !/accounts\.google|gsi|Failed to load resource/.test(e)).length === 0, errs.join(' | '));
    await ctx.close();
  }
  const n = await db.one("SELECT COUNT(*) AS n FROM users WHERE github_id = '777001'");
  ok('one account for repeated GitHub sign-ins', Number(n.n) === 1);
  await browser.close(); app.close(); gh.close(); supabase.close?.();
  const f = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - f}/${results.length} passed`); process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
