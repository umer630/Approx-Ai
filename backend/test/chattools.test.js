// Tools inside a conversation: Research (live browsing status → answer → Sources), image generation (real bytes saved
// and attached), connector tool use (MCP tools discovered, planned by the model, executed, results fed to the answer),
// Office document text, and truthful capability statuses.
// MOCK: the model, search/web pages, image service and MCP server are local stand-ins (no open internet here).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { req, makeUser, close, parseSse, BASE } from './helpers.js';

const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const readBody = async (rq) => { let b = ''; for await (const c of rq) b += c; return b; };
let lastMessages = null;
const model = await serve(async (rq, rs) => {   // stand-in model: plans tool calls as JSON, otherwise answers from what it was given
  const b = await readBody(rq);
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  const j = JSON.parse(b); lastMessages = j.messages;
  const all = j.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  let answer;
  if (/Reply with ONLY a JSON object/.test(all)) answer = '{"calls":[{"tool_number":1,"arguments":{"city":"Lahore"}}]}';
  else if (/CONNECTED TOOL RESULTS/.test(all)) answer = `[stand-in] Weather tool says: ${/forecast: ([^"\\\n]+)/.exec(all)?.[1] || 'nothing'}`;
  else if (/RETRIEVED WEB SOURCES/.test(all)) answer = 'Tides are caused mainly by the Moon [1].';
  else if (/<attachment name="plan.docx">/.test(all)) answer = `[stand-in] The document says: ${/Budget is ([^\n<]+)/.exec(all)?.[0]}`;
  else answer = '[stand-in] plain answer';
  rs.setHeader('content-type', 'text/event-stream');
  rs.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: [DONE]\n\n`);
});
let imageMode = 'ok';
const png = (() => {   // a real 8×8 PNG
  const crc = (buf) => { let c = ~0; for (const x of buf) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(8, 0); ihdr.writeUInt32BE(8, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(8 * 25); for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) raw.set([0, 160, 80], y * 25 + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)), Buffer.alloc(1200)]);
})();
const web = await serve(async (rq, rs) => {
  const W = `http://127.0.0.1:${web.address().port}`;
  const b = await readBody(rq);
  if (rq.url.startsWith('/html/')) { rs.setHeader('content-type', 'text/html'); return rs.end(['a', 'b'].map((x) => `<a class="result__a" href="${W}/tides-${x}">Ocean tides and the Moon ${x}</a>`).join('')); }
  if (rq.url.startsWith('/tides-')) { rs.setHeader('content-type', 'text/html'); return rs.end(`<html><head><title>Tides ${rq.url.slice(-1)}</title></head><body><article><p>${'The Moon pulls the oceans. '.repeat(20)}</p></article></body></html>`); }
  if (rq.url.includes(':generateContent') && !rq.url.startsWith('/x')) {   // stand-in image service (same response shape as the real one)
    rs.setHeader('content-type', 'application/json');
    if (imageMode === 'quota') { rs.statusCode = 429; return rs.end('{"error":{"message":"quota"}}'); }
    assert.match(JSON.parse(b).contents[0].parts[0].text, /leaf|cat/i);
    return rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'A green cat.' }, { inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] }));
  }
  rs.statusCode = 404; rs.end('');
});
let mcpCalls = 0;
const mcp = await serve(async (rq, rs) => {   // stand-in remote MCP server with one tool
  const m = JSON.parse(await readBody(rq));
  if (m.method === 'tools/call') mcpCalls++;
  if (m.id === undefined) { rs.statusCode = 202; return rs.end(); }
  const result = m.method === 'initialize' ? { protocolVersion: '2025-03-26', serverInfo: { name: 'weather' }, capabilities: { tools: {} } }
    : m.method === 'tools/list' ? { tools: [{ name: 'get_forecast', description: 'Weather forecast for a city', inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }] }
      : m.method === 'tools/call' ? { content: [{ type: 'text', text: `forecast: sunny in ${m.params.arguments.city}, 31°C` }] } : {};
  rs.setHeader('content-type', 'application/json'); rs.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
});
const W = `http://127.0.0.1:${web.address().port}`;
Object.assign(process.env, {
  GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}`, IMAGE_GEN_URL: W,
  SEARCH_DDG_URL: `${W}/html/`, SEARCH_DDG_LITE_URL: `${W}/x`, SEARCH_BING_URL: `${W}/x`, SEARCH_MOJEEK_URL: `${W}/x`, SEARCH_WIKI_URL: W, SEARCH_GROUNDING_URL: `${W}/x`,
  APPROX_RESEARCH_ALLOW_PRIVATE: '1', APPROX_ALLOW_PRIVATE_CONNECTORS: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
  CONNECTOR_SELFTEST_MCP_URL: `http://127.0.0.1:${mcp.address().port}/mcp`,
});
after(() => { model.close(); web.close(); mcp.close(); close(); });
const newChat = async (u) => (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;

test('research in chat: live browsing steps from the real pipeline, streamed answer, Sources at the end, saved in history', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const r = await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'Why do ocean tides happen?', tool: 'research' } });
  const ev = parseSse(r.data);
  const kinds = ev.map((e) => (e.event === 'status' ? `status:${e.data.stage}` : e.event === 'source' ? `source:${e.data.state}` : e.event));
  for (const k of ['status:browsing', 'status:searching', 'status:found', 'status:reading', 'source:opening', 'source:read', 'status:writing', 'delta', 'status:complete', 'done']) assert.ok(kinds.includes(k), `${k} in ${kinds}`);
  assert.ok(kinds.indexOf('status:browsing') < kinds.indexOf('source:opening') && kinds.indexOf('source:read') < kinds.indexOf('delta'), kinds.join(','));
  const done = ev.find((e) => e.event === 'done').data;
  assert.equal(done.kind, 'research');
  assert.match(done.content, /Tides are caused mainly by the Moon \[1\]\.\n\n## Sources\n- \[1\] \[Tides a\]\(http:\/\/127\.0\.0\.1:\d+\/tides-a\)/);
  const saved = (await req('GET', `/api/chats/${c.id}`, { token: u.token })).data.messages;
  assert.equal(saved.at(-1).content, done.content);
});

