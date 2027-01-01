// Version 3 file downloads end to end in Chromium: a signed-in user downloads a conversation, a document, a sheet and
// workspace artifacts through the app's own menus (the browser's real download), in every supported format, and the
// files are checked here (type, size, content). Files are saved to FILES_OUT (default: a temp folder) so they can also
// be opened with other readers. MOCK: the AI provider (APPROX_DEV_PROVIDER) and Supabase auth.
//   node web/test/files-e2e.cjs
const { chromium } = require('playwright');
const path = require('path'); const fs = require('fs'); const os = require('os'); const zlib = require('zlib');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const OUT = process.env.FILES_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'approx-files-'));
fs.mkdirSync(OUT, { recursive: true });

function unzip(buf) {
  const out = {}; let i = 0;
  while (i + 4 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8); const size = buf.readUInt32LE(i + 18); const nl = buf.readUInt16LE(i + 26); const ex = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nl).toString('utf8'); const data = buf.subarray(i + 30 + nl + ex, i + 30 + nl + ex + size);
    out[name] = method ? zlib.inflateRawSync(data) : data; i += 30 + nl + ex + size;
  }
  return out;
}
const magic = { pdf: (b) => b.subarray(0, 5).toString() === '%PDF-', zip: (b) => b.readUInt32LE(0) === 0x04034b50 };

