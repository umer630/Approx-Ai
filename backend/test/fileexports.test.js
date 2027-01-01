// Version 3 file exports: chats, documents, sheets and workspace artifacts download as real PDF, Word, Excel, HTML,
// text, CSV, JSON, Markdown and ZIP files with the right type and name, and only for their owner.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { req, makeUser, close, BASE } from './helpers.js';
import { markdownToPdf, markdownToHtml, markdownToText, rowsToXlsx, sheetToXlsx, parseCsv, parseBlocks, shapeArabic, markdownTablesToXlsx } from '../src/docexport.js';
after(close);

function unzip(buf) {
  const out = {}; let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8); const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26); const extra = buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString('utf8');
    const data = buf.subarray(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size);
    out[name] = method ? zlib.inflateRawSync(data) : data;
    i += 30 + nameLen + extra + size;
  }
  return out;
}
/** All page content streams of a PDF, inflated, joined. */
function pdfText(buf) {
  const s = buf.toString('latin1'); let out = ''; const re = /stream\n/g; let m;
  while ((m = re.exec(s))) { const end = s.indexOf('\nendstream', m.index); try { out += zlib.inflateSync(Buffer.from(s.slice(m.index + 7, end), 'latin1')).toString('latin1'); } catch { /* font or image */ } }
  return out;
}
/** The Latin words drawn on the pages, in drawing order, joined by spaces. */
const words = (buf) => [...pdfText(buf).matchAll(/\/F[123] [\d.]+ Tf [^\n]*?<([0-9a-f]+)> Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join(' ');
const has = (buf, phrase) => words(buf).includes(phrase);

test('PDF: a valid multi-page A4 file with headings, lists, tables and code; Urdu embeds the Naskh font', () => {
  const long = Array.from({ length: 80 }, (_, i) => `- Item number ${i + 1}`).join('\n');
  const pdf = markdownToPdf({ title: 'Plan', markdown: `# Goals\n\nShip **files**.\n\n${long}\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n\`\`\`\nconst x = 1;\n\`\`\`` });
  const s = pdf.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4'));
  assert.ok(s.trimEnd().endsWith('%%EOF'));
  assert.ok(Number(/\/Count (\d+)/.exec(s)[1]) >= 2, 'long content flows onto more pages');
  assert.ok(has(pdf, 'Item number 80'), 'the last list item is on a page');
  assert.ok(has(pdf, 'const x = 1;'));
  assert.doesNotMatch(s, /NotoNaskhArabic/, 'no Urdu → no embedded font');
  assert.equal(pdf.stats.arabic, false);

  const ur = markdownToPdf({ title: 'رپورٹ', markdown: 'یہ اردو ہے اور ہم حاضر ہیں۔' });
  const us = ur.toString('latin1');
  assert.match(us, /\/FontFile2/);
  assert.match(us, /NotoNaskhArabic/);
  assert.match(us, /\/ToUnicode/);
  assert.equal(ur.stats.arabic, true);
  assert.equal(ur.stats.missing, 0);
  assert.match(pdfText(ur), /\/F4 [\d.]+ Tf/, 'Urdu text is drawn with the embedded font');
});

test('Urdu shaping: letters take joined forms; lam-alef becomes a ligature; ہ and ے are covered', () => {
  const isolated = shapeArabic('ب');
  const word = shapeArabic('ببب');
  assert.equal(word.filter((g) => g.adv > 0).length, 3);
  const bases = word.filter((g) => g.adv > 0).map((g) => g.g);
  assert.equal(new Set(bases).size, 3, 'initial, medial and final forms differ');
  assert.ok(!bases.includes(isolated.find((g) => g.adv > 0).g), 'none is the isolated form');
  assert.equal(shapeArabic('لا').filter((g) => g.adv > 0).length, 2, 'lam-alef is the two-part ligature of the font');
  for (const ch of ['ہ', 'ے', 'ں', 'ھ', 'ٹ', 'ڈ', 'ڑ']) assert.ok(shapeArabic(ch).length > 0, ch);
});

test('HTML: standalone page, content escaped, no scripts, only safe links', () => {
  const html = markdownToHtml({ title: 'T <x>', markdown: '# H\n\n<script>alert(1)</script> [a](javascript:alert(1)) [b](https://example.com)\n\n| A |\n|---|\n| <b>1</b> |' });
  assert.match(html, /^<!doctype html>/);
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /href="javascript/i);
  assert.match(html, /href="https:\/\/example.com"/);
  assert.match(html, /<table>/);
  assert.match(html, /<title>T &lt;x&gt;<\/title>/);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
});

test('Text and Markdown parsing', () => {
  const t = markdownToText({ title: 'Doc', markdown: '## Part\n\nSee [site](https://example.com) **now**.\n\n- a\n1. b' });
  assert.match(t, /^Doc\n===/);
  assert.match(t, /See site \(https:\/\/example.com\) now\./);
  assert.match(t, /• a\n1\. b/);
  assert.deepEqual(parseBlocks('| A | B |\n|---|---|\n| 1 | 2 |')[0].rows, [['A', 'B'], ['1', '2']]);
});

test('XLSX: a valid workbook; numbers stay numbers, text is escaped, sheet formulas Excel knows stay formulas', () => {
  const x = unzip(rowsToXlsx([{ name: 'Sales [Q1]', rows: [['Item', 'Amount'], ['A & B', 12.5], ['Ü <ok>', 3]] }], { title: 'Book' }));
  for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'docProps/core.xml']) assert.ok(x[part], part);
  const sh = x['xl/worksheets/sheet1.xml'].toString();
  assert.match(sh, /<c r="B2"><v>12.5<\/v><\/c>/);
  assert.match(sh, /A &amp; B/);
  assert.match(sh, /Ü &lt;ok&gt;/);
  assert.match(x['xl/workbook.xml'].toString(), /name="Sales  Q1"/, 'sheet names drop characters Excel forbids');
  const s2 = unzip(sheetToXlsx({ cells: { A1: '2', A2: '3', A3: '=SUM(A1:A2)', B1: '=A1/0', B2: '=FOO(1)' } }, { title: 'S' }))['xl/worksheets/sheet1.xml'].toString();
  assert.match(s2, /<c r="A3"><f>SUM\(A1:A2\)<\/f><v>5<\/v><\/c>/);
  assert.match(s2, /#DIV\/0!/, 'errors keep their code');
  assert.doesNotMatch(s2, /FOO/, 'unknown functions are exported as values, not broken formulas');
  assert.deepEqual(parseCsv('a,"b,c","d ""q"""\n1,2.5,x'), [['a', 'b,c', 'd "q"'], [1, 2.5, 'x']]);
  assert.equal(markdownTablesToXlsx('no tables here'), null);
});

const get = (path, token) => fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
async function expectFile(path, token, { type, ext, contains }) {
  const r = await get(path, token);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(r.status, 200, `${path}: ${buf.toString().slice(0, 200)}`);
  assert.match(r.headers.get('content-type'), type, path);
  assert.match(r.headers.get('content-disposition'), new RegExp(`^attachment; filename="[\\x20-\\x7e]+\\.${ext}"; filename\\*=UTF-8''.+\\.${ext}$`), path);
  assert.ok(buf.length > 0);
  if (contains) assert.ok(contains(buf), `${path} content`);
  return buf;
}

test('chat export: md, json, docx, pdf, html, txt, xlsx and a zip of them; owner only; bad format falls back to md', async () => {
  const u = await makeUser();
  const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'Export check:\n\n| A | B |\n|---|---|\n| 7 | 8 |' } });
  const base = `/api/chats/${c.id}/export?format=`;
  await expectFile(`${base}md`, u.token, { type: /text\/markdown/, ext: 'md', contains: (b) => b.toString().includes('Export check') });
  await expectFile(`${base}json`, u.token, { type: /application\/json/, ext: 'json', contains: (b) => JSON.parse(b).messages.some((m) => m.content.includes('Export check')) });
  await expectFile(`${base}docx`, u.token, { type: /wordprocessingml/, ext: 'docx', contains: (b) => unzip(b)['word/document.xml'].toString().includes('Export check') });
  await expectFile(`${base}pdf`, u.token, { type: /application\/pdf/, ext: 'pdf', contains: (b) => b.toString('latin1').startsWith('%PDF') && has(b, 'Export check:') });
  await expectFile(`${base}html`, u.token, { type: /text\/html/, ext: 'html', contains: (b) => /Export check/.test(b) && !/<script/i.test(b) });
  await expectFile(`${base}txt`, u.token, { type: /text\/plain/, ext: 'txt', contains: (b) => b.toString().includes('Export check') });
  await expectFile(`${base}xlsx`, u.token, { type: /spreadsheetml/, ext: 'xlsx', contains: (b) => /<v>7<\/v>/.test(unzip(b)['xl/worksheets/sheet1.xml']) });
  const z = await expectFile(`${base}zip`, u.token, { type: /application\/zip/, ext: 'zip' });
  assert.deepEqual(Object.keys(unzip(z)).map((n) => n.split('.').pop()).sort(), ['docx', 'html', 'json', 'md', 'pdf', 'txt']);
  await expectFile(`${base}exe`, u.token, { type: /text\/markdown/, ext: 'md' });

  const other = await makeUser();
  assert.ok([403, 404].includes((await get(`${base}pdf`, other.token)).status));

  const c2 = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  await req('POST', `/api/chats/${c2.id}/messages`, { token: u.token, body: { content: 'no table' } });
  const none = await get(`/api/chats/${c2.id}/export?format=xlsx`, u.token);
  assert.equal(none.status, 400);
  assert.match((await none.json()).error.message, /no tables/);
});

