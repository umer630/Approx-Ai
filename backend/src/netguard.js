// SSRF-safe outbound fetch for the Research module. The IP check runs inside the socket
// `lookup` hook, so the address that is validated is exactly the address connected to
// (defeats DNS-rebinding TOCTOU). Redirects are followed manually and re-validated.
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';

export function isPublicIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
    if (a === 169 && b === 254) return false;            // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0))) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::' || v === '::1') return false;
    if (v.startsWith('::ffff:')) return isPublicIp(v.slice(7));
    if (/^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v)) return false;
    if (v.startsWith('64:ff9b') || v.startsWith('2001:db8')) return false;
    return true;
  }
  return false;
}

// Tests only: APPROX_RESEARCH_ALLOW_PRIVATE=1 lets the reader reach local stand-in pages. Never set in production.
const allowPrivate = () => process.env.APPROX_RESEARCH_ALLOW_PRIVATE === '1' && process.env.NODE_ENV !== 'production';
function guardedLookup(hostname, opts, cb) {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (allowPrivate()) { if (opts && opts.all) return cb(null, addrs); return cb(null, addrs[0].address, addrs[0].family); }
    const bad = addrs.find((a) => !isPublicIp(a.address));
    if (bad || !addrs.length) return cb(Object.assign(new Error(`Blocked non-public address for ${hostname}`), { code: 'EBLOCKED' }));
    if (opts && opts.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}

export async function safeFetchText(rawUrl, { maxBytes = 1_000_000, timeoutMs = 10_000, redirects = 3, truncate = false } = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { throw new Error('Invalid URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http(s) URLs are allowed');
  if (url.username || url.password) throw new Error('Credentials in URLs are not allowed');
  if (url.port && !['80', '443'].includes(url.port) && !allowPrivate()) throw new Error('Only ports 80/443 are allowed');
  if (!allowPrivate() && net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && !isPublicIp(url.hostname.replace(/^\[|\]$/g, ''))) throw new Error('Blocked non-public address');

  const mod = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.get(url, { lookup: guardedLookup, timeout: timeoutMs, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ApproxResearch/1.1; +https://approx-ai.vercel.app)', Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9', 'Accept-Language': 'en-US,en;q=0.8' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error('Too many redirects'));
        return resolve(safeFetchText(new URL(res.headers.location, url).toString(), { maxBytes, timeoutMs, redirects: redirects - 1, truncate }));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      const ct = String(res.headers['content-type'] || '');
      if (!/text\/(html|plain)|application\/xhtml/.test(ct)) { res.resume(); return reject(new Error(`Unsupported content type ${ct}`)); }
      let size = 0;
      const chunks = [];
      let done = false;
      const finish = (truncated) => { if (done) return; done = true; resolve({ url: url.toString(), contentType: ct, truncated, body: Buffer.concat(chunks).toString('utf8') }); };
      res.on('data', (c) => {
        if (done) return;
        size += c.length;
        if (size <= maxBytes) { chunks.push(c); return; }
        if (!truncate) { req.destroy(new Error('Response too large')); return; }
        chunks.push(c.subarray(0, c.length - (size - maxBytes)));   // keep the first maxBytes (research reads the beginning)
        finish(true); req.destroy();
      });
      res.on('end', () => finish(false));
      res.on('error', (e) => { if (!done) reject(e); });
    });
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);   // after a truncated resolve this is a no-op
  });
}

/**
 * A small fetch() stand-in for calls to servers a person names (custom MCP servers and their OAuth endpoints).
 * Like safeFetchText, the address is checked inside the socket lookup, so the address validated is the one connected to
 * (a DNS answer that changes between a check and the request — "DNS rebinding" — cannot reach a private address).
 * No redirects are followed. Returns { status, ok, headers.get(), text(), json(), body.cancel() }.
 * APPROX_ALLOW_PRIVATE_CONNECTORS=1 (tests and local development only, never production) allows private addresses.
 */
