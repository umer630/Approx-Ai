// MCP Universe: discovery of public MCP servers through the official MCP Registry (registry.modelcontextprotocol.io),
// the admin policy for which servers people may connect, and the MCP authorization flow (OAuth 2.1: protected-resource
// metadata → authorization-server metadata → dynamic client registration → PKCE) that remote servers such as Notion,
// Linear, Atlassian, Airtable or Figma use. Nothing here returns a token or secret to a client; tokens are sealed.
//
// Trust model, stated plainly in the UI: a registry listing proves only that the publisher controls the namespace
// (a verified domain such as com.notion, or a GitHub account for io.github.*). It is NOT a review by Approx. Every
// server's tools are fetched with a real MCP handshake before it is saved, and every MCP tool asks the person before it
// runs until they choose otherwise for that tool.
import crypto from 'node:crypto';
import { HttpError } from './http.js';
import { one, run, now } from './db.js';
import { platformSetting } from './admin.js';
import { seal, unseal } from './connectors.js';

const REGISTRY = () => (process.env.MCP_REGISTRY_URL || 'https://registry.modelcontextprotocol.io').replace(/\/$/, '');
const TEMPLATE = /\{[^}]*\}/;
const b64url = (b) => Buffer.from(b).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- registry
const cache = new Map();   // key → { at, value } (10 minutes)
async function registryGet(path) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.value;
  let r;
  try { r = await fetch(`${REGISTRY()}${path}`, { headers: { accept: 'application/json', 'user-agent': 'Approx-AI' }, signal: AbortSignal.timeout(12_000) }); }
  catch { throw new HttpError(503, 'registry_unreachable', 'The MCP Registry could not be reached. Try again in a minute.'); }
  if (r.status === 404) throw new HttpError(404, 'registry_not_found', 'That server is not listed in the MCP Registry.');
  if (!r.ok) throw new HttpError(502, 'registry_error', `The MCP Registry answered HTTP ${r.status}.`);
  const value = await r.json();
  cache.set(path, { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return value;
}

/** Who published it, from the reverse-DNS namespace the registry verified (domain or GitHub account). */
export function publisherOf(name) {
  const ns = String(name || '').split('/')[0];
  const gh = /^io\.github\.(.+)$/i.exec(ns);
  if (gh) return { kind: 'github', label: `GitHub: ${gh[1]}`, domain: null };
  const parts = ns.split('.').filter(Boolean);
  const domain = parts.slice(0, 2).reverse().join('.');
  return { kind: 'domain', label: domain, domain };
}

/** Registry entry → what the directory shows. connectable: a fixed Streamable HTTP endpoint (no URL template). */
export function normalizeServer(entry) {
  const s = entry?.server || entry || {};
  const meta = entry?._meta?.['io.modelcontextprotocol.registry/official'] || {};
  const remotes = (s.remotes || []).filter((r) => r && typeof r.url === 'string');
  const http = remotes.find((r) => r.type === 'streamable-http' && !TEMPLATE.test(r.url) && (/^https:\/\//.test(r.url) || (process.env.APPROX_ALLOW_PRIVATE_CONNECTORS === '1' && /^http:\/\//.test(r.url))));
  const headers = (http?.headers || []).map((h) => ({ name: String(h.name || '').slice(0, 60), description: String(h.description || '').slice(0, 300),
    required: !!h.isRequired, secret: !!h.isSecret })).filter((h) => /^[A-Za-z0-9-]{1,60}$/.test(h.name));
  const reason = http ? null : remotes.some((r) => r.type === 'sse') ? 'Only the legacy SSE transport is offered (Approx connects with Streamable HTTP).'
    : remotes.length ? 'Its endpoint needs per-account values in the URL; add it as a custom server with your own URL.'
      : 'Runs only on a computer (local package), not as a remote server.';
  return {
    name: String(s.name || ''), title: String(s.title || s.name || '').slice(0, 120), description: String(s.description || '').slice(0, 400),
    version: String(s.version || ''), website: /^https:\/\//.test(s.websiteUrl || '') ? s.websiteUrl : null,
    repository: /^https:\/\//.test(s.repository?.url || '') ? s.repository.url : null,
    publisher: publisherOf(s.name), status: meta.status || 'active', published_at: meta.publishedAt || null,
    url: http?.url || null, connectable: !!http, unsupported_reason: reason,
    auth_hint: headers.some((h) => h.required) ? 'headers' : 'auto', headers,
    packages: (s.packages || []).map((p) => p.registryType).filter(Boolean).slice(0, 5),
  };
}

/** Search the official MCP Registry (name substring). Vendor-namespace matches first. */
export async function searchRegistry(q, cursor, limit = 30) {
  const query = String(q || '').trim().toLowerCase().replace(/[^a-z0-9 ._/-]/g, '').slice(0, 60);
  const p = new URLSearchParams({ version: 'latest', limit: String(Math.min(50, Math.max(1, limit))) });
  if (query) p.set('search', query);
  if (cursor) p.set('cursor', String(cursor).slice(0, 300));
  const j = await registryGet(`/v0.1/servers?${p}`);
  const seen = new Set(); const out = [];
  for (const e of j.servers || []) { const n = normalizeServer(e); if (!n.name || seen.has(n.name) || n.status === 'deleted') continue; seen.add(n.name); out.push(n); }
  if (query) {
    const word = query.split(/[ ./-]/)[0];
    const rank = (n) => (n.publisher.kind === 'domain' && n.publisher.domain.split('.')[0] === word ? 0 : n.name.toLowerCase().includes(query) ? 1 : 2);
    out.sort((a, b) => rank(a) - rank(b));
  }
  return { servers: out, next_cursor: j.metadata?.nextCursor || null };
}
export async function registryServer(name) {
  const n = String(name || '');
  if (!/^[A-Za-z0-9._-]{1,120}\/[A-Za-z0-9._-]{1,120}$/.test(n)) throw new HttpError(400, 'bad_name', 'Give a registry server name like com.example/server.');
  return normalizeServer(await registryGet(`/v0.1/servers/${encodeURIComponent(n)}/versions/latest`));
}

// ---------------------------------------------------------------- admin policy
// platform_settings 'mcp.policy': { mode: 'open' | 'approved_only' | 'off', approved: [names|hosts], blocked: [names|hosts] }
export async function mcpPolicy() {
  let p = {}; try { p = JSON.parse((await platformSetting('mcp.policy', '{}')) || '{}'); } catch { p = {}; }
  const list = (a) => (Array.isArray(a) ? a : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, 500);
  return { mode: ['open', 'approved_only', 'off'].includes(p.mode) ? p.mode : 'open', approved: list(p.approved), blocked: list(p.blocked) };
}
const keysOf = (url, registryName) => { let host = ''; try { host = new URL(url).host.toLowerCase(); } catch { /* checked elsewhere */ } return [host, String(registryName || '').toLowerCase()].filter(Boolean); };
/** Throws 403 when the admin policy does not allow this server. */
export async function assertMcpAllowed(url, registryName) {
  const p = await mcpPolicy(); const k = keysOf(url, registryName);
  if (p.mode === 'off') throw new HttpError(403, 'mcp_disabled', 'Connecting MCP servers has been turned off by an administrator.');
  if (k.some((x) => p.blocked.includes(x))) throw new HttpError(403, 'mcp_blocked', 'An administrator has blocked this MCP server.');
  if (p.mode === 'approved_only' && !k.some((x) => p.approved.includes(x))) throw new HttpError(403, 'mcp_not_approved', 'Only MCP servers approved by an administrator can be connected here. Ask your administrator to approve this one.');
}
export async function mcpAllowedState(url, registryName) {
  try { await assertMcpAllowed(url, registryName); return 'allowed'; } catch (e) { return e.code === 'mcp_blocked' ? 'blocked' : e.code === 'mcp_disabled' ? 'off' : 'needs_approval'; }
}

// ---------------------------------------------------------------- MCP authorization (OAuth 2.1)
async function getJson(url, safe) {
  await safe(url);
  let r; try { r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Approx-AI' }, redirect: 'error', signal: AbortSignal.timeout(10_000) }); } catch { return null; }
  if (!r.ok) return null;
  return r.json().catch(() => null);
}
/**
 * Discover how an MCP server authenticates. → { auth: 'none' } | { auth: 'oauth', resource, as: {issuer, authorization_endpoint,
 * token_endpoint, registration_endpoint, ...}, scopes } | { auth: 'unknown', status }.
 */
export async function discoverAuth(serverUrl, safe) {
  await safe(serverUrl);
  let r;
  try {
    r = await fetch(serverUrl, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'Approx-AI' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Approx AI', version: '1' } } }) });
  } catch { throw new HttpError(400, 'mcp_unreachable', 'The MCP server could not be reached.'); }
  await r.body?.cancel().catch(() => {});
  if (r.ok) return { auth: 'none' };
  if (r.status !== 401) return { auth: 'unknown', status: r.status };
  const u = new URL(serverUrl);
  const wa = r.headers.get('www-authenticate') || '';
  const rm = /resource_metadata="([^"]+)"/i.exec(wa)?.[1];
  const prmUrls = [rm, `${u.origin}/.well-known/oauth-protected-resource${u.pathname.replace(/\/$/, '')}`, `${u.origin}/.well-known/oauth-protected-resource`].filter(Boolean);
  let prm = null;
  for (const x of prmUrls) { try { if (new URL(x).protocol !== 'https:' && !process.env.APPROX_ALLOW_PRIVATE_CONNECTORS) continue; } catch { continue; } prm = await getJson(x, safe); if (prm) break; }
  const issuer = String(prm?.authorization_servers?.[0] || u.origin).replace(/\/$/, '');
  const iu = new URL(issuer); const ip = iu.pathname.replace(/\/$/, '');
  let as = null;
  for (const x of [`${iu.origin}/.well-known/oauth-authorization-server${ip}`, `${iu.origin}/.well-known/openid-configuration${ip}`, `${issuer}/.well-known/openid-configuration`]) { as = await getJson(x, safe); if (as?.authorization_endpoint && as?.token_endpoint) break; as = null; }
  if (!as) throw new HttpError(400, 'mcp_auth_unsupported', 'This MCP server requires sign-in but does not publish OAuth metadata Approx can use. Add it with a token instead.');
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) if (as[k]) await safe(as[k]);
  return { auth: 'oauth', resource: prm?.resource || serverUrl, scopes: Array.isArray(prm?.scopes_supported) ? prm.scopes_supported.slice(0, 20).map(String) : [],
    as: { issuer: as.issuer || issuer, authorization_endpoint: as.authorization_endpoint, token_endpoint: as.token_endpoint, registration_endpoint: as.registration_endpoint || null,
      methods: as.token_endpoint_auth_methods_supported || null, pkce: as.code_challenge_methods_supported || null } };
}

/** A client registration for this authorization server + redirect URI (dynamic client registration, cached). */
export async function oauthClient(as, redirectUri) {
  const key = sha256(`${as.issuer}|${redirectUri}`);
  const row = await one('SELECT client_enc FROM mcp_oauth_clients WHERE id = ?', key);
  if (row) { try { return JSON.parse(unseal(row.client_enc)); } catch { /* re-register */ } }
  if (!as.registration_endpoint) throw new HttpError(400, 'mcp_no_registration', 'This MCP server’s sign-in does not allow new apps to register automatically, so Approx cannot connect to it yet.');
  const method = Array.isArray(as.methods) && !as.methods.includes('none') ? (as.methods.includes('client_secret_post') ? 'client_secret_post' : 'client_secret_basic') : 'none';
  let r;
  try {
    r = await fetch(as.registration_endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000), headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'Approx-AI' },
      body: JSON.stringify({ client_name: 'Approx AI', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: method }) });
  } catch { throw new HttpError(502, 'mcp_registration_failed', 'Could not register Approx with this MCP server’s sign-in.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.client_id) throw new HttpError(502, 'mcp_registration_failed', `This MCP server’s sign-in refused the app registration (HTTP ${r.status}${typeof j.error === 'string' ? `: ${j.error.slice(0, 60)}` : ''}).`);
  const client = { client_id: String(j.client_id), client_secret: j.client_secret ? String(j.client_secret) : null, method: j.token_endpoint_auth_method || method };
  await run('INSERT INTO mcp_oauth_clients (id, issuer, client_enc, created_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET client_enc = excluded.client_enc', key, String(as.issuer).slice(0, 300), seal(JSON.stringify(client)), now());
  return client;
}

/** The token request (authorization_code or refresh_token) with the registered client. → token JSON or throws. */
export async function mcpTokenRequest(o, params) {
  const p = new URLSearchParams(params);
  const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': 'Approx-AI' };
  if (o.client.client_secret && o.client.method === 'client_secret_basic') headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(o.client.client_id)}:${encodeURIComponent(o.client.client_secret)}`).toString('base64')}`;
  else { p.set('client_id', o.client.client_id); if (o.client.client_secret) p.set('client_secret', o.client.client_secret); }
  if (o.resource) p.set('resource', o.resource);
  let r; try { r = await fetch(o.token_endpoint, { method: 'POST', headers, body: p, redirect: 'error', signal: AbortSignal.timeout(15_000) }); }
  catch { throw new HttpError(502, 'mcp_token_failed', 'Could not reach the MCP server’s sign-in.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new HttpError(r.status === 400 || r.status === 401 ? 401 : 502, 'mcp_token_failed', `The MCP server’s sign-in refused the request${typeof j.error === 'string' && /^[a-z_]{1,40}$/.test(j.error) ? ` (${j.error})` : ''}.`);
  return j;
}

export function pkcePair() { const verifier = b64url(crypto.randomBytes(32)); return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) }; }
export const stateHash = (s) => sha256(`mcp:${s}`);
