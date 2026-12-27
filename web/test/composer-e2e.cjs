// Composer + bottom tabs + the two Plus menus, in a real browser at phone size:
//   composer: message on top; + · model · mic · send below; model pill opens the model sheet
//   tabs: Chat · Projects · Code · Artifacts navigate, the selected tab is marked, nothing overlaps
//   Plus: Basic Chat keeps "Add to session"; an Approx Code thread gets "Add context" (Camera · Photos · Files · Permission)
//   S=<screenshot dir> node web/test/composer-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-cmp-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `cmp_${Date.now()}@example.com`, password = 'Compose42xy';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const browser = await chromium.launch();
  const p = await (await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
  await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
  // The one-time "Approx Bot is Coming Soon" popup (approxbot.js) opens shortly after sign-in; close it like the other suites do.
  await p.waitForSelector('.botpop[open]', { timeout: 5000 }).catch(() => {});
  if (await p.locator('.botpop[open]').count()) { await p.locator('.botpop-x').click(); await p.waitForTimeout(300); }
  const box = (sel) => p.locator(sel).first().boundingBox();

  // ---- Composer layout
  const ta = await box('.composer > textarea'); const row = await box('.composer-row');
  ok('message box sits above the button row', ta && row && ta.y + ta.height <= row.y + 1, JSON.stringify({ ta, row }));
  const order = await p.evaluate(() => [...document.querySelector('.composer-row').children].map((e) => e.className.split(' ')[0] + (e.classList.contains('send') ? '.send' : '')));
  // Hand Raise (approved, 24 Dec 2026) adds the hand button before the mic.
  ok('row order: + · model · space · hand · mic · send', JSON.stringify(order) === JSON.stringify(['round', 'composer-model', 'composer-gap', 'round', 'round', 'round.send']), JSON.stringify(order));
  const sizes = await p.evaluate(() => [...document.querySelectorAll('.composer-row .round')].map((e) => [e.getBoundingClientRect().width, getComputedStyle(e).borderRadius]));
  ok('round buttons are 40px circles', sizes.every(([w, r]) => w === 40 && r === '50%'), JSON.stringify(sizes));
  await p.waitForTimeout(400);
  ok('send button is Approx green', await p.evaluate(() => getComputedStyle(document.querySelector('.composer .round.send')).backgroundColor) === 'rgb(14, 159, 85)');
  const label = (await p.locator('#composer-model .cm-label').textContent()).trim();
  ok('model pill shows model and mode', /\S+ (Low|Medium|High)$/.test(label), label);
  await p.locator('#composer-model').click(); await p.waitForSelector('.sheet[aria-label="Model"]');
  ok('model pill opens the model sheet', true);
  await p.locator('.sheet [aria-label="Close"]').click();
  await p.locator('#prompt').fill('line one\nline two\nline three');
  const ta3 = await box('.composer > textarea');
  ok('message box grows for multiple lines', ta3.height > ta.height + 20, `${ta.height} → ${ta3.height}`);
  ok('send turns into Send with text', (await p.locator('.composer .round.send').getAttribute('aria-label')) === 'Send');
  await p.locator('#prompt').fill('');
  ok('tabs step aside while typing on a phone', !(await p.locator('.tabbar').isVisible()));
  await p.locator('#prompt').blur(); await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(S, 'cmp-1-home.png') });

  // ---- Tabs
  const tabs = await p.locator('.tabbar .tab').allTextContents();
  ok('four tabs: Chat · Projects · Code · Artifacts', JSON.stringify(tabs.map((t) => t.trim())) === JSON.stringify(['Chat', 'Projects', 'Code', 'Artifacts']), JSON.stringify(tabs));
  ok('Chat tab selected on the chat screen', (await p.locator('.tabbar .tab.active').textContent()).trim() === 'Chat');
  // Approved layout (19 Dec, 64c2ec4): icon-only tabs; each label stays in the DOM for screen readers.
  ok('each tab shows an SVG icon and keeps a screen-reader label', await p.evaluate(() => [...document.querySelectorAll('.tabbar .tab')].every((t) => { const i = t.querySelector('svg').getBoundingClientRect(); const l = t.querySelector('span'); return i.width >= 20 && i.height >= 20 && !!l && l.textContent.trim().length > 0 && t.getAttribute('aria-label') === l.textContent.trim(); })));
  const comp = await box('.composer'); const bar = await box('.tabbar');
  ok('composer and tabs do not overlap', comp.y + comp.height <= bar.y, JSON.stringify({ comp, bar }));
  ok('tabs stay inside the screen', bar.x >= 0 && bar.x + bar.width <= 412 && bar.y + bar.height <= 915);
  for (const [name, hash] of [['Projects', '#/projects'], ['Code', '#/w/code'], ['Artifacts', '#/artifacts'], ['Chat', '#/']]) {
    await p.locator('.tabbar .tab', { hasText: name }).click(); await p.waitForTimeout(500); if (await p.locator('.pi-continue').count()) { await p.locator('.pi-continue').click(); await p.waitForTimeout(300); }
    const h = await p.evaluate(() => location.hash || '#/');
    ok(`${name} tab opens ${hash} and is selected`, h === hash && (await p.locator('.tabbar .tab.active').textContent()).trim() === name, h);
  }
  await p.locator('.tabbar .tab', { hasText: 'Code' }).click(); await p.waitForSelector('.code-new');
  const fab = await box('.code-new'); const bar2 = await box('.tabbar');
  ok('Code page: New session button stays above the tabs', fab.y + fab.height <= bar2.y, JSON.stringify({ fab, bar2 }));
  await p.screenshot({ path: path.join(S, 'cmp-2-code.png') });
  await p.goto(BASE + '/#/settings'); await p.waitForTimeout(500);
  ok('tabs hidden on other pages (Settings)', !(await p.locator('.tabbar').isVisible()));

  // ---- Basic Chat Plus menu (unchanged)
  await p.goto(BASE + '/#/'); await p.waitForSelector('#prompt');
  ok('Basic Chat welcome keeps the Approx mark (no cat)', await p.locator('.welcome .welcome-mark').isVisible() && !(await p.locator('.ax-cat').count()));
  await p.locator('.composer .round.plus').click(); await p.waitForSelector('.sheet[aria-label="Add to session"]');
  const basic = await p.locator('.sheet').innerText();
  ok('Basic Chat: "Add to session" with its full list', ['Camera', 'Photos', 'Files', 'Voice', 'Record video', 'Model', 'Add to project', 'Permission', 'Devices', 'Research', 'Create image', 'Create video', 'Connectors', 'Skills'].every((t) => basic.includes(t)), basic);
  await p.screenshot({ path: path.join(S, 'cmp-3-basic-plus.png') });
  await p.locator('.sheet [aria-label="Close"]').click();

  // ---- Approx Code thread: "Add context"
  const csrf = await p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrf_token);
  const threadId = await p.evaluate(async (t) => {
    const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: JSON.stringify(b) })).json();
    const pr = (await post('/api/workspaces/code/projects', { name: 'demo-repo' })).project;
    const s = (await post('/api/work-sessions', { workspace: 'code', project_id: pr.id, title: 'Fix the build' })).session;
    return (await post(`/api/work-sessions/${s.id}/threads`, { title: 'First thread' })).thread.id;
  }, csrf);
  await p.goto(BASE + `/#/c/${threadId}`); await p.waitForSelector('#prompt'); await p.waitForTimeout(400);
  // Sleeping cat on the Approx Code welcome (Basic Chat keeps the Approx mark).
  ok('Code thread welcome shows the sleeping cat', await p.locator('.welcome .ax-cat').isVisible() && !(await p.locator('.welcome .welcome-mark').count()));
  ok('the cat has floating z\'s and closed eyes while asleep', (await p.locator('.ax-cat .ax-z').count()) === 3 && await p.locator('.ax-cat .cat-eyes-open').evaluate((e) => getComputedStyle(e).opacity === '0'));
  const cb = await box('.ax-cat'); const gb = await box('.welcome .greet');
  ok('cat sits above the greeting, centred, no overlap', cb.y + cb.height <= gb.y && Math.abs((cb.x + cb.width / 2) - 206) < 4, JSON.stringify({ cb, gb }));
  await p.screenshot({ path: path.join(S, 'cmp-5-cat-sleep.png') });
  await p.locator('.ax-cat').click(); await p.waitForTimeout(1500);
  ok('tap wakes the cat (stretch, eyes open)', await p.locator('.ax-cat.waking').count() === 1);
  await p.screenshot({ path: path.join(S, 'cmp-6-cat-stretch.png') });
  await p.waitForTimeout(2200);
  ok('the cat goes back to sleep', await p.locator('.ax-cat.waking').count() === 0);
  ok('no robot or pixel sprite anywhere', !(await p.evaluate(() => /robot|pixel-creature|sprite/i.test(document.body.innerHTML))));
  await p.locator('.composer .round.plus').click(); await p.waitForSelector('.sheet[aria-label="Add context"]');
  const code = await p.locator('.sheet').innerText();
  const tiles = await p.locator('.sheet .as-tile').allTextContents();
  ok('Code: "Add context" with Camera · Photos · Files', JSON.stringify(tiles.map((t) => t.trim())) === JSON.stringify(['Camera', 'Photos', 'Files']), JSON.stringify(tiles));
  ok('Code: Permission row shows its value', /Permission\s*Ask first/.test(code), code);
  ok('Code: no Basic Chat extras', !/Record video|Create image|Connectors|Devices/.test(code), code);
  ok('Code: sheet has a close (X) button', await p.locator('.sheet [aria-label="Close"]').isVisible());
  await p.screenshot({ path: path.join(S, 'cmp-4-code-plus.png') });
  // Permission row really changes the setting.
  await p.locator('.sheet .as-row[aria-label="Permission"]').click(); await p.waitForSelector('.sheet[aria-label="Permission"]');
  await p.locator('.sheet[aria-label="Permission"] .option', { hasText: 'Auto' }).click(); await p.waitForTimeout(600);
  ok('Code: Permission row updates to Auto', /Auto/.test(await p.locator('.sheet[aria-label="Add context"] .as-value').textContent()));
  const saved = await p.evaluate(async () => (await (await fetch('/api/settings')).json()));
  ok('Code: Auto is saved on the server', (saved.settings?.permissions_mode || saved.permissions_mode) === 'automatic', JSON.stringify(saved).slice(0, 200));
  // Photos opens a real picker.
  const [fc] = await Promise.all([p.waitForEvent('filechooser', { timeout: 4000 }).catch(() => null), p.locator('.sheet .as-tile', { hasText: 'Photos' }).click()]);
  ok('Code: Photos opens the file picker', !!fc);
  ok('no page errors', !errs.length, errs.join('\n'));

  const failed = results.filter((r) => !r[1]);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  await browser.close(); app.close(); supabase.close(); process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
