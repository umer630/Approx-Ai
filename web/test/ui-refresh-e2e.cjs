// UI refresh (Dec 2026): chat pinning, Session details, Context and usage, Files in this chat, message queue while a
// reply streams, "Always full screen in chats" and the Personalization page — on a phone and on desktop, real backend.
//   S=<screenshot dir> node web/test/ui-refresh-e2e.cjs
const { chromium, devices } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-uir-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const browser = await chromium.launch(); const errs = [];
  for (const [label, opts] of [['phone', devices['Pixel 7']], ['desktop', { viewport: { width: 1280, height: 860 } }]]) {
    const email = `ui_${label}_${Date.now()}@example.com`;
    await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'Greeting42x' }) }); supabase.confirm(email);
    const ctx = await browser.newContext(opts); const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(`${label}: ${e}`));
    await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
    await p.fill('#email', email); await p.fill('#password', 'Greeting42x'); await p.getByRole('button', { name: 'Sign in' }).click(); await p.waitForSelector('#prompt');
    // Hold each reply ~1.5 s so a message can be typed while it streams.
    let posts = 0;
    await p.route(/\/api\/chats\/[^/]+\/messages$/, async (r) => { if (r.request().method() === 'POST') { posts++; await new Promise((x) => setTimeout(x, 1500)); } await r.continue().catch(() => {}); });
    const send = p.locator('.round.send');
    await p.fill('#prompt', 'First question'); await send.click();
    await p.waitForFunction(() => document.querySelector('.round.send')?.getAttribute('aria-label') === 'Stop');
    ok(`[${label}] placeholder says "Queue a message" while a reply streams`, await p.getAttribute('#prompt', 'placeholder') === 'Queue a message');
    await p.fill('#prompt', 'Second question'); 
    ok(`[${label}] with text, the button queues instead of stopping`, await send.getAttribute('aria-label') === 'Queue message');
    await send.click();
    ok(`[${label}] queued message shown above the composer`, /Second question/.test(await p.locator('#queue-chips').innerText()));
    await p.waitForFunction(() => document.querySelectorAll('.msg.user').length === 2 && !document.querySelector('#queue-chips .chip'), null, { timeout: 15000 });
    await p.waitForFunction(() => document.querySelector('.round.send')?.getAttribute('aria-label') !== 'Stop', null, { timeout: 15000 });
    ok(`[${label}] queued message sent automatically after the reply (2 sends)`, posts === 2, `posts=${posts}`);
    // Stop with a queued message: nothing is sent, the text returns to the box.
    await p.fill('#prompt', 'Third'); await send.click();
    await p.waitForFunction(() => document.querySelector('.round.send')?.getAttribute('aria-label') === 'Stop');
    await p.fill('#prompt', 'Fourth (queued)'); await send.click();
    await send.click();   // empty box → Stop
    await p.waitForFunction(() => document.querySelector('.round.send')?.getAttribute('aria-label') !== 'Stop', null, { timeout: 15000 });
    await p.waitForTimeout(800);
    ok(`[${label}] Stop cancels the queue and returns its text to the box`, posts === 3 && /Fourth \(queued\)/.test(await p.inputValue('#prompt')), `posts=${posts}`);
    await p.fill('#prompt', '');
    await p.unroute(/\/api\/chats\/[^/]+\/messages$/);
    const chatId = await p.evaluate(() => location.hash.split('/')[2]);
    const menu = async (name) => { await p.getByRole('button', { name: 'Session options' }).click(); await p.locator('.list-item', { hasText: name }).first().click(); };
    // Session details
    await menu('Session details'); await p.waitForSelector('.details');
    const det = await p.locator('.details').innerText();
    ok(`[${label}] Session details: messages, model and created time from the server`, /Messages\s+\d+/.test(det) && /Model/.test(det) && /Created/.test(det), det);
    await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, `uir-${label}-details.png`) }); await p.keyboard.press('Escape'); await p.waitForTimeout(400);
    // Context and usage
    await menu('Context and usage'); await p.waitForSelector('text=This conversation');
    const cu = await p.locator('.sheet, [role=dialog]').last().innerText();
    ok(`[${label}] Context and usage: conversation size and plan usage`, /Approximate size/.test(cu) && /Current session/.test(cu), cu.slice(0, 200));
    await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, `uir-${label}-context.png`) }); await p.keyboard.press('Escape'); await p.waitForTimeout(400);
    // Files (none attached here)
    await menu('Files in this chat'); await p.waitForSelector('text=No files in this chat yet');
    ok(`[${label}] Files in this chat lists attachments (empty state)`, true); await p.keyboard.press('Escape'); await p.waitForTimeout(400);
    // Pin → saved on the server, shown first in Recents
    await menu('Pin'); await p.waitForTimeout(800);
    const rec = await p.evaluate(async () => (await (await fetch('/api/recents')).json()).recents);
    ok(`[${label}] pinned chat is first in Recents and marked pinned`, rec[0]?.id === chatId && rec[0]?.pinned === true, JSON.stringify(rec[0]));
    await p.reload({ waitUntil: 'networkidle' });
    if (label === 'phone') await p.getByRole('button', { name: /menu/i }).first().click().catch(() => {});
    await p.waitForSelector('.recent-item .recent-pin', { timeout: 8000 }).catch(() => {});
    ok(`[${label}] drawer shows the pin icon after reload`, await p.locator('.recent-item').first().locator('.recent-pin').count() === 1);
    await p.waitForTimeout(600); await p.screenshot({ path: path.join(S, `uir-${label}-drawer.png`) });
    await p.keyboard.press('Escape');
    await p.evaluate(() => { location.hash = `#/c/${location.hash.split('/')[2] || ''}`; });
    await menu('Unpin'); await p.waitForTimeout(800);
    ok(`[${label}] Unpin removes the pin`, !(await p.evaluate(async () => (await (await fetch('/api/recents')).json()).recents)).some((x) => x.pinned));
    // Personalization
    await p.evaluate(() => { location.hash = '#/settings/personalization'; }); await p.waitForSelector('.st-instr');
    await p.fill('.st-instr', 'Keep answers short.'); await p.getByRole('button', { name: 'Save', exact: true }).click(); await p.waitForTimeout(600);
    const s1 = await p.evaluate(async () => (await (await fetch('/api/settings')).json()).settings.personalization);
    ok(`[${label}] Personalization saves instructions to the account`, s1 === 'Keep answers short.', s1);
    await p.fill('input[aria-label="New memory"]', 'Prefers metric units'); await p.getByRole('button', { name: 'Add', exact: true }).click();
    await p.waitForSelector('text=Prefers metric units');
    ok(`[${label}] Personalization adds a saved memory`, (await p.evaluate(async () => (await (await fetch('/api/memory')).json()).memories.length)) === 1);
    const swSearch = p.locator('[aria-label="Search and reference chats"]');
    ok(`[${label}] Personalization shows "Search and reference chats"`, await swSearch.count() === 1);
    ok(`[${label}] Personalization shows "Include sensitive topics in memory"`, await p.locator('[aria-label="Include sensitive topics in memory"]').count() === 1);
    await swSearch.click(); await p.waitForTimeout(400);
    const pf = await p.evaluate(async () => (await (await fetch('/api/settings')).json()).settings.prefs.memory_search_chats);
    ok(`[${label}] "Search and reference chats" switch saves to the account`, pf === false, pf);
    await swSearch.click(); await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(S, `uir-${label}-personalization.png`), fullPage: true });
    // Full screen in chats
    await p.evaluate(() => { location.hash = '#/'; }); await p.waitForTimeout(600);
    const tabsBefore = await p.locator('nav.tabbar:not(.hidden)').count();
    await p.evaluate(async () => { const t = (await (await fetch('/api/auth/me')).json()).csrf_token; await fetch('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: JSON.stringify({ prefs: { full_screen_chats: true } }) }); });
    await p.reload({ waitUntil: 'networkidle' }); await p.waitForSelector('#prompt');
    ok(`[${label}] "Always full screen in chats" hides the tab bar on the new-chat screen`, tabsBefore === 1 && await p.locator('nav.tabbar:not(.hidden)').count() === 0, `before=${tabsBefore}`);
    await p.evaluate(() => { location.hash = '#/projects'; }); await p.waitForTimeout(600);
    ok(`[${label}] tab bar still shows outside chats`, await p.locator('nav.tabbar:not(.hidden)').count() === 1);
    const sw = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    ok(`[${label}] no horizontal overflow`, sw);
    await ctx.close();
  }
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); supabase.close?.();
  const failed = results.filter(([, c]) => !c).length; console.log(`\n${results.length - failed}/${results.length} passed`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
