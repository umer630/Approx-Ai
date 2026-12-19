// Phase 5 in a real browser. (1) Per-tool permissions in Settings → Connectors: each tool of a custom MCP server gets a
// level selector, saved on the server. (2) Skills: import a SKILL.md file, mark Auto, export. MCP server: local stand-in.
//   S=<screenshot dir> node web/test/phase5-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
(async () => {
  const mcp = http.createServer(async (rq, rs) => { let b = ''; for await (const c of rq) b += c; const m = JSON.parse(b);
    if (m.id === undefined) { rs.statusCode = 202; return rs.end(); }
    const result = m.method === 'initialize' ? { protocolVersion: '2025-03-26', serverInfo: { name: 'w' }, capabilities: { tools: {} } }
      : m.method === 'tools/list' ? { tools: [{ name: 'get_forecast', description: 'Weather forecast' }, { name: 'delete_city', description: 'Deletes a city' }] } : {};
    rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); });
  await new Promise((r) => mcp.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-tp-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_ALLOW_PRIVATE_CONNECTORS: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `tp_${Date.now()}@example.com`, password = 'ToolPerm42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const browser = await chromium.launch(); const p = await (await browser.newContext({ viewport: { width: 412, height: 860 } })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
  await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
  const add = await p.evaluate(async (u) => (await (await fetch('/api/connectors/custom', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': (await (await fetch('/api/auth/me')).json()).csrf_token }, body: JSON.stringify({ name: 'Weather', url: u, auth_mode: 'none' }) })).json()), `http://127.0.0.1:${mcp.address().port}/mcp`);
  ok('custom connector added', !!add.connector?.id, JSON.stringify(add));
  await p.goto(BASE + '/#/settings/connectors'); await p.locator('.st-row, [role=button]', { hasText: 'Weather' }).first().click();
  await p.waitForSelector('.tool-level');
  ok('each tool has a level selector, default Always allow', (await p.locator('.tool-level').count()) === 2 && (await p.locator('.tool-level').first().inputValue()) === 'always');
  await p.locator('.tool-level').nth(1).selectOption('blocked');
  await p.waitForSelector('.toast:has-text("delete_city: Blocked")');
  const lv = await p.evaluate(async () => (await (await fetch('/api/tool-permissions')).json()).levels);
  ok('saved on the server', lv.length === 1 && lv[0].tool === 'delete_city' && lv[0].level === 'blocked', JSON.stringify(lv));
  await p.screenshot({ path: path.join(process.env.S || os.tmpdir(), 'toolperm.png') });
  // Skills: import SKILL.md → listed with Auto on → toggle off → export gives the same file back.
  await p.keyboard.press('Escape'); await p.goto(BASE + '/#/'); await p.waitForSelector('#prompt');
  await p.locator('[aria-label="Add files and tools"]').first().click();
  await p.locator('.list-item, .st-row, button', { hasText: 'Skills' }).first().click();
  await p.waitForSelector('text=Import SKILL.md');
  const md = path.join(os.tmpdir(), `SKILL-${Date.now()}.md`);
  fs.writeFileSync(md, '---\nname: Invoice checker\ndescription: Check invoices for totals and VAT\n---\n\nRecalculate every line total.\n');
  const [ch] = await Promise.all([p.waitForEvent('filechooser'), p.locator('button', { hasText: 'Import SKILL.md' }).click()]);
  await ch.setFiles(md);
  await p.waitForSelector('.toast:has-text("Imported")');
  const autoBtn = p.locator('.list-item', { hasText: 'Invoice checker' }).locator('.skill-auto');
  ok('skills: imported SKILL.md is listed with Auto on', (await autoBtn.getAttribute('aria-pressed')) === 'true');
  await p.screenshot({ path: path.join(process.env.S || os.tmpdir(), 'skills.png') });
  await autoBtn.click(); await p.waitForFunction(() => document.querySelector('.skill-auto')?.getAttribute('aria-pressed') === 'false');
  const sk = await p.evaluate(async () => (await (await fetch('/api/skills')).json()).skills);
  ok('skills: Auto off saved on the server', sk.length === 1 && sk[0].auto === false, JSON.stringify(sk));
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('[aria-label="Export Invoice checker as SKILL.md"]').click()]);
  const got = fs.readFileSync(await dl.path(), 'utf8');
  ok('skills: export is a valid SKILL.md', /^---\nname: Invoice checker\ndescription: Check invoices for totals and VAT\n---\n\nRecalculate every line total\.\n$/.test(got), got);
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); mcp.close(); supabase.close();
  const f = results.filter((r) => !r[1]).length; console.log(`\n${results.length - f}/${results.length} passed`); process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