test('image generation: detected from the request, real image saved + attached; quota failure is a clear error and rolls back', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const ev = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'Create an image of a green cat' } })).data);
  assert.equal(ev[0].event, 'status'); assert.equal(ev[0].data.stage, 'image', 'the first thing the client sees is "Generating image"');
  const img = ev.find((e) => e.event === 'image').data.file;
  const done = ev.find((e) => e.event === 'done').data;
  assert.equal(done.kind, 'image'); assert.equal(done.attachments[0].id, img.id); assert.equal(done.content, 'A green cat.');
  const dl = await fetch(`${BASE}/api/files/${img.id}/download`, { headers: { authorization: `Bearer ${u.token}` } });
  assert.equal(dl.headers.get('content-type'), 'image/png'); assert.ok(Buffer.from(await dl.arrayBuffer()).equals(png), 'the exact bytes the image service returned');
  const other = await makeUser();
  assert.equal((await fetch(`${BASE}/api/files/${img.id}/download`, { headers: { authorization: `Bearer ${other.token}` } })).status, 404);
  const saved = (await req('GET', `/api/chats/${c.id}`, { token: u.token })).data.messages;
  assert.equal(saved.at(-1).attachments[0].id, img.id, 'generated image stays in the conversation');
  imageMode = 'quota';
  const ev2 = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'Draw a picture of a cat', tool: 'image' } })).data);
  imageMode = 'ok';
  const err = ev2.find((e) => e.event === 'error').data;
  assert.equal(err.code, 'image_generation_failed'); assert.match(err.message, /usage limit/);
  assert.equal((await req('GET', `/api/chats/${c.id}`, { token: u.token })).data.messages.length, 2, 'failed request rolled back');
});

