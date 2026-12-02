#!/usr/bin/env node
// Approx AI — REAL production smoke test, run by the owner with their own account (no stand-ins, nothing mocked).
//
//   APPROX_EMAIL=you@example.com APPROX_PASSWORD='…' node scripts/prod-smoke.mjs
//   (optional) APPROX_BASE=https://approx-ai.vercel.app   APPROX_SMOKE_ONLY=chat,research,image,files,connectors,code
//
// The password is read from the environment only, sent only to Approx's own login endpoint, and never printed.
// Everything the test creates (chats, files, the test connector, the test code project) is deleted at the end.
import zlib from 'node:zlib';

const BASE = (process.env.APPROX_BASE || 'https://approx-ai.vercel.app').replace(/\/$/, '');
const ONLY = (process.env.APPROX_SMOKE_ONLY || 'chat,research,image,files,connectors,code').split(',').map((x) => x.trim());
const results = [];
const cleanup = [];
let token = null;

const log = (ok, name, detail = '') => { results.push({ ok, name, detail }); console.log(`${ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };
async function api(method, path, body, { raw, headers = {} } = {}) {
  const r = await fetch(BASE + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? (raw ? body : JSON.stringify(body)) : undefined, signal: AbortSignal.timeout(90_000) });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, data: ct.includes('json') ? await r.json() : ct.includes('event-stream') ? await r.text() : Buffer.from(await r.arrayBuffer()), ct };
}
const sse = (text) => text.split('\n\n').filter(Boolean).map((b) => { let event = 'message'; let data = ''; for (const l of b.split('\n')) { if (l.startsWith('event:')) event = l.slice(6).trim(); else if (l.startsWith('data:')) data += l.slice(5).trim(); } try { return { event, data: JSON.parse(data) }; } catch { return null; } }).filter(Boolean);
async function newChat() { const c = (await api('POST', '/api/chats', {})).data.chat; cleanup.push(() => api('DELETE', `/api/chats/${c.id}?purge=1`)); return c; }
async function turn(chat, body) { const t0 = Date.now(); const r = await api('POST', `/api/chats/${chat.id}/messages`, body); return { status: r.status, ev: r.ct.includes('event-stream') ? sse(r.data) : [], err: r.ct.includes('json') ? r.data : null, ms: Date.now() - t0 }; }

// ---- tiny file builders (real formats, no dependencies) ----
function crc32(buf) { let c = ~0; for (const x of buf) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; }
function zip(files) {   // stored (uncompressed) ZIP
  const parts = []; const central = []; let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const n = Buffer.from(name); const d = Buffer.from(content); const crc = crc32(d);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(d.length, 20); cd.writeUInt32LE(d.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(off, 42);
    parts.push(lh, n, d); central.push(cd, n); off += 30 + n.length + d.length;
  }
  const cdBuf = Buffer.concat(central);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cdBuf.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdBuf, e]);
}
const CT = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';
const docx = (t) => zip({ '[Content_Types].xml': CT, 'word/document.xml': `<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:body></w:document>` });
const pptx = (t) => zip({ '[Content_Types].xml': CT, 'ppt/slides/slide1.xml': `<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:sld>` });
const xlsx = (t) => zip({ '[Content_Types].xml': CT, 'xl/sharedStrings.xml': `<sst><si><t>Code</t></si><si><t>${t}</t></si></sst>`,
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData></worksheet>' });
function pdf(t) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const stream = `BT /F1 18 Tf 72 700 Td (${t}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function main() {
  const email = process.env.APPROX_EMAIL; const password = process.env.APPROX_PASSWORD;
  if (!email || !password) { console.error('Set APPROX_EMAIL and APPROX_PASSWORD (your own Approx account).'); process.exit(2); }
  console.log(`Approx production smoke test → ${BASE}\n`);
  const v = (await api('GET', '/api/version')).data;
  log(!!v?.versions, 'production reachable', `API contract ${v?.versions?.api_contract}`);
  const login = await api('POST', '/api/auth/login', { email, password, client: 'mobile' });
  token = login.data?.token;
  log(login.status === 200 && !!token, 'sign in (real Supabase account)', login.status === 200 ? `user verified: ${login.data.user.email_verified}` : `HTTP ${login.status} ${login.data?.error?.message || ''}`);
  if (!token) return;

  if (ONLY.includes('chat')) {
    const c = await newChat();
    const t = await turn(c, { content: 'Reply with exactly this text and nothing else: APPROX_SMOKE_OK', mode: 'low' });
    const done = t.ev.find((e) => e.event === 'done')?.data; const route = t.ev.find((e) => e.event === 'route')?.data;
    log(!!done && /APPROX_SMOKE_OK/.test(done.content || t.ev.filter((e) => e.event === 'delta').map((e) => e.data.text).join('')), 'chat: send + streamed answer',
      done ? `${t.ev.filter((e) => e.event === 'delta').length} chunks, model ${route?.model_name}, ${t.ms} ms` : JSON.stringify(t.err || t.ev.find((e) => e.event === 'error')?.data));
    // Stop: abort after the first chunk; the partial answer must be kept as "interrupted".
    const ctl = new AbortController(); let got = 0;
    try {
      const r = await fetch(`${BASE}/api/chats/${c.id}/messages`, { method: 'POST', signal: ctl.signal, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Write a 600-word essay about rivers.', mode: 'medium' }) });
      for await (const chunk of r.body) { if (String(Buffer.from(chunk)).includes('event: delta')) { got++; ctl.abort(); } }
    } catch { /* aborted */ }
    await new Promise((r) => setTimeout(r, 4000));
    const msgs = (await api('GET', `/api/chats/${c.id}`)).data.messages || [];
    log(got > 0 && msgs.some((m) => m.role === 'assistant' && m.status === 'interrupted'), 'chat: Stop keeps the partial answer as interrupted', `${msgs.length} messages, last status ${msgs.at(-1)?.status}`);
    const models = (await api('GET', '/api/models')).data.models || [];
    log(models.length > 0, 'models: selector list', models.filter((m) => m.in_selector).map((m) => `${m.name} (${m.status_label || m.status})`).join(', '));
  }

  if (ONLY.includes('research')) {
    for (const q of ['What causes ocean tides, and how often do high tides occur each day?', 'What is the current policy interest rate of the European Central Bank?', 'Who won the most recent FIFA World Cup and where was it held?']) {
      const c = await newChat();
      const t = await turn(c, { content: q, tool: 'research' });
      const stages = t.ev.filter((e) => e.event === 'status').map((e) => e.data.stage);
      const read = t.ev.filter((e) => e.event === 'source' && e.data.state === 'read').map((e) => e.data.url);
      const done = t.ev.find((e) => e.event === 'done')?.data;
      const hosts = [...new Set(read.map((u) => new URL(u).hostname))];
      const ok = !!done && ['browsing', 'searching', 'reading', 'writing', 'complete'].every((s) => stages.includes(s)) && read.length > 0 && /\n## Sources\n[\s\S]*\]\(https?:\/\//.test(done.content);
      log(ok, `research: "${q.slice(0, 50)}…"`, done ? `${read.length} pages read from ${hosts.join(', ')}${hosts.every((h) => h.endsWith('wikipedia.org')) ? ' (encyclopedia only — no search API key configured)' : ''}, ${t.ms} ms` : JSON.stringify(t.err || t.ev.find((e) => e.event === 'error')?.data));
    }
  }

  if (ONLY.includes('image')) {
    const c = await newChat();
    const t = await turn(c, { content: 'A watercolor painting of a green mountain lake at sunrise', tool: 'image' });
    const img = t.ev.find((e) => e.event === 'image')?.data?.file; const err = t.ev.find((e) => e.event === 'error')?.data || t.err?.error;
    if (img) {
      cleanup.push(() => api('DELETE', `/api/files/${img.id}`));
      const dl = await api('GET', `/api/files/${img.id}/download`);
      const b = dl.data; const isImg = Buffer.isBuffer(b) && (b[0] === 0x89 || (b[0] === 0xff && b[1] === 0xd8) || b.subarray(0, 4).toString() === 'RIFF');
      log(isImg && b.length > 2000, 'image: real generated image bytes', `${dl.ct}, ${b.length} bytes, ${t.ms} ms`);
    } else log(false, 'image: real generated image', err ? `${err.code}: ${err.message}` : 'no image event');
  }

  if (ONLY.includes('files')) {
    const code = `APX${Math.floor(Math.random() * 90000 + 10000)}`;
    for (const [name, buf] of [['smoke.pdf', pdf(`Project code is ${code}`)], ['smoke.docx', docx(`Project code is ${code}`)], ['smoke.xlsx', xlsx(code)], ['smoke.pptx', pptx(`Project code is ${code}`)]]) {
      const up = await api('POST', '/api/files', buf, { raw: true, headers: { 'x-filename': name, 'content-type': 'application/octet-stream' } });
      const f = up.data?.file;
      if (!f) { log(false, `files: ${name}`, `upload HTTP ${up.status} ${up.data?.error?.message || ''}`); continue; }
      cleanup.push(() => api('DELETE', `/api/files/${f.id}`));
      const c = await newChat();
      const t = await turn(c, { content: 'What is the project code in the attached file? Reply with the code only.', attachments: [f.id], mode: 'low' });
      const done = t.ev.find((e) => e.event === 'done')?.data;
      log(f.has_text && done && done.content.includes(code), `files: ${name} read and answered`, `text extracted: ${f.has_text}; answer: ${(done?.content || JSON.stringify(t.err || '')).replace(/\s+/g, ' ').slice(0, 80)}`);
    }
  }

  if (ONLY.includes('connectors')) {
    const add = await api('POST', '/api/connectors/custom', { name: 'DeepWiki (smoke test)', url: 'https://mcp.deepwiki.com/mcp', auth_mode: 'none' });
    const conn = add.data?.connector;
    log(add.status === 201 && conn?.tools?.length > 0, 'connectors: add a real MCP server + tool discovery', conn ? conn.tools.map((t) => t.name).join(', ') : `HTTP ${add.status} ${add.data?.error?.message || ''}`);
    if (conn) {
      cleanup.push(() => api('DELETE', `/api/connectors/custom/${conn.id}`));
      const c = await newChat();
      await api('PUT', `/api/chats/${c.id}/connectors`, { enabled: [`mcp:${conn.id}`] });
      const t = await turn(c, { content: 'Use the DeepWiki tools: what is the GitHub repository vercel/next.js mainly about? One sentence.' });
      const tools = t.ev.filter((e) => e.event === 'tool').map((e) => `${e.data.tool}:${e.data.state}`);
      const done = t.ev.find((e) => e.event === 'done')?.data;
      log(tools.some((x) => x.endsWith(':completed')) && !!done?.content, 'connectors: AI called the tool and answered from its result', `${tools.join(', ')} → ${(done?.content || '').slice(0, 120)}`);
    }
  }

  if (ONLY.includes('code')) {
    const p = await api('POST', '/api/workspaces/code/projects', { name: `smoke-${Date.now()}` });
    const pid = p.data?.project?.id;
    log(!!pid, 'code: open workspace (new project)', pid ? '' : `HTTP ${p.status} ${p.data?.error?.message || ''}`);
    if (pid) {
      cleanup.push(() => api('DELETE', `/api/workspaces/code/projects/${pid}`));
      const w = await api('PUT', `/api/fabbox/${pid}/file`, { path: 'hello.py', content: 'print("approx")\n' });
      const r = await api('GET', `/api/fabbox/${pid}/file?path=hello.py`);
      log(w.status === 200 && /approx/.test(JSON.stringify(r.data)), 'code: create and read a file');
      const run = await api('POST', `/api/code/${pid}/run`, { command: 'python hello.py' });
      log(run.status === 202 ? true : run.status === 501 ? null : false, 'code: run a command', run.status === 202 ? 'queued on your device' : run.data?.error?.message || `HTTP ${run.status}`);
    }
  }
}

main().catch((e) => { log(false, 'smoke test crashed', e.message); }).finally(async () => {
  for (const f of cleanup.reverse()) await f().catch(() => {});
  const fails = results.filter((r) => r.ok === false).length;
  console.log(`\n${results.filter((r) => r.ok).length} passed, ${fails} failed, ${results.filter((r) => r.ok === null).length} skipped`);
  process.exit(fails ? 1 : 0);
});
