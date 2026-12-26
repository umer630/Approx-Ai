// Remaining reference-image features (owner, 19 Dec 2026) in the real web app with a real backend, phone and desktop:
//   • Settings top: profile card, Account, Usage with a ring computed from real usage rows, Appearance
//   • Apps with memory: per-app switches saved on the server
//   • Home usage banner: only when a real limit is >= 75 % used; named as it is; can be hidden
//   • Projects: Suggested threads from the project's goal / files / repos; a tap opens a thread with the prompt ready
//   • Widgets gallery (Beta): add a template, describe your own, live values, remove (confirm dialog, close button)
// Also re-checks the owner's permanent rules on every screen: greeting text, bottom tab bar + drawer on phones.
//   S=<screenshot dir> node web/test/features-1219-e2e.cjs
const { chromium, devices } = require('playwright');
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || fs.mkdtempSync(path.join(os.tmpdir(), 'approx-1219-shots-'));
(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-1219-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const browser = await chromium.launch(); const errs = [];
  const shot = (p, label, name) => p.screenshot({ path: path.join(S, `${label}-${name}.png`) });

  for (const [label, opts] of [['phone', devices['Pixel 7']], ['desktop', { viewport: { width: 1280, height: 860 } }]]) {
    const phone = label === 'phone';
    const email = `f1219_${label}_${Date.now()}@example.com`;
    await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'Reference42x' }) }); supabase.confirm(email);
    const ctx = await browser.newContext({ ...opts }); const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(`${label}: ${e}`));
    await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
    await p.fill('#email', email); await p.fill('#password', 'Reference42x'); await p.getByRole('button', { name: 'Sign in' }).click(); await p.waitForSelector('#prompt');
    const api = (method, url, body) => p.evaluate(async ([m, u, b]) => { const t = (await (await fetch('/api/auth/me')).json()).csrf_token;
      const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, data: await r.json().catch(() => null) }; }, [method, url, body]);
    await api('PATCH', '/api/settings', { display_name: 'Umer', full_name: 'Umer Khan', prefs: { layout_tour_seen: true, approx_bot_seen: 'approx-bot-coming-soon-1' } });
    const me = (await api('GET', '/api/auth/me')).data.user;
    await p.reload({ waitUntil: 'networkidle' }); await p.waitForSelector('#prompt');

    // ---- Settings top + usage ring from real rows (12 requests used in the hourly window)
    const t0 = Date.now();
    for (let i = 0; i < 12; i++) await db.run('INSERT INTO usage_events (user_id,source,model_id,mode,request_id,created_at,status) VALUES (?,?,?,?,?,?,?)', me.id, 'chat', 'nick-4.8', 'medium', `e2e${i}`, t0 - 60_000, 'complete');
    const u = (await api('GET', '/api/usage')).data;
    const pct = Math.round((u.window.used / u.window.limit) * 100);
    await p.goto(BASE + '/#/settings', { waitUntil: 'networkidle' }); await p.waitForSelector('.st-profile-card');
    ok(`[${label}] settings top: profile card shows name, email and plan`, (await p.locator('.st-card-name').innerText()).trim() === 'Umer Khan'
      && (await p.locator('.st-profile-card .st-email').innerText()).trim() === email && await p.locator('.st-profile-card .plan-pill').isVisible());
    ok(`[${label}] settings top: Account, Usage and Appearance rows`, await p.locator('.st-row', { hasText: /^Account/ }).count() >= 1 && await p.locator('a.st-row[href="#/settings/usage"]').count() === 1 && await p.locator('.st-row', { hasText: 'Appearance' }).count() >= 1);
    await p.waitForFunction(() => /%$/.test(document.querySelector('.usage-ring-val')?.textContent || ''));
    const ringTxt = (await p.locator('.usage-ring-val').innerText()).trim();
    ok(`[${label}] usage ring = real usage (${u.window.used}/${u.window.limit} → ${pct}%)`, ringTxt === `${pct}%`, ringTxt);
    ok(`[${label}] usage row names the real limit ("hourly limit"), not an invented weekly one`, /of \d+ requests · hourly limit/.test(await p.locator('a.st-row[href="#/settings/usage"] .st-sub').innerText()));
    if (phone) ok(`[${label}] bottom tab bar still present in Settings`, await p.locator('.tabbar').count() === 1);
    await p.waitForTimeout(300); await shot(p, label, 'settings-top');
    await p.locator('.st-row', { hasText: 'Appearance' }).first().click(); await p.waitForTimeout(500);
    ok(`[${label}] Appearance row brings the color-mode tiles into view`, await p.locator('.theme-tiles').isVisible());
    await p.locator('.st-row', { hasText: /^Account/ }).first().click(); await p.waitForFunction(() => location.hash === '#/settings/account');
    ok(`[${label}] Account row opens the Account page`, (await p.locator('#main').innerText()).length > 20);

    // ---- Apps with memory
    await p.goto(BASE + '/#/settings/personalization', { waitUntil: 'networkidle' }); await p.waitForSelector('text=Apps with memory');
    const appSwitch = (name) => p.getByRole('switch', { name: `${name} uses memory` });
    ok(`[${label}] Apps with memory: six app switches, all on by default`, await p.locator('[role=switch][aria-label$="uses memory"]').count() === 6 && await appSwitch('Projects').isChecked());
    await appSwitch('Projects').click(); await appSwitch('Meet agent').click(); await p.waitForTimeout(600);
    let prefs = (await api('GET', '/api/settings')).data.settings.prefs;
    ok(`[${label}] switching Projects and Meet agent off is saved on the server`, JSON.stringify([...prefs.memory_apps_off].sort()) === JSON.stringify(['meet', 'projects']), JSON.stringify(prefs.memory_apps_off));
    await p.locator('text=Apps with memory').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); await shot(p, label, 'apps-with-memory');
    await p.reload({ waitUntil: 'networkidle' }); await p.waitForSelector('text=Apps with memory');
    ok(`[${label}] … still off after reload`, !(await appSwitch('Projects').isChecked()) && await appSwitch('Chat').isChecked());
    await appSwitch('Projects').click(); await p.waitForTimeout(500);
    prefs = (await api('GET', '/api/settings')).data.settings.prefs;
    ok(`[${label}] switching Projects back on is saved`, JSON.stringify(prefs.memory_apps_off) === JSON.stringify(['meet']));

    // ---- Home usage banner: none at 12 %, shown at >= 75 %
    await p.goto(BASE + '/#/', { waitUntil: 'networkidle' }); await p.waitForSelector('.welcome h1.greet'); await p.waitForTimeout(700);
    ok(`[${label}] no usage banner at ${pct}%`, await p.locator('.usage-banner').count() === 0);
    ok(`[${label}] greeting is time-aware with the name`, /^Good (Morning|Afternoon|Evening), Umer$/.test((await p.locator('.welcome h1.greet').innerText()).trim()));
    const need = Math.ceil(u.window.limit * 0.8) - 12;
    for (let i = 0; i < need; i++) await db.run('INSERT INTO usage_events (user_id,source,model_id,mode,request_id,created_at,status) VALUES (?,?,?,?,?,?,?)', me.id, 'chat', 'nick-4.8', 'medium', `e2eb${i}`, t0 - 30_000, 'complete');
    const u2 = (await api('GET', '/api/usage')).data; const pct2 = Math.round((u2.window.used / u2.window.limit) * 100);
    await p.reload({ waitUntil: 'networkidle' }); await p.waitForSelector('.usage-banner', { timeout: 5000 }).catch(() => {});
    const bt = await p.locator('.usage-banner').innerText().catch(() => '');
    ok(`[${label}] usage banner at ${pct2}%: "You've used ${pct2}% of your hourly limit, resets in …"`, new RegExp(`^You've used ${pct2}% of your hourly limit, resets in \\d+ min`).test(bt.trim()), bt);
    await p.waitForTimeout(300); await shot(p, label, 'home-usage-banner');
    await p.getByRole('button', { name: 'Hide usage notice' }).click();
    ok(`[${label}] banner close button hides it`, await p.locator('.usage-banner').count() === 0);
    await db.run("DELETE FROM usage_events WHERE user_id = ? AND request_id LIKE 'e2eb%'", me.id);

    // ---- Project suggested threads
    const proj = (await api('POST', '/api/projects', { name: 'Spring sale', description: 'Launch the spring sale landing page', context_repos: ['acme/shop'] })).data.project;
    await p.goto(BASE + `/#/projects/${proj.id}`, { waitUntil: 'networkidle' });
    await p.locator('.pi-continue').click({ timeout: 2500 }).catch(() => {});
    await p.waitForSelector('.proj-sugg:not(.hidden)', { timeout: 5000 }).catch(() => {});
    const sugg = await p.locator('.proj-sugg .sugg-item').allInnerTexts();
    ok(`[${label}] Suggested threads from the project's goal and linked repository`, sugg.length === 2 && /Plan next steps: Launch the spring sale landing page/.test(sugg[0]) && /acme\/shop/.test(sugg[1]), JSON.stringify(sugg));
    await p.waitForTimeout(300); await shot(p, label, 'project-suggested');
    await p.locator('.proj-sugg .sugg-item').first().click(); await p.waitForSelector('#prompt');
    const draft = await p.locator('#prompt').inputValue();
    ok(`[${label}] tapping a suggestion opens a new project thread with the prompt ready`, /Launch the spring sale landing page/.test(draft) && await p.evaluate(() => location.hash === '#/'), draft);
    await p.fill('#prompt', '');

    // ---- Widgets gallery
    await p.goto(BASE + '/#/widgets', { waitUntil: 'networkidle' }); await p.waitForSelector('.wg-page');
    ok(`[${label}] Widgets page: title, Beta, gallery of 5 templates, describe your own`, await p.locator('.beta-pill').isVisible() && await p.locator('.wg-tpl').count() === 5 && await p.locator('.wg-desc').isVisible());
    await p.getByRole('button', { name: 'Add Usage' }).click(); await p.waitForSelector('.wg-card[data-kind="usage"]');
    const wline = (await p.locator('.wg-card[data-kind="usage"] .wg-line').innerText()).trim();
    ok(`[${label}] Usage widget shows the real value (${pct}% of hourly limit)`, wline === `${pct}% of hourly limit`, wline);
    await p.getByRole('button', { name: 'Add Recent chats' }).click(); await p.waitForSelector('.wg-card[data-kind="recent_chats"]');
    await p.fill('.wg-desc', 'Plan my day from my tasks'); await p.getByRole('button', { name: 'Create widget' }).click();
    await p.waitForSelector('.wg-card[data-kind="prompt"]');
    ok(`[${label}] Describe your own creates a shortcut widget`, (await p.locator('.wg-card[data-kind="prompt"] .wg-name').innerText()).trim() === 'Plan my day from my tasks');
    await p.evaluate(() => { document.querySelector('#main')?.scrollTo(0, 0); window.scrollTo(0, 0); }); await p.waitForTimeout(2600); await shot(p, label, 'widgets');
    const feed = (await api('GET', '/api/widgets/feed')).data.widgets;
    ok(`[${label}] the same widgets are in the Android feed`, feed.map((w) => w.kind).join(',') === 'usage,recent_chats,prompt');
    await p.locator('.wg-card[data-kind="prompt"] .wg-open').click(); await p.waitForSelector('#prompt');
    ok(`[${label}] tapping the shortcut opens a new chat with the words ready`, (await p.locator('#prompt').inputValue()) === 'Plan my day from my tasks');
    await p.fill('#prompt', '');
    await p.goto(BASE + '/#/widgets', { waitUntil: 'networkidle' }); await p.waitForSelector('.wg-card');
    await p.getByRole('button', { name: 'Remove Recent chats' }).click(); await p.waitForSelector('.sheet');
    await p.locator('.sheet [aria-label="Close"]').click(); await p.waitForTimeout(250);
    ok(`[${label}] remove-confirm sheet closes with its close button and keeps the widget`, await p.locator('.sheet').count() === 0 && await p.locator('.wg-card[data-kind="recent_chats"]').count() === 1);
    await p.getByRole('button', { name: 'Remove Recent chats' }).click(); await p.waitForSelector('.sheet');
    await p.locator('.sheet .btn.danger').click(); await p.waitForFunction(() => !document.querySelector('.wg-card[data-kind="recent_chats"]'));
    ok(`[${label}] Remove deletes the widget on the server`, (await api('GET', '/api/widgets')).data.widgets.length === 2);
    if (phone) ok(`[${label}] bottom tab bar and drawer toggle still present on the Widgets page`, await p.locator('.tabbar').count() === 1 && await p.locator('.drawer-toggle').count() >= 1);
    else ok(`[${label}] desktop sidebar still visible`, await p.locator('.drawer').isVisible());
    await ctx.close();
  }
  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`screenshots: ${S}`);
  const failed = results.filter(([, c]) => !c).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  await browser.close(); app.close(); supabase.close?.(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