test('connector tools: enabled MCP server → tools discovered, call planned by the model, executed, result used in the answer', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const add = await req('POST', '/api/connectors/custom', { token: u.token, body: { name: 'Weather', url: `http://127.0.0.1:${mcp.address().port}/mcp`, auth_mode: 'none' } });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  // Not enabled for this chat → no tool use.
  let ev = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'Weather in Lahore?' } })).data);
  assert.ok(!ev.some((e) => e.event === 'tool'));
  await req('PUT', `/api/chats/${c.id}/connectors`, { token: u.token, body: { enabled: [`mcp:${add.data.connector.id}`] } });
  // MCP servers are third-party: by default every tool asks first (nothing runs automatically).
  ev = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'Weather in Lahore?' } })).data);
  assert.deepEqual(ev.filter((e) => e.event === 'tool').map((e) => e.data.state), ['approval_required'], 'an MCP tool never runs without approval by default');
  const listed = (await req('GET', '/api/connectors', { token: u.token })).data.custom.find((x) => x.id === add.data.connector.id);
  assert.equal(listed.tools[0].default_level, 'ask');
  // The person chooses "Always allow" for this tool → it runs.
  assert.equal((await req('PUT', '/api/tool-permissions', { token: u.token, body: { connector_key: `mcp:${add.data.connector.id}`, tool: 'get_forecast', level: 'always' } })).status, 200);
  ev = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'Weather in Lahore?' } })).data);
  const tools = ev.filter((e) => e.event === 'tool').map((e) => e.data.state);
  assert.deepEqual(tools, ['running', 'completed']);
  const done = ev.find((e) => e.event === 'done').data;
  assert.equal(done.content, '[stand-in] Weather tool says: sunny in Lahore, 31°C');
  assert.deepEqual(done.tool_calls, [{ connector: 'Weather', tool: 'get_forecast', ok: true }]);
});

test('per-tool permissions: Blocked is never offered or called; Needs approval waits for an approval, which is used once', async () => {
  const u = await makeUser(); const c = await newChat(u); const other = await makeUser();
  const add = await req('POST', '/api/connectors/custom', { token: u.token, body: { name: 'Weather', url: `http://127.0.0.1:${mcp.address().port}/mcp`, auth_mode: 'none' } });
  const key = `mcp:${add.data.connector.id}`;
  await req('PUT', `/api/chats/${c.id}/connectors`, { token: u.token, body: { enabled: [key] } });
  const set = (level, who = u, tool = 'get_forecast') => req('PUT', '/api/tool-permissions', { token: who.token, body: { connector_key: key, tool, level } });
  assert.equal((await set('sometimes')).status, 400);
  assert.equal((await set('blocked', u, 'no_such_tool')).status, 404);
  assert.equal((await set('blocked', other)).status, 404, 'another account cannot set levels on my connector');
  const send = async () => parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'Weather in Lahore?' } })).data);

  // Blocked: not offered to the planner and never executed.
  assert.equal((await set('blocked')).status, 200);
  let n0 = mcpCalls; lastMessages = null;
  let ev = await send();
  assert.equal(mcpCalls, n0, 'blocked tool was not called');
  assert.ok(!ev.some((e) => e.event === 'tool' && e.data.tool === 'get_forecast'));
  assert.equal(ev.find((e) => e.event === 'done').data.content, '[stand-in] plain answer');

  // Needs approval: an approval request instead of a call.
  await set('ask');
  n0 = mcpCalls;
  ev = await send();
  assert.equal(mcpCalls, n0, 'not called before approval');
  const pend = ev.find((e) => e.event === 'tool' && e.data.state === 'approval_required');
  assert.ok(pend?.data.approval_id, JSON.stringify(ev.filter((e) => e.event === 'tool')));
  assert.deepEqual(pend.data.args, { city: 'Lahore' });
  const list = (await req('GET', `/api/tool-approvals?chat_id=${c.id}`, { token: u.token })).data.approvals;
  assert.equal(list.length, 1); assert.equal(list[0].tool, 'get_forecast');
  assert.equal((await req('POST', `/api/tool-approvals/${pend.data.approval_id}`, { token: other.token, body: { decision: 'approve' } })).status, 404, 'only the owner approves');
  assert.equal((await req('POST', `/api/tool-approvals/${pend.data.approval_id}`, { token: u.token, body: { decision: 'approve' } })).status, 200);
  ev = await send();
  assert.equal(mcpCalls, n0 + 1, 'runs once after approval');
  assert.deepEqual(ev.filter((e) => e.event === 'tool').map((e) => e.data.state), ['running', 'completed']);
  ev = await send();
  assert.equal(mcpCalls, n0 + 1, 'the approval is used once');
  assert.ok(ev.some((e) => e.event === 'tool' && e.data.state === 'approval_required'));
  // Rejected → still not called.
  const p2 = ev.find((e) => e.event === 'tool' && e.data.state === 'approval_required').data.approval_id;
  await req('POST', `/api/tool-approvals/${p2}`, { token: u.token, body: { decision: 'reject' } });
  await send();
  assert.equal(mcpCalls, n0 + 1, 'rejected → not called');

  // Always allow: runs directly again.
  await set('always'); n0 = mcpCalls;
  ev = await send();
  assert.equal(mcpCalls, n0 + 1);
  assert.equal((await req('GET', '/api/tool-permissions', { token: u.token })).data.levels.find((x) => x.tool === 'get_forecast').level, 'always');
});

