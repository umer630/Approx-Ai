// Admin panel scrolling on phones (real touch swipes in a mobile Chromium profile) and on desktop (mouse wheel).
// For every admin page: swipe up until the bottom is reached → the page's last element is on screen → swipe back to
// the top. Also: the navigation drawer scrolls on a short phone, a confirm dialog can be scrolled and closed, and the
// page scrolls again afterwards. Regression for the shared /styles.css locking <body> (overflow: hidden).
const { chromium, devices } = require('playwright');
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const SHOTS = process.env.SCROLL_SHOTS || path.join(os.tmpdir(), 'admin-scroll');

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const adminEmail = 'owner@mailbox.dev'; const password = 'ScrollTest42x';
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-scroll-')), APPROX_ENV: 'test', APPROX_CONNECTOR_KEY: 'test-key-123456789', APPROX_ADMIN_EMAILS: adminEmail });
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
  // Long lists: 80 clients and 150 audit entries, so every list page is several screens tall.
  const now = Date.now();
  for (let i = 0; i < 80; i++) await db.run('INSERT INTO users (id, email, password_hash, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', 'u_scroll_' + i, `client${i}@mailbox.dev`, 'x', now - i * 60000, now - i * 60000);
  for (let i = 0; i < 150; i++) await db.run("INSERT INTO audit_logs (actor, action, target, detail, created_at) VALUES ('system', 'test.scroll', ?, '{}', ?)", 'row' + i, now - i * 1000);
  const firstClient = (await db.one("SELECT id FROM users WHERE email = 'client0@mailbox.dev'")).id;
  const PAGES = process.env.SCROLL_PAGES ? process.env.SCROLL_PAGES.split(',').map((u) => u.replace('CLIENT', firstClient)) : ['/admin', '/admin/clients', '/admin/clients/' + firstClient, '/admin/usage', '/admin/models', '/admin/connectors', '/admin/activity', '/admin/audit', '/admin/maintenance', '/admin/load', '/admin/health', '/admin/incidents', '/admin/emergency'];

  const browser = await chromium.launch(); const errs = [];
  const signIn = async (p) => {
    p.on('pageerror', (e) => errs.push(String(e))); p.on('console', (m) => { if (m.type() === 'error' && !/favicon|401|403|404/.test(m.text())) errs.push(m.text()); });
    await p.goto(BASE + '/admin/login', { waitUntil: 'networkidle' });
    await p.fill('#admin-email', adminEmail); await p.fill('#admin-password', password); await p.click('button[type=submit]');
    await p.waitForSelector('a[href="/admin/health"]', { state: 'attached' });
  };
  const state = (p) => p.evaluate(() => { const s = document.scrollingElement; return { top: Math.round(s.scrollTop), max: s.scrollHeight - s.clientHeight, vh: innerHeight }; });
  // The last visible element of the page content, and whether it is fully on screen.
  const lastOnScreen = (p) => p.evaluate(() => {
    const main = document.querySelector('.adm-main') || document.querySelector('#admin'); const all = [...main.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.width > 0 && getComputedStyle(e).visibility !== 'hidden'; });
    const last = all.reduce((a, e) => (e.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom ? e : a), all[0]);
    const r = last.getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.bottom > 0;
  });
  // Real touch swipe: finger down, 10 moves, finger up (raw touch events, the same path a phone's touchscreen uses).
  // (Input.synthesizeScrollGesture does not scroll even a plain page in headless Chromium, so it is not used.)
  const swipe = async (p, cdp, dy) => {
    const vh = await p.evaluate(() => innerHeight); const x = 200, y0 = dy < 0 ? Math.round(vh * 0.8) : Math.round(vh * 0.2); const d = Math.sign(dy) * Math.round(vh * 0.55);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
    for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + d * i / 10 }] }); await p.waitForTimeout(16); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(350);
  };
  // Swipe/wheel in one direction until the edge is reached or two moves in a row change nothing.
  const scrollTo = async (p, step, edge) => { let s = await state(p), stall = 0; for (let i = 0; i < 80 && stall < 2 && !edge(s); i++) { const before = s.top; await step(); s = await state(p); stall = s.top === before ? stall + 1 : 0; } return s; };

  // ---- Phone: Pixel 7 profile (touch, mobile viewport) ----
  const phone = await browser.newContext({ ...devices['Pixel 7'] }); const m = await phone.newPage(); await signIn(m);
  const cdp = await phone.newCDPSession(m);
  for (const url of PAGES) {
    await m.goto(BASE + url, { waitUntil: 'networkidle' }); await m.waitForTimeout(400);
    const wide = await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const s0 = await state(m); let s = s0;
    s = await scrollTo(m, () => swipe(m, cdp, -700), (x) => x.top >= x.max - 1);
    const atBottom = s.max <= 0 || s.top >= s.max - 1; const bottomVisible = await lastOnScreen(m);
    await m.screenshot({ path: path.join(SHOTS, `phone${url.replace(/\W+/g, '-')}-bottom.png`) });
    s = await scrollTo(m, () => swipe(m, cdp, 700), (x) => x.top <= 0);
    ok(`phone ${url}: no horizontal overflow; swipe reaches the bottom (page ${s0.max + s0.vh}px tall), last element visible, swipe back to top`, wide <= 1 && atBottom && bottomVisible && s.top === 0, JSON.stringify({ wide, s0, atBottom, bottomVisible, back: s.top }));
  }

  // Navigation drawer on a short phone: every menu item can be scrolled to and tapped.
  await m.setViewportSize({ width: 360, height: 520 });
  await m.goto(BASE + '/admin', { waitUntil: 'networkidle' });
  await m.click('.adm-top .icon-btn'); await m.waitForTimeout(300);
  const side = await m.evaluate(() => { const e = document.querySelector('.adm-side'); return { sh: e.scrollHeight, ch: e.clientHeight }; });
  const lastNav = m.locator('.adm-side a[href="/admin/incidents"]');
  await lastNav.scrollIntoViewIfNeeded(); const navBox = await lastNav.boundingBox();
  ok('phone (360×520): navigation drawer content taller than the screen scrolls; last item reachable', side.sh > side.ch && navBox && navBox.y + navBox.height <= 520, JSON.stringify({ side, navBox }));
  await m.screenshot({ path: path.join(SHOTS, 'phone-drawer-scrolled.png') });
  await lastNav.tap(); await m.waitForURL(/\/admin\/incidents/);
  const afterNav = await m.evaluate(() => document.querySelector('.adm-shell').classList.contains('nav-open'));
  ok('tapping a menu item closes the drawer and opens the page', !afterNav);

  // A confirm dialog (Maintenance switch) is scrollable/closable and does not leave the page locked.
  await m.setViewportSize({ width: 412, height: 915 });
  await m.goto(BASE + '/admin/maintenance', { waitUntil: 'networkidle' });
  const btn = m.getByRole('button', { name: /Turn (ON|OFF)/i }).first();
  if (await btn.count()) {
    await btn.tap(); await m.waitForSelector('.sheet'); await m.waitForTimeout(500);   // let the .2s slide-up animation finish
    const sheetOk = await m.evaluate(() => { const s = document.querySelector('.sheet'); return getComputedStyle(s).overflowY === 'auto' && s.getBoundingClientRect().bottom <= innerHeight + 1; });
    await m.screenshot({ path: path.join(SHOTS, 'phone-dialog.png') });
    await m.getByRole('button', { name: 'Cancel' }).tap(); await m.waitForSelector('.sheet', { state: 'detached' });
    const s = await scrollTo(m, () => swipe(m, cdp, -700), (x) => x.top >= x.max - 1);
    ok('dialog fits the screen and scrolls; after Cancel the page still scrolls to the bottom', sheetOk && s.top >= s.max - 1 && s.max > 0, JSON.stringify({ sheetOk, s }));
  } else ok('maintenance switch button found', false, 'no Turn ON/OFF button');
  const maint = await db.one("SELECT value FROM platform_settings WHERE key = 'maintenance'").catch(() => null);
  ok('the dialog was cancelled: maintenance state unchanged (still off in this test database)', !maint || !JSON.parse(maint.value).on);

  // Chat app is unchanged: it keeps its own fixed-height layout with <body> locked.
  const chatBody = await (async () => { const c = await browser.newContext({ ...devices['Pixel 7'] }); const p = await c.newPage(); await p.goto(BASE + '/', { waitUntil: 'networkidle' }); const v = await p.evaluate(() => getComputedStyle(document.body).overflowY); await c.close(); return v; })();
  ok('chat app unchanged: its <body> stays overflow hidden', chatBody === 'hidden', chatBody);

  // ---- Desktop: mouse wheel on every page ----
  const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const d = await desk.newPage(); await signIn(d);
  for (const url of PAGES) {
    await d.goto(BASE + url, { waitUntil: 'networkidle' }); await d.waitForTimeout(300); await d.mouse.move(700, 400);
    let s = await scrollTo(d, async () => { await d.mouse.wheel(0, 900); await d.waitForTimeout(80); }, (x) => x.top >= x.max - 1);
    const down = s.max <= 0 || s.top >= s.max - 1;
    s = await scrollTo(d, async () => { await d.mouse.wheel(0, -900); await d.waitForTimeout(80); }, (x) => x.top <= 0);
    const side = await d.evaluate(() => getComputedStyle(document.querySelector('.adm-side')).position);
    ok(`desktop ${url}: wheel scrolls to the bottom and back; sidebar stays in place`, down && s.top === 0 && side === 'sticky', JSON.stringify({ down, back: s.top, side }));
  }
  await d.goto(BASE + '/admin/clients', { waitUntil: 'networkidle' }); await d.screenshot({ path: path.join(SHOTS, 'desktop-clients.png') });
  ok('no page errors', errs.length === 0, errs.join(' | '));

  await browser.close(); app.close(); supabase.close();
  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} passed  (screenshots: ${SHOTS})`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
