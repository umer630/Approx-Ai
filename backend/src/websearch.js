// Web search for Approx Research. Providers are tried in order until enough results are found:
//   1. a configured search API (SEARCH_PROVIDER = brave | tavily | serper | searxng | generic, with SEARCH_API_KEY /
//      SEARCH_API_ENDPOINT) — optional;
//   2. a keyless web search (DuckDuckGo's HTML endpoint);
//   3. grounded search through the server's existing model key (no extra key; the vendor is never shown to users);
//   4. Wikipedia's public search API (keyless, always last).
// Every result is a real URL returned by a search service; nothing is generated. Page contents are fetched separately
// by the SSRF-guarded reader in netguard.js. All keys stay on the server.
import { config } from './config.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const env = (k, d = '') => (process.env[k] || d).trim();
const decode = (s) => String(s || '')
  .replace(/<[^>]+>/g, '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();
const httpUrl = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.toString() : null; } catch { return null; } };

async function getJson(url, init = {}, ms = 8000) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(ms), headers: { 'user-agent': UA, accept: 'application/json', ...(init.headers || {}) } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// ---------------------------------------------------------------- 1. configured search API (optional)
function configuredProvider() {
  const p = env('SEARCH_PROVIDER').toLowerCase();
  const key = config.search.apiKey || env('SEARCH_API_KEY');
  if (p === 'brave' && key) return { id: 'brave', run: async (q, n) => (await getJson(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${n}`, { headers: { 'x-subscription-token': key } }))
    .web?.results?.map((x) => ({ title: x.title, url: x.url, snippet: x.description, date: x.page_age || x.age })) || [] };
  if (p === 'tavily' && key) return { id: 'tavily', run: async (q, n) => (await getJson('https://api.tavily.com/search', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ query: q, max_results: n }) }))
    .results?.map((x) => ({ title: x.title, url: x.url, snippet: x.content, date: x.published_date })) || [] };
  if (p === 'serper' && key) return { id: 'serper', run: async (q, n) => (await getJson('https://google.serper.dev/search', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ q, num: n }) }))
    .organic?.map((x) => ({ title: x.title, url: x.link, snippet: x.snippet, date: x.date })) || [] };
  if (p === 'searxng' && config.search.endpoint) return { id: 'searxng', run: async (q) => (await getJson(`${config.search.endpoint.replace(/\/$/, '')}/search?format=json&q=${encodeURIComponent(q)}`))
    .results?.map((x) => ({ title: x.title, url: x.url, snippet: x.content, date: x.publishedDate })) || [] };
  if (config.search.endpoint) return { id: 'custom', run: async (q) => (await getJson(`${config.search.endpoint}?q=${encodeURIComponent(q)}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }))
    .results?.map((x) => ({ title: x.title, url: x.url, snippet: x.snippet || x.content, date: x.date })) || [] };
  return null;
}

// ---------------------------------------------------------------- 2. keyless web search
export function parseDuckHtml(html) {
  const out = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]+class="[^"]*result__a|$)/gi;
  let m;
  while ((m = re.exec(html))) {
    let href = decode(m[1]);
    if (href.startsWith('//')) href = `https:${href}`;
    try { const u = new URL(href); if (u.hostname.endsWith('duckduckgo.com') && u.pathname === '/l/') href = u.searchParams.get('uddg') || ''; } catch { continue; }
    if (!httpUrl(href) || /duckduckgo\.com\/y\.js|[?&]ad_domain=/.test(href)) continue;   // ads / internal links
    const snip = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(m[3]);
    out.push({ title: decode(m[2]), url: httpUrl(href), snippet: snip ? decode(snip[1]) : '' });
  }
  return out;
}
const duck = { id: 'web', run: async (q) => {
  const base = env('SEARCH_DDG_URL', 'https://html.duckduckgo.com/html/');
  const r = await fetch(base, { method: 'POST', signal: AbortSignal.timeout(8000), redirect: 'follow',
    headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'accept-language': 'en-US,en;q=0.9' },
    body: new URLSearchParams({ q, kl: 'us-en' }).toString() });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const res = parseDuckHtml(await r.text());
  if (!res.length) throw new Error('no results (the search page may have asked for a challenge)');
  return res;
} };

