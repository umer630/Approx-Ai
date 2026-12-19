// Tasks in Chat in a real browser: assign a document task → live step card with ticking time → result in the chat;
// coding task against a local stand-in GitHub API → repo read → approval card → Approve → branch ref created → done.
// MOCK: GitHub API and model are local stand-ins; this verifies Approx's flow, not GitHub.
//   S=<screenshot dir> node web/test/chattasks-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  const writes = [];
  const gh = http.createServer(async (rq, rs) => {
    let b = ''; for await (const c of rq) b += c;
    const u = new URL(rq.url, 'http://x').pathname; rs.setHeader('content-type', 'application/json');
    if (rq.method !== 'GET') writes.push(`${rq.method} ${u}`);
    if (u === '/repos/octo/app') return rs.end(JSON.stringify({ full_name: 'octo/app', default_branch: 'main', language: 'JavaScript' }));
    if (u === '/repos/octo/app/contents/') return rs.end('[{"name":"src","type":"dir"}]');
    if (u === '/repos/octo/app/readme') return rs.end(JSON.stringify({ content: Buffer.from('# App').toString('base64') }));
    if (u === '/repos/octo/app/issues') return rs.end('[]');
    if (u === '/repos/octo/app/git/ref/heads/main') return rs.end('{"object":{"sha":"abc1234def"}}');
    if (u === '/repos/octo/app/git/refs') { rs.statusCode = 201; return rs.end('{}'); }
    rs.statusCode = 404; rs.end('{}');
  });
  await new Promise((r) => gh.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-ct-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    GITHUB_OAUTH_API_URL: `http://127.0.0.1:${gh.address().port}` });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const db = await import(path.join(__dirname, '../../backend/src/db.js'));
  const { seal } = await import(path.join(__dirname, '../../backend/src/connectors.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `ct_${Date.now()}@example.com`, password = 'Tasks42xyz';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const browser = await chromium.launch(); const p = await (await browser.newContext({ viewport: { width: 1180, height: 860 } })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
  await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
  const csrf = await p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrf_token);
  const newChat = () => p.evaluate(async (t) => (await (await fetch('/api/chats', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: '{}' })).json()).chat, csrf);
  const assign = async (kind, text, repo) => {
    await p.locator('[aria-label="Session options"]').click(); await p.locator('.sheet .list-item', { hasText: 'Assign a task' }).click();
    await p.locator('.ct-kinds .chip', { hasText: kind }).click(); await p.locator('.sheet textarea').fill(text);
    if (repo) await p.locator('.sheet input[aria-label="GitHub repository"]').fill(repo);
    await p.locator('.sheet button', { hasText: 'Start task' }).click();
  };

  // 1. Document task.
  let chat = await newChat(); await p.goto(`${BASE}/#/c/${chat.id}`); await p.waitForSelector('#prompt');
  await assign('Document', 'Write a short guide to resetting a router');
  await p.waitForSelector('.ct-card');
  ok('task card appears with its real steps', (await p.locator('.ct-step').count()) === 3);
  await p.waitForSelector('.ct-card.completed', { timeout: 60_000 });
  const card = await p.locator('.ct-card').innerText();
  ok('every step done with its own time', (await p.locator('.ct-step.completed').count()) === 3 && /Done · \d+s/.test(card), card);
  ok('saved document link', await p.locator('.ct-card a[href^="#/docs/doc_"]').count() === 1);
  await p.waitForSelector('#messages .msg.assistant');
  ok('result posted in the chat', (await p.locator('#messages .msg.assistant').count()) >= 1);
  await p.screenshot({ path: path.join(S, 'ct-1-document.png') });

  // 2. Coding task without GitHub → clear message; then connected.
  chat = await newChat(); await p.goto(`${BASE}/#/c/${chat.id}`); await p.waitForSelector('#prompt');
  await assign('Coding', 'Add a dark mode toggle', 'octo/app');
  await p.waitForSelector('.sheet .alert.error:not([hidden])');
  ok('coding task needs a connected GitHub account', /Connect GitHub/.test(await p.locator('.sheet .alert.error').innerText()));
  await p.locator('.sheet [aria-label="Close"]').click();
  const uid = (await db.one('SELECT id FROM users WHERE email = ?', email)).id;
  await db.run("INSERT INTO connector_accounts (id,user_id,connector_id,status,token_enc,created_at) VALUES ('ca_e2e',?,'github','connected',?,?)", uid, seal('tok'), Date.now());
  await assign('Coding', 'Add a dark mode toggle', 'octo/app');
  await p.waitForSelector('.ct-card.waiting_approval', { timeout: 60_000 });
  ok('waits for approval before any write', writes.length === 0 && /create the branch approx\/task-/.test(await p.locator('.ct-approve').innerText()));
  await p.screenshot({ path: path.join(S, 'ct-2-approval.png') });
  await p.locator('.ct-approve button', { hasText: 'Approve' }).click();
  await p.waitForSelector('.ct-card.completed', { timeout: 60_000 });
  ok('approved → only the branch ref was created', JSON.stringify(writes) === '["POST /repos/octo/app/git/refs"]', JSON.stringify(writes));
  ok('branch link shown', await p.locator('.ct-card a', { hasText: 'Open branch on GitHub' }).count() === 1);
  await p.setViewportSize({ width: 412, height: 860 });
  ok('phone: no horizontal overflow', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await p.screenshot({ path: path.join(S, 'ct-3-phone.png') });
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); gh.close(); supabase.close();
  const f = results.filter((r) => !r[1]).length; console.log(`\n${results.length - f}/${results.length} passed`); process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
