// Web search for Approx Research. Providers are tried in order until enough results are found:
//   1. a configured search API (SEARCH_PROVIDER = brave | tavily | serper | searxng | generic, with SEARCH_API_KEY /
//      SEARCH_API_ENDPOINT) — optional;
//   2. a keyless web search (DuckDuckGo's HTML endpoint);
//   3. grounded search through the server's existing model key (no extra key; the vendor is never shown to users);
//   4. Wikipedia's public search API (keyless, always last).
// Every result is a real URL returned by a search service; nothing is generated. Page contents are fetched separately
// by the SSRF-guarded reader in netguard.js. All keys stay on the server.
//
// Tavily (recommended): official SDK @tavily/core. Enabled by SEARCH_PROVIDER=tavily + SEARCH_API_KEY (the project's
// search convention) or by Tavily's standard TAVILY_API_KEY. The key is always passed explicitly, so the SDK's keyless
// mode is never used; it is never logged, returned or sent to a client. Basic search depth (1 credit per search) keeps
// within the free plan; there is no paid fallback.
import { tavily, TavilyRequestError } from '@tavily/core';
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
  if (p === 'brave' && key) return { id: 'brave', configured: true, run: async (q, n) => (await getJson(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${n}`, { headers: { 'x-subscription-token': key } }))
    .web?.results?.map((x) => ({ title: x.title, url: x.url, snippet: x.description, date: x.page_age || x.age })) || [] };
  const tk = tavilyKey();
  if (tk && (p === 'tavily' || !p)) return tavilyProvider(tk);
  if (p === 'serper' && key) return { id: 'serper', run: async (q, n) => (await getJson('https://google.serper.dev/search', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ q, num: n }) }))
    .organic?.map((x) => ({ title: x.title, url: x.link, snippet: x.snippet, date: x.date })) || [] };
  if (p === 'searxng' && config.search.endpoint) return { id: 'searxng', run: async (q) => (await getJson(`${config.search.endpoint.replace(/\/$/, '')}/search?format=json&q=${encodeURIComponent(q)}`))
    .results?.map((x) => ({ title: x.title, url: x.url, snippet: x.content, date: x.publishedDate })) || [] };
  if (config.search.endpoint) return { id: 'custom', run: async (q) => (await getJson(`${config.search.endpoint}?q=${encodeURIComponent(q)}`, { headers: key ? { authorization: `Bearer ${key}` } : {} }))
    .results?.map((x) => ({ title: x.title, url: x.url, snippet: x.snippet || x.content, date: x.date })) || [] };
  return null;
}

/** The Tavily key, from TAVILY_API_KEY or (with SEARCH_PROVIDER=tavily) SEARCH_API_KEY. Server-side only. */
function tavilyKey() {
  const p = env('SEARCH_PROVIDER').toLowerCase();
  if (p && p !== 'tavily') return '';
  return env('TAVILY_API_KEY') || (p === 'tavily' ? (config.search.apiKey || env('SEARCH_API_KEY')) : '');
}
/** Clear, key-free messages for Tavily failures (the SDK error text is not passed on). */
export function tavilyErrorMessage(e) {
  const st = e instanceof TavilyRequestError ? e.status : Number(e?.status || e?.response?.status || 0);
  if (st === 401 || st === 403) return 'web search refused the API key (check TAVILY_API_KEY / SEARCH_API_KEY)';
  if (st === 429) return 'web search rate limit reached — try again in a minute';
  if (st === 432) return 'web search plan credit limit reached (monthly quota used up)';
  if (st === 433) return 'web search pay-as-you-go spending limit reached';
  if (st >= 500) return `web search service error (HTTP ${st})`;
  if (/timed out/i.test(String(e?.message))) return 'web search did not answer within 12 seconds';
  return st ? `web search failed (HTTP ${st})` : 'web search could not be reached';
}
function tavilyProvider(apiKey) {
  // SEARCH_TAVILY_URL only points tests at a local stand-in; production uses the SDK's default endpoint.
  const client = tavily({ apiKey, ...(env('SEARCH_TAVILY_URL') ? { apiBaseURL: env('SEARCH_TAVILY_URL') } : {}), clientSource: 'approx-ai' });
  return { id: 'tavily', configured: true, run: async (q, n) => {
    let r;
    try { r = await client.search(q.slice(0, 400), { maxResults: Math.min(n, 10), searchDepth: 'basic', topic: 'general', includePublishedDate: true, timeout: 12 }); }
    catch (e) { const err = new Error(tavilyErrorMessage(e)); err.status = e?.status; throw err; }
    return (r.results || []).map((x) => ({ title: x.title, url: x.url, snippet: x.content, date: x.publishedDate || null }));
  } };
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

// Other keyless engines (each is tried only when the previous ones found too little).
async function getHtml(url, ms = 6000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), redirect: 'follow', headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.9' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
const unwrapDuck = (href) => {
  let h = decode(href); if (h.startsWith('//')) h = `https:${h}`;
  try { const u = new URL(h); if (u.hostname.endsWith('duckduckgo.com') && u.pathname === '/l/') return u.searchParams.get('uddg') || ''; } catch { return ''; }
  return h;
};
export function parseDuckLite(html) {
  const out = [];
  const re = /<a[^>]+href=["']([^"']+)["'][^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>|<a[^>]+class=['"]result-link['"][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const url = httpUrl(unwrapDuck(m[1] || m[3]));
    if (!url || /duckduckgo\.com\/y\.js|[?&]ad_domain=/.test(url)) continue;
    const after = html.slice(re.lastIndex, re.lastIndex + 2000);
    const snip = /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i.exec(after);
    out.push({ title: decode(m[2] || m[4]), url, snippet: snip ? decode(snip[1]) : '' });
  }
  return out;
}
const duckLite = { id: 'web-lite', run: async (q) => {
  const res = parseDuckLite(await getHtml(`${env('SEARCH_DDG_LITE_URL', 'https://lite.duckduckgo.com/lite/')}?q=${encodeURIComponent(q)}&kl=us-en`));
  if (!res.length) throw new Error('no results');
  return res;
} };
const unwrapBing = (href) => {
  try {
    const u = new URL(decode(href));
    if (/bing\.com$/.test(u.hostname) && u.pathname.startsWith('/ck/')) {
      const p = u.searchParams.get('u') || '';
      if (p.startsWith('a1')) return Buffer.from(p.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    }
    return u.toString();
  } catch { return ''; }
};
export function parseBing(html) {
  const out = [];
  for (const block of html.split(/<li[^>]+class="b_algo[^"]*"/i).slice(1)) {
    const a = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!a) continue;
    const url = httpUrl(unwrapBing(a[1]));
    if (!url || /bing\.com\//.test(url)) continue;
    const snip = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    out.push({ title: decode(a[2]), url, snippet: snip ? decode(snip[1]) : '' });
  }
  return out;
}
const bing = { id: 'web-b', run: async (q) => {
  const res = parseBing(await getHtml(`${env('SEARCH_BING_URL', 'https://www.bing.com/search')}?q=${encodeURIComponent(q)}&setlang=en&cc=US`));
  if (!res.length) throw new Error('no results');
  return res;
} };
export function parseMojeek(html) {
  const out = [];
  const re = /<a[^>]+class="title"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>|<a[^>]+href="([^"]+)"[^>]+class="title"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const url = httpUrl(decode(m[1] || m[3]));
    if (!url) continue;
    const snip = /<p class="s"[^>]*>([\s\S]*?)<\/p>/i.exec(html.slice(re.lastIndex, re.lastIndex + 2000));
    out.push({ title: decode(m[2] || m[4]), url, snippet: snip ? decode(snip[1]) : '' });
  }
  return out;
}
const mojeek = { id: 'web-m', run: async (q) => {
  const res = parseMojeek(await getHtml(`${env('SEARCH_MOJEEK_URL', 'https://www.mojeek.com/search')}?q=${encodeURIComponent(q)}`));
  if (!res.length) throw new Error('no results');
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
  return (j.query?.search || []).map((x) => ({ title: x.title, url: `${base}/wiki/${encodeURIComponent(x.title.replace(/ /g, '_'))}`, snippet: decode(x.snippet), date: null }));   // the API's timestamp is the LAST EDIT, not a publication date
} };

const STOP = new Set('the and for are was were with what when where which who whom whose why how does did do this that these those from into onto about over under than then there their they them have has had its it is be been being an a of to in on at by or as not can could should would will may might also any all some more most such very just your you our we i me my he she his her'.split(' '));
export const keywords = (q) => [...new Set(String(q).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w)))];
/** Share of the question's keywords that appear in a result's title, snippet or URL (0..1). */
export function relevance(r, kws) {
  if (!kws.length) return 1;
  const hay = `${r.title} ${r.snippet || ''} ${decodeURIComponent(String(r.url).replace(/%(?![0-9a-f]{2})/gi, ''))}`.toLowerCase().replace(/[_/.-]/g, ' ');
  return kws.filter((k) => hay.includes(k) || (k.length > 5 && hay.includes(k.slice(0, Math.max(5, k.length - 3))))).length / kws.length;
}

/** Search the web. Returns { results, providers_used, tried: [{provider, ok, count|error}] }. Never invents a result. */
export async function webSearch(query, { limit = 6, minResults = 3 } = {}) {
  const chain = [configuredProvider(), duck, duckLite, bing, mojeek, grounded.available() ? grounded : null, wiki].filter(Boolean);
  const t0 = Date.now();
  const results = []; const seen = new Set(); const tried = []; const used = [];
  const kws = keywords(query);
  const need = kws.length >= 4 ? 0.5 : kws.length >= 2 ? 0.5 : 0;   // off-topic results are dropped, not shown
  for (const p of chain) {
    if (results.length >= minResults) break;
    if (p !== wiki && Date.now() - t0 > 15_000) { tried.push({ provider: p.id, ok: false, error: 'skipped: search time budget used' }); continue; }
    try {
      const raw = (await p.run(query, limit + 4)).filter((x) => x && httpUrl(x.url));
      // A configured search API ranks by relevance itself; the keyword check only guards the scraped keyless engines.
      const got = p.configured ? raw : raw.filter((x) => relevance({ ...x, title: decode(x.title), snippet: decode(x.snippet) }, kws) >= need);
      let added = 0;
      for (const x of got) {
        const k = x.url.replace(/#.*$/, '').replace(/\/$/, '');
        if (seen.has(k) || results.length >= limit) continue;
        seen.add(k); results.push({ title: decode(x.title) || new URL(x.url).hostname, url: x.url, snippet: decode(x.snippet).slice(0, 300), date: x.date || null, provider: p.id }); added++;
      }
      tried.push({ provider: p.id, ok: got.length > 0, count: raw.length, relevant: got.length, ...(got.length ? {} : { error: 'no relevant results' }) });
      if (added) used.push(p.id);
    } catch (e) { tried.push({ provider: p.id, ok: false, error: String(e.message || e).slice(0, 160) }); }
  }
  const cfg = chain[0]?.configured ? tried.find((t) => t.provider === chain[0].id) : null;
  return { results, providers_used: used, tried, configured: chain[0]?.configured ? { provider: chain[0].id, ok: !!cfg?.ok, error: cfg?.ok ? null : cfg?.error || null } : null };
}
export const searchConfigured = () => true;   // keyless providers are always present
/** Which configured search API is active (no key material). */
export function searchProviderInfo() { const c = configuredProvider(); return c ? { provider: c.id, configured: true } : { provider: null, configured: false }; }
