// Connectors (API 1.14): one registry for third-party services, server-side OAuth with encrypted token storage, custom
// remote MCP servers, and per-conversation enabling. No secret ever reaches a client: OAuth client secrets and the
// encryption key are server environment variables; tokens are stored encrypted (AES-256-GCM) and never returned.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { isPublicIp } from './netguard.js';
import { HttpError } from './http.js';

// The registry. Adding a service = one entry here (+ its OAuth app credentials in the server environment).
// env: prefix of <PREFIX>_CLIENT_ID / <PREFIX>_CLIENT_SECRET. test: a cheap authenticated call proving the token works.
export const CONNECTORS = [
  { id: 'google-drive', name: 'Google Drive', description: 'Search and read your Drive files', icon: 'folder', env: 'GOOGLE_OAUTH',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', pkce: true,
    scopes: ['https://www.googleapis.com/auth/drive.readonly'], extra: { access_type: 'offline', prompt: 'consent' },
    test: { url: 'https://www.googleapis.com/drive/v3/about?fields=user', label: (j) => j.user?.emailAddress } },
  { id: 'gmail', name: 'Gmail', description: 'Search and read your email', icon: 'mail', env: 'GOOGLE_OAUTH',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', pkce: true,
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'], extra: { access_type: 'offline', prompt: 'consent' },
    test: { url: 'https://gmail.googleapis.com/gmail/v1/users/me/profile', label: (j) => j.emailAddress } },
  { id: 'google-calendar', name: 'Google Calendar', description: 'See your events and availability', icon: 'calendar', env: 'GOOGLE_OAUTH',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', pkce: true,
    scopes: ['https://www.googleapis.com/auth/calendar.readonly'], extra: { access_type: 'offline', prompt: 'consent' },
    test: { url: 'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1', label: () => 'Calendar' } },
  { id: 'github', name: 'GitHub', description: 'Repositories, issues and pull requests', icon: 'code', env: 'GITHUB_OAUTH',
    authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', pkce: false,
    scopes: ['read:user', 'repo'], test: { url: 'https://api.github.com/user', label: (j) => j.login } },
  { id: 'slack', name: 'Slack', description: 'Read channels and messages', icon: 'chat', env: 'SLACK_OAUTH',
    authorize: 'https://slack.com/oauth/v2/authorize', token: 'https://slack.com/api/oauth.v2.access', pkce: false, scopeParam: 'user_scope',
    scopes: ['channels:read', 'channels:history', 'users:read'], test: { url: 'https://slack.com/api/auth.test', label: (j) => j.team } },
];
export const connectorDef = (id) => CONNECTORS.find((c) => c.id === id) || null;
/** Overridable per connector for tests / self-hosted providers: <PREFIX>_AUTHORIZE_URL, <PREFIX>_TOKEN_URL, <PREFIX>_TEST_URL. */
export function oauthApp(def) {
  const e = process.env;
  const id = (e[`${def.env}_CLIENT_ID`] || '').trim(); const secret = (e[`${def.env}_CLIENT_SECRET`] || '').trim();
  if (!id || !secret) return null;
  return { clientId: id, clientSecret: secret, authorize: e[`${def.env}_AUTHORIZE_URL`] || def.authorize, token: e[`${def.env}_TOKEN_URL`] || def.token,
    test: e[`${def.env}_TEST_URL`] || def.test?.url };
}

// ---------------------------------------------------------------- token encryption (server key only)
function key() {
  const raw = (process.env.APPROX_CONNECTOR_KEY || '').trim();
  if (!raw) return null;
  return crypto.createHash('sha256').update(raw).digest();   // any high-entropy secret → 32-byte key
}
export const encryptionReady = () => !!key();
export function seal(plain) {
  const k = key(); if (!k) throw new HttpError(503, 'connectors_not_configured', 'Connections are not set up on this server yet (APPROX_CONNECTOR_KEY).');
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}
export function unseal(sealed) {
  if (!sealed) return null;
  const k = key(); if (!k) return null;
  const [v, iv, tag, data] = String(sealed).split('.');
  if (v !== 'v1') return null;
  const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64')); d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

// ---------------------------------------------------------------- outbound safety for custom MCP servers
export async function assertSafeUrl(raw) {
  let u; try { u = new URL(raw); } catch { throw new HttpError(400, 'invalid_url', 'Enter a valid server URL'); }
  const allowPrivate = process.env.APPROX_ALLOW_PRIVATE_CONNECTORS === '1';
  if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) throw new HttpError(400, 'https_required', 'The MCP server URL must use https://');
  if (u.username || u.password) throw new HttpError(400, 'invalid_url', 'Put credentials in the authentication fields, not in the URL');
  if (!allowPrivate) {
    const addrs = await dns.lookup(u.hostname, { all: true }).catch(() => []);
    if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) throw new HttpError(400, 'private_address', 'The MCP server must be reachable on the public internet');
  }
  return u;
}

// ---------------------------------------------------------------- MCP client (Streamable HTTP, JSON-RPC 2.0)
async function rpc(url, headers, session, body) {
  const r = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}), ...headers },
    body: JSON.stringify(body) });
  if (r.status === 401 || r.status === 403) throw new HttpError(400, 'mcp_unauthorized', `The MCP server refused the credentials (HTTP ${r.status})`);
  if (!r.ok && r.status !== 202) throw new HttpError(400, 'mcp_error', `The MCP server answered HTTP ${r.status}`);
  const sid = r.headers.get('mcp-session-id') || session;
  if (body.id === undefined) { await r.text().catch(() => ''); return { sid, result: null }; }
  const txt = await r.text();
  let msg = null;
  if ((r.headers.get('content-type') || '').includes('text/event-stream')) {
    for (const line of txt.split('\n')) if (line.startsWith('data:')) { try { const j = JSON.parse(line.slice(5).trim()); if (j.id === body.id) msg = j; } catch { /* keep-alive */ } }
  } else { try { msg = JSON.parse(txt); } catch { msg = null; } }
  if (!msg) throw new HttpError(400, 'mcp_error', 'The MCP server returned no valid JSON-RPC response');
  if (msg.error) throw new HttpError(400, 'mcp_error', `MCP error: ${String(msg.error.message || 'unknown').slice(0, 200)}`);
  return { sid, result: msg.result };
}
/** initialize → notifications/initialized → tools/list. Returns { server, tools: [{name, description}] }. */
export async function mcpTools(url, headers = {}) {
  const init = await rpc(url, headers, null, { jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Approx AI', version: '1' } } });
  await rpc(url, headers, init.sid, { jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
  const list = await rpc(url, headers, init.sid, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  return { server: init.result?.serverInfo?.name || null, tools: (list.result?.tools || []).slice(0, 100).map((t) => ({ name: String(t.name).slice(0, 80), description: String(t.description || '').slice(0, 200) })) };
}
export async function mcpCall(url, headers, name, args) {
  const init = await rpc(url, headers, null, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Approx AI', version: '1' } } });
  await rpc(url, headers, init.sid, { jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
  const r = await rpc(url, headers, init.sid, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args || {} } });
  return r.result;
}
