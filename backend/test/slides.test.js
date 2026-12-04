// Approx Slides: presentations stored as an Approx Doc format, validated on the server, exported as real PPTX and PDF.
// The export checks open the files with independent software when it is installed (python-pptx, LibreOffice,
// poppler's pdfinfo/pdftotext); a check whose tool is missing is reported as skipped, never as passed.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { req, makeUser, close, BASE } from './helpers.js';
import { normalizeDeck, slideBoxes, fitText, textWidth, deckOutline, THEMES } from '../../web/js/slides.js';
import { deckToPptx, deckToPdf, zip } from '../src/slidesexport.js';
after(close);

const A = await makeUser(); const B = await makeUser();
const as = (u) => ({ token: u.token });
const has = (cmd, args = ['--version']) => { try { execFileSync(cmd, args, { stdio: 'ignore', timeout: 60000 }); return true; } catch { return false; } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-slides-'));

// A real 2×2 RGBA PNG (one transparent pixel) and a real 8×8 JPEG.
function png() {
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])) >>> 0, 8 + data.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.from([0, 14, 159, 85, 255, 0, 0, 0, 0, 2, 0, 0, 0, 0, 255, 255, 255, 255]); // filter 0 and filter 2 (Up)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
const PNG_SRC = `data:image/png;base64,${png().toString('base64')}`;
const JPG_SRC = `data:image/jpeg;base64,${JPEG.toString('base64')}`;
const DECK = { theme: 'dark', slides: [
  { layout: 'title', title: 'Roadmap 2027', body: 'Approx product team' },
  { layout: 'content', title: 'Goals', body: '- Ship Approx Slides\n- Connectors directory\nPlain closing line' },
  { layout: 'two', title: 'Compare', body: '- Old way', body2: '- New way' },
  { layout: 'image', title: 'Logo', body: 'Transparent PNG', image: { src: PNG_SRC, alt: 'Logo' } },
  { layout: 'image', title: 'Photo', body: 'JPEG', image: { src: JPG_SRC, alt: 'Photo' } },
  { layout: 'section', title: 'Questions', body: '' },
] };

test('model: validation, unknown layouts/themes fall back, images checked by their real header', () => {
  const d = normalizeDeck(DECK);
  assert.equal(d.slides.length, 6); assert.equal(d.theme, 'dark');
  assert.deepEqual([d.slides[3].image.w, d.slides[3].image.h], [2, 2]); assert.deepEqual([d.slides[4].image.w, d.slides[4].image.h], [8, 8]);
  assert.equal(normalizeDeck({ theme: 'neon', slides: [{ layout: 'nope' }] }).theme, 'light');
  assert.equal(normalizeDeck({ slides: [{ layout: 'nope' }] }).slides[0].layout, 'content');
  assert.throws(() => normalizeDeck({ slides: [{ image: { src: 'data:image/png;base64,AAAA' } }] }), /could not be read/);
  assert.throws(() => normalizeDeck({ slides: [{ image: { src: 'data:image/svg+xml;base64,PHN2Zz4=' } }] }), /PNG or JPEG/);
  assert.throws(() => normalizeDeck({ slides: [{ image: { src: `data:image/png;base64,${JEPGasPng()}` } }] }), /could not be read/, 'type must match the bytes');
  assert.throws(() => normalizeDeck({ slides: Array.from({ length: 101 }, () => ({})) }), /at most 100/);
  assert.throws(() => normalizeDeck('{oops'), /JSON/);
  const ids = normalizeDeck({ slides: [{ id: 'a' }, { id: 'a' }] }).slides.map((s) => s.id);
  assert.notEqual(ids[0], ids[1], 'duplicate slide ids are made unique');
  assert.ok(Object.values(THEMES).every((t) => ![t.bg, t.text, t.accent].some((c) => /^(F97316|FB923C|EA580C|A855F7|8B5CF6|7C3AED)$/i.test(c))), 'brand colours only');
});
function JEPGasPng() { return JPEG.toString('base64'); }