// ---------------------------------------------------------------- 3. grounded search through the server's model key
async function resolveRedirect(u, ms = 4000) {
  try {
    const r = await fetch(u, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(ms), headers: { 'user-agent': UA } });
    const loc = r.headers.get('location'); r.body?.cancel?.().catch(() => {});
    return loc ? httpUrl(new URL(loc, u).toString()) : null;
  } catch { return null; }
}
const grounded = { id: 'grounded', available: () => !!env('GAGA_API_KEY', env('GEMINI_API_KEY')), run: async (q, n) => {
  const key = env('GAGA_API_KEY', env('GEMINI_API_KEY'));
  const base = env('SEARCH_GROUNDING_URL', 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  const model = env('SEARCH_GROUNDING_MODEL', env('GAGA_MODEL', 'gemini-flash-lite-latest'));
  const j = await getJson(`${base}/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: `Search the web for: ${q}` }] }], tools: [{ google_search: {} }] }) }, 15000);
  const chunks = (j.candidates?.[0]?.groundingMetadata?.groundingChunks || []).map((c) => c.web).filter((w) => w?.uri).slice(0, n);
  const out = await Promise.all(chunks.map(async (w) => {
    // Grounding returns redirect links; resolve each to the real page so the source shown is the publisher's URL.
    const real = /\/grounding-api-redirect\//.test(w.uri) ? await resolveRedirect(w.uri) : httpUrl(w.uri);
    return real ? { title: decode(w.title), url: real, snippet: '' } : null;
  }));
  return out.filter(Boolean);
} };

// ---------------------------------------------------------------- 4. Wikipedia (keyless)
const wiki = { id: 'wikipedia', run: async (q, n) => {
  const base = env('SEARCH_WIKI_URL', 'https://en.wikipedia.org');
  const j = await getJson(`${base}/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=${Math.min(n, 5)}&srsearch=${encodeURIComponent(q)}`,
    { headers: { 'user-agent': 'ApproxResearch/1.1 (https://approx-ai.vercel.app)' } });
  return (j.query?.search || []).map((x) => ({ title: x.title, url: `${base}/wiki/${encodeURIComponent(x.title.replace(/ /g, '_'))}`, snippet: decode(x.snippet), date: x.timestamp }));
} };

/** Search the web. Returns { results, providers_used, tried: [{provider, ok, count|error}] }. Never invents a result. */
export async function webSearch(query, { limit = 6, minResults = 3 } = {}) {
  const chain = [configuredProvider(), duck, grounded.available() ? grounded : null, wiki].filter(Boolean);
  const results = []; const seen = new Set(); const tried = []; const used = [];
  for (const p of chain) {
    if (results.length >= minResults) break;
    try {
      const got = (await p.run(query, limit)).filter((x) => x && httpUrl(x.url));
      let added = 0;
      for (const x of got) {
        const k = x.url.replace(/#.*$/, '').replace(/\/$/, '');
        if (seen.has(k) || results.length >= limit) continue;
        seen.add(k); results.push({ title: decode(x.title) || new URL(x.url).hostname, url: x.url, snippet: decode(x.snippet).slice(0, 300), date: x.date || null, provider: p.id }); added++;
      }
      tried.push({ provider: p.id, ok: true, count: got.length });
      if (added) used.push(p.id);
    } catch (e) { tried.push({ provider: p.id, ok: false, error: String(e.message || e).slice(0, 160) }); }
  }
  return { results, providers_used: used, tried };
}
export const searchConfigured = () => true;   // keyless providers are always present
