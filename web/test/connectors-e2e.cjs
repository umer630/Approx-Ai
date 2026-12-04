// Connectors directory in a real browser, against a local stand-in OAuth provider (GitHub endpoints overridden by env):
// directory statuses → details → Connect (provider consent redirect → callback → verified token) → Check connection →
// provider revokes the token → "Needs reconnect" → Reconnect → per-conversation enable → Disconnect.
//   S=<screenshot dir> node web/test/connectors-e2e.cjs
const { chromium } = require('playwright');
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
    if (u.pathname === '/user') return rq.headers.authorization === `Bearer ${issued}` ? rs.end('{"login":"octo-e2e"}') : (rs.statusCode = 401, rs.end('{}'));
    rs.statusCode = 404; rs.end();
  });
  await new Promise((r) => oauth.listen(0, '127.0.0.1', r));
  const O = `http://127.0.0.1:${oauth.address().port}`;
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-cx-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    GITHUB_OAUTH_CLIENT_ID: 'ci', GITHUB_OAUTH_CLIENT_SECRET: 'cs', GITHUB_OAUTH_AUTHORIZE_URL: `${O}/authorize`, GITHUB_OAUTH_TOKEN_URL: `${O}/token`, GITHUB_OAUTH_TEST_URL: `${O}/user` });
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
  const card = (name) => p.locator('.cx-card', { hasText: name });

  // 1. Directory: real statuses.
  await p.goto(BASE + '/#/settings/connectors-browse'); await p.waitForSelector('.cx-card');
  const names = await p.locator('.cx-card .cx-name').allTextContents();
  ok('directory lists every supported connector', ['Google Drive', 'Gmail', 'Google Calendar', 'Google Meet', 'GitHub', 'Slack', 'Add a custom connector'].every((n) => names.includes(n)), JSON.stringify(names));
  ok('GitHub: Available (OAuth app configured)', (await card('GitHub').locator('.cx-pill').textContent()) === 'Available');
  ok('Slack: honest "Not set up on this server"', (await card('Slack').locator('.cx-pill').textContent()) === 'Not set up on this server');
  ok('nothing shows as connected before signing in', !(await p.locator('.cx-pill.ok').count()));
  await p.locator('.st-search').fill('git'); ok('search filters', (await p.locator('.cx-card').count()) === 2, String(await p.locator('.cx-card').count())); // GitHub + "Add custom"
  await p.locator('.st-search').fill('');
  await p.screenshot({ path: path.join(S, 'cx-1-directory.png') });
  await p.goto(BASE + '/#/settings/connector?id=slack'); await p.waitForSelector('.cx-setup');
  const setup = await p.locator('.cx-setup').innerText();
  ok('needs setup → exact variables, redirect URI and steps (no values)', /SLACK_OAUTH_CLIENT_ID \/ SLACK_OAUTH_CLIENT_SECRET/.test(setup) && /\/api\/connectors\/oauth\/callback/.test(setup) && /search:read/.test(setup), setup);
  ok('needs setup → no Connect button', !(await p.locator('.cx-actions button:text-is("Connect")').count()));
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
  await p.locator('.cx-actions button', { hasText: 'Check connection' }).click(); await p.waitForSelector('.cx-head .cx-pill.warn');
  ok('revoked token → "Needs reconnect", never "Connected"', (await p.locator('.cx-head .cx-pill').textContent()) === 'Needs reconnect' && /no longer accepts/.test(await p.locator('.cx-health').innerText()));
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
  await p.waitForSelector('.cx-actions button:text-is("Connect")');
  ok('disconnect → Available', (await p.locator('.cx-head .cx-pill').textContent()) === 'Available');
  const en2 = await p.evaluate(async (id) => (await (await fetch(`/api/chats/${id}/connectors`)).json()).enabled, chat.id);
  ok('disconnect removes it from conversations', en2.length === 0);
  await p.setViewportSize({ width: 412, height: 860 }); await p.goto(BASE + '/#/settings/connectors-browse'); await p.waitForSelector('.cx-card');
  ok('phone: no horizontal overflow', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await p.screenshot({ path: path.join(S, 'cx-4-phone.png') });
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); oauth.close(); supabase.close();
  const f = results.filter((r) => !r[1]).length; console.log(`\n${results.length - f}/${results.length} passed`); process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
