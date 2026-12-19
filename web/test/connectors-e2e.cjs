// Connectors directory in a real browser, against a local stand-in OAuth provider (GitHub endpoints overridden by env):
// directory statuses → details → Connect (provider consent redirect → callback → verified token) → Check connection →
// provider revokes the token → "Needs reconnect" → Reconnect → per-conversation enable → Disconnect.
//   S=<screenshot dir> node web/test/connectors-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  let BASE = ''; let issued = null; let consents = 0;
  const oauth = http.createServer(async (rq, rs) => {
    const u = new URL(rq.url, 'http://x'); let b = ''; for await (const c of rq) b += c;
    if (u.pathname === '/authorize') { // the provider's consent screen, approved
      consents++;
      rs.writeHead(302, { location: `${BASE}/api/connectors/oauth/callback?code=good-code&state=${encodeURIComponent(u.searchParams.get('state'))}` }); return rs.end();
    }
    if (u.pathname === '/token') { const f = new URLSearchParams(b); if (f.get('code') !== 'good-code' || f.get('client_secret') !== 'cs') { rs.statusCode = 400; return rs.end('{}'); } issued = `tok-${Math.random()}`; return rs.end(JSON.stringify({ access_token: issued, scope: 'read:user,repo' })); }
    if (/^\/bot\d+:GOOD\w+\/getMe$/.test(u.pathname)) return rs.end('{"ok":true,"result":{"username":"approx_e2e_bot"}}');
    if (u.pathname.startsWith('/bot')) { rs.statusCode = 401; return rs.end('{"ok":false,"error_code":401}'); }
    if (u.pathname === '/user') return rq.headers.authorization === `Bearer ${issued}` ? rs.end('{"login":"octo-e2e"}') : (rs.statusCode = 401, rs.end('{}'));
    rs.statusCode = 404; rs.end();
  });
  await new Promise((r) => oauth.listen(0, '127.0.0.1', r));
  const O = `http://127.0.0.1:${oauth.address().port}`;
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-cx-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    GITHUB_OAUTH_CLIENT_ID: 'ci', GITHUB_OAUTH_CLIENT_SECRET: 'cs', GITHUB_OAUTH_AUTHORIZE_URL: `${O}/authorize`, GITHUB_OAUTH_TOKEN_URL: `${O}/token`, GITHUB_OAUTH_TEST_URL: `${O}/user`, TELEGRAM_TOKEN_API_URL: O });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `cx_${Date.now()}@example.com`, password = 'Connect42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const browser = await chromium.launch(); const p = await (await browser.newContext({ viewport: { width: 1180, height: 860 } })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
  await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
  const card = (name) => p.locator('.cx-dir > .cx-grid .cx-card', { hasText: name });
  const mainNames = () => p.locator('.cx-dir > .cx-grid .cx-card .cx-name').allTextContents();

  // 1. Directory: real statuses.
  await p.goto(BASE + '/#/settings/connectors-browse'); await p.waitForSelector('.cx-card');
  const names = await p.locator('.cx-card .cx-name').allTextContents();
  const names2 = await p.locator('.st-chips:not(.cx-states) .st-chip').allTextContents();
  ok('directory lists every supported connector', ['Google Drive', 'Gmail', 'Google Calendar', 'Google Meet', 'GitHub', 'Slack', 'Add a custom connector'].every((n) => names.includes(n)), JSON.stringify(names));
  ok('GitHub: Available (OAuth app configured)', (await card('GitHub').locator('.cx-pill').textContent()) === 'Available');
  ok('Slack: honest "Setup required"', (await card('Slack').locator('.cx-pill').textContent()) === 'Setup required');
  const logos = await p.evaluate(async () => { const imgs = [...document.querySelectorAll('.cx-dir img.brand-logo')]; await Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })))); return { n: imgs.length, broken: imgs.filter((i) => !i.naturalWidth).map((i) => i.src), letters: document.querySelectorAll('.cx-dir > .cx-grid .cx-card .cx-mono, .cx-suites .cx-mono').length }; });
  ok('official logos: 38 built-in cards, none broken, no letter tiles', logos.n === 38 && !logos.broken.length && logos.letters === 0, JSON.stringify(logos));
  await p.locator('.cx-states .st-chip', { hasText: 'Setup required' }).click();
  ok('status filter: Setup required = only connectors missing server credentials', JSON.stringify((await p.locator('.cx-dir > .cx-grid .cx-card .cx-pill, .cx-suites .cx-pill').allTextContents()).filter((x, i, a) => a.indexOf(x) === i)) === '["Setup required"]' && (await mainNames()).includes('Slack') && !(await mainNames()).includes('GitHub'), JSON.stringify(await mainNames()));
  await p.locator('.cx-states .st-chip', { hasText: 'All' }).first().click();
  ok('nothing shows as connected before signing in', !(await p.locator('.cx-card .cx-pill.ok').count()));
  await p.locator('.st-search').fill('git'); ok('search filters', JSON.stringify(await mainNames()) === '["GitHub","GitLab","MCP Universe","Add a custom connector"]' && JSON.stringify(await p.locator('.cx-planned .cx-name').allTextContents()) === '["GitLab (MCP)"]', JSON.stringify(await mainNames()));
  await p.locator('.st-search').fill('');
  ok('directory: 36 connectors + 2 suites + planned coverage, every category', (await p.locator('.cx-dir > .cx-grid .cx-card').count()) === 38 && JSON.stringify(await p.locator('.cx-suites .cx-name').allTextContents()) === '["Google Workspace","Microsoft 365"]' && (await p.locator('.cx-planned .cx-card').count()) >= 15 && ['Apple', 'Adobe', 'Atlassian', 'Cloud', 'Google Workspace', 'Microsoft 365', 'Communication', 'Development', 'Productivity', 'Design & Content', 'CRM & Business', 'Storage & Files', 'Custom'].every((c) => names2.includes(c)), JSON.stringify(names2));
  await p.locator('.st-chips:not(.cx-states) .st-chip', { hasText: 'Microsoft 365' }).click();
  ok('category filter: Microsoft 365 (suite, apps, planned)', JSON.stringify(await mainNames()) === '["Outlook Mail","OneDrive","Microsoft Teams","SharePoint","Microsoft 365 Calendar & People"]' && JSON.stringify(await p.locator('.cx-suites .cx-name').allTextContents()) === '["Microsoft 365"]' && /Microsoft Forms/.test(await p.locator('.cx-planned').innerText()), JSON.stringify(await mainNames()));
  await p.locator('.st-chips:not(.cx-states) .st-chip', { hasText: 'All' }).click();
  await p.locator('.cx-states .st-chip', { hasText: 'Available' }).click();
  ok('status filter: Available = only what can be connected now', JSON.stringify((await p.locator('.cx-dir > .cx-grid .cx-card .cx-pill').allTextContents()).filter((x, i, a) => a.indexOf(x) === i)) === '["Available"]' && JSON.stringify(await mainNames()) === '["GitHub","Telegram Bot","Trello","Shopify","MCP Universe","Add a custom connector"]' && !(await p.locator('.cx-planned .cx-card').count()), JSON.stringify(await mainNames()));
  await p.locator('.cx-states .st-chip', { hasText: 'All' }).first().click();
  await p.locator('.st-search').fill('');
  await p.screenshot({ path: path.join(S, 'cx-1-directory.png') });
  await p.goto(BASE + '/#/settings/connector?id=slack'); await p.waitForSelector('.cx-setup');
  ok('details: server and account shown separately', /Server: Setup required/.test(await p.locator('.cx-twostate').innerText()) && /Your account: Not connected/.test(await p.locator('.cx-twostate').innerText()), await p.locator('.cx-twostate').innerText());
  const setup = await p.locator('.cx-setup').innerText();
  ok('needs setup → exact variables, redirect URI and steps (no values)', /SLACK_OAUTH_CLIENT_ID \/ SLACK_OAUTH_CLIENT_SECRET/.test(setup) && /\/api\/connectors\/oauth\/callback/.test(setup) && /search:read/.test(setup), setup);
  ok('needs setup → no Connect button', !(await p.locator('.cx-actions button', { hasText: 'Connect' }).count()));
  await p.goto(BASE + '/#/settings/connectors-browse'); await p.waitForSelector('.cx-card');

  // 2. Details → Connect through the provider's consent redirect.
  await card('GitHub').click(); await p.waitForSelector('.cx-detail .cx-head');
  const det = await p.locator('#main').innerText();
  ok('details: what Approx can access + exact permissions', /What Approx can access/.test(det) && /Exact permissions requested/.test(det) && /no read-only repository scope/.test(det));
  await p.locator('.cx-actions button', { hasText: 'Connect' }).click();
  await p.waitForURL(/#\/settings\/connectors\?connected=github/);
  await p.waitForSelector('.alert.ok');
  ok('consent → callback → connected (token verified with a real call)', consents === 1 && /octo-e2e/.test(await p.locator('#main').innerText()));
  await p.goto(BASE + '/#/settings/connector?id=github'); await p.waitForSelector('.cx-actions');
  ok('details: no stray placeholder text', !/\bnull\b|undefined/.test(await p.locator('#main').innerText()));
  ok('details: Connected pill and account', (await p.locator('.cx-head .cx-pill').textContent()) === 'Connected' && /octo-e2e/.test(await p.locator('.cx-health').innerText()));

  // 3. Check connection (works) → provider revokes → Check → Needs reconnect → Reconnect.
  await p.locator('.cx-actions button', { hasText: 'Check connection' }).click(); await p.waitForSelector('.toast:has-text("Connection works")');
  ok('check connection: works', /Last successful check: just now/.test(await p.locator('.cx-health').innerText()));
  issued = 'revoked';
  await p.locator('.cx-actions button', { hasText: 'Check connection' }).click(); await p.waitForSelector('.cx-head .cx-pill.err');
  ok('revoked token → "Error — reconnect", never "Connected"', (await p.locator('.cx-head .cx-pill').textContent()) === 'Error — reconnect' && /no longer accepts/.test(await p.locator('.cx-health').innerText()) && /Your account: Error/.test(await p.locator('.cx-twostate').innerText()));
  ok('error → Retry connection offered', (await p.locator('.cx-actions button', { hasText: 'Retry connection' }).count()) === 1);
  await p.goto(BASE + '/#/settings/connectors-browse'); await p.waitForSelector('.cx-card');
  await p.locator('.cx-states .st-chip', { hasText: 'Error' }).click();
  ok('status filter: Error lists the failing connector with its last successful time', JSON.stringify(await mainNames()) === '["GitHub"]' && /Last OK/.test(await card('GitHub').innerText()), JSON.stringify(await mainNames()));
  await p.goto(BASE + '/#/settings/connector?id=github'); await p.waitForSelector('.cx-actions');
  await p.screenshot({ path: path.join(S, 'cx-2-needs-reconnect.png') });
  await p.locator('.cx-actions button', { hasText: 'Reconnect' }).click(); await p.waitForURL(/connected=github/); await p.waitForSelector('.alert.ok');
  ok('reconnect goes through consent again and is connected', consents === 2);

  // 4. Per conversation: off by default, turned on in one chat only.
  const csrf = await p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrf_token);
  const chat = await p.evaluate(async (t) => (await (await fetch('/api/chats', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: '{}' })).json()).chat, csrf);
  await p.goto(`${BASE}/#/c/${chat.id}`); await p.waitForSelector('#prompt');
  await p.locator('[aria-label="Session options"]').click(); await p.locator('.sheet .list-item', { hasText: 'Connectors for this chat' }).click();
  await p.waitForSelector('.sheet input[aria-label="GitHub"]');
  ok('per chat: off by default', !(await p.locator('.sheet input[aria-label="GitHub"]').isChecked()));
  await p.locator('.sheet input[aria-label="GitHub"]').check(); await p.locator('.sheet button', { hasText: 'Save' }).click(); await p.waitForSelector('.toast:has-text("Saved")');
  const en = await p.evaluate(async (id) => (await (await fetch(`/api/chats/${id}/connectors`)).json()).enabled, chat.id);
  ok('per chat: enabled for this chat on the server', JSON.stringify(en) === '["github"]', JSON.stringify(en));
  await p.goto(BASE + '/#/settings/connector?id=github'); await p.waitForSelector('.cx-actions');
  ok('details: shows the conversation count', /Turned on in 1 conversation\./.test(await p.locator('#main').innerText()));
  await p.screenshot({ path: path.join(S, 'cx-3-details.png') });

  // 5. Disconnect → Available again; the chat no longer has it.
  await p.locator('.cx-actions button', { hasText: 'Disconnect' }).click(); await p.locator('.sheet button, .dialog button', { hasText: 'Disconnect' }).last().click();
  await p.waitForSelector('.cx-actions button:text-is("Connect account")');
  ok('disconnect → Available', (await p.locator('.cx-head .cx-pill').textContent()) === 'Available');
  const en2 = await p.evaluate(async (id) => (await (await fetch(`/api/chats/${id}/connectors`)).json()).enabled, chat.id);
  ok('disconnect removes it from conversations', en2.length === 0);

  // 6. Token connector (Telegram): no sign-in page; a refused token is not saved; a valid one is verified, then Connected.
  await p.goto(BASE + '/#/settings/connector?id=telegram'); await p.waitForSelector('.cx-actions');
  await p.locator('.cx-actions button', { hasText: 'Connect' }).click(); await p.waitForSelector('.sheet input[type=password]');
  await p.locator('.sheet input[type=password]').fill('123456789:BAD' + 'a'.repeat(32)); await p.locator('.sheet button', { hasText: 'Connect' }).click();
  await p.waitForSelector('.sheet .alert, .sheet .err, .sheet [role=alert]');
  ok('token connector: refused token → error, nothing saved', /did not accept/.test(await p.locator('.sheet').innerText()));
  await p.locator('.sheet input[type=password]').fill('123456789:GOOD' + 'a'.repeat(31)); await p.locator('.sheet button', { hasText: 'Connect' }).click();
  await p.waitForSelector('.cx-head .cx-pill.ok');
  ok('token connector: verified → Connected with the bot name', /approx_e2e_bot/.test(await p.locator('.cx-health').innerText()));
  await p.screenshot({ path: path.join(S, 'cx-5-telegram.png') });

  // 7. Ready-made MCP servers prefill the custom connector form.
  await p.goto(BASE + '/#/settings/connectors-add'); await p.waitForSelector('.cx-preset');
  await p.locator('.cx-preset', { hasText: 'DeepWiki' }).click();
  ok('MCP presets prefill name + URL', (await p.locator('input[aria-label="MCP server URL"]').inputValue()) === 'https://mcp.deepwiki.com/mcp');

  // 8. Admin → Connectors: turn Notion off → hidden from the directory; back on.
  const { run } = await import(path.join(__dirname, '../../backend/src/db.js'));
  process.env.APPROX_ADMIN_EMAILS = email; await run("UPDATE users SET role = 'admin' WHERE email = ?", email);
  const ap = await (await browser.newContext({ viewport: { width: 1180, height: 860 } })).newPage(); ap.on('pageerror', (e) => errs.push(String(e)));
  await ap.goto(BASE + '/admin/login'); await ap.fill('#admin-email', email); await ap.fill('#admin-password', password); await ap.locator('button[type=submit]').click();
  await ap.waitForURL(/\/admin\/?$/); await ap.goto(BASE + '/admin/connectors'); await ap.waitForSelector('input[aria-label="Notion enabled"]');
  const adm = await ap.locator('main, #admin').first().innerText();
  ok('admin: lists all connectors with server setup (names only)', /38 connectors/.test(adm) && /MCP servers/.test(adm) && /NOTION_OAUTH_CLIENT_ID/.test(adm) && /Telegram Bot/.test(adm));
  await ap.screenshot({ path: path.join(S, 'cx-6-admin.png') });
  await ap.locator('input[aria-label="Notion enabled"]').uncheck(); await ap.waitForSelector('.toast:has-text("Notion turned off")');
  await p.goto(BASE + '/#/settings/connectors-browse'); await p.waitForSelector('.cx-card');
  ok('admin off → hidden from the directory', !(await p.locator('.cx-card .cx-name', { hasText: 'Notion' }).count()));
  await ap.locator('input[aria-label="Notion enabled"]').check(); await ap.waitForSelector('.toast:has-text("Notion turned on")');
  await p.reload(); await p.waitForSelector('.cx-card');
  ok('admin on → back in the directory', (await p.locator('.cx-card .cx-name', { hasText: 'Notion' }).count()) === 1);

  await p.setViewportSize({ width: 412, height: 860 }); await p.goto(BASE + '/#/settings/connectors-browse'); await p.waitForSelector('.cx-card');
  ok('phone: no horizontal overflow', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await p.screenshot({ path: path.join(S, 'cx-4-phone.png') });
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); oauth.close(); supabase.close();
  const f = results.filter((r) => !r[1]).length; console.log(`\n${results.length - f}/${results.length} passed`); process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