test('document download: md, docx, pdf, html, txt, xlsx; sheets as csv, xlsx, pdf, html, json; owner only', async () => {
  const u = await makeUser();
  const d = (await req('POST', '/api/docs', { token: u.token, body: { title: 'Budget notes', content: '## Plan\n\nکل بجٹ\n\n| Item | Cost |\n|---|---|\n| Rent | 500 |' } })).data.doc;
  const base = `/api/docs/${d.id}/download?format=`;
  await expectFile(`${base}md`, u.token, { type: /text\/markdown/, ext: 'md', contains: (b) => b.toString().startsWith('# Budget notes') });
  await expectFile(`${base}docx`, u.token, { type: /wordprocessingml/, ext: 'docx' });
  await expectFile(`${base}pdf`, u.token, { type: /application\/pdf/, ext: 'pdf', contains: (b) => /NotoNaskhArabic/.test(b.toString('latin1')) && has(b, 'Rent') });
  await expectFile(`${base}html`, u.token, { type: /text\/html/, ext: 'html', contains: (b) => b.toString().includes('کل بجٹ') });
  await expectFile(`${base}txt`, u.token, { type: /text\/plain/, ext: 'txt', contains: (b) => b.toString().includes('Rent\t500') });
  await expectFile(`${base}xlsx`, u.token, { type: /spreadsheetml/, ext: 'xlsx', contains: (b) => /<v>500<\/v>/.test(unzip(b)['xl/worksheets/sheet1.xml']) });
  assert.equal((await get(`${base}exe`, u.token)).status, 400);
  const other = await makeUser();
  assert.ok([403, 404].includes((await get(`${base}pdf`, other.token)).status));

  const s = (await req('POST', '/api/docs', { token: u.token, body: { title: 'Numbers', format: 'sheet', content: JSON.stringify({ cells: { A1: 'Item', B1: 'Qty', A2: 'Pens', B2: '4', A3: 'Total', B3: '=SUM(B2:B2)' } }) } }));
  assert.ok(s.status < 300, JSON.stringify(s.data));
  const sb = `/api/docs/${s.data.doc.id}/download?format=`;
  await expectFile(`${sb}csv`, u.token, { type: /text\/csv/, ext: 'csv', contains: (b) => b.toString().includes('Total,4') });
  await expectFile(`${sb}xlsx`, u.token, { type: /spreadsheetml/, ext: 'xlsx', contains: (b) => /<f>SUM\(B2:B2\)<\/f><v>4<\/v>/.test(unzip(b)['xl/worksheets/sheet1.xml']) });
  await expectFile(`${sb}pdf`, u.token, { type: /application\/pdf/, ext: 'pdf', contains: (b) => has(b, 'Pens') });
  await expectFile(`${sb}html`, u.token, { type: /text\/html/, ext: 'html', contains: (b) => /<td dir="auto">Pens<\/td>/.test(b) });
  await expectFile(`${sb}json`, u.token, { type: /application\/json/, ext: 'json', contains: (b) => JSON.parse(b).rows[2][1] === 4 });
});