test('Office documents: text of a .docx reaches the model', async () => {
  const u = await makeUser(); const c = await newChat(u);
  // Minimal .docx (stored ZIP entry with word/document.xml).
  const xml = Buffer.from('<w:document><w:body><w:p><w:r><w:t>Budget is 4,500 USD</w:t></w:r></w:p></w:body></w:document>');
  const name = Buffer.from('word/document.xml');
  const crc = (() => { let c2 = ~0; for (const x of xml) { c2 ^= x; for (let k = 0; k < 8; k++) c2 = (c2 >>> 1) ^ (0xedb88320 & -(c2 & 1)); } return ~c2 >>> 0; })();
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(xml.length, 18); lh.writeUInt32LE(xml.length, 22); lh.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(xml.length, 20); cd.writeUInt32LE(xml.length, 24); cd.writeUInt16LE(name.length, 28);
  const body = Buffer.concat([lh, name, xml]);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(body.length, 16);
  const docx = Buffer.concat([body, cd, name, eocd]);
  const up = await fetch(`${BASE}/api/files`, { method: 'POST', headers: { authorization: `Bearer ${u.token}`, 'x-filename': 'plan.docx', 'content-type': 'application/octet-stream' }, body: docx });
  const file = (await up.json()).file;
  assert.equal(up.status, 201); assert.equal(file.has_text, true);
  const ev = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'What is the budget?', attachments: [file.id] } })).data);
  assert.equal(ev.find((e) => e.event === 'done').data.content, '[stand-in] The document says: Budget is 4,500 USD');
});

test('capabilities are truthful: image generation is Available only after its real self-test passed', async () => {
  const u = await makeUser();
  let st = (await req('GET', '/api/status', { token: u.token })).data.features.status;
  assert.equal(st.image_generation.status, 'not_verified');
  assert.equal(st.video_generation.status, 'not_verified', 'a video service is configured (server key) but no video has been made yet');
  const t = (await req('GET', '/api/image/selftest')).data;
  assert.equal(t.ok, true, JSON.stringify(t)); assert.equal(t.mime, 'image/png');
  st = (await req('GET', '/api/status', { token: u.token })).data.features.status;
  assert.equal(st.image_generation.status, 'available');
  assert.equal((await req('GET', '/api/image/selftest')).data.cached, true, 'at most one real check per 6 hours');
});

test('connector self-test: discovery → model-planned call → execution → answer; Capabilities follows the result', async () => {
  const u = await makeUser();
  assert.equal((await req('GET', '/api/status', { token: u.token })).data.features.status.connectors.status, 'not_verified');
  const t = (await req('GET', '/api/connectors/selftest')).data;
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.deepEqual(t.tools_discovered, ['get_forecast']);
  assert.equal(t.calls[0].ok, true); assert.match(t.calls[0].result_excerpt, /forecast: sunny/);
  assert.equal((await req('GET', '/api/status', { token: u.token })).data.features.status.connectors.status, 'available');
  assert.equal((await req('GET', '/api/connectors/selftest')).data.cached, true);
});
