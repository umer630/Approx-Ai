// Approx Doc end to end in a real browser (Chromium) against the real backend (local libSQL, development model
// simulator — the assistant's text is the simulator's, labelled as such; what is checked is the plumbing: the right
// documents are sent as numbered sources, the answer is shown with them and can be saved).
//   S=<screenshot dir> node web/test/docs-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const path = require('path');
const fs = require('fs');
const os = require('os');

const S = process.env.S || fs.mkdtempSync(path.join(os.tmpdir(), 'approx-docs-'));
const results = [];
const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };

(async () => {
  process.env.APPROX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-docs-db-'));
  process.env.APPROX_ENV = 'test'; process.env.APPROX_DEV_PROVIDER = '1';
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  process.env.SUPABASE_URL = supabase.url; process.env.SUPABASE_PUBLISHABLE_KEY = supabase.publishableKey; process.env.SUPABASE_SECRET_KEY = supabase.secretKey;
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const mk = async (tag) => {
    const email = `docs_${tag}_${Date.now()}@example.com`, password = 'DocsTest42x';
    await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, name: `Doc ${tag}` }) });
    supabase.confirm(email); return { email, password };
  };
  const A = await mk('a'); const B = await mk('b');

  const browser = await chromium.launch();
  const login = async (u) => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 860 } });
    const p = await ctx.newPage();
    p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e))); p.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) p.errs.push(m.text()); });
    await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
    await p.locator('input[type=email]').fill(u.email); await p.locator('input[type=password]').first().fill(u.password);
    await p.getByRole('button', { name: 'Sign in' }).first().click();
    await p.waitForSelector('#prompt', { timeout: 15000 });
    return p;
  };
  const shot = (p, n) => p.screenshot({ path: path.join(S, `docs-${n}.png`) });
  const pa = await login(A);

  // 1. Drawer link → Approx Doc home with all sections, empty state.
  await pa.locator('.drawer-toggle').click();
  await pa.locator('.drawer-link', { hasText: 'Approx Doc' }).click();
  await pa.waitForSelector('.doc-sections');
  const chips = await pa.locator('.doc-sections .doc-chip').allTextContents();
  ok('home: every section is listed', ['All Documents', 'My Files', 'Recent', 'Favorites', 'Shared with me', 'Projects', 'Technical Knowledge', 'Business Documents', 'Chat Records', 'AI Knowledge Base'].every((x) => chips.includes(x)), chips.join(','));
  ok('home: honest empty state (no sample documents)', await pa.locator('.empty-card', { hasText: 'Nothing here yet' }).isVisible());
  await shot(pa, '1-empty');

  // 2. Folder + note inside it; edit, save, preview renders Markdown.
  await pa.locator('button', { hasText: 'Folder' }).click();
  await pa.locator('.sheet input').fill('Board'); await pa.locator('.sheet button', { hasText: 'Save' }).click();
  await pa.locator('.st-row', { hasText: 'Board' }).click();
  await pa.waitForURL(/#\/docs\/f\/dfl_/);
  await pa.locator('[aria-label="New document"]').click();
  await pa.locator('.sheet .list-item', { hasText: 'Document' }).first().click();
  await pa.locator('.sheet input').fill('Q3 plan'); await pa.locator('.sheet button', { hasText: 'Save' }).click();
  await pa.waitForSelector('.doc-editor');
  await pa.locator('.doc-editor').fill('# Q3 plan\n\nThe **marketing budget** is 120000.\n\n- hire two engineers');
  await pa.locator('.doc-body button', { hasText: 'Save' }).click();
  await pa.waitForFunction(() => /Version 2/.test(document.querySelector('.doc-status')?.textContent || ''));
  ok('editor: save creates version 2', true);
  await pa.locator('.doc-body button', { hasText: 'Done' }).click();
  ok('preview: Markdown rendered (heading, bold, list)', await pa.locator('.doc-md h1').count() === 1 && await pa.locator('.doc-md strong').count() === 1 && await pa.locator('.doc-md li').count() === 1);
  await shot(pa, '2-doc');
  const docUrl = pa.url(); const docId = /doc_\w+/.exec(docUrl)[0];

  // 3. Version history: two versions, restore version 1 adds version 3.
  await pa.locator('[aria-label="More"]').click(); await pa.locator('.sheet .list-item', { hasText: 'Version history' }).click();
  await pa.waitForSelector('.doc-version');
  ok('versions: history lists 2 versions', await pa.locator('.doc-version').count() === 2);
  await pa.locator('.doc-version', { hasText: 'Version 1' }).locator('button', { hasText: 'Restore' }).click();
  await pa.locator('.sheet button', { hasText: 'Restore' }).last().click();
  await pa.waitForFunction(() => /Version 3/.test(document.querySelector('.doc-meta')?.textContent || ''));
  ok('versions: restore adds version 3, history kept', true);
  await pa.locator('[aria-label="Edit"]').click();
  await pa.locator('.doc-editor').fill('The marketing budget is 120000 for 2027.');
  await pa.locator('.doc-body button', { hasText: 'Save' }).click();
  await pa.waitForFunction(() => /Version 4/.test(document.querySelector('.doc-status')?.textContent || ''));
  await pa.locator('.doc-body button', { hasText: 'Done' }).click();

  // 4. Favorite + Knowledge Base, then the sections show it.
  await pa.locator('[aria-label="More"]').click(); await pa.locator('.sheet .list-item', { hasText: 'Add to favorites' }).click();
  await pa.locator('[aria-label="More"]').click(); await pa.locator('.sheet .list-item', { hasText: 'Add to AI Knowledge Base' }).click();
  await pa.goto(BASE + '/#/docs?s=favorites'); await pa.waitForSelector('.doc-row, .empty-card');
  ok('favorites section shows the document', await pa.locator('.doc-row', { hasText: 'Q3 plan' }).count() === 1);
  await pa.goto(BASE + '/#/docs?s=knowledge'); await pa.waitForSelector('.doc-row, .empty-card');
  ok('knowledge base section shows the document', await pa.locator('.doc-row', { hasText: 'Q3 plan' }).count() === 1);

  // 5. Upload a file; search finds text inside it.
  await pa.goto(BASE + '/#/docs'); await pa.waitForSelector('.doc-sections');
  const csv = path.join(S, 'sales.csv'); fs.writeFileSync(csv, 'month,revenue\nJan,1000\nFeb,1500\nMar,2100\n');
  const [chooser] = await Promise.all([pa.waitForEvent('filechooser'), pa.locator('[aria-label="Upload files"]').click()]);
  await chooser.setFiles(csv);
  await pa.waitForSelector('.toast:has-text("sales.csv added")', { timeout: 10000 });
  await pa.goto(BASE + '/#/docs?s=files'); await pa.waitForSelector('.doc-row');
  ok('upload: file listed in My Files', await pa.locator('.doc-row', { hasText: 'sales.csv' }).count() === 1);
  await pa.goto(BASE + '/#/docs'); await pa.waitForSelector('.doc-search input');
  await pa.locator('.doc-search input').fill('2100'); await pa.waitForSelector('.doc-snippet');
  ok('search: finds text inside the uploaded file', (await pa.locator('.doc-row').allTextContents()).some((t) => t.includes('sales.csv') && t.includes('2100')));
  await shot(pa, '3-search');

  // 6. Share with B (view): B sees it under Shared, read only; after removal B loses it.
  await pa.goto(docUrl.replace('?edit', '')); await pa.waitForSelector('.doc-body');
  await pa.locator('[aria-label="Share"]').click();
  await pa.locator('.sheet input[type=email]').fill(B.email); await pa.locator('.doc-share-form button').click();
  await pa.waitForSelector('.sheet .list-item:has-text("can view")');
  ok('share: recipient listed with permission', true);
  const pb = await login(B);
  await pb.goto(BASE + '/#/docs?s=shared'); await pb.waitForSelector('.doc-row, .empty-card');
  ok('shared: B sees the document as view only', (await pb.locator('.doc-row').allTextContents()).some((t) => t.includes('Q3 plan') && t.includes('view only')));
  await pb.goto(BASE + `/#/docs/${docId}`); await pb.waitForSelector('.doc-body');
  ok('shared: B cannot edit or share', await pb.locator('[aria-label="Edit"]').count() === 0 && await pb.locator('[aria-label="Share"]').count() === 0);
  await pa.locator('.sheet .list-item:has-text("can view") button').click();
  await pa.waitForSelector('.sheet p:has-text("Only you can see")');
  await pb.goto(BASE + `/#/docs/${docId}`); await pb.reload(); await pb.waitForSelector('.alert.error');
  ok('share removed: B gets "not found"', /not found/i.test(await pb.locator('.alert.error').textContent()));
  await pa.keyboard.press('Escape');

  // 7. Assistant: compare two selected documents; numbered sources shown; saved as a report.
  await pa.goto(BASE + '/#/docs-ai'); await pa.waitForSelector('.doc-row input[type=checkbox]');
  await pa.locator('.doc-ai-out ~ * .doc-row, .doc-row').filter({ hasText: 'Q3 plan' }).locator('input').check();
  await pa.locator('.doc-row').filter({ hasText: 'sales.csv' }).locator('input').check();
  await pa.locator('.doc-chip', { hasText: 'Compare' }).click();
  await pa.locator('.doc-save input').check();
  await pa.locator('button', { hasText: 'Run' }).click();
  await pa.waitForSelector('.doc-answer', { timeout: 20000 });
  const srcs = await pa.locator('.doc-sources .chip').allTextContents();
  ok('assistant: answer shown with numbered sources', srcs.length === 2 && srcs.some((s) => /^\[\d\] Q3 plan/.test(s)) && srcs.some((s) => /sales\.csv/.test(s)), srcs.join(' | '));
  ok('assistant: development simulator is labelled, not passed off as a real answer', /Development simulator/.test(await pa.locator('.doc-answer .md').textContent()));
  await shot(pa, '4-assistant');
  await pa.locator('a', { hasText: 'Open saved document' }).click(); await pa.waitForSelector('.doc-md');
  ok('assistant: result saved as a document with its sources', /Sources:.*\[1\]/.test(await pa.locator('.doc-md').textContent()));

  // 8. Save from chat: an assistant reply and the whole chat.
  await pa.goto(BASE + '/#/'); await pa.waitForSelector('#prompt');
  await pa.locator('#prompt').fill('Write release notes'); await pa.keyboard.press('Enter');
  await pa.waitForSelector('.msg.assistant [aria-label="Save to Approx Doc"]', { timeout: 20000 });
  await pa.locator('.msg.assistant [aria-label="Save to Approx Doc"]').last().click();
  await pa.waitForSelector('.toast:has-text("Saved to Approx Doc")');
  await pa.locator('[aria-label="Session options"]').click(); await pa.locator('.sheet .list-item', { hasText: 'Save chat to Approx Doc' }).click();
  await pa.waitForSelector('.toast:has-text("Chat saved to Approx Doc")');
  await pa.goto(BASE + '/#/docs?s=chats'); await pa.waitForSelector('.doc-row');
  const chats = await pa.locator('.doc-row').allTextContents();
  ok('chat records: reply and whole chat saved', chats.some((t) => t.includes('AI response')) && chats.some((t) => t.includes('Chat record')), chats.join(' | '));

  // 9. Archive → restore; delete only after archive.
  await pa.goto(BASE + `/#/docs/${docId}`); await pa.waitForSelector('.doc-body');
  await pa.locator('[aria-label="More"]').click(); await pa.locator('.sheet .list-item', { hasText: 'Archive' }).click();
  await pa.goto(BASE + '/#/docs?s=archived'); await pa.waitForSelector('.doc-row');
  ok('archive: document moves to Archived', await pa.locator('.doc-row', { hasText: 'Q3 plan' }).count() === 1);
  await pa.goto(BASE + `/#/docs/${docId}`); await pa.waitForSelector('.doc-body');
  await pa.locator('[aria-label="More"]').click(); await pa.locator('.sheet .list-item', { hasText: 'Restore from archive' }).click();
  await pa.goto(BASE + '/#/docs'); await pa.waitForSelector('.doc-row');
  ok('restore: document is back', await pa.locator('.doc-row', { hasText: 'Q3 plan' }).count() === 1);

  // 10. Sheet: values + formulas computed live, saved, reloaded, CSV of computed values.
  await pa.goto(BASE + '/#/docs'); await pa.waitForSelector('.doc-sections');
  await pa.locator('[aria-label="New document"]').click();
  await pa.locator('.sheet .list-item', { hasText: 'Sheet' }).first().click();
  await pa.locator('.sheet input').fill('Budget'); await pa.locator('.sheet button', { hasText: 'Save' }).click();
  await pa.waitForSelector('.sheet-grid td[data-ref="A1"]');
  const type = async (ref, v) => { await pa.locator(`td[data-ref="${ref}"]`).click(); await pa.locator('.sheet-bar').fill(v); await pa.locator('.sheet-bar').press('Enter'); };
  await type('A1', 'Item'); await type('B1', 'Cost');
  await type('A2', 'Rent'); await type('B2', '1200');
  await type('A3', 'Food'); await type('B3', '450.5');
  await type('A4', 'Total'); await type('B4', '=SUM(B2:B3)');
  await type('C4', '=IF(B4>1500,"over","ok")'); await type('D4', '=B2/0');
  const cell = (r) => pa.locator(`td[data-ref="${r}"]`).textContent();
  ok('sheet: SUM computed live', (await cell('B4')) === '1650.5', await cell('B4'));
  ok('sheet: IF computed', (await cell('C4')) === 'over', await cell('C4'));
  ok('sheet: errors shown as spreadsheet codes', (await cell('D4')) === '#DIV/0!', await cell('D4'));
  await type('B3', '200');
  ok('sheet: dependent cells recalculate', (await cell('B4')) === '1400' && (await cell('C4')) === 'ok', `${await cell('B4')} ${await cell('C4')}`);
  await pa.locator('td[data-ref="B4"]').click();
  ok('sheet: formula bar shows the formula of the selected cell', (await pa.locator('.sheet-bar').inputValue()) === '=SUM(B2:B3)');
  await shot(pa, '6-sheet');
  await pa.locator('.sheet-tools button', { hasText: 'Save' }).click(); await pa.waitForSelector('.toast:has-text("Saved")');
  await pa.reload(); await pa.waitForSelector('td[data-ref="B4"]');
  ok('sheet: saved and reloaded with the same values', (await cell('B4')) === '1400' && (await cell('A2')) === 'Rent');
  const sheetId = /doc_\w+/.exec(pa.url())[0];
  const csvOut = await pa.evaluate(async (id) => (await (await fetch(`/api/docs/${id}/download`)).text()).replace(/^\uFEFF/, ''), sheetId);
  ok('sheet: CSV download has computed values', csvOut === 'Item,Cost,,\nRent,1200,,\nFood,200,,\nTotal,1400,ok,#DIV/0!', JSON.stringify(csvOut));

  // 11. Slides: create, edit text, layouts, image, theme, reorder, save, reload, present, export PPTX + PDF.
  await pa.setViewportSize({ width: 1280, height: 860 });
  await pa.goto(BASE + '/#/docs'); await pa.waitForSelector('.doc-sections');
  await pa.locator('[aria-label="New document"]').click();
  await pa.locator('.sheet .list-item', { hasText: 'Presentation' }).first().click();
  await pa.locator('.sheet input').fill('Launch plan'); await pa.locator('.sheet button', { hasText: 'Save' }).click();
  await pa.waitForSelector('.slide-doc .slide-main .slide-stage');
  ok('slides: new presentation opens with a title slide', (await pa.locator('.slide-main .slide-text[data-field="title"]').textContent()) === 'Launch plan');
  await pa.locator('.slide-fields textarea[data-field="body"]').fill('Approx product team');
  await pa.locator('.slide-tools button', { hasText: 'New slide' }).click();
  await pa.locator('.slide-fields input[data-field="title"]').fill('Goals');
  await pa.locator('.slide-fields textarea[data-field="body"]').fill('- Ship slides\n- Connectors directory\n- Plugins');
  ok('slides: bullets drawn in the preview', (await pa.locator('.slide-main .slide-line').allTextContents()).join('|').includes('•|Ship slides'));
  await pa.locator('.slide-tools button', { hasText: 'New slide' }).click();
  await pa.locator('.slide-fields select').selectOption('image');
  await pa.locator('.slide-fields input[data-field="title"]').fill('Our logo');
  const zlib = require('zlib');
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4, 'latin1'); d.copy(b, 8); b.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(t, 'latin1'), d])) >>> 0, 8 + d.length); return b; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(60, 0); ih.writeUInt32BE(40, 4); ih[8] = 8; ih[9] = 2;
  const rows = Buffer.concat(Array.from({ length: 40 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(180, 0x40)])));
  const pngFile = path.join(S, 'logo.png');
  fs.writeFileSync(pngFile, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
  await pa.locator('.slide-fields input[type=file]').setInputFiles(pngFile);
  await pa.waitForSelector('.slide-main img.slide-img');
  const imgBox = await pa.locator('.slide-main img.slide-img').boundingBox();
  ok('slides: image added and keeps its proportions', imgBox && Math.abs(imgBox.width / imgBox.height - 1.5) < 0.02, JSON.stringify(imgBox));
  await pa.locator('.slide-theme', { hasText: 'Dark' }).click();
  await pa.locator('[aria-label="Move slide earlier"]').click();
  ok('slides: reordered (image slide is now second)', (await pa.locator('.slide-thumb').nth(1).getAttribute('aria-label')).includes('Our logo'));
  ok('slides: 3 thumbnails', (await pa.locator('.slide-thumb').count()) === 3);
  await shot(pa, '7-slides-editor');
  await pa.locator('.slide-tools button', { hasText: 'Save' }).click(); await pa.waitForSelector('.toast:has-text("Saved")');
  await pa.reload(); await pa.waitForSelector('.slide-doc .slide-thumb');
  const labels = await pa.locator('.slide-thumb').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  ok('slides: saved and reopened with the same order', JSON.stringify(labels) === JSON.stringify(['Slide 1: Launch plan', 'Slide 2: Our logo', 'Slide 3: Goals']), JSON.stringify(labels));
  ok('slides: theme saved', (await pa.locator('.slide-theme.on').textContent()).includes('Dark'));
  await pa.locator('.slide-tools button', { hasText: 'Present' }).click(); await pa.waitForSelector('.slide-present');
  await pa.keyboard.press('ArrowRight'); await pa.keyboard.press('ArrowRight');
  ok('slides: presenter moves between slides', (await pa.locator('.slide-present-count').textContent()) === '3 / 3');
  await shot(pa, '8-slides-present');
  await pa.keyboard.press('Escape'); ok('slides: presenter closes', (await pa.locator('.slide-present').count()) === 0);
  const deckId = /doc_\w+/.exec(pa.url())[0];
  const fetchB64 = (q) => pa.evaluate(async ([id, q]) => { const r = await fetch(`/api/docs/${id}/download${q}`); const b = new Uint8Array(await r.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return { type: r.headers.get('content-type'), b64: btoa(s) }; }, [deckId, q]);
  const pp = await fetchB64(''); const pd = await fetchB64('?format=pdf');
  fs.writeFileSync(path.join(S, 'launch.pptx'), Buffer.from(pp.b64, 'base64')); fs.writeFileSync(path.join(S, 'launch.pdf'), Buffer.from(pd.b64, 'base64'));
  const { execFileSync } = require('child_process');
  let pyOut = '';
  try { pyOut = execFileSync('python3', ['-c', 'import sys\nfrom pptx import Presentation\np=Presentation(sys.argv[1])\nprint(len(p.slides), "|".join(sh.text_frame.text.replace("\\n","/") for s in p.slides for sh in s.shapes if sh.has_text_frame and sh.text_frame.text))', path.join(S, 'launch.pptx')]).toString().trim(); } catch (e) { pyOut = 'error ' + e.message; }
  ok('slides: PPTX download opens in python-pptx with the edited content', /presentationml/.test(pp.type) && pyOut === '3 Launch plan|Approx product team|Our logo|Goals|Ship slides/Connectors directory/Plugins', pyOut);
  let pdfInfo = '';
  try { pdfInfo = execFileSync('pdfinfo', [path.join(S, 'launch.pdf')]).toString(); } catch (e) { pdfInfo = 'error ' + e.message; }
  ok('slides: PDF download has 3 pages of 960×540', pd.type === 'application/pdf' && /Pages:\s+3/.test(pdfInfo) && /960 x 540/.test(pdfInfo), pdfInfo);
  await pa.setViewportSize({ width: 412, height: 860 }); await pa.reload(); await pa.waitForSelector('.slide-doc .slide-thumb'); await pa.waitForSelector('#splash', { state: 'detached' }); await pa.waitForTimeout(300);
  ok('slides: phone layout has no horizontal overflow', await pa.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await shot(pa, '9-slides-phone');

  // 12. Desktop layout + no console errors.
  await pa.setViewportSize({ width: 1280, height: 820 }); await pa.goto(BASE + '/#/docs'); await pa.waitForSelector('.doc-row');
  ok('desktop: no horizontal overflow', await pa.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await shot(pa, '5-desktop');
  ok('no page errors (A)', pa.errs.length === 0, pa.errs.join(' | '));
  ok('no page errors (B)', pb.errs.length === 0, pb.errs.join(' | '));

  await browser.close(); app.close(); supabase.close();
  const fails = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - fails}/${results.length} passed · screenshots in ${S}`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
