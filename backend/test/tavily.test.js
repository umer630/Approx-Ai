// Tavily web search through the official SDK (@tavily/core) inside Approx Research.
// MOCK: a local stand-in answers on the SDK's base URL (SEARCH_TAVILY_URL), the web pages and the answer model are
// stand-ins too. This proves Approx's integration (key handling, request, mapping, errors). The REAL Tavily check
// runs in production through GET /api/research/selftest once the key is set on the server.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, parseSse } from './helpers.js';

const KEY = 'tvly-test-only-not-a-real-key';
const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const body = async (rq) => { let b = ''; for await (const c of rq) b += c; return b; };
let mode = 'ok'; const seen = [];
const tav = await serve(async (rq, rs) => {
  const b = JSON.parse(await body(rq) || '{}');
  seen.push({ path: rq.url, auth: rq.headers.authorization, body: b });
  rs.setHeader('content-type', 'application/json');
  if (mode === 'quota') { rs.statusCode = 432; return rs.end(JSON.stringify({ detail: { error: 'This request exceeds your plan\'s set usage limit.' } })); }
  if (mode === 'badkey') { rs.statusCode = 401; return rs.end(JSON.stringify({ detail: { error: 'Unauthorized: missing or invalid API key.' } })); }
  const W = `http://127.0.0.1:${web.address().port}`;
  rs.end(JSON.stringify({ query: b.query, response_time: 0.4, request_id: 'req-1', images: [], results: [
    { title: 'Monetary policy decisions', url: `${W}/ecb`, content: 'The Governing Council decided the key interest rates.', score: 0.9, published_date: '2026-10-30' },
    { title: 'Interest rates explained', url: `${W}/rates`, content: 'How central bank rates work.', score: 0.7 },
  ] }));
});
const web = await serve(async (rq, rs) => {
  if (rq.url === '/ecb' || rq.url === '/rates') { rs.setHeader('content-type', 'text/html'); return rs.end(`<html><head><title>${rq.url === '/ecb' ? 'ECB decision' : 'Rates explained'}</title></head><body><article><p>${'The deposit facility rate is the policy rate. '.repeat(15)}</p></article></body></html>`); }
  if (rq.url.startsWith('/w/api.php')) { rs.setHeader('content-type', 'application/json'); return rs.end(JSON.stringify({ query: { search: [{ title: 'Central bank interest rate', snippet: 'policy interest rate central bank' }] } })); }
  if (rq.url.startsWith('/wiki/')) { rs.setHeader('content-type', 'text/html'); return rs.end(`<html><head><title>Central bank</title></head><body><main>${'A central bank sets the policy interest rate. '.repeat(15)}</main></body></html>`); }
  rs.statusCode = 404; rs.end('');
});
const model = await serve(async (rq, rs) => {
  await body(rq);
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  rs.setHeader('content-type', 'text/event-stream');
  rs.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'The policy rate is the deposit facility rate [1].' } }] })}\n\ndata: [DONE]\n\n`);
});
const W = `http://127.0.0.1:${web.address().port}`;
Object.assign(process.env, {
  SEARCH_PROVIDER: 'tavily', SEARCH_API_KEY: KEY, SEARCH_TAVILY_URL: `http://127.0.0.1:${tav.address().port}`,
  GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}`, APPROX_RESEARCH_ALLOW_PRIVATE: '1',
  SEARCH_DDG_URL: `${W}/x`, SEARCH_DDG_LITE_URL: `${W}/x`, SEARCH_BING_URL: `${W}/x`, SEARCH_MOJEEK_URL: `${W}/x`, SEARCH_GROUNDING_URL: `${W}/x`, SEARCH_WIKI_URL: W,
});
after(() => { tav.close(); web.close(); model.close(); close(); });

test('Tavily via the official SDK: selected, authenticated server-side, real result URLs kept, activity events, Sources', async () => {
  const u = await makeUser();
  const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
  const r = await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'What is the ECB policy interest rate?', tool: 'research' } });
  assert.equal(seen.length, 1, 'exactly one Tavily search per research question');
  assert.equal(seen[0].path, '/search'); assert.equal(seen[0].auth, `Bearer ${KEY}`);
  assert.equal(seen[0].body.search_depth ?? seen[0].body.searchDepth, 'basic', 'basic depth (1 credit)');
  const ev = parseSse(r.data);
  const stages = ev.filter((e) => e.event === 'status').map((e) => e.data.stage);
  for (const s of ['browsing', 'searching', 'found', 'reading', 'writing', 'complete']) assert.ok(stages.includes(s), `${s} in ${stages}`);
  assert.match(ev.find((e) => e.event === 'status' && e.data.stage === 'writing').data.label, /Synthesizing results from \d+ sources/);
  const done = ev.find((e) => e.event === 'done').data;
  assert.match(done.content, new RegExp(`## Sources\\n- \\[1\\] \\[ECB decision\\]\\(${W.replace(/\./g, '\\.')}/ecb\\)`));
  assert.ok(!r.data.includes(KEY), 'the key never appears in the response stream');
});

test('Tavily errors are clear and key-free; research continues with other sources; no paid fallback', async () => {
  const u = await makeUser();
  for (const [m, expect] of [['quota', /plan credit limit reached/], ['badkey', /refused the API key/]]) {
    mode = m;
    const c = (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
    const r = await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'What is a central bank policy interest rate?', tool: 'research' } });
    const ev = parseSse(r.data);
    const notice = ev.find((e) => e.event === 'status' && e.data.provider_error);
    assert.ok(notice, `${m}: the person is told web search was unavailable`); assert.match(notice.data.label, expect);
    assert.ok(ev.find((e) => e.event === 'done'), `${m}: still answered from other sources`);
    assert.ok(!r.data.includes(KEY));
  }
  mode = 'ok';
});

test('research self-test reports the configured provider; TAVILY_API_KEY alone also selects Tavily', async () => {
  const t = (await req('GET', '/api/research/selftest')).data;
  assert.deepEqual(t.search.configured, { provider: 'tavily', ok: true, error: null });
  assert.ok(t.search.providers_used.includes('tavily'));
  assert.ok(!JSON.stringify(t).includes(KEY));
  const { searchProviderInfo } = await import('../src/websearch.js');
  const saved = { p: process.env.SEARCH_PROVIDER, k: process.env.SEARCH_API_KEY };
  delete process.env.SEARCH_PROVIDER; delete process.env.SEARCH_API_KEY; process.env.TAVILY_API_KEY = KEY;
  assert.deepEqual(searchProviderInfo(), { provider: 'tavily', configured: true });
  delete process.env.TAVILY_API_KEY;
  assert.deepEqual(searchProviderInfo(), { provider: null, configured: false }, 'no key → no Tavily client (SDK keyless mode never used)');
  Object.assign(process.env, { SEARCH_PROVIDER: saved.p, SEARCH_API_KEY: saved.k });
});
