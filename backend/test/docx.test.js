// Native Word export: documents and chats download as real .docx files (Office Open XML in a ZIP).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { req, makeUser, close, BASE } from './helpers.js';
import { markdownToDocx, markdownBody } from '../src/docxexport.js';
after(close);

/** Minimal ZIP reader for the test: name → text. */
function unzip(buf) {
  const out = {};
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8); const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26); const extra = buf.readUInt16LE(i + 28);
    const name = buf.slice(i + 30, i + 30 + nameLen).toString('utf8');
    const data = buf.slice(i + 30 + nameLen + extra, i + 30 + nameLen + extra + size);
    out[name] = (method ? zlib.inflateRawSync(data) : data).toString('utf8');
    i += 30 + nameLen + extra + size;
  }
  return out;
}

test('markdown becomes Word headings, lists, tables, safe links and right-to-left Urdu', () => {
  const md = '# Plan\n\nSome **bold** text and [site](https://example.com) and [x](javascript:alert(1)).\n\n1. one\n2. two\n\n- a\n  - b\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nیہ اردو ہے\n\n1. again';
  const files = unzip(markdownToDocx({ title: 'Plan', markdown: md }));
  for (const part of ['[Content_Types].xml', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml']) assert.ok(files[part], part);
  const doc = files['word/document.xml'];
  assert.match(doc, /w:pStyle w:val="Heading1"/);
  assert.doesNotMatch(doc, /w:val="Title"/, 'title not repeated when the first heading is the same');
  assert.match(doc, /<w:b\/>.*bold/);
  assert.match(doc, /<w:tbl>/);
  assert.match(doc, /<w:bidi\/>/, 'Urdu paragraph is right-to-left');
  const rels = files['word/_rels/document.xml.rels'];
  assert.match(rels, /https:\/\/example\.com/);
  assert.doesNotMatch(rels, /javascript/i, 'only http, https and mailto links become hyperlinks');
  // Two numbered lists → two numbering instances, each restarting at 1.
  assert.equal(markdownBody(md).numbered.length, 2);
  assert.equal((files['word/numbering.xml'].match(/startOverride/g) || []).length, 2);
  // XML special characters are escaped everywhere.
  const t = unzip(markdownToDocx({ title: 'A <b> & "c"', markdown: 'x < y & z' }));
  assert.match(t['word/document.xml'], /x &lt; y &amp; z/);
  assert.match(t['docProps/core.xml'], /A &lt;b&gt; &amp; &quot;c&quot;/);
});

test('documents and chats download as .docx; other people cannot', async () => {
  const u = await makeUser();
  const created = await req('POST', '/api/docs', { token: u.token, body: { title: 'Quarter notes', content: '## Goals\n\n- Ship the sidebar\n- Keep tests green' } });
  assert.ok(created.status < 300, JSON.stringify(created.data));
  const id = created.data.doc?.id || created.data.id;
  const r = await fetch(`${BASE}/api/docs/${id}/download?format=docx`, { headers: { Authorization: `Bearer ${u.token}` } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /wordprocessingml/);
  assert.match(r.headers.get('content-disposition'), /Quarter%20notes\.docx/);
  const doc = unzip(Buffer.from(await r.arrayBuffer()))['word/document.xml'];
  assert.match(doc, /Ship the sidebar/);
  assert.match(doc, /Quarter notes/);

  const other = await makeUser();
  const denied = await fetch(`${BASE}/api/docs/${id}/download?format=docx`, { headers: { Authorization: `Bearer ${other.token}` } });
  assert.ok([403, 404].includes(denied.status));

  const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'hello word export' } });
  const e = await fetch(`${BASE}/api/chats/${c.id}/export?format=docx`, { headers: { Authorization: `Bearer ${u.token}` } });
  assert.equal(e.status, 200);
  assert.match(unzip(Buffer.from(await e.arrayBuffer()))['word/document.xml'], /hello word export/);
});
