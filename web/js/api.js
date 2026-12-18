// API client shared by the main app and the developer console.
let csrf = '';
export const setCsrf = (t) => { csrf = t || ''; };
export const csrfToken = () => csrf;

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status; this.code = body?.error?.code; this.body = body;
  }
}

// Called when the server says the session is gone (401 on an account endpoint): the app signs out locally.
let sessionEnded = null;
export const onSessionEnded = (fn) => { sessionEnded = fn; };
// Maintenance Mode: the server answers 503 {error.code:'maintenance'}; the app shows its maintenance page.
let maintenance = null;
export const onMaintenance = (fn) => { maintenance = fn; };
const isAuthPath = (p) => p.startsWith('/api/auth/');
/**
 * The CSRF token belongs to the session in the cookie. If another tab signed in again (new cookie) or the page kept an
 * old token, the server answers csrf_failed: fetch the current session's token (same-origin GET — unreadable to other
 * sites) and send the request once more. → true (resynced), false (no session any more), null (could not check).
 */
async function resyncCsrf() {
  try {
    const r = await fetch('/api/auth/me', { credentials: 'same-origin', signal: AbortSignal.timeout(15_000) });
    if (r.status === 401) return false;
    if (!r.ok) return null;
    const j = await r.json(); csrf = j.csrf_token || ''; return !!csrf;
  } catch { return null; }
}
async function csrfRecovery(res, data, retried) {
  if (retried || res.status !== 403 || data?.error?.code !== 'csrf_failed') return null;
  const ok = await resyncCsrf();
  if (ok === false) { sessionEnded?.(); throw new ApiError(401, { error: { code: 'session_expired', message: 'Your session ended. Please sign in again.' } }); }
  return ok ? 'retry' : null;
}

export async function api(path, { method = 'GET', body, headers = {}, raw, _retried = false } = {}) {
  const h = { ...headers };
  if (method !== 'GET' && csrf) h['X-CSRF-Token'] = csrf;
  let payload = body;
  if (body !== undefined && !raw) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    // A timeout guarantees no request can leave a button spinning forever (uploads get longer).
    res = await fetch(path, { method, headers: h, body: payload, credentials: 'same-origin', signal: AbortSignal.timeout(raw ? 120_000 : 30_000) });
  } catch (e) {
    throw new ApiError(0, { error: { code: e.name === 'TimeoutError' ? 'timeout' : 'network_error',
      message: e.name === 'TimeoutError' ? 'Approx AI is taking too long to respond. Please try again.' : "Can't reach Approx AI. Check your internet connection and try again." } });
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    if (await csrfRecovery(res, data, _retried) === 'retry') return api(path, { method, body, headers, raw, _retried: true });
    if (res.status === 401 && !isAuthPath(path)) sessionEnded?.();
    if (res.status === 503 && data?.error?.code === 'maintenance') maintenance?.(data.error.maintenance || {});
    const friendly = res.status >= 500 && !(typeof data === 'object' && data?.error?.message)
      ? 'Approx AI is having trouble right now. Please try again in a moment.' : String(data).slice(0, 200);
    throw new ApiError(res.status, typeof data === 'object' ? data : { error: { message: friendly } });
  }
  return data;
}

/** POST that returns an SSE stream. handlers: {route, delta, done, error} */
// Observers of chat streams (the character engine): told when a stream starts, each event, and how it ended.
// An observer can never break a stream: its errors are swallowed.
const streamObservers = new Set();
export function onStreamEvent(fn) { streamObservers.add(fn); return () => streamObservers.delete(fn); }
const notify = (o) => { for (const fn of streamObservers) { try { fn(o); } catch { /* ignore */ } } };

export async function stream(path, body, handlers, signal, _retried = false) {
  notify({ type: 'start', path });
  // One key per send: if this send is retried (CSRF refresh, network drop), the server counts its usage once.
  const idem = (crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  try {
    await runStream(path, body, handlers, signal, false, idem);
    notify({ type: 'end', path });
  } catch (e) {
    notify({ type: signal?.aborted || e?.name === 'AbortError' ? 'abort' : 'error', path });
    throw e;
  }
}

async function runStream(path, body, handlers, signal, _retried, idem) {
  const res = await fetch(path, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Accept: 'text/event-stream', ...(idem ? { 'Idempotency-Key': idem } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok || !(res.headers.get('content-type') || '').includes('text/event-stream')) {
    let data = null; try { data = await res.json(); } catch { /* ignore */ }
    if (await csrfRecovery(res, data, _retried) === 'retry') return runStream(path, body, handlers, signal, true, idem);
    if (res.status === 401) sessionEnded?.();
    throw new ApiError(res.status, data);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      let ev = 'message'; let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) { const d = JSON.parse(data); notify({ type: 'event', path, ev, data: d }); handlers[ev]?.(d); }
    }
  }
}

export async function upload(file, projectId) {
  const headers = { 'X-Filename': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' };
  if (projectId) headers['X-Project-Id'] = projectId;
  return api('/api/files', { method: 'POST', body: file, headers, raw: true });
}

// ---- small stale-while-revalidate cache for read-only GETs (instant navigation; fresh data follows) ----
const CACHE = new Map(); // path → { at, value, inflight }
/**
 * cached(path, ttlMs, onFresh?) → Promise of the value. A cached value (even stale) resolves immediately; when it is
 * older than ttlMs a background refresh runs and onFresh(newValue) is called once it arrives.
 */
export function cached(path, ttlMs = 30_000, onFresh) {
  const e = CACHE.get(path);
  const refresh = () => {
    if (e?.inflight) return e.inflight;
    const p = api(path).then((v) => { CACHE.set(path, { at: Date.now(), value: v }); return v; })
      .catch((err) => { const cur = CACHE.get(path); if (cur) delete cur.inflight; throw err; });
    CACHE.set(path, { ...(e || {}), inflight: p });
    return p;
  };
  if (e && 'value' in e) {
    if (Date.now() - e.at > ttlMs) refresh().then((v) => onFresh?.(v)).catch(() => {});
    return Promise.resolve(e.value);
  }
  return refresh();
}
/** Drop cached entries whose path starts with any of the prefixes (call after a write). */
export function invalidate(...prefixes) { for (const k of [...CACHE.keys()]) if (prefixes.some((p) => k.startsWith(p))) CACHE.delete(k); }
export function clearCache() { CACHE.clear(); }
