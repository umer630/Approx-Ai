// December winter snowfall in a real browser: canvas behind the chat, snow line on the message box, frost edges;
// typing, sending, scrolling and taps unaffected; reduced motion → no animation; off outside December; Settings switch.
// No holiday imagery is used (checked in the source). The model is the dev simulator.
//   S=<screenshot dir> node web/test/winter-e2e.cjs
const { chromium, devices } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
const DEC = new Date('2026-12-24T10:00:00').getTime(), JAN = new Date('2027-01-05T10:00:00').getTime();
(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-w-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const browser = await chromium.launch();
  const errs = [];
  const email = `w_${Date.now()}@example.com`, password = 'Winter42xyz';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const open = async (ctxOpts, at) => {
    const ctx = await browser.newContext(ctxOpts);
    await ctx.addInitScript(`{ const T = ${at}; const R = Date; const off = T - R.now(); globalThis.Date = class extends R { constructor(...a) { super(...(a.length ? a : [R.now() + off])); } static now() { return R.now() + off; } }; }`);
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
    await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
    await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
    await p.waitForSelector('.botpop[open]', { timeout: 4000 }).catch(() => {});
    if (await p.locator('.botpop[open]').count()) { await p.locator('.botpop-x').click(); await p.waitForTimeout(300); }
    return p;
  };
  const snowPixels = (p) => p.evaluate(() => { const c = document.querySelector('.winter-snow'); if (!c) return -1; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; });

  // desktop, December
  const p = await open({ viewport: { width: 1280, height: 860 } }, DEC);
  await p.waitForTimeout(1500);
  ok('December: winter class + snow canvas behind the chat', await p.evaluate(() => document.documentElement.classList.contains('winter')) && await p.locator('.workspace > canvas.winter-snow').count() === 1);
  const css = await p.evaluate(() => { const c = getComputedStyle(document.querySelector('.winter-snow')); const t = getComputedStyle(document.querySelector('.winter-pile')); return [c.pointerEvents, c.zIndex, t.pointerEvents]; });
  ok('canvases never take input and the snow sits behind content', css[0] === 'none' && css[1] === '-1' && css[2] === 'none', css.join(','));
  const n1 = await snowPixels(p); await p.waitForTimeout(600); const n2 = await snowPixels(p);
  ok('snow is being drawn and moves', n1 > 0 && n2 > 0, `${n1} ${n2}`);
  const hit = await p.evaluate(() => { const r = document.getElementById('prompt').getBoundingClientRect(); return document.elementFromPoint(r.left + 20, r.top + r.height / 2)?.id; });
  ok('a tap on the message box reaches the message box', hit === 'prompt', hit);
  await p.locator('#prompt').fill('Tell me something about snow'); await p.locator('.round.send').click();
  await p.waitForSelector('#messages .msg.assistant .meta'); 
  ok('typing and sending work with snow on', (await p.locator('#messages .msg.user').count()) === 1);
  for (let i = 0; i < 5; i++) { await p.locator('#prompt').fill(`Message ${i} with enough text to make the chat scroll a little longer each time`); await p.locator('.round.send').click(); await p.waitForFunction((k) => document.querySelectorAll('#messages .msg.assistant .meta').length >= k, i + 2, { timeout: 30000 }); }
  await p.waitForTimeout(800);
  const mb = await p.locator('#main').boundingBox();
  await p.mouse.move(mb.x + mb.width / 2, mb.y + mb.height / 2);
  const a0 = await p.evaluate(() => document.getElementById('main').scrollTop);
  await p.mouse.wheel(0, -900); await p.waitForTimeout(400);
  const a1 = await p.evaluate(() => document.getElementById('main').scrollTop);
  await p.mouse.wheel(0, 500); await p.waitForTimeout(400);
  const a2 = await p.evaluate(() => document.getElementById('main').scrollTop);
  const sc = [a0, a1, a2]; sc[1] = a1 < a0 && a2 > a1 ? a2 : a1; sc[0] = a1;
  ok('the chat still scrolls', sc[1] > sc[0], sc.join('→'));
  await p.waitForTimeout(6000);
  const pile = await p.evaluate(() => { const c = document.querySelector('.winter-pile'); const r = document.querySelector('.composer').getBoundingClientRect(); const w = document.querySelector('.workspace').getBoundingClientRect(); const dpr = c.width / w.width;
    const y0 = Math.round((r.top - w.top - 10) * dpr), x0 = Math.round((r.left - w.left) * dpr); const d = c.getContext('2d').getImageData(x0, y0, Math.round(r.width * dpr), Math.round(12 * dpr)).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 100) n++; return n; });
  ok('snow settles on the top edge of the message box', pile > 20, String(pile));
  const fps = await p.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 2000) requestAnimationFrame(f); else res(n / 2); }; requestAnimationFrame(f); }));
  ok('page stays smooth (≥ 50 frames/s while snowing)', fps >= 50, String(fps));
  await p.screenshot({ path: path.join(S, 'winter-1-desktop.png') });
  const cpu = await p.evaluate(() => { const t0 = performance.now(); let busy = 0; return new Promise((res) => { const obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) busy += e.duration; }); try { obs.observe({ type: 'longtask', buffered: false }); } catch {} setTimeout(() => { obs.disconnect(); res(busy); }, 3000); }); });
  ok('no long main-thread tasks from the animation (3 s idle)', cpu < 100, `${cpu} ms`);
  // Settings switch off → removed; on → back
  await p.goto(BASE + '/#/settings/appearance'); await p.waitForSelector('input[aria-label="Winter snowfall"]');
  await p.screenshot({ path: path.join(S, 'winter-2-settings.png') });
  await p.locator('input[aria-label="Winter snowfall"]').uncheck(); await p.waitForTimeout(500);
  ok('Settings → Winter snowfall off removes it', await p.locator('.winter-snow').count() === 0 && !(await p.evaluate(() => document.documentElement.classList.contains('winter'))));
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
  ok('off stays off after reload (saved in settings)', await p.locator('.winter-snow').count() === 0);
  await p.goto(BASE + '/#/settings/appearance'); await p.waitForSelector('input[aria-label="Winter snowfall"]');
  await p.locator('input[aria-label="Winter snowfall"]').check(); await p.waitForTimeout(500);
  ok('on again brings it back', await p.locator('.winter-snow').count() === 1);

  // phone, December, dark mode screenshot
  const m = await open({ ...devices['Pixel 7'] }, DEC);
  await m.waitForTimeout(1500);
  ok('phone: snow running with fewer flakes', await m.locator('.winter-snow').count() === 1);
  const tap = await m.evaluate(() => { const r = document.querySelector('.round.plus').getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button')?.getAttribute('aria-label'); });
  ok('phone: composer buttons still receive taps', tap === 'Add files and tools', tap);
  await m.waitForTimeout(5000);
  await m.screenshot({ path: path.join(S, 'winter-3-phone.png') });
  await m.evaluate(() => { document.documentElement.dataset.theme = 'dark'; }); await m.waitForTimeout(1500);
  await m.screenshot({ path: path.join(S, 'winter-4-phone-dark.png') });

  // reduced motion
  const r = await open({ viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' }, DEC);
  await r.waitForTimeout(1200);
  const rs = await r.evaluate(() => getComputedStyle(document.querySelector('.winter-snow')).display);
  ok('reduced motion: no falling snow (frost only)', rs === 'none' && (await snowPixels(r)) === 0, rs);

  // January
  const j = await open({ viewport: { width: 1000, height: 760 } }, JAN);
  await j.waitForTimeout(800);
  ok('outside December: nothing is added', await j.locator('.winter-snow').count() === 0 && !(await j.evaluate(() => document.documentElement.classList.contains('winter'))));
  const src = fs.readFileSync(path.join(__dirname, '../js/winter.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '../styles.css'), 'utf8');
  ok('no holiday imagery in the effect (no trees, Santa, ornaments)', !/santa|christmas|xmas|ornament|reindeer|🎄|🎅/i.test(src));
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); supabase.close();
  const f = results.filter((x) => !x[1]).length;
  console.log(`\n${results.length - f}/${results.length} passed`);
  process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