export function guardedFetch(rawUrl, { method = 'GET', headers = {}, body, timeoutMs = 15_000, maxBytes = 5_000_000 } = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return Promise.reject(new Error('Invalid URL')); }
  const priv = process.env.APPROX_ALLOW_PRIVATE_CONNECTORS === '1' && process.env.NODE_ENV !== 'production';
  if (!['http:', 'https:'].includes(url.protocol) || (url.protocol === 'http:' && !priv)) return Promise.reject(new Error('Only https URLs are allowed'));
  if (url.username || url.password) return Promise.reject(new Error('Credentials in URLs are not allowed'));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!priv && net.isIP(host) && !isPublicIp(host)) return Promise.reject(new Error('Blocked non-public address'));
  const lookup = priv ? undefined : (hostname, opts, cb) => {
    dns.lookup(hostname, { all: true }, (err, addrs) => {
      if (err) return cb(err);
      if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) return cb(Object.assign(new Error(`Blocked non-public address for ${hostname}`), { code: 'EBLOCKED' }));
      if (opts && opts.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
  };
  const payload = body == null ? null : Buffer.from(typeof body === 'string' ? body : String(body));
  const mod = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(url, { method, lookup, timeout: timeoutMs, headers: { ...headers, ...(payload ? { 'content-length': payload.length } : {}) } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); return reject(new Error('Redirects are not followed')); }
      const chunks = []; let size = 0; let settled = null;
      const all = new Promise((ok, bad) => {
        res.on('data', (c) => { size += c.length; if (size > maxBytes) { req.destroy(); bad(new Error('Response too large')); } else chunks.push(c); });
        res.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
        res.on('error', bad);
      });
      all.catch(() => {});
      const h = res.headers;
      resolve({
        status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300,
        headers: { get: (k) => { const v = h[String(k).toLowerCase()]; return v == null ? null : Array.isArray(v) ? v.join(', ') : String(v); } },
        text: () => (settled ||= all),
        json: async () => JSON.parse(await (settled ||= all)),
        body: { cancel: async () => { res.resume(); req.destroy(); } },
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export function htmlToText(html) {
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '').trim();
  const text = html
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
  return { title, text };
}

const ent = (s) => String(s || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ' '; } })
  .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ' '; } })
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function meta(html, ...names) {
  for (const n of names) {
    const re = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${n}["'][^>]*>`, 'i');
    const tag = re.exec(html)?.[0];
    const c = tag && /content=["']([^"']*)["']/i.exec(tag)?.[1];
    if (c && c.trim()) return ent(c).trim();
  }
  return null;
}
function isoDate(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) || d.getFullYear() < 1990 || d.getTime() > Date.now() + 86_400_000 ? null : d.toISOString().slice(0, 10);
}
/** Readable page for research: title, site name, publication date (when the page states one) and main text. */
export function readHtml(html, url) {
  const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
  const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join(' ');
  // Only an explicitly declared PUBLICATION date counts (never a modified date or a random <time> on the page).
  const published = isoDate(meta(html, 'article:published_time', 'datePublished', 'pubdate', 'publishdate', 'date', 'dc.date', 'DC.date.issued', 'citation_publication_date'))
    || isoDate(/"datePublished"\s*:\s*"([^"]+)"/.exec(ld)?.[1]);
  const title = meta(html, 'og:title', 'twitter:title') || ent(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '').replace(/\s+/g, ' ').trim() || url;
  const site = meta(html, 'og:site_name', 'application-name') || host;
  const main = /<article[\s>][\s\S]*?<\/article>/i.exec(html)?.[0] || /<main[\s>][\s\S]*?<\/main>/i.exec(html)?.[0] || html;
  let text = ent(main.replace(/<(head|script|style|noscript|svg|nav|footer|header|aside|form|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  if (text.length < 200 && main !== html) { const alt = readHtml(html.replace(main, ''), url).text; if (alt.length > text.length) text = `${text}\n${alt}`; }   // article tag was a stub
  return { title: title.slice(0, 300), site_name: site.slice(0, 120), published, text };
}
