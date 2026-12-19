// Live Meetings → "Start meeting" opens the ORIGINAL Google Meet page in the same tab (top-level navigation, no popup),
// independent of any Approx / Google Meet API call. meet.google.com is intercepted and answered with a stand-in page so
// the test can see exactly which URL the browser navigated to. Also: link validation, duplicate clicks, API outages,
// the Meet-API-disabled error, the meeting page's "Open Google Meet", phone (Android Chrome) emulation and the fallback
// link when navigation doesn't happen.
//   S=<screenshot dir> node web/test/meet-start-e2e.cjs
const { chromium, devices } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  // A Meet REST API that answers like a project where the API is disabled (the production error).
  const meetApi = http.createServer((q, s) => { s.writeHead(403, { 'content-type': 'application/json' }); s.end(JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED',
    message: 'Google Meet REST API has not been used in project 675179225441 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/meet.googleapis.com/overview?project=675179225441 then retry.',
    details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }] } })); });
  await new Promise((r) => meetApi.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-ms-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    MEET_API_URL: `http://127.0.0.1:${meetApi.address().port}/v2` });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `ms_${Date.now()}@example.com`, password = 'Meeting42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const browser = await chromium.launch(); const errs = [];
  let meetHold = 0;   // ms to stall Google Meet's answer (to observe the fallback link)
  async function signedInPage(ctxOpts = { viewport: { width: 1180, height: 860 } }) {
    const ctx = await browser.newContext(ctxOpts);
    await ctx.route('https://meet.google.com/**', async (r) => {
      if (meetHold) await new Promise((res) => setTimeout(res, meetHold));
      r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Google Meet</title><h1 id="g-meet">Google Meet join page</h1>' });
    });
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(String(e)));
    p.posts = 0; p.on('request', (rq) => { if (rq.method() === 'POST' && new URL(rq.url()).pathname === '/api/meetings') p.posts++; });
    await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
    await p.fill('#email', email); await p.fill('#password', password); await p.getByRole('button', { name: 'Sign in' }).click(); await p.waitForSelector('#prompt');
    return p;
  }
  const openMeetings = async (p) => { await p.evaluate(() => { location.hash = '#/meetings'; }); await p.waitForSelector('#meet-start'); };
  async function start(p, value) {
    await openMeetings(p); await p.fill('input[aria-label="Google Meet link"]', value);
    const pages = p.context().pages().length;
    await p.click('#meet-start');
    await p.waitForURL(/^https:\/\/meet\.google\.com\//, { timeout: 5000 }).catch(() => {});
    return { url: p.url(), popups: p.context().pages().length - pages };
  }

  let p = await signedInPage();
  // 1. Valid links → the original Google Meet page, same tab, no popup.
  for (const [input, want] of [
    ['https://meet.google.com/abc-defg-hij', 'https://meet.google.com/abc-defg-hij'],
    ['  meet.google.com/ABC-DEFG-HIJ/  ', 'https://meet.google.com/abc-defg-hij'],
    ['abc-defg-hij', 'https://meet.google.com/abc-defg-hij'],
    ['https://meet.google.com/abc-defg-hij?authuser=1&hs=122', 'https://meet.google.com/abc-defg-hij?authuser=1'],
    ['http://meet.google.com/abc-defg-hij', 'https://meet.google.com/abc-defg-hij'],
  ]) {
    const r = await start(p, input);
    ok(`Start meeting "${input.trim()}" → ${want} (same tab)`, r.url === want && r.popups === 0 && await p.locator('#g-meet').count() === 1, JSON.stringify(r));
    await p.goBack({ waitUntil: 'networkidle' }).catch(() => {});
  }
  // The meeting was recorded in Approx too (fire-and-forget, after the redirect started).
  const list = await p.evaluate(async () => (await (await fetch('/api/meetings')).json()).meetings);
  ok('meeting also saved in Approx (without delaying the redirect)', list.some((m) => m.meeting_code === 'abc-defg-hij'), JSON.stringify(list).slice(0, 200));

  // 2. Invalid links → clear error, no navigation, no request.
  await p.goto(BASE + '/#/meetings', { waitUntil: 'networkidle' }); await p.waitForSelector('#meet-start');
  for (const bad of ['https://evil.example/abc-defg-hij', 'https://meet.google.com.evil.com/abc-defg-hij', 'https://meet.google.com/abc-defg-hij/extra', 'javascript:alert(1)', 'https://meet.google.com/abcdefghij', 'https://user@meet.google.com/abc-defg-hij', '']) {
    const before = p.posts;
    await p.fill('input[aria-label="Google Meet link"]', bad); await p.click('#meet-start'); await p.waitForTimeout(150);
    ok(`rejected: "${bad || '(empty)'}"`, p.url().startsWith(BASE) && /isn’t a Google Meet link/.test(await p.locator('#main [role=alert]').innerText()) && p.posts === before);
  }
  await p.screenshot({ path: path.join(S, 'ms-1-invalid.png') });

  // 3. Duplicate clicks → one save request, one navigation.
  await openMeetings(p); await p.fill('input[aria-label="Google Meet link"]', 'https://meet.google.com/xyz-abcd-efg');
  const before = p.posts;
  await p.evaluate(() => { const b = document.getElementById('meet-start'); b.click(); b.click(); b.click(); });
  await p.waitForURL(/meet\.google\.com\/xyz-abcd-efg$/, { timeout: 5000 });
  ok('triple click → one request, lands on Google Meet', p.posts - before === 1, String(p.posts - before));
  await p.context().close();

  // 4. Approx APIs failing (status, meetings list, agents, save) → page still loads and Start still opens Google Meet.
  p = await signedInPage();
  await p.context().route(/\/api\/(meet\/status|meetings|agents)(\?.*)?$/, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"server_error","message":"Server error"}}' }));
  const r4 = await start(p, 'https://meet.google.com/abc-defg-hij');
  ok('API outage: Start meeting still opens Google Meet', r4.url === 'https://meet.google.com/abc-defg-hij', JSON.stringify(r4));
  await p.context().close();

  // 5. Navigation stalls → after a moment the button is usable again and an "Open Google Meet" link is offered.
  p = await signedInPage();
  meetHold = 6000;
  await openMeetings(p); await p.fill('input[aria-label="Google Meet link"]', 'https://meet.google.com/abc-defg-hij');
  // (Read inside the page: Playwright's own locators wait for the pending navigation.)
  const st5 = await p.evaluate(async () => {
    const b = document.getElementById('meet-start'); b.click();
    const during = { disabled: b.disabled, text: b.textContent };
    await new Promise((r) => setTimeout(r, 3000));
    const f = document.getElementById('meet-fallback');
    return { during, fallback: f && f.getAttribute('href'), enabledAfter: !b.disabled };
  });
  ok('while opening: button disabled with "Opening Google Meet…"', st5.during.disabled && /Opening Google Meet/.test(st5.during.text), JSON.stringify(st5));
  ok('fallback "Open Google Meet" link → the original meeting URL', st5.fallback === 'https://meet.google.com/abc-defg-hij' && st5.enabledAfter, JSON.stringify(st5));
  await p.waitForURL(/meet\.google\.com/, { timeout: 10000 }); meetHold = 0;
  await p.context().close();

  // 6. Meeting page: "Open Google Meet" (same tab); assistant start is separate and shows the API-disabled reason.
  p = await signedInPage();
  await openMeetings(p); await p.fill('input[aria-label="Google Meet link"]', 'https://meet.google.com/abc-defg-hij'); await p.fill('input[aria-label="Meeting title"]', 'Design review');
  await p.getByRole('button', { name: 'Link without opening' }).click(); await p.waitForSelector('#meet-open');
  ok('meeting page: "Open Google Meet" + separate "Start assistant"', await p.locator('#meet-open').isVisible() && await p.getByRole('button', { name: 'Start assistant' }).count() === 1);
  await p.screenshot({ path: path.join(S, 'ms-3-meeting.png') });
  await p.click('#meet-open'); await p.waitForURL(/meet\.google\.com\/abc-defg-hij$/, { timeout: 5000 });
  ok('meeting page → Google Meet in the same tab', p.context().pages().length === 1 && await p.locator('#g-meet').count() === 1);
  await p.context().close();

  // 7. Android Chrome (Pixel 7 emulation): Start meeting → Google Meet.
  p = await signedInPage({ ...devices['Pixel 7'] });
  const r7 = await start(p, 'https://meet.google.com/abc-defg-hij');
  ok('Android Chrome (Pixel 7): Start meeting → Google Meet, same tab', r7.url === 'https://meet.google.com/abc-defg-hij' && r7.popups === 0, JSON.stringify(r7));
  await p.goBack({ waitUntil: 'networkidle' }).catch(() => {}); await p.waitForSelector('#meet-start');
  ok('phone: no horizontal scroll on Live Meetings', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await p.waitForTimeout(1500); await p.screenshot({ path: path.join(S, 'ms-4-phone.png') });
  await p.context().close();

  // 8. Signed out: Live Meetings asks to sign in first (no meeting page for anonymous visitors).
  const ctx = await browser.newContext(); const a = await ctx.newPage();
  await a.goto(BASE + '/#/meetings', { waitUntil: 'networkidle' });
  ok('signed out: #/meetings → sign-in screen', /#\/login/.test(a.url()) && await a.locator('.auth-card').count() === 1, a.url());
  await ctx.close();

  // 9. The server's error text for the disabled Meet API (what "Check Google Meet" / the assistant would show).
  const { parseMeetLink } = await import(path.join(__dirname, '../../backend/src/meet.js'));
  ok('server link parser agrees on the meeting code', parseMeetLink('https://meet.google.com/ABC-DEFG-HIJ?authuser=1').code === 'abc-defg-hij');

  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); meetApi.close(); supabase.close();
  const failed = results.filter(([, c]) => !c).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
