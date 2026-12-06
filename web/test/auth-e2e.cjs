// Sign-in screen in a real browser: two compact options (Continue with Google · Continue with Email), the in-place email
// flow (sign up → code verification → sign in → forgot password), Google sign-up / sign-in with "Signing you in…",
// immediate redirect, duplicate-callback protection, a clear error on failure, session persistence, Google-off fallback,
// and a phone layout. Google's script is replaced by a stand-in that hands the page real RS256 ID tokens signed by a
// local key server (GOOGLE_JWKS_URL, test only), so the server verifies them exactly as it does Google's.
//   S=<screenshot dir> node web/test/auth-e2e.cjs
const { chromium } = require('playwright');
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os'); const crypto = require('crypto');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
const CLIENT = 'approx-e2e.apps.googleusercontent.com';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'e2e-kid', alg: 'RS256', use: 'sig' };
function idToken(claims) {
  const now = Math.floor(Date.now() / 1000);
  const p = { iss: 'https://accounts.google.com', aud: CLIENT, email_verified: true, iat: now, exp: now + 3600, ...claims };
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${enc({ alg: 'RS256', kid: 'e2e-kid', typ: 'JWT' })}.${enc(p)}`;
  return `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}
// Stand-in for https://accounts.google.com/gsi/client: renders a button; window.__pick(credential, times) plays the
// account chooser returning that credential (times > 1 simulates a duplicate callback).
const FAKE_GIS = `window.google = { accounts: { id: {
  initialize(o) { window.__gis = o; },
  renderButton(el, o) { window.__gisOpts = o;
    // Google's real markup: an injected <style> and inline style attributes (both blocked by the site's CSP), a
    // placeholder button with a 48-unit SVG logo + a duplicate accessible label, and a 0×0 iframe sized on load.
    const st = document.createElement('style'); st.textContent = '.x{}'; document.head.append(st);
    el.innerHTML = '<div class="S9gUrf-YoZ4jf" style="position: relative;"><div><div tabindex="0" role="button" id="gsi-btn" aria-labelledby="button-label" style="width:' + o.width + 'px">'
      + '<div></div><div><div><svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.8 6C12.3 13.7 17.6 9.5 24 9.5z"/></svg></div>'
      + '<span>Continue with Google</span><span id="button-label">Continue with Google. Opens in new tab</span></div></div></div>'
      + '<iframe title="Sign in with Google Button"></iframe></div>';
    const f = el.querySelector('iframe'); f.style.height = '0px'; f.style.width = '0px'; f.style.border = '0px';
    el.querySelector('#gsi-btn').addEventListener('click', () => window.__onPlaceholderClick && window.__onPlaceholderClick());
    window.__loadFrame = () => { f.style.height = '40px'; f.style.width = o.width + 'px'; };
  },
} } };
window.__pick = (credential, times = 1) => { for (let i = 0; i < times; i++) window.__gis.callback({ credential }); };`;

