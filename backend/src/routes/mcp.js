// MCP Universe routes: search the official MCP Registry, check a server before connecting (auth type + tools), connect
// servers that use MCP sign-in (OAuth 2.1 with dynamic client registration + PKCE), and the admin allow/block policy.
// Saving still goes through the custom-connector table, so per-chat enabling, tool permissions and approvals apply.
import { one, run, now, audit } from '../db.js';
import { readJson, sendJson, bad, newId, str, clientIp, HttpError } from '../http.js';
import { requireUser, requireRole, rateLimit } from '../security.js';
import { setPlatformSetting } from '../admin.js';
import { config } from '../config.js';
import { encryptionReady, seal, unseal, assertSafeUrl, mcpTools } from '../connectors.js';
import { searchRegistry, registryServer, mcpPolicy, assertMcpAllowed, mcpAllowedState, discoverAuth, oauthClient, mcpTokenRequest, pkcePair, stateHash } from '../mcpuniverse.js';
import crypto from 'node:crypto';

const callbackUrl = () => `${String(config.publicUrl || '').replace(/\/$/, '')}/api/mcp/oauth/callback`;
const safe = (u) => assertSafeUrl(String(u));
const MAX_CUSTOM = 20;

export function registerMcpRoutes(r) {
  // Directory search (signed-in people; results cached 10 min server-side).
  r.get('/api/mcp/registry', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    await rateLimit(`mcpreg:${u.id}`, 240, 3600_000);
    const out = await searchRegistry(url.searchParams.get('q') || '', url.searchParams.get('cursor') || '', 30);
    const pol = await mcpPolicy();
    for (const s of out.servers) s.policy = s.url ? await mcpAllowedState(s.url, s.name) : 'allowed';
    sendJson(res, 200, { ...out, policy: { mode: pol.mode }, source: 'registry.modelcontextprotocol.io' });
  });

  // Public, read-only check of a REGISTRY-LISTED server: how it authenticates (no registration, no tokens, no tools
  // called). Only names listed in the official registry are accepted, so this is not an open fetcher.
  r.get('/api/mcp/discover', async (req, res, ctx, p, url) => {
    await rateLimit(`mcpdisc:${clientIp(req)}`, 30, 3600_000);
    const s = await registryServer(url.searchParams.get('name') || '');
    if (!s.connectable) return sendJson(res, 200, { name: s.name, connectable: false, reason: s.unsupported_reason });
    const d = await discoverAuth(s.url, safe);
    sendJson(res, 200, { name: s.name, url: s.url, connectable: true, auth: d.auth, status: d.status || null,
      ...(d.auth === 'oauth' ? { issuer: d.as.issuer, dynamic_registration: !!d.as.registration_endpoint, pkce_s256: !d.as.pkce || d.as.pkce.includes('S256'), scopes: d.scopes } : {}) });
  });

  // Before connecting: identity (registry listing, host), how it signs in, and — when no sign-in is needed — its tools.
  r.post('/api/mcp/inspect', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await rateLimit(`mcpinspect:${u.id}`, 60, 3600_000);
    const b = await readJson(req);
    let listing = null;
    if (b.registry_name) listing = await registryServer(b.registry_name);
    const target = await safe(listing?.url || String(b.url || '').trim());
    if (listing && !listing.connectable) throw bad(listing.unsupported_reason);
    await assertMcpAllowed(target.toString(), listing?.name);
    const d = await discoverAuth(target.toString(), safe);
    let tools = null; let server = null;
    if (d.auth === 'none') { const info = await mcpTools(target.toString(), {}); tools = info.tools; server = info.server; }
    sendJson(res, 200, { url: target.toString(), host: target.host, listing, auth: d.auth === 'unknown' && listing?.auth_hint === 'headers' ? 'headers' : d.auth,
      http_status: d.status || null, server, tools,
      ...(d.auth === 'oauth' ? { issuer: d.as.issuer, dynamic_registration: !!d.as.registration_endpoint } : {}) });
  });

  // MCP sign-in, step 1: discover → register Approx (cached per authorization server) → PKCE → authorize URL.
  r.post('/api/mcp/oauth/start', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await rateLimit(`mcpoauth:${u.id}`, 20, 3600_000);
    if (!encryptionReady()) throw new HttpError(503, 'connector_needs_setup', 'Connections are not set up on this server yet (APPROX_CONNECTOR_KEY).');
    const b = await readJson(req);
    let listing = null;
    if (b.registry_name) listing = await registryServer(b.registry_name);
    const target = await safe(listing?.url || String(b.url || '').trim());
    await assertMcpAllowed(target.toString(), listing?.name);
    if ((await one('SELECT COUNT(*) n FROM custom_connectors WHERE user_id = ?', u.id)).n >= MAX_CUSTOM) throw bad(`Custom connector limit (${MAX_CUSTOM}) reached`);
    const name = str(b.name || listing?.title || target.host, 'name', { min: 2, max: 60 });
    const d = await discoverAuth(target.toString(), safe);
    if (d.auth !== 'oauth') throw bad(d.auth === 'none' ? 'This server needs no sign-in — add it directly.' : `This server answered HTTP ${d.status}; it can't be signed in to.`);
    if (d.as.pkce && !d.as.pkce.includes('S256')) throw bad('This server’s sign-in does not support PKCE (S256), which Approx requires.');
    const client = await oauthClient(d.as, callbackUrl());
    const state = crypto.randomBytes(24).toString('base64url'); const { verifier, challenge } = pkcePair();
    const ctxData = { url: target.toString(), name, registry_name: listing?.name || null, verifier, resource: d.resource, token_endpoint: d.as.token_endpoint, client, issuer: d.as.issuer };
    await run('INSERT INTO mcp_oauth_states (state_hash, user_id, payload_enc, created_at) VALUES (?,?,?,?)', stateHash(state), u.id, seal(JSON.stringify(ctxData)), now());
    const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: callbackUrl(), state, code_challenge: challenge, code_challenge_method: 'S256', resource: d.resource });
    if (d.scopes.length) q.set('scope', d.scopes.join(' '));
    const sep = d.as.authorization_endpoint.includes('?') ? '&' : '?';
    sendJson(res, 200, { authorize_url: `${d.as.authorization_endpoint}${sep}${q}`, issuer: d.as.issuer });
  });

  // Step 2 (sign-in page → browser → here): exchange the code, prove the token with a real MCP handshake, save sealed.
  r.get('/api/mcp/oauth/callback', async (req, res, ctx, p, url) => {
    const done = (q) => { res.writeHead(302, { location: `/#/settings/connectors?${q}` }); res.end(); };
    const state = url.searchParams.get('state') || ''; const code = url.searchParams.get('code') || '';
    const st = state ? await one('SELECT * FROM mcp_oauth_states WHERE state_hash = ?', stateHash(state)) : null;
    if (st) await run('DELETE FROM mcp_oauth_states WHERE state_hash = ?', st.state_hash);
    if (!st || now() - st.created_at > 10 * 60_000) return done('mcp_error=expired');
    if (url.searchParams.get('error') || !code) return done(`mcp_error=${encodeURIComponent(String(url.searchParams.get('error') || 'denied').replace(/[^a-z_]/gi, '').slice(0, 40))}`);
    let c;
    try { c = JSON.parse(unseal(st.payload_enc)); } catch { return done('mcp_error=expired'); }
    try {
      await assertMcpAllowed(c.url, c.registry_name);
      const oauth = { client: c.client, token_endpoint: c.token_endpoint, resource: c.resource };
      const j = await mcpTokenRequest(oauth, { grant_type: 'authorization_code', code, redirect_uri: callbackUrl(), code_verifier: c.verifier });
      const info = await mcpTools(c.url, { authorization: `Bearer ${j.access_token}` });   // proves the token works
      const secret = { access: j.access_token, refresh: j.refresh_token || null, expires_at: j.expires_in ? Date.now() + Number(j.expires_in) * 1000 : null, oauth };
      const id = newId('mcp_');
      await run('INSERT INTO custom_connectors (id, user_id, name, url, auth_mode, secret_enc, tools, created_at, registry_name) VALUES (?,?,?,?,?,?,?,?,?)',
        id, st.user_id, c.name, c.url, 'oauth', seal(JSON.stringify(secret)), JSON.stringify(info.tools), now(), c.registry_name);
      await audit(st.user_id, st.user_id, 'connector.mcp_signed_in', id, clientIp(req), { host: new URL(c.url).host, registry: c.registry_name, tools: info.tools.length });
      done(`mcp_connected=${id}`);
    } catch (e) {
      console.error('[mcp] sign-in callback failed', JSON.stringify({ host: (() => { try { return new URL(c.url).host; } catch { return null; } })(), code: e?.code || e?.name, message: String(e?.message || '').slice(0, 200) }));
      done(`mcp_error=${encodeURIComponent(String(e?.code || 'failed').slice(0, 40))}`);
    }
  });

  // Admin policy: open (default) · approved_only · off, plus approved / blocked lists (registry names or hosts).
  r.get('/api/admin/mcp-policy', async (req, res, ctx) => {
    requireRole(ctx, 'admin', 'superadmin');
    const counts = await one('SELECT COUNT(*) n FROM custom_connectors');
    sendJson(res, 200, { policy: await mcpPolicy(), connected_servers: counts.n });
  });
  r.put('/api/admin/mcp-policy', async (req, res, ctx) => {
    const a = requireRole(ctx, 'admin', 'superadmin');
    const b = await readJson(req);
    const clean = (x) => [...new Set((Array.isArray(x) ? x : []).map((v) => String(v).trim().toLowerCase()).filter((v) => /^[a-z0-9._:/-]{3,200}$/.test(v)))].slice(0, 500);
    const policy = { mode: ['open', 'approved_only', 'off'].includes(b.mode) ? b.mode : 'open', approved: clean(b.approved), blocked: clean(b.blocked) };
    await setPlatformSetting('mcp.policy', JSON.stringify(policy), a.id);
    await audit(a.id, a.id, 'admin.mcp_policy', null, clientIp(req), { mode: policy.mode, approved: policy.approved.length, blocked: policy.blocked.length });
    sendJson(res, 200, { policy });
  });
}
