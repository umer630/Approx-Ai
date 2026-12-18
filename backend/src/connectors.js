// Connectors (API 1.14): one registry for third-party services, server-side OAuth with encrypted token storage, custom
// remote MCP servers, and per-conversation enabling. No secret ever reaches a client: OAuth client secrets and the
// encryption key are server environment variables; tokens are stored encrypted (AES-256-GCM) and never returned.
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { isPublicIp, guardedFetch } from './netguard.js';
import { HttpError } from './http.js';
import { CONNECTORS2, SETUP2, TOOLS2, GPROBE } from './connectors2.js';
import { tokenRequest, tokenFields, serviceDisabled } from './connectorkit.js';
import { SUITE_DEFS, suiteTools } from './connectorsuites.js';

// The registry. Adding a service = one entry here (+ its OAuth app credentials in the server environment).
// env: prefix of <PREFIX>_CLIENT_ID / <PREFIX>_CLIENT_SECRET. test: a cheap authenticated call proving the token works.
export const CONNECTORS = [
  { id: 'google-drive', name: 'Google Drive', description: 'Search and read your Drive files', icon: 'folder', category: 'Google Workspace', access: ['See and download your Drive files (read only)'], env: 'GOOGLE_OAUTH',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', pkce: true, revoke: 'https://oauth2.googleapis.com/revoke',
    scopes: ['https://www.googleapis.com/auth/drive.readonly'], extra: { access_type: 'offline', prompt: 'consent' },
    test: { url: 'https://www.googleapis.com/drive/v3/about?fields=user', label: (j) => j.user?.emailAddress } },
  { id: 'gmail', name: 'Gmail', description: 'Search and read your email', icon: 'mail', category: 'Google Workspace', access: ['Read your email messages and settings (read only)', 'Cannot send, delete or change email'], env: 'GOOGLE_OAUTH',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', pkce: true, revoke: 'https://oauth2.googleapis.com/revoke',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'], extra: { access_type: 'offline', prompt: 'consent' },
    test: { url: 'https://gmail.googleapis.com/gmail/v1/users/me/profile', label: (j) => j.emailAddress } },
  { id: 'google-calendar', name: 'Google Calendar', description: 'See your events and availability', icon: 'calendar', category: 'Google Workspace', access: ['See your calendars and events (read only)', 'Cannot create or change events'], env: 'GOOGLE_OAUTH',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', pkce: true, revoke: 'https://oauth2.googleapis.com/revoke',
    scopes: ['https://www.googleapis.com/auth/calendar.readonly'], extra: { access_type: 'offline', prompt: 'consent' },
    test: { url: 'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1', label: () => 'Calendar' } },
  // Google Meet (Meet REST API v2): read-only access to the person's meeting spaces, conference records, participants
  // and transcripts. Only this scope is requested (plus the account's email to show which account is connected).
  { id: 'google-meet', name: 'Google Meet', description: 'Meeting details, participants and transcripts', icon: 'meet', category: 'Google Workspace', access: ['See your email address', 'Read meeting spaces, participants and transcripts (read only)'], env: 'GOOGLE_OAUTH',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', pkce: true, revoke: 'https://oauth2.googleapis.com/revoke',
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/meetings.space.readonly'], extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false' },
    test: { url: 'https://openidconnect.googleapis.com/v1/userinfo', label: (j) => j.email } },
  { id: 'github', name: 'GitHub', description: 'Repositories, issues and pull requests', icon: 'code', category: 'Development', access: ['See your profile', 'Read and write your repositories, issues and pull requests (GitHub has no read-only repository scope)', 'Approx asks before any change when a tool is set to Needs approval'], env: 'GITHUB_OAUTH',
    authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', pkce: false, scopeSep: ',',
    scopes: ['read:user', 'repo'], test: { url: 'https://api.github.com/user', label: (j) => j.login } },
  { id: 'slack', name: 'Slack', description: 'Read channels and messages', icon: 'chat', category: 'Communication', access: ['List public channels', 'Read messages in public channels', 'Search messages you can see', 'See people in your workspace', 'Cannot send messages'], env: 'SLACK_OAUTH',
    authorize: 'https://slack.com/oauth/v2/authorize', token: 'https://slack.com/api/oauth.v2.access', pkce: false, scopeParam: 'user_scope', scopeSep: ',',
    scopes: ['channels:read', 'channels:history', 'users:read', 'search:read'], test: { url: 'https://slack.com/api/auth.test', label: (j) => j.team } },
];
// What an administrator does to make a connector available (shown in the app; names only, never values).
export const SETUP = {
  GOOGLE_OAUTH: { provider: 'Google Cloud', console: 'https://console.cloud.google.com/apis/credentials', env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: ['Google Cloud Console → APIs & Services → enable the API for this connector (Drive, Gmail, Calendar or Meet REST API; the Google Workspace suite also needs Google Docs, Sheets, Slides, People and Tasks APIs).',
      'OAuth consent screen: add the scopes listed below; while the app is in Testing, add each person as a test user.',
      'Credentials → Create OAuth client ID → Web application → add the redirect URI shown here exactly.',
      'In Vercel → Project → Settings → Environment Variables, add the variables listed, then redeploy.'] },
  GITHUB_OAUTH: { provider: 'GitHub', console: 'https://github.com/settings/developers', env: ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: ['GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.', 'Authorization callback URL: the redirect URI shown here.', 'Generate a client secret.', 'In Vercel, add the variables listed, then redeploy.'] },
  SLACK_OAUTH: { provider: 'Slack', console: 'https://api.slack.com/apps', env: ['SLACK_OAUTH_CLIENT_ID', 'SLACK_OAUTH_CLIENT_SECRET', 'APPROX_CONNECTOR_KEY'],
    steps: ['api.slack.com/apps → Create New App → From scratch.', 'OAuth & Permissions → Redirect URLs: add the redirect URI shown here.', 'User Token Scopes: add the scopes listed below.', 'Basic Information → copy Client ID and Client Secret; in Vercel, add the variables listed, then redeploy.'] },
};
CONNECTORS.push(...CONNECTORS2, ...SUITE_DEFS);
// The Cloud APIs each original Google connector needs (checked on connect and on "Check connection").
Object.assign(connectorDefRaw('google-drive'), { probes: [GPROBE.drive] }); Object.assign(connectorDefRaw('gmail'), { probes: [GPROBE.gmail] });
Object.assign(connectorDefRaw('google-calendar'), { probes: [GPROBE.calendar] }); Object.assign(connectorDefRaw('google-meet'), { probes: [GPROBE.meet] });
function connectorDefRaw(id) { return CONNECTORS.find((c) => c.id === id); }
Object.assign(SETUP, SETUP2);
// Personal tokens: used only while the server has no sign-in app for the service (see oauthApp). Each is the service's
// own token format; Approx checks it with a real request before saving it.
const PERSONAL = {
  github: { label: 'Personal access token', pattern: '^(gh[pousr]_[A-Za-z0-9]{30,255}|github_pat_[A-Za-z0-9_]{50,255})$', url: 'https://github.com/settings/personal-access-tokens/new',
    steps: ['On GitHub open Settings, Developer settings, Personal access tokens, Fine-grained tokens.', 'Choose the repositories and give read access to Contents, Issues and Pull requests. Add write access only if you want Approx to make changes.', 'Copy the token and paste it here.'] },
  gitlab: { label: 'Personal access token', pattern: '^glpat-[A-Za-z0-9_.-]{20,200}$', url: 'https://gitlab.com/-/user_settings/personal_access_tokens',
    steps: ['In GitLab open Preferences, Access tokens, Add new token.', 'Tick read_api (or api if you want Approx to make changes).', 'Copy the token and paste it here.'] },
  notion: { label: 'Internal integration secret', pattern: '^(secret_|ntn_)[A-Za-z0-9]{30,100}$', url: 'https://www.notion.so/profile/integrations',
    steps: ['Create a new internal integration for your workspace.', 'Copy its Internal Integration Secret and paste it here.', 'In Notion, open each page Approx should see, then use the ... menu, Connections, and add the integration.'] },
  airtable: { label: 'Personal access token', pattern: '^pat[A-Za-z0-9]{10,20}\\.[A-Za-z0-9]{40,80}$', url: 'https://airtable.com/create/tokens',
    steps: ['Create a token with the scopes data.records:read and schema.bases:read (add data.records:write for changes).', 'Add the bases Approx may use.', 'Copy the token and paste it here.'] },
  asana: { label: 'Personal access token', pattern: '^[0-9]/[0-9A-Za-z:/]{30,200}$', url: 'https://app.asana.com/0/my-apps',
    steps: ['Open the Asana developer console and choose Create new token.', 'Copy the token and paste it here.'] },
  hubspot: { label: 'Private app access token', pattern: '^pat-[a-z0-9]{2,5}-[A-Za-z0-9-]{30,80}$', url: 'https://developers.hubspot.com/docs/api/private-apps',
    steps: ['In HubSpot open Settings, Integrations, Private apps, and create an app.', 'Give it read scopes for contacts, companies and deals.', 'Copy the access token and paste it here.'] },
  clickup: { label: 'Personal API token', pattern: '^pk_[0-9]{3,20}_[A-Za-z0-9]{20,60}$', url: 'https://app.clickup.com/settings/apps',
    steps: ['In ClickUp open Settings, Apps, and generate an API token.', 'Copy the token (it starts with pk_) and paste it here.'] },
  monday: { label: 'Personal API token', pattern: '^eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}$', url: 'https://developer.monday.com/api-reference/docs/authentication',
    steps: ['In monday.com open your avatar, Developers, My access tokens.', 'Copy the token and paste it here.'] },
  linear: { label: 'Personal API key', pattern: '^lin_api_[A-Za-z0-9]{30,80}$', url: 'https://linear.app/settings/account/security', prefix: 'lin_api_', scheme: '',
    steps: ['In Linear open Settings, Security and access, Personal API keys, and create a key.', 'Copy the key (it starts with lin_api_) and paste it here.'] },
};
for (const [id, p] of Object.entries(PERSONAL)) { const d = connectorDefRaw(id); if (d) d.personal = p; }