(async () => {
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-fx-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `files_${Date.now()}@example.com`; const password = 'Files42xyz';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1180, height: 860 } });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
  await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');
  ok('signed in through the login page', await p.locator('#prompt').count() === 1);
  // First-visit popups (the one-time Approx Bot notice, onboarding sheets) are closed the way the other suites do.
  await p.waitForSelector('.botpop[open]', { timeout: 5000 }).catch(() => {});
  if (await p.locator('.botpop[open]').count()) { await p.locator('.botpop-x').click(); await p.waitForTimeout(300); }
  const clearSheets = async () => { for (let k = 0; k < 3 && await p.locator('.scrim').count(); k++) { await p.keyboard.press('Escape'); await p.waitForTimeout(200); } };
  const csrf = await p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrf_token);
  const post = (url, body) => p.evaluate(async ([u, b, t]) => (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': t }, body: JSON.stringify(b) })).text(), [url, body, csrf]).then((t) => { try { return JSON.parse(t); } catch { return t; } });

  /** Click something that triggers a download; save it; return { name, buf }. */
  const grab = async (click, label) => {
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), click()]);
    const name = dl.suggestedFilename(); const file = path.join(OUT, name);
    await dl.saveAs(file); const buf = fs.readFileSync(file);
    ok(`${label}: downloaded ${name} (${buf.length} bytes)`, buf.length > 0 && !(await dl.failure()));
    return { name, buf };
  };
  const fromSheet = (menuOpen, item, sub) => async () => { await clearSheets(); await menuOpen(); await p.locator('.sheet .list-item', { hasText: item }).last().click(); if (sub) await p.locator('.sheet .list-item', { hasText: sub }).last().click(); };

  // ---------------- 1. Conversation
  const chat = (await post('/api/chats', {})).chat;
  await post(`/api/chats/${chat.id}/messages`, { content: 'Files test: budget plan\n\n| Item | Cost |\n|---|---|\n| Rent | 500 |\n\nاردو: یہ ایک جانچ ہے۔' });
  await p.goto(`${BASE}/#/c/${chat.id}`); await p.waitForSelector('#prompt'); await p.waitForTimeout(500);
  const chatMenu = () => p.locator('[aria-label="Session options"]').click();
  const chatFiles = {};
  for (const [item, ext] of [['Export as Markdown', 'md'], ['Export as Word (.docx)', 'docx'], ['Export as PDF', 'pdf']]) chatFiles[ext] = await grab(fromSheet(chatMenu, item), `chat → ${ext}`);
  for (const [item, ext] of [['Web page', 'html'], ['Plain text', 'txt'], ['Data (.json)', 'json'], ['Excel', 'xlsx'], ['All formats in one ZIP', 'zip']]) chatFiles[ext] = await grab(fromSheet(chatMenu, 'More export formats', item), `chat → ${ext}`);
  ok('chat .md has the message', chatFiles.md.buf.toString().includes('Files test: budget plan'));
  ok('chat .docx is a Word package with the message', /Files test: budget plan/.test(unzip(chatFiles.docx.buf)['word/document.xml']));
  ok('chat .pdf is a PDF with the Urdu font embedded', magic.pdf(chatFiles.pdf.buf) && /NotoNaskhArabic/.test(chatFiles.pdf.buf.toString('latin1')));
  ok('chat .html is a page with the message and no script', /Files test: budget plan/.test(chatFiles.html.buf) && !/<script/i.test(chatFiles.html.buf));
  ok('chat .txt has the Urdu text', chatFiles.txt.buf.toString().includes('یہ ایک جانچ ہے'));
  ok('chat .json lists the messages', JSON.parse(chatFiles.json.buf).messages.some((m) => m.content.includes('Files test')));
  ok('chat .xlsx holds the table (Rent 500)', /Rent/.test(unzip(chatFiles.xlsx.buf)['xl/worksheets/sheet1.xml']) && /<v>500<\/v>/.test(unzip(chatFiles.xlsx.buf)['xl/worksheets/sheet1.xml']));
  ok('chat .zip holds md, pdf, docx, html, txt and json', magic.zip(chatFiles.zip.buf) && ['md', 'pdf', 'docx', 'html', 'txt', 'json'].every((e) => Object.keys(unzip(chatFiles.zip.buf)).some((n) => n.endsWith('.' + e))));

  // ---------------- 2. Document and sheet
  const doc = (await post('/api/docs', { title: 'Quarter plan', content: '## Goals\n\n- Ship files\n- کوالٹی بہتر کرنا\n\n| Team | Size |\n|---|---|\n| Web | 4 |' })).doc;
  await p.goto(`${BASE}/#/docs/${doc.id}`); await p.waitForSelector('[aria-label="More"]');
  const docMenu = () => p.locator('[aria-label="More"]').last().click();
  const docFiles = {};
  for (const [item, ext] of [['Download Markdown', 'md'], ['Download Word (.docx)', 'docx'], ['Download PDF', 'pdf']]) docFiles[ext] = await grab(fromSheet(docMenu, item), `document → ${ext}`);
  for (const [item, ext] of [['Web page', 'html'], ['Plain text', 'txt'], ['Excel', 'xlsx']]) docFiles[ext] = await grab(fromSheet(docMenu, 'More download formats', item), `document → ${ext}`);
  ok('document files are named after the document', Object.values(docFiles).every((f) => f.name.startsWith('Quarter plan.')));
  ok('document .pdf is a PDF', magic.pdf(docFiles.pdf.buf));
  ok('document .xlsx holds the table (Web 4)', /<v>4<\/v>/.test(unzip(docFiles.xlsx.buf)['xl/worksheets/sheet1.xml']));

  const sh = (await post('/api/docs', { title: 'Stock', format: 'sheet', content: JSON.stringify({ cells: { A1: 'Item', B1: 'Qty', A2: 'Pens', B2: '4', A3: 'Cups', B3: '6', A4: 'Total', B4: '=SUM(B2:B3)' } }) })).doc;
  await p.goto(`${BASE}/#/docs/${sh.id}`); await p.waitForSelector('[aria-label="More"]');
  const shFiles = {};
  shFiles.csv = await grab(fromSheet(docMenu, 'Download CSV'), 'sheet → csv');
  shFiles.xlsx = await grab(fromSheet(docMenu, 'Download Excel'), 'sheet → xlsx');
  for (const [item, ext] of [['PDF', 'pdf'], ['Web page', 'html'], ['Data (.json)', 'json']]) shFiles[ext] = await grab(fromSheet(docMenu, 'More download formats', item), `sheet → ${ext}`);
  ok('sheet .csv has the computed total', shFiles.csv.buf.toString().includes('Total,10'));
  ok('sheet .xlsx keeps the SUM formula with its value', /<f>SUM\(B2:B3\)<\/f><v>10<\/v>/.test(unzip(shFiles.xlsx.buf)['xl/worksheets/sheet1.xml']));

  // ---------------- 3. Workspace artifacts
  const art = (await post('/api/workspace/artifacts', { title: 'Launch notes', kind: 'document', content: '# Launch\n\n- Day one\n- دن دو' })).artifact;
  await post('/api/workspace/artifacts', { title: 'Prices', kind: 'table', content: 'Item,Price\nTea,2\nCake,5' });
  await p.goto(`${BASE}/#/workspace/${art.id}`); await p.waitForSelector('text=Download as…');
  const artMenu = () => p.getByRole('button', { name: 'Download as…' }).click();
  const artFiles = {};
  for (const [item, ext] of [['Original', 'md'], ['PDF', 'pdf'], ['Word', 'docx'], ['Web page', 'html'], ['Plain text', 'txt']]) artFiles[ext] = await grab(fromSheet(artMenu, item), `artifact → ${ext}`);
  ok('artifact .pdf is a PDF with the Urdu font', magic.pdf(artFiles.pdf.buf) && /NotoNaskhArabic/.test(artFiles.pdf.buf.toString('latin1')));
  await p.goto(`${BASE}/#/artifacts`); await p.waitForSelector('[aria-label="Download all artifacts (ZIP)"]');
  const all = await grab(() => p.locator('[aria-label="Download all artifacts (ZIP)"]').click(), 'workspace → zip');
  const names = Object.keys(unzip(all.buf));
  ok('workspace .zip holds every artifact (+ PDF of the document, Excel of the table)', ['Launch notes.md', 'Launch notes.pdf', 'Prices.csv', 'Prices.xlsx'].every((n) => names.includes(n)), names.join(', '));

  ok('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\nFiles saved in ${OUT}`);
  await browser.close(); app.close(); supabase.close();
  const failed = results.filter(([, c]) => !c).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
