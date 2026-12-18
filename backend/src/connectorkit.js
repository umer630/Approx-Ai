// Shared provider plumbing for connectors: token requests (form / JSON body, client credentials in the body or as
// HTTP Basic), authenticated API calls with provider-specific headers, and the "prove the token works" call.
// Nothing here logs or returns tokens or secrets.
import { HttpError } from './http.js';

export const enc = encodeURIComponent;
export const textOf = (v, max = 20_000) => String(v ?? '').replace(/\u0000/g, '').slice(0, max);
/** API base for a connector, overridable for tests and self-hosted providers: <PREFIX>_API_URL (or <PREFIX>_<NAME>_URL). */
export const apiBase = (def, dflt, name = 'API') => (process.env[`${def.env}_${name}_URL`] || dflt).replace(/\/$/, '');

/** Stored credential of a token-mode connector: a JSON object of its fields, or a bare token string. */
export function cred(stored) {
  try { const j = JSON.parse(stored); if (j && typeof j === 'object') return j; } catch { /* bare token */ }
  return { token: String(stored || '') };
}

/** Authorization headers for a stored token (Bearer unless the connector defines its own scheme). */
export function authHeaders(def, token) {
  if (def.authHeaders) return def.authHeaders(token);
  // A personal key whose service wants it bare (Linear's lin_api_ keys) even though its sign-in tokens use Bearer.
  const p = def.personal;
  if (p?.prefix && typeof token === 'string' && token.startsWith(p.prefix)) return { authorization: `${p.scheme ?? 'Bearer'}${p.scheme === '' ? '' : ' '}${token}` };
  return { authorization: `${def.authScheme ?? 'Bearer'}${def.authScheme === '' ? '' : ' '}${token}` };
}

/**
 * Google answers 403 SERVICE_DISABLED when the API is not enabled in the Cloud project that owns the OAuth client.
 * That is a server-setup problem, not the person's permissions: say which API to enable (project number only).
 */
export function serviceDisabled(j) {
  const e = j?.error || {}; const msg = String(e.message || '');
  const off = (e.details || []).some((d) => d?.reason === 'SERVICE_DISABLED') || /has not been used in project|is disabled/i.test(msg);
  if (!off) return null;
  const api = (e.details || []).find((d) => d?.metadata?.serviceTitle)?.metadata?.serviceTitle || (/^(.+?) has not been used/.exec(msg)?.[1]) || 'This Google API';
  const project = /project (\d{4,20})/.exec(msg)?.[1];
  return new HttpError(503, 'google_api_disabled', `${api} is not enabled${project ? ` in Google Cloud project ${project}` : ''}. An administrator must enable it (Google Cloud Console → APIs & Services → Library), then try again.`);
}

function statusError(def, status, j) {
  const name = def.name || 'The service';
  if (status === 401) return new HttpError(401, 'connector_auth_expired', `${name} no longer accepts the saved sign-in. Reconnect it in Settings → Connectors.`);
  if (status === 403) { const off = serviceDisabled(j); if (off) return off; return new HttpError(403, 'connector_forbidden', `${name} refused this request with the permissions that were granted.`); }
  if (status === 404) return new HttpError(404, 'connector_not_found', `${name} could not find that item (or this account cannot see it).`);
  if (status === 429) return new HttpError(429, 'connector_rate_limited', `${name} is rate limiting requests. Try again in a minute.`);
  const detail = typeof j?.message === 'string' ? `: ${j.message.slice(0, 160)}` : typeof j?.error === 'string' ? `: ${j.error.slice(0, 80)}` : '';
  return new HttpError(502, 'connector_error', `${name} answered HTTP ${status}${detail}`);
}

/**
 * One authenticated request to a provider API. body: object → JSON. raw: true → returns text. form: URLSearchParams.
 * Throws HttpError with a plain-language message for 401/403/404/429/other failures.
 */
export async function call(def, token, url, { method = 'GET', body, headers = {}, raw = false, timeout = 20_000 } = {}) {
  const h = { accept: raw ? '*/*' : 'application/json', 'user-agent': 'Approx-AI', ...(def.apiHeaders || {}), ...(token == null ? {} : authHeaders(def, token)), ...headers };
  let payload;
  if (body instanceof URLSearchParams) { payload = body; h['content-type'] = 'application/x-www-form-urlencoded'; }
  else if (body !== undefined) { payload = typeof body === 'string' ? body : JSON.stringify(body); h['content-type'] ||= 'application/json'; }
  let r;
  try { r = await fetch(url, { method, headers: h, body: payload, signal: AbortSignal.timeout(timeout) }); }
  catch { throw new HttpError(503, 'connector_unreachable', `Could not reach ${def.name || 'the service'}. Try again later.`); }
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw statusError(def, r.status, j); }
  if (raw) return textOf(await r.text());
  if (r.status === 204) return {};
  return r.json().catch(() => ({}));
}
/** GraphQL helper (Linear, monday.com): returns data or throws with the first GraphQL error message. */
export async function gql(def, token, url, query, variables = {}) {
  const j = await call(def, token, url, { method: 'POST', body: { query, variables } });
  if (j.errors?.length) throw new HttpError(502, 'connector_error', `${def.name}: ${String(j.errors[0].message || 'query failed').slice(0, 200)}`);
  return j.data || {};
}

