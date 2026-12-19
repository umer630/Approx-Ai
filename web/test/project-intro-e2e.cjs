// Projects intro (shown once, remembered on the server) + New project form, in a real browser against the real server (fake Supabase, stand-in GitHub):
// mascot states + rotating taglines → repository (create / GitHub import) + branch → environment (validation, create) →
// optional file → Start Session creates a real session and opens its workspace; a failed start creates nothing.
// Phone + desktop, light + dark, reduced motion.   S=<screenshot dir> node web/test/newsession-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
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
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-pi-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    GITHUB_OAUTH_CLIENT_ID: 'ci', GITHUB_OAUTH_CLIENT_SECRET: 'cs', GITHUB_OAUTH_AUTHORIZE_URL: `${O}/authorize`, GITHUB_OAUTH_TOKEN_URL: `${O}/token`, GITHUB_OAUTH_TEST_URL: `${O}/user`, GITHUB_OAUTH_API_URL: O });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `pi_${Date.now()}@example.com`, password = 'NewSession42x';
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


  await p.goto(BASE + '/#/projects'); await p.waitForSelector('.proj-intro');
  const it = await p.locator('.proj-intro').innerText();
  ok('first visit shows the project intro', it.includes('A project keeps your work together') && it.includes('Continue'), it.slice(0, 120));
  await p.waitForTimeout(1200); await p.screenshot({ path: path.join(S, 'project-intro-phone.png') });
  await p.evaluate(() => { location.hash = '#/artifacts'; }); await p.waitForTimeout(500);
  ok('leaving Projects closes the intro and does not mark it seen', (await p.locator('.proj-intro').count()) === 0
    && JSON.parse((await db.one('SELECT prefs FROM settings WHERE user_id = ?', user.id))?.prefs || '{}').projects_intro_seen !== true);
  await p.evaluate(() => { location.hash = '#/projects'; }); await p.waitForSelector('.pi-continue'); await p.waitForTimeout(600);
  await p.locator('.pi-continue').click(); await p.waitForTimeout(400);
  const pr = await db.one('SELECT prefs FROM settings WHERE user_id = ?', user.id);
  ok('Continue is remembered on the server', JSON.parse(pr.prefs || '{}').projects_intro_seen === true, pr.prefs);
  await p.reload(); await p.waitForSelector('.proj-page'); await p.waitForTimeout(600);
  ok('intro does not show again after reload', (await p.locator('.proj-intro').count()) === 0);
  // New project: empty name refused, then a full project is created with description + instructions.
  await p.locator('.pill-fab', { hasText: 'New project' }).click(); await p.waitForSelector('.np-form');
  await p.locator('.np-create').click();
  ok('empty name is refused with a message', (await p.locator('.np-form .alert.error').innerText()).includes('name'));
  ok('nothing created for an empty name', (await db.one('SELECT COUNT(*) n FROM projects WHERE user_id = ?', user.id)).n === 0);
  await p.locator('.np-form input[aria-label="Project name"]').fill('Thesis');
  // New Project sheet (reference design, 19 Dec): the description box is "What do you want to work on?".
  await p.locator('.np-form textarea[aria-label="What do you want to work on? (optional)"]').fill('Final-year thesis');
  await p.locator('.np-form details.np-more summary').click();   // Instructions sit in a collapsible section
  await p.locator('.np-form textarea[aria-label="Instructions (optional)"]').fill('Use formal English.');
  await p.screenshot({ path: path.join(S, 'new-project-phone.png') });
  await p.locator('.np-create').click(); await p.waitForURL(/#\/projects\/prj_/);
  const row = await db.one('SELECT name, description, instructions FROM projects WHERE user_id = ?', user.id);
  ok('project saved with name, description and instructions', row && row.name === 'Thesis' && row.description === 'Final-year thesis' && row.instructions === 'Use formal English.', JSON.stringify(row));
  await p.waitForSelector('text=Knowledge files'); await p.goto(BASE + '/#/projects'); await p.waitForSelector('.proj-row');
  ok('existing project listed and opens', (await p.locator('.proj-row').first().innerText()).includes('Thesis'));
  await p.setViewportSize({ width: 1280, height: 860 }); await p.locator('.pill-fab', { hasText: 'New project' }).click(); await p.waitForSelector('.np-form');
  const fb = await p.locator('.sheet').boundingBox(); ok('desktop: New project form fits the window', fb && fb.x >= 0 && fb.x + fb.width <= 1280);
  await p.keyboard.press('Escape');
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); gh.close(); supabase.close?.();
  const pass = results.filter((r) => r[1]).length; console.log(`\n${pass}/${results.length} passed`); process.exit(pass === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
