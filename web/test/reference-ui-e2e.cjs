// Reference-format screens (owner, 19 Dec 2026) in the real web app with a real backend, on a phone and on desktop:
//   • home greeting "Good Morning/Afternoon/Evening, <name>" (local time); bottom tab bar AND drawer on phones (sidebar on desktop)
//   • Recents filter menu: All / Pinned / Working / Needs input / Archived (server-side filters, status dots)
//   • New project sheet: Name, "What do you want to work on?", Context (+ Add context: existing file, upload)
//   • Code screen ⋮ menu: Scheduled tasks, Show, Group by (saved in preferences)
//   • Voice screen: "Let's talk, <name>", model chip (changes the chat model), speaker / pause / close controls
// Screenshots of every changed screen go to S.
//   S=<screenshot dir> node web/test/reference-ui-e2e.cjs
const { chromium, devices } = require('playwright');
const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || fs.mkdtempSync(path.join(os.tmpdir(), 'approx-ref-shots-'));
(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-ref-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }); const errs = [];
  const shot = (p, label, name) => p.screenshot({ path: path.join(S, `${label}-${name}.png`) });

  for (const [label, opts] of [['phone', devices['Pixel 7']], ['desktop', { viewport: { width: 1280, height: 860 } }]]) {
    const phone = label === 'phone';
    const email = `ref_${label}_${Date.now()}@example.com`;
    await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'Reference42x' }) }); supabase.confirm(email);
    const ctx = await browser.newContext({ ...opts, permissions: ['microphone'] }); const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(`${label}: ${e}`));
    await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
    await p.fill('#email', email); await p.fill('#password', 'Reference42x'); await p.getByRole('button', { name: 'Sign in' }).click(); await p.waitForSelector('#prompt');
    const api = (method, url, body) => p.evaluate(async ([m, u, b]) => { const t = (await (await fetch('/api/auth/me')).json()).csrf_token;
      const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, data: await r.json().catch(() => null) }; }, [method, url, body]);
    await api('PATCH', '/api/settings', { display_name: 'Umer Khan', prefs: { layout_tour_seen: true } });
    const me = (await api('GET', '/api/auth/me')).data.user;
    await p.reload({ waitUntil: 'networkidle' }); await p.waitForSelector('.welcome h1.greet');
    // One-time Approx Bot announcement (exact owner text, close button, shown once per account).
    await p.waitForSelector('.botpop[open]', { timeout: 5000 }).catch(() => {});
    if (await p.locator('.botpop[open]').count()) {
      const t = await p.locator('.botpop').innerText();
      ok(`[${label}] Approx Bot popup: "Approx Bot is Coming Soon!" with the approved message`, /Approx Bot is Coming Soon!/.test(t) && /Something powerful is on its way\. A smarter workspace, intelligent automation, and a whole new way to work\. Stay tuned!/.test(t), t);
      await shot(p, label, 'approx-bot-popup');
      await p.locator('.botpop-x').click(); await p.waitForTimeout(300);
      ok(`[${label}] popup closes and is not shown again after reload`, await p.locator('.botpop[open]').count() === 0);
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForSelector('.welcome h1.greet'); await p.waitForTimeout(800);
      ok(`[${label}] … still closed after reload (saved once per account)`, await p.locator('.botpop[open]').count() === 0);
    } else ok(`[${label}] Approx Bot one-time popup appeared`, false, 'not shown');

    // ---- home: greeting, bottom tab bar and drawer (phone) / sidebar (desktop)
    const greet = (await p.locator('.welcome h1.greet').innerText()).trim();
    ok(`[${label}] home greeting is "Good Morning/Afternoon/Evening, Umer"`, /^Good (Morning|Afternoon|Evening), Umer$/.test(greet), greet);
    if (phone) {
      ok(`[${label}] bottom tab bar visible with Chat · Projects · Code · Artifacts`, await p.locator('.tabbar').isVisible() && await p.locator('.tabbar [data-tab]').count() === 4);
      await p.locator('.tabbar [data-tab="#/projects"]').click(); await p.waitForFunction(() => location.hash === '#/projects');
      await p.locator('.pi-continue').click({ timeout: 3000 }).catch(() => {});   // first-visit project intro (one time)
      await p.waitForTimeout(300);
      ok(`[${label}] Projects tab opens Projects and is marked current`, await p.locator('.tabbar [data-tab="#/projects"][aria-current="page"]').count() === 1,
        await p.locator('.tabbar').innerHTML());
      await p.locator('.tabbar [data-tab="#/w/code"]').click(); await p.waitForFunction(() => location.hash.startsWith('#/w/code'));
      const codeShown = await p.waitForSelector('.code-landing', { state: 'visible', timeout: 8000 }).then(() => true, () => false);
      ok(`[${label}] Code tab opens the Code screen`, codeShown, `hash=${await p.evaluate(() => location.hash)} main=${(await p.locator('#main').innerText()).slice(0, 120)}`);
      await p.locator('.tabbar [data-tab="#/"]').click(); await p.waitForSelector('.welcome h1.greet');
      await p.locator('.drawer-toggle').first().click(); await p.waitForTimeout(350);
      ok(`[${label}] drawer opens over the page; tab bar still in place`, await p.locator('.shell.drawer-open').count() === 1 && await p.locator('.tabbar').count() === 1);
      const moreLink = p.locator('.drawer .sb-group .sb-foot-link').first();
      ok(`[${label}] drawer "More" rows are styled rows, not underlined links`, await moreLink.evaluate((e) => getComputedStyle(e).textDecorationLine === 'none' && getComputedStyle(e).display === 'flex'));
      await shot(p, label, 'drawer');
      await p.locator('.drawer .sb-group .sb-foot-link', { hasText: 'History' }).click(); await p.waitForFunction(() => location.hash === '#/history');
      ok(`[${label}] drawer link navigates and the drawer closes`, await p.locator('.shell.drawer-open').count() === 0);
      await p.goto(BASE + '/#/', { waitUntil: 'networkidle' }); await p.waitForSelector('.welcome h1.greet');
    } else {
      ok(`[${label}] desktop: sidebar always visible, no bottom tab bar`, await p.locator('.drawer').isVisible() && !(await p.locator('.tabbar').isVisible()));
    }
    await p.waitForTimeout(500); await shot(p, label, 'home');

    // ---- Recents filter menu (real data: pinned, a turn being answered, a pending confirmation card, archived)
    const mk = async (title) => { const c = (await api('POST', '/api/chats', {})).data.chat; await api('PATCH', `/api/chats/${c.id}`, { title }); return c.id; };
    const cPin = await mk('Pinned plan'); const cWork = await mk('Writing the report'); const cNeed = await mk('Create a project?'); const cArch = await mk('Old notes'); await mk('Plain chat');
    await api('PATCH', '/api/settings', { prefs: { pinned_chats: [cPin] } });
    await db.run("INSERT INTO messages (id,chat_id,user_id,role,content,attachments,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)", `m_${label}`, cWork, me.id, 'user', 'go', '[]', db.now());
    await db.run("INSERT INTO tool_approvals (id,user_id,chat_id,connector_key,connector_name,tool,args,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)", `wsa_${label}`, me.id, cNeed, 'approx_workspace', 'Approx workspace', 'create_project', '{}', 'pending', db.now());
    await api('PATCH', `/api/chats/${cArch}`, { archived: true });
    await p.goto(BASE + '/#/history', { waitUntil: 'networkidle' }); await p.waitForSelector('.list .list-item');
    const titles = async () => (await p.locator('.list .list-item .title').allInnerTexts()).map((t) => t.replace(/\s*Open$/, '').trim()).sort();
    ok(`[${label}] All: 4 live sessions, archived one hidden`, JSON.stringify(await titles()) === JSON.stringify(['Create a project?', 'Pinned plan', 'Plain chat', 'Writing the report']), JSON.stringify(await titles()));
    ok(`[${label}] status dots: Working and Needs input`, await p.locator('.state-dot.working').count() === 1 && await p.locator('.state-dot.needs_input').count() === 1);
    const pick = async (name) => { await p.locator('.filter-btn').click(); await p.locator('.sheet [role=menuitemradio]', { hasText: new RegExp(`^${name}$`) }).click(); await p.waitForTimeout(450); };
    await p.locator('.filter-btn').click(); await p.waitForTimeout(250);
    const menu = await p.locator('.sheet [role=menuitemradio]').allInnerTexts();
    ok(`[${label}] filter menu: All / Pinned / Working / Needs input / Archived / Scheduled (+ Background tasks, Trash)`, ['All', 'Pinned', 'Working', 'Needs input', 'Archived', 'Scheduled'].every((x) => menu.map((m) => m.trim()).includes(x)), JSON.stringify(menu));
    ok(`[${label}] selected filter shows an upright check mark (not rotated into a chevron)`,
      await p.locator('.sheet [role=menuitemradio][aria-checked="true"] > svg:last-child').evaluate((e) => getComputedStyle(e).transform === 'none'));
    await shot(p, label, 'recents-menu');
    await p.keyboard.press('Escape'); await p.locator('.scrim').click({ position: { x: 5, y: 5 } }).catch(() => {}); await p.waitForTimeout(200);
    for (const [name, want] of [['Pinned', ['Pinned plan']], ['Working', ['Writing the report']], ['Needs input', ['Create a project?']], ['Archived', ['Old notes']], ['All', ['Create a project?', 'Pinned plan', 'Plain chat', 'Writing the report']]]) {
      await pick(name); const got = await titles();
      ok(`[${label}] ${name} shows exactly ${want.length} session(s)`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
      if (name === 'Needs input') await shot(p, label, 'recents-needs-input');
    }

    // ---- New project sheet: goal + an existing file + an upload
    const fileId = await p.evaluate(async () => { const t = (await (await fetch('/api/auth/me')).json()).csrf_token;
      const r = await fetch('/api/files', { method: 'POST', headers: { 'x-filename': 'brief.txt', 'content-type': 'application/octet-stream', 'x-csrf-token': t }, body: 'Spring campaign brief' }); return (await r.json()).file.id; });
    await p.goto(BASE + '/#/projects', { waitUntil: 'networkidle' });
    await p.locator('.pi-continue').click({ timeout: 3000 }).catch(() => {});   // first-visit project intro, if shown
    await p.locator('.float-bar .pill-fab', { hasText: 'New project' }).click(); await p.waitForSelector('.np-form');
    const formText = await p.locator('.np-form').innerText();
    ok(`[${label}] New project sheet: Name · What do you want to work on? · Context · Create project`, /Name/.test(formText) && /What do you want to work on\?/.test(formText) && /Context/.test(formText) && /Create project/.test(formText));
    await p.fill('.np-form input[aria-label="Project name"]', `Outreach ${label}`);
    await p.fill('.np-form .np-goal', 'Plan the spring outreach campaign');
    await p.locator('.np-add').click(); await p.locator('.np-panel [role=menuitem]', { hasText: 'Choose from your files' }).click();
    await p.locator('.np-pick', { hasText: 'brief.txt' }).click();
    await p.locator('.np-add').click();
    const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.locator('.np-panel [role=menuitem]', { hasText: 'Upload files' }).click()]);
    await chooser.setFiles({ name: 'targets.txt', mimeType: 'text/plain', buffer: Buffer.from('40 new schools') });
    await p.waitForTimeout(200);
    ok(`[${label}] context chips show the chosen file and the upload`, (await p.locator('.np-chip').count()) === 2);
    await p.locator('.np-add').click(); await p.locator('.np-panel [role=menuitem]', { hasText: 'GitHub repository' }).click(); await p.waitForTimeout(500);
    ok(`[${label}] GitHub repository says honestly that GitHub is not set up / connected`, /not set up|Connect GitHub/i.test(await p.locator('.np-panel').innerText()));
    await shot(p, label, 'new-project');
    await p.locator('.np-add').click();
    await p.locator('.np-create').click(); await p.waitForFunction(() => /^#\/projects\/prj_/.test(location.hash), null, { timeout: 10000 });
    const pid = (await p.evaluate(() => location.hash)).split('/')[2];
    const proj = (await api('GET', `/api/projects/${pid}`)).data;
    ok(`[${label}] project saved with the goal`, proj.project.description === 'Plan the spring outreach campaign');
    ok(`[${label}] project has the existing file and the uploaded file`, proj.files.map((f) => f.filename).sort().join(',') === 'brief.txt,targets.txt', JSON.stringify(proj.files.map((f) => f.filename)));
    ok(`[${label}] existing file really moved into the project`, (await db.one('SELECT project_id FROM files WHERE id = ?', fileId)).project_id === pid);

    // ---- Code screen ⋮ menu: Group by Status is saved and draws group headers
    await api('POST', '/api/work-sessions', { workspace: 'code', title: 'Fix login bug' }).catch(() => null);
    await p.goto(BASE + '/#/w/code', { waitUntil: 'networkidle' }); await p.waitForSelector('.code-landing');
    await p.locator('.code-landing .code-more').click(); await p.waitForTimeout(250);
    const cm = await p.locator('.sheet').innerText();
    ok(`[${label}] Code ⋮ menu: Scheduled tasks · Show (All / Active / Archived) · Group by (Date / Status / Folder / None)`,
      ['Scheduled tasks', 'All sessions', 'Active', 'Archived', 'Group by', 'Date', 'Status', 'Folder', 'None'].every((x) => cm.includes(x)), cm);
    await shot(p, label, 'code-menu');
    await p.locator('.sheet [role=menuitemradio]', { hasText: /^Date$/ }).click(); await p.waitForTimeout(600);
    ok(`[${label}] Group by Date saved in preferences`, (await api('GET', '/api/settings')).data.settings.prefs.code_group_by === 'date');
    const sessionsNow = (await api('GET', '/api/session-history?workspace=code&view=recent')).data.sessions.filter((x) => !x.pinned).length;
    ok(`[${label}] Date group header drawn for the sessions (${sessionsNow})`, sessionsNow === 0 || await p.locator('.code-landing .sr-group').count() >= 1);
    await shot(p, label, 'code-grouped');
    await p.reload({ waitUntil: 'networkidle' }); await p.locator('.code-landing .code-more').click(); await p.waitForTimeout(250);
    ok(`[${label}] Group by choice still checked after reload`, await p.locator('.sheet [role=menuitemradio][aria-checked="true"]', { hasText: /^Date$/ }).count() === 1);
    await p.locator('.sheet [role=menuitemradio]', { hasText: /^None$/ }).click(); await p.waitForTimeout(400);

    // ---- Voice screen
    await p.goto(BASE + '/#/', { waitUntil: 'networkidle' }); await p.waitForSelector('#prompt');
    await p.locator('.composer .send').click(); await p.waitForSelector('.vmode', { timeout: 5000 });
    ok(`[${label}] voice screen title "Let’s talk, Umer"`, (await p.locator('.vm-hello').innerText()).trim() === 'Let’s talk, Umer');
    ok(`[${label}] voice screen: model chip + microphone, speaker and close controls`, await p.locator('.vm-model').isVisible() && await p.locator('.vm-mute').isVisible() && await p.locator('.vm-speaker').isVisible() && await p.locator('.vm-end').isVisible());
    await p.waitForTimeout(400); await shot(p, label, 'voice');
    await p.locator('.vm-model').click(); await p.waitForTimeout(200);
    const opts2 = p.locator('.vm-model-opt:not([disabled])'); const nOpts = await opts2.count();
    if (nOpts > 1) {
      const nm = (await opts2.nth(1).innerText()).trim(); await opts2.nth(1).click();
      ok(`[${label}] choosing a model in voice changes the chat model ("${nm}")`, (await p.locator('.vm-model-t').innerText()).trim() === nm && await p.evaluate(() => document.querySelector('#composer-model .cm-label')?.textContent || '') .then((t) => t.includes(nm)));
    } else ok(`[${label}] model list opens (only Auto usable on this test server)`, nOpts === 1);
    await p.keyboard.press('Tab');
    const spk = p.locator('.vm-speaker');
    await spk.click(); ok(`[${label}] speaker button turns reading aloud off`, await spk.getAttribute('aria-pressed') === 'false');
    await spk.click(); ok(`[${label}] … and on again`, await spk.getAttribute('aria-pressed') === 'true');
    await p.locator('.vm-mute').click(); ok(`[${label}] microphone button pauses listening`, await p.locator('.vm-mute').getAttribute('aria-pressed') === 'true');
    await p.locator('.vm-end').click(); await p.waitForTimeout(350);
    ok(`[${label}] close ends the voice screen`, await p.locator('.vmode').count() === 0);
    await ctx.close();
  }
  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`screenshots: ${S}`);
  const failed = results.filter(([, c]) => !c).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  await browser.close(); app.close(); supabase.close?.(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