export const connectorDef = (id) => CONNECTORS.find((c) => c.id === id) || null;
/** Overridable per connector for tests / self-hosted providers: <PREFIX>_AUTHORIZE_URL, <PREFIX>_TOKEN_URL, <PREFIX>_TEST_URL. */
/** Trims an env value and drops one pair of matching surrounding quotes (a common paste mistake in dashboards). */
export function cleanEnv(v) {
  const t = String(v || '').trim();
  return t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0] ? t.slice(1, -1).trim() : t;
}
export function oauthApp(def) {
  const e = process.env;
  // Token connectors (Telegram, Trello, Shopify) use a credential the person creates at the provider: no server app.
  if (def.mode === 'token') return { mode: 'token', clientId: null, clientSecret: null, authorize: null, token: null, test: e[`${def.env}_TEST_URL`] || def.test?.url || null, revoke: null };
  const app = serverApp(def);
  // No sign-in app on this server: services that also accept a personal token (GitHub, Notion, Linear…) connect with
  // the person's own token instead. It is checked with the service before it shows as connected, and stored sealed.
  if (!app && def.personal) return { mode: 'token', personal: true, clientId: null, clientSecret: null, authorize: null, token: null, test: e[`${def.env}_TEST_URL`] || def.test?.url || null, revoke: null };
  return app;
}
function serverApp(def) {
  const e = process.env;
  let id = cleanEnv(e[`${def.env}_CLIENT_ID`]); let secret = cleanEnv(e[`${def.env}_CLIENT_SECRET`]);
  // Google services also accept the standard GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET pair (the first ID when
  // GOOGLE_CLIENT_ID lists several sign-in clients). Both values stay on the server.
  if ((!id || !secret) && def.env === 'GOOGLE_OAUTH') { id = cleanEnv(cleanEnv(e.GOOGLE_CLIENT_ID).split(',')[0]); secret = cleanEnv(e.GOOGLE_CLIENT_SECRET); }
  if (!id || !secret) return null;
  return { clientId: id, clientSecret: secret, authorize: e[`${def.env}_AUTHORIZE_URL`] || def.authorize, token: e[`${def.env}_TOKEN_URL`] || def.token,
    test: e[`${def.env}_TEST_URL`] || def.test?.url, revoke: e[`${def.env}_REVOKE_URL`] || def.revoke || null };
}
/** True when this connector connects with a credential the person pastes (always, or because no sign-in app is set up). */
export const personalMode = (def) => !!def?.personal && def.mode !== 'token' && !serverApp(def);
export const usesToken = (def) => def?.mode === 'token' || personalMode(def);
/** The credential fields the person fills in for a token connection. */
export function credentialFields(def) {
  if (def.mode === 'token') return def.fields || [];
  return def.personal ? [{ name: 'token', label: def.personal.label, secret: true, pattern: def.personal.pattern }] : [];
}
/** Redirect URI registered with the provider. Google: GOOGLE_REDIRECT_URI when set (must match the console exactly). */
export function redirectUriFor(def, publicUrl) {
  const fallback = `${String(publicUrl || '').replace(/\/$/, '')}/api/connectors/oauth/callback`;
  return def?.env === 'GOOGLE_OAUTH' && (process.env.GOOGLE_REDIRECT_URI || '').trim() ? process.env.GOOGLE_REDIRECT_URI.trim() : fallback;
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
  const r = await guardedFetch(url, { method: 'POST', timeoutMs: 15_000,   // address pinned at connect time (no DNS rebinding)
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
  return { server: init.result?.serverInfo?.name || null, tools: (list.result?.tools || []).slice(0, 100).map((t) => {
    const schema = t.inputSchema && typeof t.inputSchema === 'object' ? JSON.stringify(t.inputSchema) : '';
    const a = t.annotations && typeof t.annotations === 'object' ? t.annotations : {};
    const hints = { ...(a.readOnlyHint === true ? { read_only: true } : {}), ...(a.destructiveHint === true ? { destructive: true } : {}) };   // the server's own claims, shown, not trusted
    return { name: String(t.name).slice(0, 80), description: String(t.description || '').slice(0, 300), ...hints, ...(schema && schema.length <= 3000 ? { input_schema: JSON.parse(schema) } : {}) };
  }) };
}
export async function mcpCall(url, headers, name, args) {
  const init = await rpc(url, headers, null, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Approx AI', version: '1' } } });
  await rpc(url, headers, init.sid, { jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
  const r = await rpc(url, headers, init.sid, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args || {} } });
  return r.result;
}

/** Auth headers for a stored custom MCP server (secret decrypted on the server only). */
export function customHeaders(row) {
  const secret = row.secret_enc ? JSON.parse(unseal(row.secret_enc) || '{}') : {};
  if (row.auth_mode === 'bearer' && secret.token) return { authorization: `Bearer ${secret.token}` };
  if (row.auth_mode === 'headers' && secret.headers) return secret.headers;
  if (row.auth_mode === 'oauth' && secret.access) return { authorization: `Bearer ${secret.access}` };
  return {};
}
/**
 * Like customHeaders, but an MCP sign-in (auth_mode 'oauth') whose access token has expired (or expires within a
 * minute) is refreshed first with its refresh token; the new tokens are sealed back into the row.
 */
export async function customAuthHeaders(row) {
  if (row.auth_mode !== 'oauth') return customHeaders(row);
  const secret = row.secret_enc ? JSON.parse(unseal(row.secret_enc) || '{}') : {};
  if (secret.access && (!secret.expires_at || secret.expires_at > Date.now() + 60_000)) return { authorization: `Bearer ${secret.access}` };
  if (!secret.refresh) throw new HttpError(401, 'mcp_reauth_required', `${row.name}: the sign-in has expired. Sign in again in Settings → Connectors.`);
  const { mcpTokenRequest } = await import('./mcpuniverse.js');
  let j;
  try { j = await mcpTokenRequest(secret.oauth, { grant_type: 'refresh_token', refresh_token: secret.refresh }); }
  catch { throw new HttpError(401, 'mcp_reauth_required', `${row.name}: the sign-in could not be renewed. Sign in again in Settings → Connectors.`); }
  const next = { ...secret, access: j.access_token, refresh: j.refresh_token || secret.refresh, expires_at: j.expires_in ? Date.now() + Number(j.expires_in) * 1000 : null };
  const { run: dbRun } = await import('./db.js');
  await dbRun('UPDATE custom_connectors SET secret_enc = ? WHERE id = ?', seal(JSON.stringify(next)), row.id);
  row.secret_enc = seal(JSON.stringify(next));
  return { authorization: `Bearer ${next.access}` };
}

// ---------------------------------------------------------------- built-in tools of the OAuth connectors
// Read-only calls made with the person's own stored token. API bases are overridable for tests: <PREFIX>_API_URL.
const apiBase = (def, dflt) => (process.env[`${def.env}_API_URL`] || dflt).replace(/\/$/, '');
async function getJsonAuth(url, token, extra = {}) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'Approx-AI', ...extra } });
  if (r.status === 401) throw new HttpError(401, 'connector_auth_expired', 'The connection has expired or was revoked. Reconnect the service in Settings → Connectors.');
  if (r.status === 403) throw serviceDisabled(await r.json().catch(() => ({}))) || new HttpError(403, 'connector_forbidden', 'The service refused this request with the permissions that were granted.');
  if (!r.ok) throw new HttpError(502, 'connector_error', `The service answered HTTP ${r.status}`);
  return r.json();
}
const repoPath = (r) => { const v = String(r || ''); if (!/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(v)) throw new HttpError(400, 'bad_repo', 'Give the repository as owner/name.'); return v; };
const isoOr = (v, days = 0) => { const d = v ? new Date(v) : new Date(Date.now() + days * 86_400_000); return Number.isNaN(d.getTime()) ? new Date(Date.now() + days * 86_400_000).toISOString() : d.toISOString(); };
const q1 = (s) => String(s || '').replace(/[\\']/g, ' ').slice(0, 200);
const enc = encodeURIComponent;
const textOf = (buf, max = 20_000) => String(buf).replace(/\u0000/g, '').slice(0, max);
async function getTextAuth(url, token) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { authorization: `Bearer ${token}`, 'user-agent': 'Approx-AI' } });
  if (r.status === 401) throw new HttpError(401, 'connector_auth_expired', 'The connection has expired or was revoked. Reconnect the service in Settings → Connectors.');
  if (r.status === 403) throw serviceDisabled(await r.json().catch(() => ({}))) || new HttpError(403, 'connector_forbidden', 'The service refused this request with the permissions that were granted.');
  if (!r.ok) throw new HttpError(502, 'connector_error', `The service answered HTTP ${r.status}`);
  return textOf(await r.text());
}
const slackOk = (j) => { if (j.ok === false) throw new HttpError(502, 'connector_error', `Slack: ${j.error}`); return j; };
const gmHeaders = (d) => Object.fromEntries((d.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
function gmBody(part) {   // plain text of a Gmail message (text/plain preferred)
  if (!part) return '';
  if (part.mimeType === 'text/plain' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8');
  for (const p of part.parts || []) { const t = gmBody(p); if (t) return t; }
  if (part.mimeType === 'text/html' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  return '';
}
// Read-only tools run under the person's tool level (default Always allow). Tools with write: true change something
// at the provider: they default to Needs approval and never run when Blocked. Nothing here sends email or messages,
// pushes, merges or deploys.
export const BUILTIN_TOOLS = {
  github: [
    { name: 'list_my_repositories', description: 'List the repositories of the connected GitHub account (most recently updated first).', input_schema: { type: 'object', properties: {} },
      run: async (def, tok) => (await getJsonAuth(`${apiBase(def, 'https://api.github.com')}/user/repos?sort=updated&per_page=20`, tok)).map((x) => ({ name: x.full_name, private: x.private, description: x.description, url: x.html_url, updated_at: x.updated_at })) },
    { name: 'search_issues', description: 'Search GitHub issues and pull requests (GitHub search syntax).', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run: async (def, tok, a) => (await getJsonAuth(`${apiBase(def, 'https://api.github.com')}/search/issues?per_page=10&q=${enc(String(a.query || '').slice(0, 256))}`, tok)).items?.map((x) => ({ title: x.title, state: x.state, url: x.html_url, repo: x.repository_url?.split('/repos/')[1], number: x.number, pull_request: !!x.pull_request })) || [] },
    { name: 'read_issue', description: 'Read one issue or pull request with its comments. Arguments: repo (owner/name), number.', input_schema: { type: 'object', properties: { repo: { type: 'string' }, number: { type: 'integer' } }, required: ['repo', 'number'] },
      run: async (def, tok, a) => {
        const base = `${apiBase(def, 'https://api.github.com')}/repos/${repoPath(a.repo)}/issues/${Number(a.number) | 0}`;
        const [i, cs] = await Promise.all([getJsonAuth(base, tok), getJsonAuth(`${base}/comments?per_page=20`, tok)]);
        return { title: i.title, state: i.state, author: i.user?.login, body: textOf(i.body || '', 6000), url: i.html_url, pull_request: !!i.pull_request, comments: cs.map((c) => ({ author: c.user?.login, body: textOf(c.body || '', 1500), at: c.created_at })) };
      } },
    { name: 'list_pull_requests', description: 'List open pull requests of a repository. Arguments: repo (owner/name).', input_schema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'] },
      run: async (def, tok, a) => (await getJsonAuth(`${apiBase(def, 'https://api.github.com')}/repos/${repoPath(a.repo)}/pulls?state=open&per_page=20`, tok)).map((x) => ({ number: x.number, title: x.title, author: x.user?.login, head: x.head?.ref, base: x.base?.ref, url: x.html_url, draft: x.draft })) },
    { name: 'read_file', description: 'Read a text file from a repository. Arguments: repo (owner/name), path, ref (optional branch).', input_schema: { type: 'object', properties: { repo: { type: 'string' }, path: { type: 'string' }, ref: { type: 'string' } }, required: ['repo', 'path'] },
      run: async (def, tok, a) => {
        const j = await getJsonAuth(`${apiBase(def, 'https://api.github.com')}/repos/${repoPath(a.repo)}/contents/${String(a.path || '').split('/').map(enc).join('/')}${a.ref ? `?ref=${enc(a.ref)}` : ''}`, tok);
        if (Array.isArray(j)) return { directory: true, entries: j.map((f) => `${f.name}${f.type === 'dir' ? '/' : ''}`) };
        if (j.size > 400_000) return { path: j.path, too_large: true, size: j.size };
        return { path: j.path, size: j.size, content: textOf(Buffer.from(j.content || '', 'base64').toString('utf8')) };
      } },
    { name: 'create_branch', write: true, description: 'Create a new branch in a repository from its default branch (or from "from"). Arguments: repo (owner/name), branch, from (optional). Does not commit, push or merge.', input_schema: { type: 'object', properties: { repo: { type: 'string' }, branch: { type: 'string' }, from: { type: 'string' } }, required: ['repo', 'branch'] },
      run: async (def, tok, a) => {
        const base = apiBase(def, 'https://api.github.com'); const repo = repoPath(a.repo);
        const branch = String(a.branch || ''); if (!/^[A-Za-z0-9._/-]{1,100}$/.test(branch) || branch.includes('..')) throw new HttpError(400, 'bad_branch', 'That is not a valid branch name.');
        const from = a.from || (await getJsonAuth(`${base}/repos/${repo}`, tok)).default_branch;
        const ref = await getJsonAuth(`${base}/repos/${repo}/git/ref/heads/${enc(from)}`, tok);
        const r = await fetch(`${base}/repos/${repo}/git/refs`, { method: 'POST', signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${tok}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'Approx-AI' },
          body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: ref.object.sha }) });
        if (r.status === 422) return { created: false, reason: 'A branch with this name already exists.' };
        if (!r.ok) throw new HttpError(502, 'connector_error', `GitHub answered HTTP ${r.status}`);
        return { created: true, branch, from, url: `https://github.com/${repo}/tree/${branch}` };
      } },
  ],
  'google-drive': [
    { name: 'search_files', description: 'Search the connected Google Drive by words in file names or contents.', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run: async (def, tok, a) => (await getJsonAuth(`${apiBase(def, 'https://www.googleapis.com')}/drive/v3/files?pageSize=10&fields=files(id,name,mimeType,modifiedTime,webViewLink,owners(displayName),size)&q=${enc(`fullText contains '${q1(a.query)}' and trashed = false`)}`, tok)).files || [] },
    { name: 'file_metadata', description: 'Details of one Drive file: name, type, size, owners, modified time, link. Argument: file_id.', input_schema: { type: 'object', properties: { file_id: { type: 'string' } }, required: ['file_id'] },
      run: async (def, tok, a) => getJsonAuth(`${apiBase(def, 'https://www.googleapis.com')}/drive/v3/files/${enc(a.file_id)}?fields=id,name,mimeType,size,modifiedTime,createdTime,owners(displayName,emailAddress),webViewLink`, tok) },
    { name: 'read_file', description: 'Read the text of a Drive file (Google Docs, Sheets as CSV, Slides as text, and plain text, Markdown, CSV or JSON files). Argument: file_id.', input_schema: { type: 'object', properties: { file_id: { type: 'string' } }, required: ['file_id'] },
      run: async (def, tok, a) => {
        const base = `${apiBase(def, 'https://www.googleapis.com')}/drive/v3/files/${enc(a.file_id)}`;
        const m = await getJsonAuth(`${base}?fields=id,name,mimeType,size`, tok);
        const exportAs = { 'application/vnd.google-apps.document': 'text/plain', 'application/vnd.google-apps.spreadsheet': 'text/csv', 'application/vnd.google-apps.presentation': 'text/plain' }[m.mimeType];
        if (exportAs) return { name: m.name, type: m.mimeType, text: await getTextAuth(`${base}/export?mimeType=${enc(exportAs)}`, tok) };
        if (/^text\/|json|csv|markdown|xml/.test(m.mimeType) && Number(m.size || 0) <= 2_000_000) return { name: m.name, type: m.mimeType, text: await getTextAuth(`${base}?alt=media`, tok) };
        return { name: m.name, type: m.mimeType, supported: false, note: 'Approx can read Google Docs, Sheets, Slides and text files from Drive; this file type is not read.' };
      } },
  ],
  gmail: [
    { name: 'search_email', description: 'Search the connected mailbox (Gmail search syntax); returns sender, subject, date, snippet and thread id.', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run: async (def, tok, a) => {
        const base = apiBase(def, 'https://gmail.googleapis.com');
        const ids = (await getJsonAuth(`${base}/gmail/v1/users/me/messages?maxResults=8&q=${enc(String(a.query || '').slice(0, 200))}`, tok)).messages || [];
        return Promise.all(ids.map(async (m) => {
          const d = await getJsonAuth(`${base}/gmail/v1/users/me/messages/${enc(m.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`, tok);
          const hd = gmHeaders(d);
          return { from: hd.from, subject: hd.subject, date: hd.date, snippet: d.snippet, thread_id: d.threadId };
        }));
      } },
    { name: 'read_conversation', description: 'Read an email conversation (thread): each message with sender, subject, date and text. Argument: thread_id (from search_email).', input_schema: { type: 'object', properties: { thread_id: { type: 'string' } }, required: ['thread_id'] },
      run: async (def, tok, a) => {
        const t = await getJsonAuth(`${apiBase(def, 'https://gmail.googleapis.com')}/gmail/v1/users/me/threads/${enc(a.thread_id)}?format=full`, tok);
        return (t.messages || []).slice(0, 15).map((m) => { const hd = gmHeaders(m); return { from: hd.from, to: hd.to, subject: hd.subject, date: hd.date, text: textOf(gmBody(m.payload), 4000) }; });
      } },
  ],
  'google-calendar': [
    { name: 'upcoming_events', description: 'List the next events in the primary calendar.', input_schema: { type: 'object', properties: {} },
      run: async (def, tok) => ((await getJsonAuth(`${apiBase(def, 'https://www.googleapis.com')}/calendar/v3/calendars/primary/events?maxResults=10&singleEvents=true&orderBy=startTime&timeMin=${enc(new Date().toISOString())}`, tok)).items || [])
        .map((e) => ({ summary: e.summary, start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date, location: e.location, attendees: (e.attendees || []).length })) },
    { name: 'events_between', description: 'List events in the primary calendar between two ISO dates. Arguments: from, to.', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] },
      run: async (def, tok, a) => ((await getJsonAuth(`${apiBase(def, 'https://www.googleapis.com')}/calendar/v3/calendars/primary/events?maxResults=50&singleEvents=true&orderBy=startTime&timeMin=${enc(isoOr(a.from))}&timeMax=${enc(isoOr(a.to, 7))}`, tok)).items || [])
        .map((e) => ({ summary: e.summary, start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date, location: e.location })) },
    { name: 'availability', description: 'Busy times in the primary calendar between two ISO dates (to find free time). Arguments: from, to.', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] },
      run: async (def, tok, a) => {
        const r = await fetch(`${apiBase(def, 'https://www.googleapis.com')}/calendar/v3/freeBusy`, { method: 'POST', signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'user-agent': 'Approx-AI' },
          body: JSON.stringify({ timeMin: isoOr(a.from), timeMax: isoOr(a.to, 7), items: [{ id: 'primary' }] }) });
        if (r.status === 401) throw new HttpError(401, 'connector_auth_expired', 'The connection has expired or was revoked. Reconnect the service in Settings → Connectors.');
        if (!r.ok) throw new HttpError(502, 'connector_error', `The service answered HTTP ${r.status}`);
        const j = await r.json(); return { from: isoOr(a.from), to: isoOr(a.to, 7), busy: j.calendars?.primary?.busy || [] };
      } },
  ],
  'google-meet': [
    { name: 'recent_meetings', description: 'List recent Google Meet conferences of the connected account (start, end, space).', input_schema: { type: 'object', properties: {} },
      run: async (def, tok) => ((await getJsonAuth(`${(process.env.MEET_API_URL || 'https://meet.googleapis.com/v2').replace(/\/$/, '')}/conferenceRecords?pageSize=10`, tok)).conferenceRecords || [])
        .map((c) => ({ record: c.name, start: c.startTime, end: c.endTime || null, space: c.space })) },
  ],
  slack: [
    { name: 'list_channels', description: 'List public channels in the connected Slack workspace.', input_schema: { type: 'object', properties: {} },
      run: async (def, tok) => (slackOk(await getJsonAuth(`${apiBase(def, 'https://slack.com/api')}/conversations.list?limit=100&exclude_archived=true`, tok)).channels || []).map((c) => ({ id: c.id, name: c.name, members: c.num_members, topic: c.topic?.value })) },
    { name: 'read_channel', description: 'Read the latest messages of a public channel. Argument: channel (id from list_channels).', input_schema: { type: 'object', properties: { channel: { type: 'string' } }, required: ['channel'] },
      run: async (def, tok, a) => (slackOk(await getJsonAuth(`${apiBase(def, 'https://slack.com/api')}/conversations.history?limit=30&channel=${enc(a.channel)}`, tok)).messages || [])
        .map((m) => ({ user: m.user || m.username || m.bot_id, text: textOf(m.text || '', 1500), at: m.ts ? new Date(Number(m.ts) * 1000).toISOString() : null })) },
    { name: 'search_messages', description: 'Search Slack messages you can see. Argument: query.', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      run: async (def, tok, a) => (slackOk(await getJsonAuth(`${apiBase(def, 'https://slack.com/api')}/search.messages?count=10&query=${enc(String(a.query || '').slice(0, 200))}`, tok)).messages?.matches || [])
        .map((m) => ({ channel: m.channel?.name, user: m.username, text: textOf(m.text || '', 1500), at: m.ts ? new Date(Number(m.ts) * 1000).toISOString() : null, link: m.permalink })) },
  ],
};

