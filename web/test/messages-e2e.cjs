// Person-to-person Messages with two genuinely separate accounts in two separate browser contexts (separate cookies),
// against the real server (fake Supabase): A starts a conversation and sends; B receives it without refreshing, with an
// unread badge; B replies; A receives it; history survives reload and sign-out/in; an offline send fails visibly and a
// retry stores it once; a third account cannot open the conversation. Phone + desktop.   S=<dir> node web/test/messages-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-dm-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const mk = async (tag) => { const email = `${tag}_${Date.now()}@example.com`, password = 'Messages42xy';
    await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, display_name: tag }) });
    supabase.confirm(email); return { email, password }; };
  const A = await mk('Alice'); const B = await mk('Bob'); const C = await mk('Carol');
  const browser = await chromium.launch();
  const errs = [];
  async function open(u, vp) {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(String(e))); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
    await p.route('https://accounts.google.com/gsi/**', (r) => r.abort());
    await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
    await p.locator('input[type=email]').fill(u.email); await p.locator('input[type=password]').first().fill(u.password);
    await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
    return { ctx, p };
  }
  const a = await open(A, { width: 412, height: 860 });   // Alice on a phone
  const b = await open(B, { width: 1280, height: 860 });  // Bob on a desktop
  ok('the two sessions are different accounts', (await a.p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user.email)) === A.email.toLowerCase()
    && (await b.p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).user.email)) === B.email.toLowerCase());
  ok('Messages is in the menu', await b.p.locator('.drawer-link[data-route="#/messages"]').count() === 1);

  // Alice starts the conversation and sends.
  await a.p.goto(BASE + '/#/messages'); await a.p.waitForSelector('#dm-email');
  await a.p.fill('#dm-email', 'nobody-here@example.com'); await a.p.click('#dm-start');
  await a.p.waitForSelector('.alert.error'); ok('unknown email is explained', /No Approx AI account/.test(await a.p.locator('.alert.error').innerText()));
  await a.p.fill('#dm-email', B.email); await a.p.click('#dm-start');
  await a.p.waitForURL(/#\/messages\/dmc_/); const convUrl = a.p.url(); const convId = convUrl.split('/').pop();
  await a.p.waitForSelector('#dm-input');
  await a.p.fill('#dm-input', 'Hello Bob, this is Alice'); await a.p.keyboard.press('Enter');
  await a.p.waitForSelector('.dm-msg.mine[data-id^="dmm_"]');
  ok('Alice sees her message as sent', (await a.p.locator('.dm-msg.mine').last().innerText()).includes('Hello Bob, this is Alice'));

  // Bob, already on the Messages list, receives it without reloading.
  await b.p.goto(BASE + '/#/messages'); await b.p.waitForSelector('#dm-list');
  await b.p.waitForSelector(`.dm-row[data-id="${convId}"]`, { timeout: 15000 }).catch(() => {});
  ok('Bob sees the conversation from Alice', await b.p.locator(`.dm-row[data-id="${convId}"]`).count() === 1);
  ok('Bob has an unread count', (await b.p.locator(`.dm-row[data-id="${convId}"] .dm-badge`).innerText().catch(() => '')) === '1');
  await b.p.waitForFunction(() => { const x = document.getElementById('dm-unread-badge'); return x && !x.classList.contains('hidden') && x.textContent === '1'; }, null, { timeout: 35000 }).catch(() => {});
  ok('menu badge shows 1 unread for Bob', await b.p.locator('#dm-unread-badge:not(.hidden)').count() === 1);
  await b.p.locator(`.dm-row[data-id="${convId}"]`).click(); await b.p.waitForSelector('.dm-msg.theirs');
  ok('Bob reads Alice\'s message', (await b.p.locator('.dm-msg.theirs').innerText()).includes('Hello Bob, this is Alice'));
  await b.p.screenshot({ path: path.join(S, 'messages-bob-desktop.png') });

  // Live delivery both ways while both are on the conversation (no reload).
  await b.p.fill('#dm-input', 'Hi Alice, got it'); await b.p.click('#dm-send');
  await a.p.waitForSelector('.dm-msg.theirs', { timeout: 10000 }).catch(() => {});
  ok('Alice receives Bob\'s reply without refreshing', (await a.p.locator('.dm-msg.theirs').innerText().catch(() => '')).includes('Hi Alice, got it'));
  await a.p.fill('#dm-input', 'Second message from Alice'); await a.p.keyboard.press('Enter');
  await b.p.waitForFunction(() => [...document.querySelectorAll('.dm-msg.theirs')].some((x) => x.textContent.includes('Second message from Alice')), null, { timeout: 10000 }).catch(() => {});
  ok('Bob receives the next message without refreshing', await b.p.locator('.dm-msg.theirs', { hasText: 'Second message from Alice' }).count() === 1);
  await a.p.screenshot({ path: path.join(S, 'messages-alice-phone.png') });

  // Offline send fails visibly; retry stores it once.
  await a.ctx.setOffline(true);
  await a.p.fill('#dm-input', 'Sent while offline'); await a.p.keyboard.press('Enter');
  await a.p.waitForSelector('.dm-msg.failed', { timeout: 10000 }).catch(() => {});
  ok('offline: message marked not sent', await a.p.locator('.dm-msg.failed').count() === 1);
  await a.ctx.setOffline(false);
  await a.p.click('.dm-retry'); await a.p.waitForFunction(() => !document.querySelector('.dm-msg.failed, .dm-msg.sending'), null, { timeout: 10000 }).catch(() => {});
  const conv = await db.one("SELECT id FROM dm_conversations WHERE id = ?", convId);
  const offlineRows = await db.all("SELECT id FROM dm_messages WHERE conversation_id = ? AND content = 'Sent while offline'", conv.id);
  ok('retry after reconnect stores the message exactly once', offlineRows.length === 1, String(offlineRows.length));

  // Persistence: reload, and sign out / sign in again.
  await b.p.reload(); await b.p.waitForSelector('.dm-msg');
  const afterReload = await b.p.locator('.dm-msg').count();
  ok('Bob still sees all 4 messages after reloading', afterReload === 4, String(afterReload));
  await b.ctx.close();
  const b2 = await open(B, { width: 412, height: 860 });
  await b2.p.goto(convUrl); await b2.p.waitForSelector('.dm-msg');
  ok('history is there after signing in again (phone)', await b2.p.locator('.dm-msg').count() === 4);
  ok('message order is the same for both people', JSON.stringify(await b2.p.locator('.dm-text').allInnerTexts()) === JSON.stringify(await a.p.locator('.dm-text').allInnerTexts()));

  // A third account cannot open it.
  const c = await open(C, { width: 412, height: 860 });
  await c.p.goto(convUrl); await c.p.waitForSelector('.alert.error');
  ok('Carol cannot open Alice and Bob\'s conversation', /not found/i.test(await c.p.locator('.alert.error').innerText()) && await c.p.locator('.dm-msg').count() === 0);
  await c.p.goto(BASE + '/#/messages'); await c.p.waitForSelector('#dm-empty');
  ok('Carol\'s list is empty', await c.p.locator('.dm-row').count() === 0);
  const noScroll = await a.p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok('phone layout has no sideways scroll', noScroll);
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); supabase.close?.();
  const f = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - f}/${results.length} passed`); process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