test('layout: text shrinks to fit its box, long words wrap, bullets indent; outline for search', () => {
  const long = Array.from({ length: 40 }, (_, i) => `- Point number ${i + 1} with several words`).join('\n');
  const f = fitText(long, 840, 356, { max: 24, min: 11 });
  assert.ok(f.size < 24 && f.size >= 11);
  const short = fitText('- One\n- Two', 840, 356, { max: 24 });
  assert.equal(short.size, 24); assert.ok(short.lines[0].bullet && short.lines[0].indent > 0);
  for (const ln of fitText('x'.repeat(400), 300, 500, { max: 20, min: 20 }).lines) assert.ok(textWidth(ln.text, 20) <= 300 + 0.01, 'a very long word is broken');
  const boxes = slideBoxes(normalizeDeck(DECK).slides[3], 'dark');
  const img = boxes.find((b) => b.type === 'image');
  assert.ok(img && Math.abs(img.w - img.h) < 0.01, 'image keeps its proportions');
  assert.match(deckOutline(normalizeDeck(DECK)), /Slide 2: Goals\n- Ship Approx Slides/);
});

test('PPTX: a valid Office Open XML package that independent software opens with the right content', async (t) => {
  const buf = deckToPptx(DECK, { title: 'Roadmap' });
  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'ZIP signature');
  const file = path.join(tmp, 'deck.pptx'); fs.writeFileSync(file, buf);
  await t.test('python-pptx reads 6 slides, the text and both pictures', { skip: !has('python3', ['-c', 'import pptx']) && 'python-pptx not installed' }, () => {
    const out = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
from pptx import Presentation
p = Presentation(sys.argv[1])
print(json.dumps({"n": len(p.slides), "w": p.slide_width, "h": p.slide_height,
  "text": [[sh.text_frame.text for sh in s.shapes if sh.has_text_frame] for s in p.slides],
  "pics": sum(1 for s in p.slides for sh in s.shapes if sh.shape_type == 13)}))`, file]).toString());
    assert.equal(out.n, 6); assert.equal(out.w, 12192000); assert.equal(out.h, 6858000);
    assert.ok(out.text[0].includes('Roadmap 2027')); assert.ok(out.text[1].includes('Ship Approx Slides\nConnectors directory\nPlain closing line'));
    assert.equal(out.pics, 2);
  });
  await t.test('LibreOffice converts it to a 6-page PDF', { skip: !has('soffice') && 'LibreOffice not installed' }, () => {
    execFileSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', tmp, file], { stdio: 'ignore', timeout: 180000 });
    const info = execFileSync('pdfinfo', [path.join(tmp, 'deck.pdf')]).toString();
    assert.match(info, /Pages:\s+6/);
    assert.match(execFileSync('pdftotext', [path.join(tmp, 'deck.pdf'), '-']).toString(), /Ship Approx Slides/);
  });
});

test('PDF: one 960×540 page per slide, real text, embedded images', async (t) => {
  const buf = deckToPdf(DECK, { title: 'Roadmap' });
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  assert.equal((buf.toString('latin1').match(/\/Subtype \/Image/g) || []).length, 3, 'JPEG + PNG colour + PNG alpha mask');
  const file = path.join(tmp, 'own.pdf'); fs.writeFileSync(file, buf);
  await t.test('pdfinfo and pdftotext read it', { skip: !has('pdfinfo', ['-v']) && 'poppler not installed' }, () => {
    const info = execFileSync('pdfinfo', [file]).toString();
    assert.match(info, /Pages:\s+6/); assert.match(info, /Page size:\s+960 x 540 pts/); assert.match(info, /Title:\s+Roadmap/);
    const text = execFileSync('pdftotext', ['-layout', file, '-']).toString();
    for (const s of ['Roadmap 2027', 'Ship Approx Slides', 'Old way', 'New way', 'Questions']) assert.ok(text.includes(s), s);
  });
  await t.test('pypdf parses every page without errors', { skip: !has('python3', ['-c', 'import pypdf']) && 'pypdf not installed' }, () => {
    const n = execFileSync('python3', ['-c', 'import sys, pypdf; r = pypdf.PdfReader(sys.argv[1], strict=True); print(len(r.pages), len(r.pages[3].images))', file]).toString().trim();
    assert.equal(n, '6 1');
  });
});

test('ZIP writer: archives open with an independent unzip', { skip: !has('python3', ['-c', 'import zipfile']) && 'python3 not installed' }, () => {
  const f = path.join(tmp, 'x.zip'); fs.writeFileSync(f, zip([{ name: 'a.txt', data: 'hello' }, { name: 'dir/b.bin', data: Buffer.from([1, 2, 3]), store: true }]));
  assert.equal(execFileSync('python3', ['-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print(z.testzip(), z.read("a.txt").decode(), list(z.read("dir/b.bin")))', f]).toString().trim(), 'None hello [1, 2, 3]');
});

test('API: create, edit with versions, search by slide text, download PPTX/PDF, sharing and isolation', async () => {
  const bad = await req('POST', '/api/docs', { ...as(A), body: { title: 'Bad', format: 'slides', content: { slides: [{ image: { src: 'data:image/gif;base64,R0lGOD' } }] } } });
  assert.equal(bad.status, 400); assert.equal(bad.data.error.code, 'invalid_slides');
  const d = (await req('POST', '/api/docs', { ...as(A), body: { title: 'Roadmap deck', format: 'slides', content: DECK } })).data.doc;
  assert.equal(d.format, 'slides'); assert.equal(JSON.parse(d.content).slides.length, 6);
  const blank = (await req('POST', '/api/docs', { ...as(A), body: { title: 'Empty deck', format: 'slides' } })).data.doc;
  assert.equal(JSON.parse(blank.content).slides.length, 1, 'a new presentation starts with a title slide');
  const next = { ...DECK, slides: [...DECK.slides].reverse() };
  const e = await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { content: next, base_version: 1 } });
  assert.equal(e.status, 200); assert.equal(e.data.doc.version, 2); assert.equal(JSON.parse(e.data.doc.content).slides[0].title, 'Questions', 'reordered');
  assert.equal((await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { content: next, base_version: 1 } })).status, 200, 'no change → no conflict');
  assert.equal((await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { content: { ...next, theme: 'green' }, base_version: 1 } })).status, 409);
  assert.equal((await req('PATCH', `/api/docs/${d.id}`, { ...as(A), body: { content: '{"slides":7}' } })).status, 400);
  const found = (await req('GET', '/api/docs?section=all&q=Ship%20Approx', as(A))).data.docs.find((x) => x.id === d.id);
  assert.ok(found && found.preview === '' && /Ship Approx Slides/.test(found.snippet || ''), 'search reads slide text; no raw JSON shown');
  const dl = async (u, q = '') => { const r = await fetch(`${BASE}/api/docs/${d.id}/download${q}`, { headers: { authorization: `Bearer ${u.token}` } }); return { status: r.status, type: r.headers.get('content-type'), disp: r.headers.get('content-disposition'), buf: Buffer.from(await r.arrayBuffer()) }; };
  const pptx = await dl(A);
  assert.equal(pptx.status, 200); assert.match(pptx.type, /presentationml\.presentation/); assert.match(pptx.disp, /Roadmap%20deck\.pptx/); assert.equal(pptx.buf.readUInt32LE(0), 0x04034b50);
  const pdf = await dl(A, '?format=pdf');
  assert.equal(pdf.status, 200); assert.equal(pdf.type, 'application/pdf'); assert.match(pdf.disp, /\.pdf/); assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await dl(B)).status, 404, 'another account cannot export');
  await req('POST', `/api/docs/${d.id}/shares`, { ...as(A), body: { email: B.email, permission: 'view' } });
  assert.equal((await dl(B, '?format=pdf')).status, 200, 'a viewer can export');
  assert.equal((await req('PATCH', `/api/docs/${d.id}`, { ...as(B), body: { content: DECK } })).status, 403, 'a viewer cannot edit');
  const ai = await req('POST', '/api/docs/ai', { ...as(A), body: { action: 'summarize', document_ids: [d.id] } });
  assert.equal(ai.status, 200); assert.equal(ai.data.sources[0].title, 'Roadmap deck');
});
