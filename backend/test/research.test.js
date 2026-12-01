// Approx Research: web search → open and read pages → cited answer → server-built Sources section.
// MOCK: the search pages, web pages and model below are local stand-ins (this test machine has no open internet).
// They prove Approx's pipeline; the real web is checked on production with GET /api/research/selftest.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close } from './helpers.js';

const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
let duckDown = false; let lastPrompt = null;
const web = await serve(async (rq, rs) => {
  let b = ''; for await (const c of rq) b += c;
  const P = `http://127.0.0.1:${web.address().port}`;
  const u = new URL(rq.url, P);
  if (u.pathname === '/html/') {
    if (duckDown) { rs.statusCode = 202; return rs.end('<html>challenge</html>'); }
    assert.match(b, /James\+Webb/);
    rs.setHeader('content-type', 'text/html');
    return rs.end(`<div class="result"><a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=ads.example&amp;u=x">Sponsored</a></div>
      <div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`${P}/webb`)}&amp;rut=abc">James Webb Space Telescope &amp; launch</a>
        <a class="result__snippet" href="#">Launched on <b>25 December 2021</b>.</a></div>
      <div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`${P}/l2`)}">Lagrange point 2: James Webb Space Telescope orbit</a></div>
      <div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`${P}/band`)}">James (band) - Wikipedia</a></div>
      <div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`${P}/forbidden`)}">Paywalled article on the James Webb telescope launch</a></div>`);
  }
  if (u.pathname === '/w/api.php') { rs.setHeader('content-type', 'application/json'); return rs.end(JSON.stringify({ query: { search: [{ title: 'Webb page', snippet: 'The James Webb Space <span>telescope</span> orbit', timestamp: '2024-02-01T00:00:00Z' }] } })); }
  if (u.pathname === '/wiki/Webb_page') { rs.setHeader('content-type', 'text/html'); return rs.end(`<html><head><title>Webb page</title></head><body><main>${'The telescope orbits the Sun near L2. '.repeat(20)}</main></body></html>`); }
  if (u.pathname === '/webb') {
    rs.setHeader('content-type', 'text/html; charset=utf-8');
    return rs.end(`<html><head><title>JWST launch – Space Agency</title><meta property="og:site_name" content="Space Agency"><meta property="article:published_time" content="2022-01-10T08:00:00Z"></head>
      <body><nav>Home | News</nav><article><h1>JWST launch</h1><p>${'The James Webb Space Telescope launched on 25 December 2021 from Kourou on an Ariane 5 rocket. '.repeat(6)}</p></article></body></html>`);
  }
  if (u.pathname === '/l2') { rs.setHeader('content-type', 'text/html'); return rs.end(`<html><head><title>Sun–Earth L2</title></head><body><main><p>${'Webb operates in a halo orbit around the Sun–Earth L2 point, about 1.5 million km from Earth. '.repeat(5)}</p></main></body></html>`); }
  if (u.pathname === '/huge') { rs.setHeader('content-type', 'text/html'); return rs.end(`<html><head><title>Huge page</title></head><body><main><p>${'Webb has a 6.5 metre primary mirror. '.repeat(80000)}</p></main></body></html>`); }
  if (u.pathname === '/forbidden') { rs.statusCode = 403; return rs.end('no'); }
  rs.statusCode = 404; rs.end('');
});
const model = await serve(async (rq, rs) => {   // stand-in answer model: cites [1] and [2] and (wrongly) writes its own Sources list
  let b = ''; for await (const c of rq) b += c;
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  const j = JSON.parse(b); lastPrompt = j.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  const answer = 'JWST launched on 25 December 2021 [1]. It operates near the Sun–Earth L2 point [1, 2].\n\n## Sources\n1. [Made up](https://invented.example/fake)';
  rs.setHeader('content-type', 'text/event-stream');
  rs.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: [DONE]\n\n`);
});
const P = `http://127.0.0.1:${web.address().port}`;
Object.assign(process.env, {
  GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}`,
  SEARCH_DDG_URL: `${P}/html/`, SEARCH_WIKI_URL: P, SEARCH_DDG_LITE_URL: `${P}/nolite`, SEARCH_BING_URL: `${P}/nobing`, SEARCH_MOJEEK_URL: `${P}/nomojeek`, SEARCH_GROUNDING_URL: `${P}/nogrounding`, APPROX_RESEARCH_ALLOW_PRIVATE: '1',
});
after(() => { web.close(); model.close(); close(); });

test('research: searches the web, reads pages, answers from them, ends with real clickable Sources (no invented citation)', async () => {
  const u = await makeUser();
  const r = await req('POST', '/api/research', { token: u.token, body: { query: 'James Webb Space Telescope launch and orbit' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;
  assert.deepEqual(d.search.providers_used, ['web']);
  assert.equal(d.sources.length, 2, 'two pages read');
  assert.equal(d.failed.length, 1); assert.match(d.failed[0].error, /HTTP 403/);
  assert.ok(!d.sources.some((s) => /ads\.example|duckduckgo/.test(s.url)), 'ads and redirect wrappers removed');
  assert.ok(!d.sources.some((s) => s.url.endsWith('/band')) && !d.failed.some((s) => s.url.endsWith('/band')), 'off-topic result dropped before reading');
  const webb = d.sources.find((s) => s.url.endsWith('/webb'));
  assert.equal(webb.site_name, 'Space Agency'); assert.equal(webb.published, '2022-01-10'); assert.equal(webb.title, 'JWST launch – Space Agency');
  assert.match(lastPrompt, /launched on 25 December 2021 from Kourou/, 'the model was given the page text it read');
  // Sources section: last section, real URLs only, the model's invented list removed.
  assert.ok(!d.report.includes('invented.example'), 'model-written source list stripped');
  const tail = d.report.slice(d.report.lastIndexOf('## Sources'));
  assert.ok(d.report.trim().endsWith(tail.trim()) && tail.length > 20, 'Sources is the final section');
  assert.match(tail, new RegExp(`\\[1\\] \\[JWST launch – Space Agency\\]\\(${P.replace(/\./g, '\\.')}/webb\\) — Space Agency · Published 2022-01-10`));
  assert.match(tail, /\[2\] \[Sun–Earth L2\]\(http:\/\/127\.0\.0\.1:\d+\/l2\)/);
  assert.match(tail, /Could not be accessed:\*\*\n- http:\/\/127\.0\.0\.1:\d+\/forbidden — HTTP 403/);
  assert.deepEqual(d.cited, [1, 2]);
});

test('research: falls back to the next search service when the first one returns nothing; user-given URLs skip search', async () => {
  const u = await makeUser();
  duckDown = true;
  const r = await req('POST', '/api/research', { token: u.token, body: { query: 'James Webb orbit' } });
  duckDown = false;
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.search.providers_used, ['wikipedia']);
  assert.ok(r.data.search.tried.some((t) => t.step === 'web' && !t.ok));
  for (const st of ['web-lite', 'web-b', 'web-m']) assert.ok(r.data.search.tried.some((t) => t.step === st && !t.ok), st);
  assert.match(r.data.report, /## Sources[\s\S]*\/wiki\/Webb_page/);
  const r2 = await req('POST', '/api/research', { token: u.token, body: { query: 'What does this page say?', urls: [`${P}/l2`] } });
  assert.equal(r2.status, 200); assert.equal(r2.data.search, null); assert.equal(r2.data.sources[0].url, `${P}/l2`);
  // A page larger than the reading limit is read from its beginning instead of being rejected.
  const big = await req('POST', '/api/research', { token: u.token, body: { query: 'Mirror size?', urls: [`${P}/huge`] } });
  assert.equal(big.status, 200, JSON.stringify(big.data)); assert.equal(big.data.sources[0].title, 'Huge page');
  // Nothing readable → an honest error, never an answer without sources.
  const r3 = await req('POST', '/api/research', { token: u.token, body: { query: 'Unreadable', urls: [`${P}/forbidden`] } });
  assert.equal(r3.status, 422); assert.equal(r3.data.error.code, 'no_sources');
});

test('research self-test (no sign-in) runs the fixed question through the same pipeline', async () => {
  const r = await req('GET', '/api/research/selftest');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.ok(r.data.pages_read >= 1); assert.match(r.data.report, /## Sources/);
  assert.equal((await req('GET', '/api/research/selftest')).data.cached, true, 'rate limited to one real run per 10 minutes');
});