test('workspace: each artifact downloads in its own and converted formats; everything downloads as one ZIP; owner only', async () => {
  const u = await makeUser();
  const mk = async (body) => (await req('POST', '/api/workspace/artifacts', { token: u.token, body })).data.artifact;
  const doc = await mk({ title: 'Launch plan', kind: 'document', content: '# Launch\n\n- Step one' });
  const tbl = await mk({ title: 'Costs', kind: 'table', content: 'Item,Cost\nRent,500\n"A, B",2' });
  const code = await mk({ title: 'script', kind: 'code', language: 'python', content: 'print("hi")' });
  const e = (a, f) => `/api/workspace/artifacts/${a.id}/export${f ? `?format=${f}` : ''}`;
  await expectFile(e(doc), u.token, { type: /text\/markdown/, ext: 'md' });
  for (const [f, type] of [['pdf', /pdf/], ['docx', /wordprocessingml/], ['html', /text\/html/], ['txt', /text\/plain/]]) await expectFile(e(doc, f), u.token, { type, ext: f });
  await expectFile(e(tbl), u.token, { type: /text\/csv/, ext: 'csv' });
  await expectFile(e(tbl, 'xlsx'), u.token, { type: /spreadsheetml/, ext: 'xlsx', contains: (b) => /A, B/.test(unzip(b)['xl/worksheets/sheet1.xml']) && /<v>500<\/v>/.test(unzip(b)['xl/worksheets/sheet1.xml']) });
  await expectFile(e(tbl, 'json'), u.token, { type: /application\/json/, ext: 'json', contains: (b) => JSON.parse(b)[2][0] === 'A, B' });
  await expectFile(e(tbl, 'pdf'), u.token, { type: /pdf/, ext: 'pdf', contains: (b) => has(b, 'Rent') });
  await expectFile(e(code), u.token, { type: /octet-stream/, ext: 'py', contains: (b) => b.toString() === 'print("hi")' });
  await expectFile(e(code, 'pdf'), u.token, { type: /pdf/, ext: 'pdf' });
  assert.equal((await get(e(code, 'xlsx'), u.token)).status, 400);

  const z = await expectFile('/api/workspace/export.zip', u.token, { type: /application\/zip/, ext: 'zip' });
  const names = Object.keys(unzip(z)).sort();
  for (const n of ['Launch plan.md', 'Launch plan.pdf', 'Costs.csv', 'Costs.xlsx', 'script.py']) assert.ok(names.includes(n), `${n} in ${names}`);

  const other = await makeUser();
  assert.ok([403, 404].includes((await get(e(doc, 'pdf'), other.token)).status));
  assert.equal((await get('/api/workspace/export.zip', other.token)).status, 404, 'a user with no artifacts gets nothing, never someone else’s');
});
