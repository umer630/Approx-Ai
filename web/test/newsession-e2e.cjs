// Approx Code → New session, in a real browser against the real server (fake Supabase, stand-in GitHub):
// mascot states + rotating taglines → repository (create / GitHub import) + branch → environment (validation, create) →
// optional file → Start Session creates a real session and opens its workspace; a failed start creates nothing.
// Phone + desktop, light + dark, reduced motion.   S=<screenshot dir> node web/test/newsession-e2e.cjs
const { chromium } = require('playwright');
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
const TAGLINES = ['A clean slate. A smarter beginning.', 'Your next great idea starts here.', 'Ready when you are.', 'Let’s build something extraordinary.', 'From idea to execution.',
  'Your workspace. Your intelligence.', 'Think less about setup. Build more.', 'Every great project starts somewhere.', 'Fresh session. Unlimited possibilities.', 'Let’s make your next idea real.'];
(async () => {
  let BASE = ''; let issued = null;
  const FILES = { 'README.md': '# demo\n', 'src/index.js': 'console.log("hi")\n', 'logo.png': 'PNG' };
  const sha = (p) => Buffer.from(p).toString('hex');
  const gh = http.createServer(async (rq, rs) => {
    const u = new URL(rq.url, 'http://x'); let b = ''; for await (const c of rq) b += c;
    const json = (j, code = 200) => { rs.writeHead(code, { 'content-type': 'application/json' }); rs.end(JSON.stringify(j)); };
    if (u.pathname === '/authorize') { rs.writeHead(302, { location: `${BASE}/api/connectors/oauth/callback?code=good-code&state=${encodeURIComponent(u.searchParams.get('state'))}` }); return rs.end(); }
    if (u.pathname === '/token') { issued = `tok-${Math.random()}`; return json({ access_token: issued, scope: 'read:user,repo' }); }
    if (rq.headers.authorization !== `Bearer ${issued}`) return json({}, 401);
    if (u.pathname === '/user') return json({ login: 'octo-e2e' });
    if (u.pathname === '/user/repos') return json([{ full_name: 'octo/demo', private: false, default_branch: 'main', description: 'A demo', pushed_at: '2026-12-01T00:00:00Z' }]);
    if (u.pathname === '/repos/octo/demo') return json({ default_branch: 'main' });
    if (u.pathname === '/repos/octo/demo/git/trees/main') return json({ sha: 'abc1234def', truncated: false, tree: Object.entries(FILES).map(([p, c]) => ({ path: p, type: 'blob', size: c.length, sha: sha(p) })) });
    const m = /^\/repos\/octo\/demo\/git\/blobs\/(\w+)$/.exec(u.pathname);
    if (m) { const p = Buffer.from(m[1], 'hex').toString(); return json({ encoding: 'base64', content: Buffer.from(FILES[p]).toString('base64') }); }
    json({ message: 'Not Found' }, 404);
  });
  await new Promise((r) => gh.listen(0, '127.0.0.1', r));
  const O = `http://127.0.0.1:${gh.address().port}`;
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-ns-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    GITHUB_OAUTH_CLIENT_ID: 'ci', GITHUB_OAUTH_CLIENT_SECRET: 'cs', GITHUB_OAUTH_AUTHORIZE_URL: `${O}/authorize`, GITHUB_OAUTH_TOKEN_URL: `${O}/token`, GITHUB_OAUTH_TEST_URL: `${O}/user`, GITHUB_OAUTH_API_URL: O });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `ns_${Date.now()}@example.com`, password = 'NewSession42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.route('https://accounts.google.com/gsi/**', (r) => r.abort());
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
  await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
  const user = await db.one('SELECT id FROM users WHERE email = ?', email);
  const csrf = async () => p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrf_token);
  const post = async (url, body) => p.evaluate(async ([u, b, t]) => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; }, [url, body, await csrf()]);

  // 1. Code → New session opens the dedicated screen.
  await p.goto(BASE + '/#/w/code'); await p.waitForSelector('.code-new');
  await p.locator('.code-new').click(); await p.waitForURL(/#\/code\/new/); await p.waitForSelector('.ns-page .mx');
  ok('New session opens the dedicated screen', /#\/code\/new/.test(p.url()) && await p.locator('.ns-start').isVisible());
  const tag1 = await p.locator('.ns-tagline').textContent();
  ok('tagline is one of the ten', TAGLINES.includes(tag1), tag1);
  const seen = [tag1]; for (let i = 0; i < 6; i++) { await p.reload(); await p.waitForSelector('.ns-tagline'); seen.push(await p.locator('.ns-tagline').textContent()); }
  ok('taglines rotate, never the same twice in a row', seen.every((t, i) => i === 0 || t !== seen[i - 1]) && new Set(seen).size >= 3, JSON.stringify(seen));

  // 2. Mascot: seven states, each with its own prop / animation.
  const states = [];
  for (let i = 0; i < 7; i++) {
    states.push(await p.evaluate(() => { const m = document.querySelector('.mx'); const cs = (sel, prop) => getComputedStyle(m.querySelector(sel))[prop];
      return { s: m.dataset.state, arm: cs('.mx-arm-l', 'animationName'), thought: cs('.mx-thought', 'opacity'), z: cs('.mx-z', 'opacity'), doc: cs('.mx-doc', 'opacity'), blocks: cs('.mx-blocks', 'opacity'), confetti: cs('.mx-confetti', 'opacity'), eye: cs('.mx-eye', 'animationName') }; }));
    await p.locator('.mx').click(); await p.waitForTimeout(420);
  }
  const by = Object.fromEntries(states.map((x) => [x.s, x]));
  ok('mascot: all seven states reachable', ['working', 'sleeping', 'thinking', 'reading', 'building', 'celebrating', 'waiting'].every((s) => by[s]), JSON.stringify(states.map((x) => x.s)));
  ok('mascot: each state shows its own animation / prop', by.working?.arm === 'mx-type' && by.sleeping?.z === '1' && by.thinking?.thought === '1' && by.reading?.doc === '1' && by.building?.blocks === '1' && by.celebrating?.confetti === '1' && by.waiting?.eye === 'mx-blink', JSON.stringify(by));
  ok('mascot is small (≤ 160 px wide)', (await p.locator('.mx').boundingBox()).width <= 160);

  // 3. No repository yet → Start disabled; GitHub honestly "connect first"; create a real repository.
  ok('no repository → Start disabled and chip says so', await p.locator('.ns-start').isDisabled() && /Add a repository/.test(await p.locator('.ns-repo').innerText()));
  await p.locator('.ns-repo').click(); await p.waitForSelector('.sheet .ns-gh a[href="#/settings/connector?id=github"]');
  ok('GitHub not connected → no fake repositories, a Connect GitHub link', /Connect your GitHub account/.test(await p.locator('.sheet').innerText()) && !(await p.locator('.sheet .ns-gh .list-item').count()));
  await p.locator('.sheet button', { hasText: 'New empty repository' }).click();
  await p.locator('.sheet input').last().fill('demo-app'); await p.locator('.sheet button', { hasText: /^(OK|Save|Create)$/ }).last().click();
  await p.waitForSelector('.ns-repo:has-text("demo-app · main")');
  ok('repository created and selected (demo-app · main)', await p.locator('.ns-start').isEnabled());
  const pid = (await db.one("SELECT id FROM projects WHERE user_id = ? AND name = 'demo-app'", user.id)).id;
  ok('repository is real (in the database)', !!pid);
  await post(`/api/code/${pid}/branches`, { name: 'feature/x' });

  // 4. Branch selection.
  await p.reload(); await p.waitForSelector('.ns-repo:has-text("demo-app")');
  await p.locator('.ns-repo').click(); await p.locator('.sheet .list-item', { hasText: 'Change branch' }).click();
  await p.waitForSelector('.sheet .list-item:has-text("feature/x")');
  await p.locator('.sheet .list-item', { hasText: 'feature/x' }).click();
  ok('branch selection: feature/x', /demo-app · feature\/x/.test(await p.locator('.ns-repo').innerText()));

  // 5. Environments: Default built in; presets offered; validation; create.
  await p.locator('.ns-chips .ns-chip').first().click(); await p.waitForSelector('.sheet .ns-env');
  const envText = await p.locator('.sheet').innerText();
  ok('environment sheet: only Default exists; Approx-AI / GitHub / Slack offered as presets', (await p.locator('.sheet .ns-env').count()) === 1 && /Default/.test(envText) && /Built in/.test(envText) && /Limited/.test(envText) && /Approx-AI/.test(envText) && /Slack development/.test(envText) && /not the Slack connector/.test(envText), envText);
  await p.waitForTimeout(450); await p.screenshot({ path: path.join(S, 'ns-3-env-sheet.png') });
  await p.locator('.sheet .ns-create-env').click(); await p.waitForSelector('.sheet .ns-seg');
  await p.locator('.sheet input[aria-label="Environment name"]').fill('Bad one');
  await p.locator('.sheet textarea[aria-label="Allowed domains"]').fill('https://bad.example.com/x\n*\n10.0.0.1\nok.example.com');
  await p.locator('.sheet button', { hasText: /^Create$/ }).click(); await p.waitForSelector('.sheet .ns-errs');
  const errsText = await p.locator('.sheet .ns-errs').innerText();
  ok('create: invalid domains rejected with clear reasons', /not a URL/.test(errsText) && /wildcard/.test(errsText) && /IP addresses/.test(errsText), errsText);
  await p.locator('.sheet .ns-seg-b', { hasText: 'Full' }).click();
  ok('Full network: domains disabled, explicit confirmation shown', await p.locator('.sheet textarea[aria-label="Allowed domains"]').isDisabled() && await p.locator('.sheet .ns-confirm').isVisible());
  await p.locator('.sheet button', { hasText: /^Create$/ }).click(); await p.waitForSelector('.sheet .ns-errs:has-text("confirm")');
  ok('Full network without confirmation → refused (never granted silently)', !(await db.one('SELECT id FROM code_environments WHERE user_id = ?', user.id)));
  await p.locator('.sheet button[aria-label="Close"]').click();
  await p.locator('.ns-chips .ns-chip').first().click(); await p.locator('.sheet .ns-preset', { hasText: 'Approx-AI' }).click();
  await p.waitForSelector('.sheet input[aria-label="Environment name"]');
  ok('preset prefills name, limited network and domains', (await p.locator('.sheet input[aria-label="Environment name"]').inputValue()) === 'Approx-AI' && /approx-ai\.vercel\.app/.test(await p.locator('.sheet textarea[aria-label="Allowed domains"]').inputValue()));
  await p.locator('.sheet textarea[aria-label="Setup script"]').fill('echo ready > .ready');
  await p.waitForTimeout(450); await p.screenshot({ path: path.join(S, 'ns-4-create-env.png') });
  await p.locator('.sheet button', { hasText: /^Create$/ }).click(); await p.waitForSelector('.ns-chip:has-text("Approx-AI")');
  const env = await db.one('SELECT * FROM code_environments WHERE user_id = ?', user.id);
  ok('environment created for real and selected', env && env.name === 'Approx-AI' && env.network === 'limited' && JSON.parse(env.allowed_domains).includes('*.githubusercontent.com') && env.setup_script === 'echo ready > .ready');

  // 6. Optional file: attach, remove, attach again.
  const tmp = path.join(os.tmpdir(), `ns-notes-${Date.now()}.md`); fs.writeFileSync(tmp, '# Notes\nBuild the login page.\n');
  await p.locator('.ns-page input[type=file]').setInputFiles(tmp); await p.waitForSelector('.ns-file');
  ok('file attached shows its name', (await p.locator('.ns-file-n').textContent()) === path.basename(tmp));
  await p.locator('.ns-file .icon-btn').click();
  ok('file can be removed', !(await p.locator('.ns-file').count()) && await p.locator('.ns-attach-btn').isVisible());
  await p.locator('.ns-page input[type=file]').setInputFiles(tmp); await p.waitForSelector('.ns-file');
  await p.locator('.ns-input').fill('Login page');
  await p.screenshot({ path: path.join(S, 'ns-1-phone-light.png') });

  // 7. A failed start creates nothing and keeps the form.
  const before = (await db.one('SELECT COUNT(*) n FROM work_sessions WHERE user_id = ?', user.id)).n;
  await p.route('**/api/work-sessions', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'boom', message: 'The server could not start the session.' } }) }) : r.continue()));
  await p.locator('.ns-start').click(); await p.waitForSelector('.ns-msg .alert.error');
  ok('failed start: error shown, form kept, no session created', /could not start/.test(await p.locator('.ns-msg').innerText()) && /#\/code\/new/.test(p.url()) && (await p.locator('.ns-input').inputValue()) === 'Login page' && (await db.one('SELECT COUNT(*) n FROM work_sessions WHERE user_id = ?', user.id)).n === before && await p.locator('.ns-start').isEnabled());
  await p.unroute('**/api/work-sessions');

  // 8. Start Session → a real session with title, repository, branch, environment and file → its workspace.
  await p.locator('.ns-start').click(); await p.waitForURL(/#\/s\/ses_\w+/, { timeout: 10000 }); await p.waitForSelector('.ws-session .page-head h1');
  const sid = /#\/s\/(ses_\w+)/.exec(p.url())[1];
  const s = await db.one('SELECT * FROM work_sessions WHERE id = ?', sid);
  const f = await db.one('SELECT filename FROM files WHERE session_id = ?', sid);
  ok('Start Session creates the real session (title, repo, branch, environment, file)', s && s.title === 'Login page' && s.project_id === pid && s.branch === 'feature/x' && s.environment_id === env.id && f?.filename === path.basename(tmp), JSON.stringify({ s, f }));
  const head = await p.locator('.ws-session .page-head').innerText();
  ok('opens the Code workspace showing branch and environment', /Login page/.test(head) && /feature\/x/.test(head) && /Approx-AI environment/.test(head) && (await p.locator('.ws-session .tabs [role=tab]', { hasText: 'Changes' }).count()) === 1, head);

  // 9. Device job carries the environment (setup script + rules).
  const dev = await post('/api/devices', { name: 'Test box' });
  const claim = await (await fetch(`${BASE}/api/device/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: dev.body.pairing_code, hostname: 'h', platform: 'linux x64' }) })).json();
  const q = await post(`/api/code/${pid}/run`, { command: 'ls', session_id: sid, device_id: dev.body.device.id });
  const job = (await (await fetch(`${BASE}/api/device/jobs/next`, { headers: { authorization: `Device ${claim.device_token}` } })).json()).job;
  ok('device job carries the session environment (rules + setup script)', q.status === 202 && job?.environment?.name === 'Approx-AI' && job.environment.network === 'limited' && job.environment.setup_script === 'echo ready > .ready' && job.environment.allowed_domains.includes('github.com'), JSON.stringify(job?.environment));

  // 10. GitHub connected → real repository list → import → selected.
  await p.goto(BASE + '/#/settings/connector?id=github'); await p.waitForSelector('.cx-actions');
  await p.locator('.cx-actions button', { hasText: 'Connect account' }).click(); await p.waitForURL(/connected=github/);
  await p.waitForSelector('.alert.ok');
  await p.goto(BASE + '/#/code/new'); await p.waitForSelector('.ns-repo:has-text("demo-app")');
  await p.locator('.ns-repo').click(); await p.locator('.sheet .list-item', { hasText: 'Change repository' }).click();
  await p.waitForSelector('.sheet .ns-gh .list-item:has-text("octo/demo")');
  await p.locator('.sheet .ns-gh button', { hasText: 'Import' }).click(); await p.waitForSelector('.ns-repo:has-text("demo · main")', { timeout: 10000 });
  const imp = await db.one("SELECT id, current_branch FROM projects WHERE user_id = ? AND name = 'demo'", user.id);
  const files = imp ? (await db.all('SELECT path FROM code_files WHERE project_id = ? ORDER BY path', imp.id)).map((x) => x.path) : [];
  ok('GitHub import: text files imported as the first commit, binary skipped, selected', JSON.stringify(files) === '["README.md","src/index.js"]' && imp.current_branch === 'main', JSON.stringify(files));

  // 11. Existing flows untouched: the Code landing still lists sessions; the old session page still opens.
  await p.goto(BASE + '/#/w/code'); await p.waitForSelector('.session-list:not(.pinned-list)');
  ok('Code landing lists the new session', /Login page/.test(await p.locator('.session-list:not(.pinned-list)').innerText()));

  // 12. Layout: phone (no overflow, Start reachable with the keyboard open), desktop, dark theme, reduced motion.
  await p.goto(BASE + '/#/code/new'); await p.waitForSelector('.ns-start');
  ok('phone: no horizontal overflow', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await p.setViewportSize({ width: 412, height: 520 });   // on-screen keyboard open
  await p.locator('.ns-input').focus(); await p.waitForTimeout(200);
  const sb = await p.locator('.ns-start').boundingBox();
  ok('keyboard open: Start Session still on screen', sb && sb.y + sb.height <= 520 + 1, JSON.stringify(sb));
  await p.setViewportSize({ width: 412, height: 860 });
  await p.evaluate(() => { document.documentElement.dataset.theme = 'dark'; }); await p.waitForTimeout(150);
  await p.screenshot({ path: path.join(S, 'ns-2-phone-dark.png') });
  const darkBody = await p.evaluate(() => getComputedStyle(document.querySelector('.mx-body')).stroke);
  ok('dark theme: mascot outlined so it stays visible', darkBody && darkBody !== 'none', darkBody);
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await p.setViewportSize({ width: 1280, height: 860 }); await p.waitForTimeout(200);
  const card = await p.locator('.ns-card').boundingBox();
  ok('desktop: centered card, no overflow', card.x > 200 && Math.abs(card.x + card.width / 2 - 1280 / 2) < 160 && await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), JSON.stringify(card));
  await p.screenshot({ path: path.join(S, 'ns-5-desktop.png') });
  const rm = await (await browser.newContext({ viewport: { width: 412, height: 860 }, reducedMotion: 'reduce', storageState: await ctx.storageState() })).newPage();
  await rm.route('https://accounts.google.com/gsi/**', (r) => r.abort());
  await rm.goto(BASE + '/#/code/new'); await rm.waitForSelector('.mx');
  await rm.evaluate(() => document.querySelector('.mx').click()); await rm.waitForTimeout(100);
  ok('reduced motion: mascot still, no animation', await rm.evaluate(() => [...document.querySelectorAll('.mx *')].every((e) => getComputedStyle(e).animationName === 'none')));
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); gh.close(); supabase.close();
  const n = results.filter((r) => !r[1]).length; console.log(`\n${results.length - n}/${results.length} passed`); process.exit(n ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