/**
 * The OAuth token endpoint call (authorization_code or refresh_token). def.tokenAuth 'basic' sends the client ID and
 * secret as HTTP Basic (Notion, Airtable, Zoom, Bitbucket, Figma, Canva, Pipedrive); otherwise they go in the body.
 * def.tokenFormat 'json' sends a JSON body (Notion, Atlassian). Returns { ok, status, json }.
 */
export async function tokenRequest(def, app, params) {
  const p = { ...params };
  const headers = { accept: 'application/json', 'user-agent': 'Approx-AI' };
  if (def.tokenAuth === 'basic') headers.authorization = `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`;
  else { p.client_id = app.clientId; p.client_secret = app.clientSecret; }
  let body;
  if (def.tokenFormat === 'json') { headers['content-type'] = 'application/json'; body = JSON.stringify(p); }
  else { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(p); }
  const r = await fetch(app.token, { method: 'POST', headers, body, signal: AbortSignal.timeout(15_000) });
  const json = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, json };
}
/** Access token, refresh token and lifetime from a token response (Slack user tokens live under authed_user). */
export function tokenFields(def, j) {
  const access = j.access_token || j.authed_user?.access_token || null;
  const lifetime = Number(j.expires_in || j.authed_user?.expires_in || 0) || def.defaultTtl || 0;
  return { access, refresh: j.refresh_token || j.authed_user?.refresh_token || null, expiresIn: lifetime || null, scope: j.scope || j.authed_user?.scope || null };
}

/**
 * The cheap authenticated call that proves a token works (on connect and on "Check connection").
 * Returns { ok, status, error, label }. def.test: { url | build(cred) → {url, headers}, method, body, headers, label(json) }.
 */
export async function testRequest(def, app, token) {
  const t = def.test || {};
  let url = app?.test || t.url; let extra = {};
  if (t.build) { const b = t.build(cred(token)); url = b.url; extra = b.headers || {}; }
  if (!url) return { ok: false, status: 0, error: 'needs_setup', label: null };
  const headers = { accept: 'application/json', 'user-agent': 'Approx-AI', ...(def.apiHeaders || {}), ...(t.build ? {} : authHeaders(def, token)), ...(t.headers || {}), ...extra };
  let body;
  if (t.body !== undefined) { headers['content-type'] = 'application/json'; body = typeof t.body === 'string' ? t.body : JSON.stringify(t.body); }
  let r; let j = {};
  try { r = await fetch(url, { method: t.method || 'GET', headers, body, signal: AbortSignal.timeout(15_000) }); j = await r.json().catch(() => ({})); }
  catch { return { ok: false, status: 0, error: 'unreachable', label: null }; }
  const failed = !r.ok || j.ok === false || (Array.isArray(j.errors) && j.errors.length && !j.data);
  if (failed) {
    const e = typeof j.error === 'string' ? j.error : j.error?.status || j.code || `http_${r.status}`;
    return { ok: false, status: r.status, error: /^[A-Za-z0-9_.-]{1,60}$/.test(String(e)) ? String(e).toLowerCase() : `http_${r.status}`, label: null };
  }
  let label = null;
  try { label = t.label ? String(t.label(j) ?? '').slice(0, 120) || null : null; } catch { label = null; }
  return { ok: true, status: r.status, error: null, label };
}

/**
 * Which Google APIs this connector needs are switched off in the Cloud project that owns the OAuth client.
 * def.probes: [{ api, url(def) }] — cheap read-only calls; only a 403 SERVICE_DISABLED counts as "off" (a 404 for a
 * made-up document ID still proves the API is on). → [{ api, ok: true | false | null (unreachable) }]
 */
export async function probeApis(def, token) {
  // In parallel: a suite has up to 8 APIs and each probe may wait for its timeout.
  return Promise.all((def.probes || []).map(async (p) => {
    let r;
    try { r = await fetch(p.url(def), { headers: { accept: 'application/json', 'user-agent': 'Approx-AI', ...authHeaders(def, token) }, signal: AbortSignal.timeout(12_000) }); }
    catch { return { api: p.api, ok: null }; }   // unreachable ≠ disabled: never reported as an API problem
    if (r.status === 403) { const j = await r.json().catch(() => ({})); if (serviceDisabled(j)) return { api: p.api, ok: false }; }
    else await r.body?.cancel().catch(() => {});
    return { api: p.api, ok: true, status: r.status };
  }));
}
/** Probe results → account status + the note stored in last_error ('api_disabled:Google Docs API,…'). */
export async function apiCheck(def, token) {
  const r = await probeApis(def, token);
  const off = r.filter((x) => x.ok === false).map((x) => x.api);
  return { off, status: off.length && off.length === r.length ? 'error' : 'connected', note: off.length ? `api_disabled:${off.join(',')}` : null };
}
