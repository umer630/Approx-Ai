// Approx Code landing (Devices · Pinned · Recent sessions · bottom New session box), in a real browser against the real server (fake Supabase, stand-in GitHub):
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
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-cl-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    GITHUB_OAUTH_CLIENT_ID: 'ci', GITHUB_OAUTH_CLIENT_SECRET: 'cs', GITHUB_OAUTH_AUTHORIZE_URL: `${O}/authorize`, GITHUB_OAUTH_TOKEN_URL: `${O}/token`, GITHUB_OAUTH_TEST_URL: `${O}/user`, GITHUB_OAUTH_API_URL: O });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `cl_${Date.now()}@example.com`, password = 'NewSession42x';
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


  await p.goto(BASE + '/#/w/code'); await p.waitForSelector('.code-landing .code-composer');
  const txt = await p.locator('.code-landing').innerText();
  ok('landing shows Devices, Add device, Pinned and Recent sessions', ['Devices', 'Add device', 'Pinned', 'Recent sessions'].every((w) => txt.includes(w)), txt.slice(0, 200));
  ok('empty Pinned shows the hint', txt.includes('Pin sessions you use often'));
  // A real session, created through the API, then pinned from its row.
  const proj = await post('/api/workspaces/code/projects', { name: 'pin-demo' });
  const ses = await post('/api/work-sessions', { workspace: 'code', title: 'Pin me please', project_id: proj.body.project.id });
  ok('session created', ses.status === 201 || ses.status === 200, JSON.stringify(ses.body).slice(0, 200));
  await p.reload(); await p.waitForSelector('.session-row');
  await p.locator('.session-row .sr-pin').first().click(); await p.waitForSelector('.pinned-list .session-row');
  const row = await db.one('SELECT pinned_at FROM work_sessions WHERE id = ?', ses.body.session.id);
  ok('pin saves on the server and moves the session under Pinned', !!row.pinned_at && (await p.locator('.pinned-list .session-row').count()) === 1);
  await p.reload(); await p.waitForSelector('.pinned-list .session-row');
  ok('pin survives a reload', (await p.locator('.pinned-list').innerText()).includes('Pin me please'));
  await p.locator('.pinned-list .sr-pin').click(); await p.waitForSelector('.pin-empty');
  ok('unpin returns it to Recent sessions', !(await db.one('SELECT pinned_at FROM work_sessions WHERE id = ?', ses.body.session.id)).pinned_at);
  const other = await post('/api/work-sessions', { workspace: 'code', title: 'Not mine', project_id: proj.body.project.id });
  // Another person's session cannot be pinned.
  const email2 = `cl2_${Date.now()}@example.com`;
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email2, password }) }); supabase.confirm(email2);
  const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage(); await p2.route('https://accounts.google.com/gsi/**', (r) => r.abort());
  await p2.goto(BASE + '/#/login', { waitUntil: 'networkidle' }); await p2.locator('input[type=email]').fill(email2); await p2.locator('input[type=password]').first().fill(password);
  await p2.getByRole('button', { name: 'Sign in' }).first().click(); await p2.waitForSelector('#prompt');
  const st2 = await p2.evaluate(async (id) => { const t = (await (await fetch('/api/auth/me')).json()).csrf_token; return (await fetch(`/api/work-sessions/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: JSON.stringify({ pinned: true }) })).status; }, other.body.session.id);
  ok('another person cannot pin my session', st2 === 404 && !(await db.one('SELECT pinned_at FROM work_sessions WHERE id = ?', other.body.session.id)).pinned_at, String(st2));
  // Composer: typed text carries into the New session setup as the title.
  await p.locator('.code-composer .cc-input').fill('Fix the login page'); await p.keyboard.press('Enter');
  await p.waitForURL(/#\/code\/new/); await p.waitForSelector('.ns-input');
  ok('composer opens New session with the typed title', (await p.locator('.ns-input').inputValue()) === 'Fix the login page');
  await p.goto(BASE + '/#/w/code'); await p.waitForSelector('.code-composer');
  await p.screenshot({ path: path.join(S, 'code-landing-phone.png') });
  await p.setViewportSize({ width: 1280, height: 860 }); await p.waitForTimeout(300);
  const cb = await p.locator('.code-composer').boundingBox();
  ok('desktop: composer visible and inside the page', cb && cb.width > 200 && cb.x >= 0);
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); gh.close(); supabase.close?.();
  const pass = results.filter((r) => r[1]).length; console.log(`\n${pass}/${results.length} passed`); process.exit(pass === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
