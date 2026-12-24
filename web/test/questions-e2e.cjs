// Interactive question cards & Hand Raise in a real browser (desktop + phone): the card slides up under the reply,
// single choice, multiple choice + own words, Skip, several questions in a row, the answer reaching the model, Hand Raise
// statuses, persistence after reload, and the composer still working. MOCK: the model is the dev simulator.
//   S=<screenshot dir> node web/test/questions-e2e.cjs
const { chromium, devices } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-q-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const browser = await chromium.launch();
  const errs = [];
  const signIn = async (ctxOpts, tag) => {
    const email = `q${tag}_${Date.now()}@example.com`, password = 'Questions42x';
    await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
    const p = await (await browser.newContext(ctxOpts)).newPage();
    p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
    await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
    await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
    // First visit shows the one-time Approx Bot announcement: close it like a person would.
    await p.waitForSelector('.botpop[open]', { timeout: 4000 }).catch(() => {});
    if (await p.locator('.botpop[open]').count()) { await p.locator('.botpop-x').click(); await p.waitForTimeout(300); }
    return p;
  };
  const sendText = async (p, t) => { await p.locator('#prompt').fill(t); await p.locator('.round.send').click(); };
  const settled = (p) => p.waitForFunction(() => document.querySelector('.round.send')?.getAttribute('aria-label') !== 'Stop', null, { timeout: 30_000 });

  // ---------------- desktop
  const p = await signIn({ viewport: { width: 1280, height: 860 } }, 'd');
  await sendText(p, 'Help me plan my app, but ask me what to focus on');
  await p.waitForSelector('.q-card.open'); await settled(p);
  ok('question card slides up under the reply', await p.locator('#messages .msg.assistant + .msg.q-msg .q-card.open').count() === 1);
  ok('raw question block is never shown in the reply', !(await p.locator('#messages').innerText()).includes('approx-question'));
  ok('4 suggested answers + "Write your own answer"', await p.locator('.q-card.open .q-opt-btn').count() === 5 && await p.locator('.q-own').count() === 1);
  ok('Skip shown for an optional question', await p.locator('.q-card.open .q-skip').count() === 1);
  ok('Continue disabled until something is chosen', await p.locator('.q-continue').isDisabled());
  const anim = await p.locator('.q-card.open').evaluate((e) => getComputedStyle(e).animationName);
  ok('slide-up animation on the card', anim === 'q-up', anim);
  await p.locator('.q-opt-btn', { hasText: 'Design and UI' }).click();
  await p.locator('.q-opt-btn', { hasText: 'Backend development' }).click();
  ok('single choice: only the last option stays selected', await p.locator('.q-opt-btn[aria-checked="true"]').count() === 1
    && await p.locator('.q-opt-btn[aria-checked="true"]', { hasText: 'Backend development' }).count() === 1);
  ok('composer still usable while the card is open', await p.locator('#prompt').isEditable());
  await p.screenshot({ path: path.join(S, 'q-1-desktop-card.png') });
  await p.locator('.q-continue').click();
  await p.waitForFunction(() => document.querySelectorAll('#messages .msg.assistant:not(.q-msg)').length >= 2); await settled(p);
  const allText = await p.locator('#messages').innerText();
  ok('the answer is sent as the next message', allText.includes('Answer to your question') && allText.includes('Backend development'));
  ok('the AI continues with the answer as context (simulator echoes it)', /began with: "Answer to your question/.test(allText));
  ok('answered card collapses to a summary', await p.locator('.q-card.closed .q-summary', { hasText: 'Backend development' }).count() === 1);

  // multiple choice + own words
  await sendText(p, 'Now ask me which several areas to cover');
  await p.waitForSelector('.q-card.open'); await settled(p);
  ok('multiple-choice card uses checkboxes', await p.locator('.q-card.open .q-opt-btn[role="checkbox"]').count() === 5);
  await p.locator('.q-card.open .q-opt-btn', { hasText: 'Design and UI' }).click();
  await p.locator('.q-card.open .q-opt-btn', { hasText: 'Security and testing' }).click();
  await p.locator('.q-card.open .q-own').click();
  await p.locator('.q-own-box').fill('Also accessibility');
  ok('several options and own answer selected together', await p.locator('.q-card.open [aria-checked="true"]').count() === 3);
  await p.screenshot({ path: path.join(S, 'q-2-desktop-multi.png') });
  await p.locator('.q-card.open .q-continue').click();
  await p.waitForFunction(() => !document.querySelector('.q-card.open')); await settled(p);
  ok('multi answer + own words sent', (await p.locator('#messages').innerText()).includes('Design and UI; Security and testing. In my own words: Also accessibility'));

  // Skip
  await sendText(p, 'One more, clarify please');
  await p.waitForSelector('.q-card.open'); await settled(p);
  await p.locator('.q-card.open .q-skip').click();
  await p.waitForFunction(() => !document.querySelector('.q-card.open')); await settled(p);
  ok('Skip sends a skip message and the AI continues', (await p.locator('#messages').innerText()).includes('skip your question'));

  // Hand Raise
  await p.locator('.hand-btn').click();
  ok('hand raise opens a small question panel', await p.locator('.hand-panel textarea').isVisible());
  await p.screenshot({ path: path.join(S, 'q-3-desktop-hand-panel.png') });
  await p.locator('.hand-panel textarea').fill('Can you explain the deployment steps?');
  await p.locator('.hand-panel .btn.primary').click();
  await p.waitForSelector('.msg.user.hand-raised');
  const firstBadge = await p.locator('.msg.user.hand-raised .hand-badge').last().innerText();
  ok('raised question shown in the chat with status', /Hand raised · (Raised|Answered)/.test(firstBadge), firstBadge);
  await p.waitForSelector('.msg.user.hand-raised .hand-badge.s-answered'); await settled(p);
  ok('status becomes Answered when the AI replies', true);
  ok('the raised text is shown without the internal prefix', (await p.locator('.msg.user.hand-raised .bubble').last().innerText()) === 'Can you explain the deployment steps?');
  await p.screenshot({ path: path.join(S, 'q-4-desktop-hand-answered.png') });

  // Persistence after reload
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForSelector('#messages .msg');
  ok('all three cards come back answered/skipped after reopening', await p.locator('.q-card.closed').count() === 3 && await p.locator('.q-card.open').count() === 0);
  ok('skipped card says Skipped', await p.locator('.q-card.closed .q-summary', { hasText: 'Skipped' }).count() === 1);
  ok('hand raise status persists (Answered)', await p.locator('.msg.user.hand-raised .hand-badge.s-answered').count() === 1);
  // A failed answer: the card comes back so it can be answered again
  await sendText(p, 'ask me again'); await p.waitForSelector('.q-card.open'); await settled(p);
  await p.route('**/questions/*/answer', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', message: 'Model unavailable' } }) }));
  await p.locator('.q-card.open .q-opt-btn').first().click(); await p.locator('.q-card.open .q-continue').click();
  await p.waitForSelector('.msg.assistant.error'); await settled(p);
  ok('a failed answer shows Retry', await p.locator('.msg.assistant.error [aria-label="Retry"]').count() === 1);
  await p.unroute('**/questions/*/answer');
  await p.locator('.msg.assistant.error [aria-label="Retry"]').click();
  await p.waitForFunction(() => !document.querySelector('.msg.assistant.error')); await settled(p);
  const qrow = await db.one("SELECT status FROM chat_questions WHERE kind = 'ai' ORDER BY created_at DESC LIMIT 1");
  ok('Retry answers it once (no duplicate answer)', qrow.status === 'answered', qrow.status);

  // ---------------- phone
  const m = await signIn({ ...devices['Pixel 7'] }, 'm');
  await sendText(m, 'ask me what to focus on');
  await m.waitForSelector('.q-card.open'); await settled(m);
  const box = await m.locator('.q-card.open').boundingBox(); const vw = m.viewportSize().width;
  ok('phone: card fits the screen width', box.x >= 0 && box.x + box.width <= vw + 1, JSON.stringify(box));
  const tap = await m.locator('.q-card.open .q-opt-btn').first().boundingBox();
  ok('phone: options are comfortable tap targets (≥44px)', tap.height >= 44, String(tap.height));
  const comp = await m.locator('.composer').boundingBox();
  ok('phone: the card does not cover the composer', box.y + box.height <= comp.y + 1 || (await m.locator('#prompt').isVisible()));
  await m.screenshot({ path: path.join(S, 'q-5-phone-card.png') });
  await m.locator('.q-card.open .q-opt-btn').nth(2).click(); await m.locator('.q-card.open .q-continue').click();
  await m.waitForFunction(() => !document.querySelector('.q-card.open')); await settled(m);
  ok('phone: answer sent', (await m.locator('#messages').innerText()).includes('Performance and optimization'));
  await m.locator('.hand-btn').click(); await m.locator('.hand-panel textarea').fill('What does Pending mean?');
  await m.screenshot({ path: path.join(S, 'q-6-phone-hand-panel.png') });
  await m.locator('.hand-panel .btn.primary').click();
  await m.waitForSelector('.msg.user.hand-raised .hand-badge.s-answered'); await settled(m);
  await m.screenshot({ path: path.join(S, 'q-7-phone-hand-answered.png') });
  ok('phone: hand raise answered', true);
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); supabase.close();
  const f = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - f}/${results.length} passed`);
  process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
