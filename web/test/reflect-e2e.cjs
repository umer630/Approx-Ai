// Reflect in a real browser at phone size: empty state → write a reflection (dev simulator, clearly labelled) →
// reference layout (period, serif headline, paragraphs, footnote) → dock (read aloud, progress, menu, captions) →
// saved and reopened after a reload → saved list → delete.
//   S=<screenshot dir> node web/test/reflect-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-rf-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `rf_${Date.now()}@example.com`, password = 'Reflect42xy';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const browser = await chromium.launch();
  const p = await (await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
  await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
  // Record what the page asks the device voice to read.
  // Headless Chromium has no voice (each utterance ends at once), so the test holds each utterance and ends it itself.
  const hold = () => p.evaluate(() => { window.__spoken = []; window.__utt = null; speechSynthesis.speak = (u) => { window.__spoken.push(u.text); window.__utt = u; }; });
  await hold();

  await p.goto(BASE + '/#/settings/reflect'); await p.waitForSelector('.rf-start'); await hold();
  ok('empty state offers to write a reflection', /No reflections yet/.test(await p.locator('#main').innerText()));
  // Two chats so there is something to reflect on.
  const csrf = await p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrf_token);
  await p.evaluate(async (t) => {
    for (const q of ['Plan a trip to Lahore', 'Explain recursion in Python']) {
      const c = (await (await fetch('/api/chats', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: '{}' })).json()).chat;
      await (await fetch(`/api/chats/${c.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: JSON.stringify({ content: q }) })).text();
    }
  }, csrf);
  await p.locator('.rf-start button', { hasText: 'Past month' }).click();
  await p.waitForSelector('.rf-article');
  const period = (await p.locator('.rf-period').textContent()).trim();
  const month = new Date().toLocaleDateString('en-US', { month: 'long' });
  ok('period label is the month', period === month, period);
  ok('headline is a large serif heading', await p.evaluate(() => { const cs = getComputedStyle(document.querySelector('.rf-headline')); return /Georgia|serif/.test(cs.fontFamily) && parseFloat(cs.fontSize) >= 28; }));
  ok('headline/paragraphs come from the generator (simulator label shown honestly)', /Development simulator/.test(await p.locator('.rf-headline').textContent()));
  ok('paragraphs rendered', (await p.locator('.rf-p').count()) >= 2);
  ok('footnote: Based on your chats…', /^Based on your chats from the past month · 2 conversations/.test((await p.locator('.rf-foot').textContent()).trim()));
  ok('header: back arrow, title Reflect, options menu', await p.locator('.back-btn').isVisible() && (await p.locator('#chat-title').textContent()) === 'Reflect' && await p.locator('[aria-label="Reflect options"]').isVisible());
  // Dock: four controls, vertical, on the right, not covering the text.
  const dock = await p.locator('.rf-dock').boundingBox(); const art = await p.locator('.rf-headline').boundingBox();
  ok('dock is vertical on the right edge', dock.height > dock.width * 3 && dock.x + dock.width <= 412 && dock.x > 330, JSON.stringify(dock));
  ok('dock does not cover the headline', art.x + art.width <= dock.x + 1, JSON.stringify({ art, dock }));
  ok('dock has read aloud, progress, more, captions', (await p.locator('.rf-dock [aria-label="Read aloud"]').count()) === 1 && (await p.locator('.rf-dock .rf-track').count()) === 1
    && (await p.locator('.rf-dock [aria-label="More options"]').count()) === 1 && (await p.locator('.rf-dock [aria-label="Captions"]').count()) === 1);
  await p.screenshot({ path: path.join(S, 'rf-1-article.png') });
  // Read aloud: speaks the first paragraph, highlights it (captions), button becomes Stop.
  await p.locator('.rf-dock [aria-label="Read aloud"]').click(); await p.waitForTimeout(300);
  const spoken = await p.evaluate(() => window.__spoken);
  ok('read aloud speaks the first paragraph', spoken.length >= 1 && spoken[0] === (await p.locator('.rf-p').first().textContent()), JSON.stringify(spoken));
  ok('captions highlight the paragraph being read', await p.locator('.rf-p').first().evaluate((e) => e.classList.contains('reading')));
  ok('button turns into Stop reading', (await p.locator('.rf-dock [aria-label="Stop reading"]').count()) === 1);
  await p.evaluate(() => window.__utt.onend()); await p.waitForTimeout(200);
  const spoken2 = await p.evaluate(() => window.__spoken);
  ok('when a paragraph ends, the next is read and highlighted', spoken2.length === 2 && spoken2[1] === (await p.locator('.rf-p').nth(1).textContent()) && await p.locator('.rf-p').nth(1).evaluate((e) => e.classList.contains('reading')), JSON.stringify(spoken2));
  await p.locator('.rf-dock [aria-label="Captions"]').click(); await p.waitForTimeout(200);
  ok('captions off removes the highlight', !(await p.locator('.rf-p.reading').count()) && (await p.locator('.rf-dock [aria-label="Captions"]').getAttribute('aria-pressed')) === 'false');
  await p.locator('.rf-dock [aria-label="Stop reading"]').click();
  ok('stop returns to Read aloud', (await p.locator('.rf-dock [aria-label="Read aloud"]').count()) === 1);
  // More (…) opens the same menu.
  await p.locator('.rf-dock [aria-label="More options"]').click(); await p.waitForSelector('.st-pop');
  ok('… opens the menu (new, saved, copy, delete)', /Past week[\s\S]*Saved reflections[\s\S]*Copy text[\s\S]*Delete this reflection/.test(await p.locator('.st-pop').innerText()));
  await p.keyboard.press('Escape');
  // Saved: a reload reopens it.
  const headline = await p.locator('.rf-headline').textContent();
  await p.reload(); await p.waitForSelector('.rf-article');
  ok('saved reflection reopens after reload', (await p.locator('.rf-headline').textContent()) === headline);
  // A second one, then the saved list switches between them.
  await p.locator('[aria-label="Reflect options"]').click(); await p.locator('.st-pop-item', { hasText: 'Past week' }).click();
  await p.waitForFunction(() => document.querySelector('.rf-period') && /–/.test(document.querySelector('.rf-period').textContent));
  ok('new weekly reflection shows a date range', true);
  await p.locator('[aria-label="Reflect options"]').click(); await p.locator('.st-pop-item', { hasText: 'Saved reflections' }).click();
  await p.waitForSelector('.sheet .list-item');
  ok('saved list shows both', (await p.locator('.sheet .list-item').count()) === 2);
  await p.screenshot({ path: path.join(S, 'rf-2-saved.png') });
  await p.locator('.sheet .list-item').nth(1).click(); await p.waitForTimeout(500);
  ok('opening a saved one shows it', (await p.locator('.rf-period').textContent()).trim() === month);
  // Delete.
  await p.locator('[aria-label="Reflect options"]').click(); await p.locator('.st-pop-item', { hasText: 'Delete this reflection' }).click();
  await p.locator('.sheet button', { hasText: 'Delete' }).last().click(); await p.waitForTimeout(800);
  const left = await p.evaluate(async () => (await (await fetch('/api/reflections')).json()).reflections.length);
  ok('delete removes it on the server; the other remains', left === 1, String(left));
  ok('no page errors', !errs.length, errs.join('\n'));
  const failed = results.filter((r) => !r[1]);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  await browser.close(); app.close(); supabase.close(); process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
