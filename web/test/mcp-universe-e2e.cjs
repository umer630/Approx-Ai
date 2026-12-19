// MCP Universe + suites in a real browser, against a stand-in MCP Registry and stand-in MCP servers (one open, one behind
// MCP sign-in with dynamic client registration + PKCE): search → check → connect (open server) → check → sign in → consent
// redirect → callback → "MCP server connected" → tools default to Needs approval; suite card + detail; planned cards
// link to MCP Universe; the admin MCP policy card blocks a server and the directory says so.
//   S=<screenshot dir> node web/test/mcp-universe-e2e.cjs
const { chromium, devices } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os'); const crypto = require('crypto');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const freePort = () => new Promise((r) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
(async () => {
  const port = await freePort(); const BASE = `http://127.0.0.1:${port}`;
  let challenge = null; let consents = 0;
  const host = await serve(async (rq, rs) => {
    const u = new URL(rq.url, 'http://x'); let raw = ''; for await (const c of rq) raw += c; const O = `http://127.0.0.1:${host.address().port}`;
    const json = (code, j, hd = {}) => { rs.writeHead(code, { 'content-type': 'application/json', ...hd }); rs.end(JSON.stringify(j)); };
    if (u.pathname === '/.well-known/oauth-protected-resource/secure') return json(200, { resource: `${O}/secure`, authorization_servers: [`${O}/as`] });
    if (u.pathname === '/.well-known/oauth-authorization-server/as') return json(200, { issuer: `${O}/as`, authorization_endpoint: `${O}/as/authorize`, token_endpoint: `${O}/as/token`, registration_endpoint: `${O}/as/register`, code_challenge_methods_supported: ['S256'] });
    if (u.pathname === '/as/register') return json(201, { client_id: 'cid-e2e' });
    if (u.pathname === '/as/authorize') { consents++; challenge = u.searchParams.get('code_challenge'); rs.writeHead(302, { location: `${u.searchParams.get('redirect_uri')}?code=good&state=${encodeURIComponent(u.searchParams.get('state'))}` }); return rs.end(); }
    if (u.pathname === '/as/token') { const f = new URLSearchParams(raw); return b64url(crypto.createHash('sha256').update(f.get('code_verifier') || '').digest()) === challenge && f.get('code') === 'good' ? json(200, { access_token: 'e2e-acc', expires_in: 3600 }) : json(400, { error: 'invalid_grant' }); }
    if (u.pathname === '/secure' || u.pathname === '/open') {
      if (u.pathname === '/secure' && rq.headers.authorization !== 'Bearer e2e-acc') return json(401, {}, { 'www-authenticate': `Bearer resource_metadata="${O}/.well-known/oauth-protected-resource/secure"` });
      const m = JSON.parse(raw || '{}'); if (m.id === undefined) { rs.statusCode = 202; return rs.end(); }
      return json(200, { jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? { protocolVersion: '2025-06-18', serverInfo: { name: 'x' }, capabilities: { tools: {} } }
        : m.method === 'tools/list' ? { tools: [{ name: 'search_pages', description: 'Search pages', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'delete_page', description: 'Delete a page', inputSchema: { type: 'object' }, annotations: { destructiveHint: true } }] } : {} });
    }
    json(404, {});
  });
  const H = `http://127.0.0.1:${host.address().port}`;
  const E = (name, title, remotes) => ({ server: { name, title, description: `${title} for your workspace`, version: '2.1.0', remotes, websiteUrl: 'https://example.com' }, _meta: {} });
  const REG = [E('com.acme/notes', 'Acme Notes', [{ type: 'streamable-http', url: `${H}/secure` }]), E('io.github.dev/wiki', 'Open Wiki', [{ type: 'streamable-http', url: `${H}/open` }]), E('com.acme/legacy', 'Acme Legacy', [{ type: 'sse', url: `${H}/sse` }])];
  const registry = await serve((rq, rs) => {
    const u = new URL(rq.url, 'http://x'); rs.setHeader('content-type', 'application/json');
    if (u.pathname === '/v0.1/servers') return rs.end(JSON.stringify({ servers: REG.filter((e) => e.server.name.includes(u.searchParams.get('search') || '') || e.server.title.toLowerCase().includes(u.searchParams.get('search') || '')), metadata: {} }));
    const m = /^\/v0\.1\/servers\/(.+)\/versions\/latest$/.exec(u.pathname); const e = m && REG.find((x) => x.server.name === decodeURIComponent(m[1]));
    if (e) return rs.end(JSON.stringify(e)); rs.statusCode = 404; rs.end('{}');
  });
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-mu-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    APPROX_ALLOW_PRIVATE_CONNECTORS: '1', MCP_REGISTRY_URL: `http://127.0.0.1:${registry.address().port}`, APPROX_PUBLIC_URL: BASE,
    GOOGLE_CLIENT_ID: 'gcid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'gsec' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const app = createServer(); await new Promise((r) => app.listen(port, '127.0.0.1', r));
  const email = `mu_${Date.now()}@example.com`, password = 'Universe42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const browser = await chromium.launch(); const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 } }); await ctx.route('https://accounts.google.com/gsi/**', (r) => r.abort());   // Google's sign-in button script isn't reachable here
  const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
  await p.fill('#email', email); await p.fill('#password', password); await p.getByRole('button', { name: 'Sign in' }).click(); await p.waitForSelector('#prompt');

  // 1. Directory: suite cards, legend, planned coverage linking to MCP Universe.
  await p.goto(BASE + '/#/settings/connectors-browse'); await p.waitForSelector('.cx-suite');
  ok('suites shown first: Google Workspace (Available) + Microsoft 365 (needs setup)', JSON.stringify(await p.locator('.cx-suite .cx-name').allTextContents()) === '["Google Workspace","Microsoft 365"]'
    && (await p.locator('.cx-suite', { hasText: 'Google Workspace' }).locator('.cx-pill').textContent()) === 'Available'
    && (await p.locator('.cx-suite', { hasText: 'Microsoft 365' }).locator('.cx-pill').textContent()) === 'Setup required');
  const leg = await p.locator('.cx-legend').innerText();
  ok('legend explains every status', ['real call to the service just worked', 'connect your own account', 'missing the provider’s app credentials', 'open it to retry', 'Planned'].every((x) => leg.includes(x)), leg);
  ok('planned / unsupported cards are labelled, never "Available"', (await p.locator('.cx-plan .cx-pill', { hasText: 'Not supported' }).count()) >= 3 && (await p.locator('.cx-plan .cx-pill', { hasText: 'Planned' }).count()) >= 3 && !(await p.locator('.cx-plan .cx-pill', { hasText: 'Available' }).count()));
  await p.locator('.st-search').fill('excel');
  ok('search reaches apps inside a suite (Excel → Microsoft 365)', JSON.stringify(await p.locator('.cx-suite .cx-name').allTextContents()) === '["Microsoft 365"]');
  await p.locator('.st-search').fill('');
  await p.screenshot({ path: path.join(S, 'mu-1-directory.png'), fullPage: true });
  await p.locator('.cx-suite', { hasText: 'Google Workspace' }).click(); await p.waitForSelector('.cx-includes');
  const det = await p.locator('#main').innerText();
  ok('suite detail: included apps, read-only access, 16 tools listed', /Google Contacts/.test(det) && /Google Tasks/.test(det) && /Approx cannot change, share or delete anything/.test(det) && (await p.locator('.cx-access li strong').count()) === 16, String(await p.locator('.cx-access li strong').count()));
  const [req] = await Promise.all([p.waitForRequest((r) => r.url().startsWith('https://accounts.google.com/'), { timeout: 8000 }).catch(() => null), p.locator('.cx-actions button', { hasText: 'Connect' }).click()]);
  const au = req && new URL(req.url());
  ok('suite Connect → ONE Google consent with all suite scopes', !!au && ['gmail.readonly', 'drive.readonly', 'documents.readonly', 'spreadsheets.readonly', 'presentations.readonly', 'calendar.readonly', 'contacts.readonly', 'tasks.readonly'].every((x) => au.searchParams.get('scope').includes(x)) && au.searchParams.get('code_challenge_method') === 'S256', au && au.searchParams.get('scope'));
  await p.goto(BASE + '/#/settings/connectors-browse'); await p.waitForSelector('.cx-plan');
  await p.locator('a.cx-plan', { hasText: 'Cloudflare' }).click(); await p.waitForURL(/mcp-universe\?q=cloudflare/); await p.waitForSelector('.mcp-universe .st-search');
  ok('a "Via MCP" card opens MCP Universe with a search', (await p.locator('.mcp-universe .st-search').inputValue()) === 'cloudflare');

  // 2. MCP Universe search.
  await p.goto(BASE + '/#/settings/mcp-universe'); await p.waitForSelector('.mcp-card');
  ok('MCP Universe lists registry servers with publisher + "not reviewed by Approx"', (await p.locator('.mcp-card').count()) === 3 && /com\.acme\/notes · v2\.1\.0 · acme\.com/.test(await p.locator('.mcp-card', { hasText: 'Acme Notes' }).innerText()) && /not reviewed by Approx/.test(await p.locator('.mcp-card').first().innerText()));
  ok('SSE-only server: honest reason, no connect button', /legacy SSE/.test(await p.locator('.mcp-card', { hasText: 'Acme Legacy' }).innerText()) && !(await p.locator('.mcp-card', { hasText: 'Acme Legacy' }).locator('button').count()));
  await p.locator('.st-search').fill('wiki'); await p.waitForFunction(() => document.querySelectorAll('.mcp-card').length === 1);
  ok('search narrows results', (await p.locator('.mcp-card .cx-name').allTextContents()).join() === 'Open Wiki');
  await p.screenshot({ path: path.join(S, 'mu-2-search.png') });

  // 3. Open server: check → tools with hints → Connect.
  await p.locator('.mcp-card', { hasText: 'Open Wiki' }).getByRole('button', { name: 'Check and connect' }).click(); await p.waitForSelector('.mcp-tools');
  const sh = await p.locator('.sheet').innerText();
  ok('check shows address, sign-in type, tools with read-only / destructive hints, approval warning', /No sign-in needed/.test(sh) && /search_pages/.test(sh) && /says read-only/.test(sh) && /can change or delete/.test(sh) && /asks for your approval/.test(sh), sh.slice(0, 300));
  await p.screenshot({ path: path.join(S, 'mu-3-inspect.png') });
  await p.locator('.sheet').getByRole('button', { name: 'Connect' }).click(); await p.waitForURL(/#\/settings\/connectors$/);
  await p.waitForSelector('text=Open Wiki', { timeout: 5000 }).catch(() => {});
  ok('open server connected and listed', /Open Wiki/.test(await p.locator('#main').innerText()));

  // 4. Sign-in server: check → Sign in and connect → consent → back with mcp_connected.
  await p.goto(BASE + '/#/settings/mcp-universe?q=acme'); await p.waitForSelector('.mcp-card');
  await p.locator('.mcp-card', { hasText: 'Acme Notes' }).getByRole('button', { name: 'Check and connect' }).click();
  await p.waitForSelector('.sheet .btn.primary');
  ok('sign-in server: "Signs in with the server’s own sign-in page", tools shown after sign-in', /own sign-in page/.test(await p.locator('.sheet').innerText()) && /shown after you sign in/.test(await p.locator('.sheet').innerText()));
  await p.locator('.sheet').getByRole('button', { name: 'Sign in and connect' }).click();
  await p.waitForURL(/mcp_connected=/, { timeout: 10000 }).catch(() => {});
  ok('consent → callback → verified → "MCP server connected"', consents === 1 && /MCP server connected and verified/.test(await p.locator('#main').innerText()), p.url());
  const custom = await p.evaluate(async () => (await (await fetch('/api/connectors')).json()).custom);
  const notes = custom.find((c) => c.registry_name === 'com.acme/notes');
  ok('stored as an OAuth MCP connector; every tool defaults to Needs approval; no token in the browser', notes && notes.auth_mode === 'oauth' && notes.tools.every((t) => t.default_level === 'ask') && !JSON.stringify(custom).includes('e2e-acc'));
  await p.screenshot({ path: path.join(S, 'mu-4-connected.png') });

  // 5. Admin: block the server → MCP Universe shows it as blocked, no connect button.
  const u = await db.one('SELECT id FROM users WHERE email = ?', email); await db.run("UPDATE users SET role = 'admin' WHERE id = ?", u.id);
  process.env.APPROX_ADMIN_EMAILS = email;
  await p.goto(BASE + '/admin/login', { waitUntil: 'networkidle' });
  await p.fill('input[type=email]', email); await p.fill('input[type=password]', password); await p.getByRole('button', { name: /sign in/i }).click();
  await p.waitForURL(/\/admin$/, { timeout: 10000 }).catch(() => {});
  await p.goto(BASE + '/admin/connectors', { waitUntil: 'networkidle' }); await p.waitForSelector('textarea[aria-label="Blocked servers"]', { timeout: 10000 }).catch(() => {});
  const hasCard = await p.locator('textarea[aria-label="Blocked servers"]').count();
  ok('admin: MCP servers policy card', hasCard === 1 && /2 MCP servers connected/.test(await p.locator('main').innerText()));
  if (hasCard) {
    await p.fill('textarea[aria-label="Blocked servers"]', 'com.acme/notes'); await p.getByRole('button', { name: 'Save MCP policy' }).click(); await p.waitForTimeout(500);
    await p.screenshot({ path: path.join(S, 'mu-5-admin.png'), fullPage: true });
  }
  await p.goto(BASE + '/#/settings/mcp-universe?q=acme'); await p.waitForSelector('.mcp-card');
  ok('blocked server: "Blocked by your administrator", no connect button', /Blocked by your administrator/.test(await p.locator('.mcp-card', { hasText: 'Acme Notes' }).innerText()) && !(await p.locator('.mcp-card', { hasText: 'Acme Notes' }).getByRole('button').count()));
  await ctx.close();

  // 6. Phone.
  const ph = await browser.newContext({ ...devices['Pixel 7'] }); await ph.route('https://accounts.google.com/gsi/**', (r) => r.abort()); const q = await ph.newPage(); q.on('pageerror', (e) => errs.push(String(e)));
  await q.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' }); await q.fill('#email', email); await q.fill('#password', password); await q.getByRole('button', { name: 'Sign in' }).click(); await q.waitForSelector('#prompt');
  for (const r of ['#/settings/connectors-browse', '#/settings/mcp-universe']) {
    await q.evaluate((h) => { location.hash = h; }, r); await q.waitForSelector(r.includes('mcp') ? '.mcp-card' : '.cx-suite');
    ok(`phone ${r}: no horizontal scroll`, await q.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  }
  await q.waitForTimeout(800); await q.screenshot({ path: path.join(S, 'mu-6-phone.png') });
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); host.close(); registry.close(); supabase.close();
  const failed = results.filter(([, c]) => !c).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