(async () => {
  const jwks = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'application/json' }); s.end(JSON.stringify({ keys: [jwk] })); });
  await new Promise((r) => jwks.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-auth-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1',
    GOOGLE_CLIENT_ID: CLIENT, GOOGLE_JWKS_URL: `http://127.0.0.1:${jwks.address().port}/certs` });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const browser = await chromium.launch();
  const errs = [];
  async function newPage(viewport = { width: 1180, height: 860 }, ctxOpts = {}) {
    const ctx = await browser.newContext({ viewport, ...ctxOpts });
    await ctx.route('https://accounts.google.com/gsi/client', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_GIS }));
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(String(e)));
    p.googlePosts = 0; p.on('request', (rq) => { if (rq.url().endsWith('/api/auth/google') && rq.method() === 'POST') p.googlePosts++; });
    return p;
  }
  const visible = (p, sel) => p.locator(sel).first().isVisible();

  // 1. The sign-in screen: two compact options, no email form until asked for.
  let p = await newPage();
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' }); await p.waitForSelector('#gsi-btn');
  const gb = await p.locator('#gsi-btn').boundingBox(); const eb = await p.locator('#continue-email').boundingBox();
  const logo = await p.locator('#gsi-btn svg').boundingBox();
  ok('Google placeholder (CSP blocks Google\'s styles): compact 40px button, 18px logo, no duplicate label', Math.round(gb.height) === 40 && logo.width <= 20 && logo.height <= 20
    && (await p.locator('#gsi-btn').innerText()).trim() === 'Continue with Google', JSON.stringify([gb, logo, await p.locator('#gsi-btn').innerText()]));
  ok('Google card area stays compact (slot ≤ 44px tall)', (await p.locator('.google-slot').boundingBox()).height <= 44, JSON.stringify(await p.locator('.google-slot').boundingBox()));
  ok('two options: Continue with Google + Continue with Email', await visible(p, '#gsi-btn') && (await p.locator('#continue-email').textContent()) === 'Continue with Email');
  ok('Google button: official compact style (large=40px, rectangular, continue_with, logo left)', gb.height <= 44 && JSON.stringify(await p.evaluate(() => [window.__gisOpts.size, window.__gisOpts.text, window.__gisOpts.shape, window.__gisOpts.logo_alignment])) === '["large","continue_with","rectangular","left"]');
  ok('Email button matches: 40px tall, same width, mail icon', Math.round(eb.height) === 40 && Math.abs(eb.width - gb.width) <= 2 && await p.locator('#continue-email svg').count() === 1, JSON.stringify([eb, gb]));
  ok('no email form before choosing email', !(await visible(p, '#email')));
  ok('logo is small (≤ 48px)', (await p.locator('.auth-card .logo img').boundingBox()).width <= 48);
  await p.screenshot({ path: path.join(S, 'auth-1-choice.png') });
  await p.evaluate(() => window.__loadFrame()); await p.waitForTimeout(100);
  ok('Google\'s button frame rendered → placeholder hidden, slot still 40px', await p.locator('.google-slot.gis-ready').count() === 1 && !(await p.locator('#gsi-btn').isVisible())
    && Math.round((await p.locator('.google-slot').boundingBox()).height) === 40, JSON.stringify(await p.locator('.google-slot').boundingBox()));

  // 2. Continue with Email opens the existing form in place; back returns to the options.
  await p.click('#continue-email');
  ok('email form opens with focus on Email', await visible(p, '#email') && await p.evaluate(() => document.activeElement?.id) === 'email');
  ok('email options: password, Forgot password, Create account, Have a code', await visible(p, '#password') && await visible(p, 'a[href="#/forgot"]') && await visible(p, 'a[href="#/signup"]') && await visible(p, 'a[href="#/verify"]'));
  await p.screenshot({ path: path.join(S, 'auth-2-email.png') });
  await p.click('.auth-back'); ok('back to the two options', await visible(p, '.google-slot') && !(await visible(p, '#email')));

  // 3. Email sign-up → verification code → signed in.
  const email = `auth_${Date.now()}@example.com`; const password = 'Approx42go';
  await p.goto(BASE + '/#/signup'); await p.waitForSelector('#continue-email'); await p.click('#continue-email');
  await p.fill('#name', 'E2E Person'); await p.fill('#email', email); await p.fill('#password', password); await p.fill('#password2', password);
  await p.getByRole('button', { name: 'Create account' }).click();
  await p.waitForSelector('text=Check your email');
  ok('email sign-up → "Check your email"', true);
  const mail = supabase.lastEmail(email, 'signup'); ok('verification email carries a 6-digit code', /^\d{6}$/.test(mail?.otp || ''));
  await p.goto(BASE + `/#/verify?email=${encodeURIComponent(email)}`); await p.waitForSelector('#token');
  await p.fill('#token', mail.otp); await p.getByRole('button', { name: 'Verify and continue' }).click();
  await p.waitForSelector('text=Email verified'); await p.getByText('Continue to Approx AI').click();
  await p.waitForSelector('#prompt', { timeout: 15000 }); ok('code verification → "Email verified" → app (signed in)', true);
  await p.context().close();

  // 4. Email sign-in, then session persistence across a reload.
  p = await newPage();
  await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
  ok('#/login?method=email opens the email form directly', await visible(p, '#email'));
  await p.fill('#email', email); await p.fill('#password', password); await p.getByRole('button', { name: 'Sign in' }).click();
  await p.waitForSelector('#prompt'); ok('email sign-in → app', true);
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForSelector('#prompt'); ok('session persists across reload', !/#\/login/.test(p.url()));
  await p.context().close();

  // 5. Forgot password.
  p = await newPage();
  await p.goto(BASE + '/#/forgot', { waitUntil: 'networkidle' });
  await p.fill('#email', email); await p.getByRole('button', { name: 'Send reset link' }).click();
  await p.waitForSelector('.alert.ok'); ok('forgot password: reset email sent', !!supabase.lastEmail(email, 'recovery'));
  await p.context().close();

  // 6. Google sign-up with a new account: "Signing you in…" at once, one request even if the callback fires twice, then the app.
  p = await newPage();
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' }); await p.waitForSelector('#gsi-btn');
  const newG = idToken({ sub: 'g-new-1', email: `gnew_${Date.now()}@gmail.example`, name: 'New Googler' });
  await p.route('**/api/auth/google', async (r) => { await new Promise((res) => setTimeout(res, 400)); r.continue(); });   // a slow network, so the status is observable
  const t0 = Date.now();
  await p.evaluate((c) => window.__pick(c, 2), newG);
  ok('"Signing you in…" shows immediately; options hidden', await visible(p, '.auth-busy') && /Signing you in/.test(await p.locator('.auth-busy').textContent()) && !(await visible(p, '#gsi-btn')) && !(await visible(p, '#continue-email')));
  await p.screenshot({ path: path.join(S, 'auth-3-signing-in.png') });
  await p.waitForSelector('#prompt', { timeout: 15000 });
  const ms = Date.now() - t0;
  ok(`Google sign-up → app right after the session is created (${ms} ms incl. 400 ms simulated latency)`, ms < 3000);
  ok('duplicate callback → exactly one sign-in request', p.googlePosts === 1, String(p.googlePosts));
  const me = await p.evaluate(async () => (await fetch('/api/auth/me')).json());
  ok('new Google account created and signed in', me.user?.email?.startsWith('gnew_'), JSON.stringify(me).slice(0, 200));
  await p.context().close();

  // 7. Google sign-in with an existing account (same Google sub) and linking an existing email account.
  p = await newPage();
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' }); await p.waitForSelector('#gsi-btn');
  await p.evaluate((c) => window.__pick(c), idToken({ sub: 'g-new-1', email: 'ignored@gmail.example' }));
  await p.waitForSelector('#prompt'); const me2 = await p.evaluate(async () => (await fetch('/api/auth/me')).json());
  ok('Google sign-in: existing account (found by Google ID)', me2.user?.email?.startsWith('gnew_'));
  await p.context().close();
  p = await newPage();
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' }); await p.waitForSelector('#gsi-btn');
  await p.evaluate((c) => window.__pick(c), idToken({ sub: 'g-link-2', email }));
  await p.waitForSelector('#prompt'); const me3 = await p.evaluate(async () => (await fetch('/api/auth/me')).json());
  ok('Google sign-in links the existing email account (same verified address)', me3.user?.email === email);
  await p.context().close();

  // 8. Failure: a clear error, the options come back, and a retry works.
  p = await newPage();
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' }); await p.waitForSelector('#gsi-btn');
  await p.evaluate((c) => window.__pick(c), idToken({ sub: 'g-bad', email: 'bad@gmail.example', aud: 'someone-else.apps.googleusercontent.com' }));
  await p.waitForSelector('.auth-choice .alert.error');
  ok('failed Google sign-in: clear error, options restored', /could not be verified/.test(await p.locator('.auth-choice .alert.error').textContent()) && await visible(p, '#gsi-btn') && !(await visible(p, '.auth-busy')));
  await p.screenshot({ path: path.join(S, 'auth-4-error.png') });
  await p.evaluate((c) => window.__pick(c), idToken({ sub: 'g-new-1', email: 'x@gmail.example' }));
  await p.waitForSelector('#prompt'); ok('retry after an error signs in', true);
  await p.context().close();

  // 9. Google not configured on the server: the email form is shown straight away (no dead Google button, no extra step).
  p = await newPage();
  await p.route('**/api/auth/config', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ google: { enabled: false, client_id: null }, email_password: true }) }));
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  ok('Google off → email form directly, no Google button, no back link', await visible(p, '#email') && !(await p.locator('#gsi-btn').count()) && !(await visible(p, '.auth-back')));
  await p.context().close();

  // 10. Phone layout: no horizontal scroll; both options fit.
  p = await newPage({ width: 375, height: 760 }, { deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' }); await p.waitForSelector('#gsi-btn');
  ok('phone: no horizontal scroll', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  const pg = await p.locator('#gsi-btn').boundingBox(); const pe = await p.locator('#continue-email').boundingBox();
  ok('phone: both options within the screen', pg.x >= 0 && pg.x + pg.width <= 375 && pe.x + pe.width <= 375);
  await p.screenshot({ path: path.join(S, 'auth-5-phone.png') });
  await p.context().close();

  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); jwks.close(); supabase.close();
  const failed = results.filter(([, c]) => !c).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