Object.assign(BUILTIN_TOOLS, TOOLS2);
Object.assign(BUILTIN_TOOLS, suiteTools(BUILTIN_TOOLS));

// ---------------------------------------------------------------- access tokens with refresh (server side only)
/**
 * A valid access token for the person's connected account, refreshed with the stored refresh token when it has
 * expired (or is about to). An account whose refresh is refused is marked "expired" and must be reconnected.
 * Throws HttpError 401 connector_reauth_required / 404 not connected.
 */
export async function connectorAccessToken(userId, connectorId, { force = false } = {}) {
  const { one, run, now } = await import('./db.js');
  const acc = await one('SELECT * FROM connector_accounts WHERE user_id = ? AND connector_id = ?', userId, connectorId);
  if (!acc) throw new HttpError(404, 'not_connected', 'This account is not connected.');
  if (acc.status !== 'connected') throw new HttpError(401, 'connector_reauth_required', 'The connection expired. Reconnect it in Settings.');
  const fresh = acc.expires_at == null || acc.expires_at - 60_000 > now();
  if (fresh && !force) { const t = unseal(acc.token_enc); if (t) return t; }
  const def = connectorDef(connectorId); const app = def && oauthApp(def);
  const refresh = unseal(acc.refresh_enc);
  if (!app || !refresh) {
    await run("UPDATE connector_accounts SET status = 'expired' WHERE id = ?", acc.id);
    throw new HttpError(401, 'connector_reauth_required', `${def?.name || 'The service'} needs to be reconnected (no refresh token).`);
  }
  let tr;
  try { tr = await tokenRequest(def, app, { grant_type: 'refresh_token', refresh_token: refresh }); }
  catch { throw new HttpError(503, 'connector_unreachable', `Could not reach ${def.name} to refresh the connection.`); }
  const f = tokenFields(def, tr.json);
  if (!tr.ok || !f.access) {
    if (tr.status === 400 || tr.status === 401) await run("UPDATE connector_accounts SET status = 'expired' WHERE id = ?", acc.id);
    throw new HttpError(401, 'connector_reauth_required', `${def.name} refused to refresh the connection. Reconnect it in Settings.`);
  }
  // Providers that rotate refresh tokens (Microsoft, Atlassian, Airtable…) return a new one: it replaces the old one.
  await run('UPDATE connector_accounts SET token_enc = ?, expires_at = ?, refresh_enc = COALESCE(?, refresh_enc) WHERE id = ?', seal(f.access),
    f.expiresIn ? now() + f.expiresIn * 1000 : null, f.refresh ? seal(f.refresh) : null, acc.id);
  return f.access;
}
/** Revokes the provider grant (Google, Dropbox) — best effort; the stored tokens are deleted either way. */
export async function revokeGrant(connectorId, sealedRefresh, sealedAccess) {
  const def = connectorDef(connectorId); const app = def && oauthApp(def);
  if (!app?.revoke) return false;
  const token = unseal(sealedRefresh) || unseal(sealedAccess);
  if (!token) return false;
  try {
    if (def.revokeMode === 'bearer') {   // Dropbox: revoke the access token presented as the bearer
      const access = unseal(sealedAccess); if (!access) return false;
      const r = await fetch(app.revoke, { method: 'POST', headers: { authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(10_000) }); return r.ok;
    }
    const r = await fetch(app.revoke, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10_000) }); return r.ok;
  }
  catch { return false; }
}
