// Connector API: directory + status, OAuth connect/callback/disconnect, custom remote MCP servers, per-chat enabling.
// Ownership is enforced on every call (a user only ever sees and uses their own connections).
import { CATALOG } from '../connectorcatalog.js';
import crypto from 'node:crypto';
import { one, all, run, now, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, str, HttpError, clientIp } from '../http.js';
import { requireUser, requireRole, rateLimit, sha256 } from '../security.js';
import { setPlatformSetting, platformSetting } from '../admin.js';
import { disabledConnectors } from '../connectorflags.js';
import { tokenRequest, tokenFields, testRequest, apiCheck } from '../connectorkit.js';
import { MCP_PRESETS } from '../connectors2.js';
import { assertMcpAllowed } from '../mcpuniverse.js';
import { config } from '../config.js';
import { claimCheck, recordCheck } from '../capchecks.js';
import { mcpServerTools, planAndExecute, resultsContext } from '../chattools.js';
import { getModel } from '../models.js';
import { upstreamFor, streamCompletion } from '../providers/index.js';
import { BUILTIN_TOOLS } from '../connectors.js';
import { CONNECTORS, SETUP, connectorDef, oauthApp, encryptionReady, seal, unseal, assertSafeUrl, mcpTools, mcpCall, customHeaders, customAuthHeaders, redirectUriFor, revokeGrant, connectorAccessToken, usesToken, personalMode, credentialFields } from '../connectors.js';

const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** A provider error code, reduced to a safe token for a URL / log line ("invalid_client"); anything else → null. */
const oauthReason = (x) => (typeof x === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(x) ? x.toLowerCase() : null);

const tokenMode = (def) => usesToken(def);
const fieldsOf = (def) => credentialFields(def).map(({ name, label, secret, pattern }) => ({ name, label, secret: !!secret, pattern }));


// Production self-test (no sign-in): a REAL public MCP server (default: DeepWiki, no authentication) — tool discovery,
// the internal model chooses a tool call, the server executes it, and the model answers from the real result.
// At most every 6 hours (15 minutes after a failure). Its result is what Capabilities shows for Connectors.
const SELFTEST_MCP = () => (process.env.CONNECTOR_SELFTEST_MCP_URL || 'https://mcp.deepwiki.com/mcp').trim();
async function connectorSelftest() {
  const m = await getModel('gaga-1.5');
  if (!m || !upstreamFor(m)) return { ok: false, error: 'not_configured', message: 'The internal answer model is not configured' };
  const t0 = Date.now(); const steps = [];
  const emit = (ev, d) => steps.push({ event: ev, ...d, at_ms: Date.now() - t0 });
  const ask = async (prompt, sys) => (await streamCompletion({ model: m, mode: 'low', messages: [...(sys ? [{ role: 'system', content: sys }] : []), { role: 'user', content: prompt }] })).text;
  try {
    const url = SELFTEST_MCP();
    emit('status', { stage: 'connecting', label: `Connecting to ${new URL(url).host}` });
    const { server, tools } = await mcpServerTools('Self-test MCP', url);
    emit('status', { stage: 'discovered', label: `${tools.length} tools discovered`, tools: tools.map((t) => t.name) });
    const question = 'Using the available tools, what is the GitHub repository facebook/react mainly about? Answer in one or two sentences.';
    const calls = await planAndExecute({ tools, text: question, ask, emit });
    const okCall = calls.find((c) => c.ok);
    const answer = okCall ? await ask(question, resultsContext(calls)) : '';
    return { ok: !!okCall && answer.trim().length > 20, server, server_url: url, tools_discovered: tools.map((t) => t.name), calls: calls.map(({ tool, args, ok, error, result }) => ({ tool, args, ok, error, result_excerpt: result ? result.slice(0, 400) : null })),
      answer: answer.slice(0, 1200), steps, elapsed_ms: Date.now() - t0 };
  } catch (e) { return { ok: false, error: e.code || 'error', message: e.message, steps, elapsed_ms: Date.now() - t0 }; }
}

// ---------------------------------------------------------------- server setup verification (no user sign-in)
// What can be proven about a provider's OAuth app without anyone signing in: Google and Microsoft check the client ID,
// the redirect URI and (Google) every requested scope BEFORE showing their sign-in page, and show an error page instead
// when any of them is wrong. Other providers only reveal problems after a real sign-in → 'needs_sign_in'.
async function verifySetup(def) {
  const app = oauthApp(def);
  if (tokenMode(def)) return { result: 'token', detail: 'Connects with a credential each person creates; checked with the provider when they paste it.' };
  if (!app) return { result: 'setup_required', detail: `Missing: ${SETUP[def.env].env.slice(0, 2).join(', ')}` };
  if (!encryptionReady()) return { result: 'setup_required', detail: 'Missing: APPROX_CONNECTOR_KEY' };
  if (!['GOOGLE_OAUTH', 'MICROSOFT_OAUTH'].includes(def.env)) return { result: 'needs_sign_in', detail: `${SETUP[def.env].provider} only reports app problems after a real sign-in.` };
  const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUriFor(def, config.publicUrl), response_type: 'code', scope: def.scopes.join(def.scopeSep || ' '), ...(def.env === 'MICROSOFT_OAUTH' ? { response_mode: 'query' } : {}) });
  let r;
  try { r = await fetch(`${app.authorize}?${q}`, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 Approx-AI setup check', 'accept-language': 'en' }, signal: AbortSignal.timeout(12_000) }); }
  catch { return { result: 'unreachable', detail: `Could not reach ${SETUP[def.env].provider}.` }; }
  const loc = r.headers.get('location') || '';
  if (def.env === 'GOOGLE_OAUTH') {
    await r.body?.cancel().catch(() => {});
    if (/\/signin\/oauth\/error/.test(loc) || r.status >= 400) return { result: 'error', detail: 'Google rejected the client ID, the redirect URI or a scope before sign-in. Check the OAuth client (authorized redirect URIs) and the consent screen scopes.' };
    if (/accounts\.google\.com\/.*(signin|ServiceLogin|identifier|consent)/i.test(loc)) return { result: 'ok', detail: 'Google accepted the client ID, redirect URI and all requested scopes (sign-in page reached).' };
    return { result: 'unknown', detail: `Unexpected answer from Google (HTTP ${r.status}).` };
  }
  const body = r.status === 200 ? await r.text().catch(() => '') : (await r.body?.cancel().catch(() => {}), '');
  const aad = /AADSTS(\d{5,6})/.exec(body + loc)?.[1];
  if (aad) return { result: 'error', detail: `Microsoft rejected the app before sign-in (AADSTS${aad}: ${aad === '700016' ? 'unknown client ID' : aad === '50011' ? 'redirect URI not registered' : 'see Microsoft’s error reference'}).` };
  return r.status < 400 ? { result: 'ok', detail: 'Microsoft accepted the client ID and redirect URI (sign-in page reached).' } : { result: 'unknown', detail: `Unexpected answer from Microsoft (HTTP ${r.status}).` };
}
async function lastSetupChecks() { try { return JSON.parse((await platformSetting('connectors.setup_checks', '{}')) || '{}'); } catch { return {}; } }

const LEVELS = ['always', 'ask', 'blocked'];
/** The tools a connector key has for this person (built-in list, or the custom server's last discovered tools). */
async function toolsOf(userId, key) {
  if (key.startsWith('mcp:')) {
    const c = await one('SELECT tools FROM custom_connectors WHERE id = ? AND user_id = ?', key.slice(4), userId);
    return c ? JSON.parse(c.tools || '[]').map((t) => t.name) : null;
  }
  return connectorDef(key) ? (BUILTIN_TOOLS[key] || []).map((t) => t.name) : null;
}

export function registerConnectorRoutes(r) {
  // ---- Per-tool permission levels: Always allow / Needs approval / Blocked ----
  r.get('/api/tool-permissions', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { levels: await all('SELECT connector_key, tool, level, updated_at FROM tool_permissions WHERE user_id = ?', u.id), default: 'always' });
  });
  r.put('/api/tool-permissions', async (req, res, ctx) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const key = String(b.connector_key || ''); const tool = String(b.tool || '');
    if (!LEVELS.includes(b.level)) throw bad('level must be always, ask or blocked');
    const tools = await toolsOf(u.id, key);
    if (!tools) throw notFound('Connector not found');
    if (!tools.includes(tool)) throw notFound('Tool not found on this connector');
    await run(`INSERT INTO tool_permissions (user_id, connector_key, tool, level, updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(user_id, connector_key, tool) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at`, u.id, key, tool, b.level, now());
    await audit(u.id, 'user', 'tool_permission.set', `${key}/${tool}`, clientIp(req), { level: b.level });
    sendJson(res, 200, { connector_key: key, tool, level: b.level });
  });
  r.get('/api/tool-approvals', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const chat = url.searchParams.get('chat_id');
    const rows = await all(`SELECT id, chat_id, connector_key, connector_name, tool, args, status, created_at FROM tool_approvals WHERE user_id = ? AND status = 'pending' AND created_at > ?${chat ? ' AND chat_id = ?' : ''} ORDER BY created_at DESC LIMIT 50`,
      u.id, now() - 60 * 60 * 1000, ...(chat ? [chat] : []));
    sendJson(res, 200, { approvals: rows.map((x) => ({ ...x, args: JSON.parse(x.args || '{}') })) });
  });
  r.post('/api/tool-approvals/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const b = await readJson(req);
    if (!['approve', 'reject'].includes(b.decision)) throw bad('decision must be approve or reject');
    const up = await run(`UPDATE tool_approvals SET status = ?, decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending' AND created_at > ?`,
      b.decision === 'approve' ? 'approved' : 'rejected', now(), p.id, u.id, now() - 60 * 60 * 1000);
    if (!up.changes) throw notFound('Approval request not found or expired');
    const x = await one('SELECT connector_key, tool FROM tool_approvals WHERE id = ?', p.id);
    await audit(u.id, 'user', `tool_approval.${b.decision}`, `${x.connector_key}/${x.tool}`, clientIp(req), {});
    sendJson(res, 200, { status: b.decision === 'approve' ? 'approved' : 'rejected' });
  });

  r.get('/api/connectors/selftest', async (req, res) => {
    const c = await claimCheck('connectors', 6 * 3600_000);
    if (!c.claimed) return sendJson(res, 200, { cached: true, ok: c.last?.ok ?? false, ...(c.last?.detail || {}) });
    await rateLimit('connector-selftest', 8, 3_600_000);
    const v = await connectorSelftest();
    await recordCheck('connectors', v.ok, v);
    sendJson(res, 200, v);
  });

  // OAuth app check without anyone signing in: exchange a deliberately invalid code. The provider answers
  // invalid_grant when it ACCEPTS this server's client ID + secret (only the code is bad) and invalid_client /
  // unauthorized_client when it rejects them. Returns error codes and variable *names* only, never values.
  r.get('/api/connectors/selftest/oauth', async (req, res, ctx, p, url) => {
    await rateLimit(`connector-oauth-probe:${clientIp(req)}`, 20, 3_600_000);
    const id = url.searchParams.get('connector') || 'google-drive';
    const def = connectorDef(id);
    if (!def) throw notFound('Unknown connector');
    const app = oauthApp(def);
    if (tokenMode(def)) return sendJson(res, 200, { connector: def.id, configured: true, encryption_ready: encryptionReady(), auth: 'token', client_credentials: 'not_applicable', provider_error: null });
    const e = process.env; const own = (e[`${def.env}_CLIENT_ID`] || '').trim() && (e[`${def.env}_CLIENT_SECRET`] || '').trim();
    const source = !app ? null : own ? `${def.env}_CLIENT_ID` : def.env === 'GOOGLE_OAUTH'
      ? `GOOGLE_CLIENT_ID (first of ${String(e.GOOGLE_CLIENT_ID || '').split(',').filter((x) => x.trim()).length})` : null;
    const out = { connector: def.id, configured: !!app, encryption_ready: encryptionReady(), client_id_source: source,
      redirect_uri: redirectUriFor(def, config.publicUrl), client_credentials: 'unknown', provider_error: null };
    if (app && def.env === 'GOOGLE_OAUTH') {
      // Shape checks only (formats and booleans), never the values themselves.
      const rawSecret = String((own ? e[`${def.env}_CLIENT_SECRET`] : e.GOOGLE_CLIENT_SECRET) || '').trim();
      out.shape = { client_id_format_ok: /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(app.clientId),
        secret_format: /^GOCSPX-[A-Za-z0-9_-]{20,}$/.test(app.clientSecret) ? 'gocspx' : /^[A-Za-z0-9_-]{24}$/.test(app.clientSecret) ? 'legacy' : 'unexpected',
        secret_had_quotes: rawSecret !== app.clientSecret, secret_is_client_id: app.clientSecret === app.clientId };
    }
    if (app) {
      try {
        const tr = await tokenRequest(def, app, { grant_type: 'authorization_code', code: 'approx-probe-invalid-code', redirect_uri: out.redirect_uri,
          ...(def.pkce ? { code_verifier: 'approx-probe-verifier-0000000000000000000000000' } : {}) });
        const tj = tr.json;
        out.provider_error = oauthReason(tj.error) || `http_${tr.status}`;
        out.client_credentials = ['invalid_grant', 'bad_verification_code', 'invalid_code'].includes(out.provider_error) ? 'accepted'
          : ['invalid_client', 'unauthorized_client', 'incorrect_client_credentials'].includes(out.provider_error) ? 'rejected' : 'unknown';
      } catch (err) { out.provider_error = oauthReason(err?.name) || 'unreachable'; }
    }
    sendJson(res, 200, out);
  });

  r.get('/api/connectors', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const rows = await all('SELECT connector_id, status, account_label, scopes, expires_at, refresh_enc IS NOT NULL AS refreshable, last_checked_at, last_ok_at, last_error, created_at FROM connector_accounts WHERE user_id = ?', u.id);
    const chats = new Map((await all('SELECT connector_key k, COUNT(*) n FROM chat_connectors WHERE user_id = ? GROUP BY connector_key', u.id)).map((x) => [x.k, Number(x.n)]));
    const ready = encryptionReady();
    const off = await disabledConnectors();
    const setupChecks = await lastSetupChecks();
    sendJson(res, 200, {
      // A connector an administrator turned off is hidden, except from people who still have a connection to remove.
      directory: CONNECTORS.filter((c) => !off.has(c.id) || rows.some((x) => x.connector_id === c.id)).map((c) => {
        const acc = rows.find((x) => x.connector_id === c.id);
        return { id: c.id, name: c.name, description: c.description, icon: c.icon, category: c.category || 'Other', access: c.access || [], scopes_requested: c.scopes,
          suite: !!c.suite, includes: c.includes || undefined,
          auth: tokenMode(c) ? 'token' : 'oauth', fields: tokenMode(c) ? fieldsOf(c) : undefined, disabled: off.has(c.id),
          status: off.has(c.id) ? 'disabled' : acc ? acc.status : oauthApp(c) && ready ? 'available' : 'needs_setup',
          // Server readiness and the person's own account are reported separately (never conflated).
          server_status: off.has(c.id) ? 'disabled' : oauthApp(c) && ready ? 'available' : 'setup_required',
          account_status: !acc ? 'not_connected' : acc.status === 'connected' ? 'connected' : 'error',
          apis_disabled: String(acc?.last_error || '').startsWith('api_disabled:') ? acc.last_error.slice(13).split(',') : [],
          setup_check: setupChecks[c.id] || null,
          account_label: acc?.account_label || null, connected_at: acc?.created_at || null, scopes_granted: acc?.scopes || null,
          token_expires_at: acc?.expires_at ?? null, refreshable: acc ? !!acc.refreshable : null,
          last_checked_at: acc?.last_checked_at ?? null, last_ok_at: acc?.last_ok_at ?? null, last_error: acc?.last_error || null, chats: chats.get(c.id) || 0,
          tools: (BUILTIN_TOOLS[c.id] || []).map((t) => ({ name: t.name, description: t.description, write: !!t.write, default_level: t.write ? 'ask' : 'always' })),
          setup: { ...SETUP[c.env], ...(personalMode(c) ? { personal: { label: c.personal.label, console: c.personal.url, steps: c.personal.steps } } : {}), redirect_uri: redirectUriFor(c, config.publicUrl), missing: [!oauthApp(c) ? SETUP[c.env].env.slice(0, 2).join(' / ') : null, !ready ? 'APPROX_CONNECTOR_KEY' : null].filter(Boolean) } };
      }),
      custom: (await all('SELECT id, name, url, auth_mode, tools, created_at, registry_name FROM custom_connectors WHERE user_id = ? ORDER BY created_at', u.id))
        .map((c) => ({ id: c.id, name: c.name, host: new URL(c.url).host, auth_mode: c.auth_mode, registry_name: c.registry_name || null, tools: JSON.parse(c.tools || '[]').map((t) => ({ ...t, default_level: 'ask' })), created_at: c.created_at, chats: chats.get(`mcp:${c.id}`) || 0 })),
      custom_ready: true,
      custom_presets: MCP_PRESETS,
      // Honest coverage beyond the built-in connectors: planned, unsupported, or available through MCP Universe.
      catalog: CATALOG,
    });
  });

  // OAuth step 1: a single-use state (+ PKCE verifier) bound to this user; the browser goes to the provider.
  r.post('/api/connectors/:id/connect', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await rateLimit(`conn:${u.id}`, 20, 3600_000);
    const def = connectorDef(p.id);
    if (!def) throw notFound('Unknown connector');
    if ((await disabledConnectors()).has(def.id)) throw new HttpError(403, 'connector_disabled', `${def.name} has been turned off by an administrator.`);
    if (tokenMode(def)) throw new HttpError(400, 'connector_uses_token', `${def.name} connects with a token you create at ${def.name}, not a sign-in page.`);
    const app = oauthApp(def);
    if (!app || !encryptionReady()) throw new HttpError(503, 'connector_needs_setup', `${def.name} is not set up on this server yet.`);
    const state = b64url(crypto.randomBytes(24)); const verifier = b64url(crypto.randomBytes(32));
    await run('INSERT INTO connector_oauth_states (state_hash, user_id, connector_id, verifier_enc, created_at) VALUES (?,?,?,?,?)', sha256(state), u.id, def.id, seal(verifier), now());
    const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUriFor(def, config.publicUrl), response_type: 'code', state,
      ...(def.scopes.length ? { [def.scopeParam || 'scope']: def.scopes.join(def.scopeSep || ' ') } : {}), ...(def.extra || {}) });
    if (def.pkce) { q.set('code_challenge', b64url(crypto.createHash('sha256').update(verifier).digest())); q.set('code_challenge_method', 'S256'); }
    sendJson(res, 200, { authorize_url: `${app.authorize}?${q}`, scopes: def.scopes });
  });

  // OAuth step 2 (provider → browser → here): state proves which user started it (single use, 10 minutes).
  r.get('/api/connectors/oauth/callback', async (req, res, ctx, p, url) => {
    let back = 'connectors';   // Google Meet returns to its own settings page
    const done = (q) => { res.writeHead(302, { location: `/#/settings/${back}?${q}` }); res.end(); };
    const state = url.searchParams.get('state') || ''; const code = url.searchParams.get('code') || '';
    const st = state ? await one('SELECT * FROM connector_oauth_states WHERE state_hash = ?', sha256(state)) : null;
    if (st) await run('DELETE FROM connector_oauth_states WHERE state_hash = ?', st.state_hash);
    if (st?.connector_id === 'google-meet') back = 'meet';
    if (!st || now() - st.created_at > 10 * 60_000) return done('connector_error=expired');
    const def = connectorDef(st.connector_id); const app = def && oauthApp(def);
    if (url.searchParams.get('error') || !code || !app) return done(`connector_error=${encodeURIComponent(url.searchParams.get('error') || 'denied')}&id=${st.connector_id}`);
    try {
      const tr = await tokenRequest(def, app, { grant_type: 'authorization_code', code, redirect_uri: redirectUriFor(def, config.publicUrl),
        ...(def.pkce ? { code_verifier: unseal(st.verifier_enc) } : {}) });
      const tj = tr.json; const tf = tokenFields(def, tj); const access = tf.access;
      if (!tr.ok || !access || tj.ok === false) {
        // The provider's own error code (e.g. invalid_client, invalid_grant, redirect_uri_mismatch) is passed on and
        // logged so the cause is visible; codes, tokens and secrets never are.
        const reason = oauthReason(tj.error) || `http_${tr.status}`;
        console.error('[connectors] token exchange refused', JSON.stringify({ connector: def.id, status: tr.status, error: reason,
          description: String(tj.error_description || '').slice(0, 200) }));
        return done(`connector_error=token&reason=${reason}&id=${def.id}`);
      }
      // Prove the token works with one real, read-only call before saying "Connected".
      let label = null;
      if (app.test) {
        const t = await testRequest(def, app, access);
        if (!t.ok) {
          const ac = t.status === 403 ? await apiCheck(def, access) : { off: [] };
          if (ac.off.length) return done(`connector_error=verify&reason=api_disabled&apis=${encodeURIComponent(ac.off.join(','))}&id=${def.id}`);
          const reason = oauthReason(t.error) || `http_${t.status}`;
          console.error('[connectors] token verification call refused', JSON.stringify({ connector: def.id, status: t.status, error: reason }));
          return done(`connector_error=verify&reason=${reason}&id=${def.id}`);
        }
        label = t.label;
      }
      // The Cloud APIs this connector needs: a sign-in can succeed while the API itself is switched off.
      const ac = await apiCheck(def, access);
      await run('DELETE FROM connector_accounts WHERE user_id = ? AND connector_id = ?', st.user_id, def.id);
      const at = now();
      await run('INSERT INTO connector_accounts (id, user_id, connector_id, status, token_enc, refresh_enc, expires_at, scopes, account_label, created_at, last_checked_at, last_ok_at, last_error) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        newId('cac_'), st.user_id, def.id, ac.status, seal(access), tf.refresh ? seal(tf.refresh) : null, tf.expiresIn ? now() + tf.expiresIn * 1000 : null,
        String(tf.scope || def.scopes.join(' ')).slice(0, 500), label, at, at, ac.status === 'connected' ? at : null, ac.note);
      await audit(st.user_id, st.user_id, 'connector.connected', def.id, clientIp(req), ac.off.length ? { apis_disabled: ac.off } : undefined);
      if (ac.status !== 'connected') return done(`connector_error=verify&reason=api_disabled&apis=${encodeURIComponent(ac.off.join(','))}&id=${def.id}`);
      done(`connected=${def.id}${ac.off.length ? `&apis_disabled=${encodeURIComponent(ac.off.join(','))}` : ''}`);
    } catch (e) {
      console.error('[connectors] callback failed', JSON.stringify({ connector: def.id, error: e?.name || 'Error', message: String(e?.message || '').slice(0, 200) }));
      done(`connector_error=failed&reason=${oauthReason(e?.name) || 'error'}&id=${def.id}`);
    }
  });

  // Token connectors (Telegram bot token, Trello key + token, Shopify store + Admin API token): the credential is checked
  // with one real call to the provider before it is stored (encrypted). It is never returned to any client.
  r.post('/api/connectors/:id/token', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await rateLimit(`conntoken:${u.id}`, 20, 3600_000);
    const def = connectorDef(p.id);
    if (!def) throw notFound('Unknown connector');
    if (!tokenMode(def)) throw bad(`${def.name} connects with its sign-in page`);
    if ((await disabledConnectors()).has(def.id)) throw new HttpError(403, 'connector_disabled', `${def.name} has been turned off by an administrator.`);
    if (!encryptionReady()) throw new HttpError(503, 'connector_needs_setup', 'Connections are not set up on this server yet (APPROX_CONNECTOR_KEY).');
    const b = await readJson(req);
    const vals = {};
    const fields = credentialFields(def);
    for (const f of fields) {
      const v = String(b.fields?.[f.name] ?? '').trim();
      if (!new RegExp(f.pattern).test(v)) throw bad(`That ${f.label.replace(/\s*\(.*\)$/, '').toLowerCase()} does not look right`);
      vals[f.name] = v;
    }
    const stored = fields.length === 1 && fields[0].name === 'token' ? vals.token : JSON.stringify(vals);
    const t = await testRequest(def, oauthApp(def), stored);
    if (!t.ok) {
      const reason = oauthReason(t.error) || `http_${t.status}`;
      const msg = t.error === 'unreachable' ? `Could not reach ${def.name}. Try again later.` : `${def.name} did not accept these details (${reason}). Check them and try again.`;
      throw new HttpError(t.error === 'unreachable' ? 503 : 400, 'connector_token_refused', msg);
    }
    await run('DELETE FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, def.id);
    await run("INSERT INTO connector_accounts (id, user_id, connector_id, status, token_enc, refresh_enc, expires_at, scopes, account_label, created_at, last_checked_at, last_ok_at) VALUES (?,?,?,'connected',?,NULL,NULL,?,?,?,?,?)",
      newId('cac_'), u.id, def.id, seal(stored), 'token', t.label, now(), now(), now());
    await audit(u.id, u.id, 'connector.connected', def.id, clientIp(req), { auth: 'token' });
    sendJson(res, 200, { status: 'connected', account_label: t.label });
  });

  // ---- Admin: turn connectors on or off for everyone, and see how each is configured (names only, never values) ----
  r.get('/api/admin/connectors', async (req, res, ctx) => {
    requireRole(ctx, 'admin', 'superadmin');
    const off = await disabledConnectors();
    const counts = new Map((await all("SELECT connector_id k, COUNT(*) n, SUM(CASE WHEN status = 'connected' THEN 1 ELSE 0 END) ok FROM connector_accounts GROUP BY connector_id")).map((x) => [x.k, x]));
    const ready = encryptionReady();
    const checks = await lastSetupChecks();
    sendJson(res, 200, { encryption_ready: ready, connectors: CONNECTORS.map((c) => {
      const app = oauthApp(c); const n = counts.get(c.id);
      return { id: c.id, name: c.name, category: c.category, auth: tokenMode(c) ? 'token' : 'oauth', enabled: !off.has(c.id), configured: !!app && ready,
        missing: [!app ? SETUP[c.env].env.slice(0, 2).join(' / ') : null, !ready ? 'APPROX_CONNECTOR_KEY' : null].filter(Boolean),
        provider: SETUP[c.env]?.provider, console: SETUP[c.env]?.console, redirect_uri: tokenMode(c) ? null : redirectUriFor(c, config.publicUrl),
        accounts: Number(n?.n || 0), accounts_connected: Number(n?.ok || 0), tools: (BUILTIN_TOOLS[c.id] || []).length, setup_check: checks[c.id] || null };
    }) });
  });
  r.put('/api/admin/connectors/:id', async (req, res, ctx, p) => {
    const admin = requireRole(ctx, 'admin', 'superadmin');
    const def = connectorDef(p.id); if (!def) throw notFound('Unknown connector');
    const b = await readJson(req);
    if (typeof b.enabled !== 'boolean') throw bad('enabled must be true or false');
    const off = await disabledConnectors();
    if (b.enabled) off.delete(def.id); else off.add(def.id);
    await setPlatformSetting('connectors.disabled', JSON.stringify([...off].sort()), admin.id);
    await audit(null, `admin:${admin.id}`, b.enabled ? 'admin.connector_enabled' : 'admin.connector_disabled', def.id, clientIp(req));
    sendJson(res, 200, { id: def.id, enabled: b.enabled });
  });

  // Administrator: verify every connector's server setup now (no user sign-in); the result is shown in the directory.
  r.post('/api/admin/connectors/verify-setup', async (req, res, ctx) => {
    const admin = requireRole(ctx, 'admin', 'superadmin');
    await rateLimit(`connverify:${admin.id}`, 20, 3600_000);
    const at = now(); const out = {};
    await Promise.all(CONNECTORS.map(async (c) => { out[c.id] = { ...(await verifySetup(c)), at }; }));
    await setPlatformSetting('connectors.setup_checks', JSON.stringify(out), admin.id);
    await audit(null, `admin:${admin.id}`, 'admin.connectors_verified', null, clientIp(req), { ok: Object.values(out).filter((x) => x.result === 'ok').length });
    sendJson(res, 200, { checks: out });
  });

  // Health check: a real, read-only call with the stored token (refreshed when it has expired). Only a successful call
  // keeps the connection "connected"; a refused token marks it "expired" so the person is asked to reconnect.
  r.post('/api/connectors/:id/check', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await rateLimit(`conncheck:${u.id}`, 30, 3600_000);
    const def = connectorDef(p.id); if (!def) throw notFound('Unknown connector');
    const acc = await one('SELECT id, status FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, def.id);
    if (!acc) throw notFound('Not connected');
    const app = oauthApp(def);
    const t = now();
    const fail = async (status, code, message) => {
      await run('UPDATE connector_accounts SET status = ?, last_checked_at = ?, last_error = ? WHERE id = ?', status, t, code, acc.id);
      sendJson(res, 200, { ok: false, status, error: code, message, checked_at: t });
    };
    if ((await disabledConnectors()).has(def.id)) return fail(acc.status, 'disabled', `${def.name} has been turned off by an administrator.`);
    if (!app || (!app.test && !def.test?.build)) return fail(acc.status, 'needs_setup', `${def.name} is not set up on this server.`);
    let token;
    try { token = await connectorAccessToken(u.id, def.id); }
    catch (e) { return fail(e.code === 'connector_reauth_required' ? 'expired' : acc.status, e.code || 'error', e.message); }
    const tr = await testRequest(def, app, token);
    if (tr.error === 'unreachable') return fail(acc.status, 'unreachable', `Could not reach ${def.name}. Try again later.`);
    const ac = tr.ok || tr.status === 403 ? await apiCheck(def, token) : { off: [], status: 'connected', note: null };
    if (ac.status === 'error') return fail('error', ac.note, `${ac.off.join(', ')} ${ac.off.length === 1 ? 'is' : 'are'} not enabled in the server’s Google Cloud project. An administrator must enable ${ac.off.length === 1 ? 'it' : 'them'} (APIs & Services → Library); then retry.`);
    if (!tr.ok && (tr.status === 401 || tr.status === 403 || tr.status < 400)) return fail('expired', 'refused', `${def.name} refused the stored access. Reconnect to continue.`);
    if (!tr.ok) return fail(acc.status, `http_${tr.status}`, `${def.name} answered with an error (${tr.status}). Try again later.`);
    const label = tr.label;
    await run("UPDATE connector_accounts SET status = 'connected', last_checked_at = ?, last_ok_at = ?, last_error = ?, account_label = COALESCE(?, account_label) WHERE id = ?", t, t, ac.note, label, acc.id);
    sendJson(res, 200, { ok: true, status: 'connected', account_label: label, checked_at: t, apis_disabled: ac.off });
  });

  r.delete('/api/connectors/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const acc = await one('SELECT refresh_enc, token_enc FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, p.id);
    if (!acc) throw notFound('Not connected');
    const revoked = await revokeGrant(p.id, acc.refresh_enc, acc.token_enc);   // the provider grant is revoked, not only forgotten
    await run('DELETE FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, p.id);
    await run('DELETE FROM chat_connectors WHERE user_id = ? AND connector_key = ?', u.id, p.id);
    await audit(u.id, u.id, 'connector.disconnected', p.id, clientIp(req), { revoked });
    sendJson(res, 200, { status: 'disconnected', revoked });
  });

  // Custom remote MCP server: verified with a real MCP handshake before it is saved; credentials stored encrypted.
  r.post('/api/connectors/custom', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await rateLimit(`mcp:${u.id}`, 20, 3600_000);
    const b = await readJson(req);
    const name = str(b.name, 'name', { min: 2, max: 60 });
    const url = await assertSafeUrl(String(b.url || '').trim());
    const registryName = typeof b.registry_name === 'string' && /^[A-Za-z0-9._-]{1,120}\/[A-Za-z0-9._-]{1,120}$/.test(b.registry_name) ? b.registry_name : null;
    await assertMcpAllowed(url.toString(), registryName);
    const mode = ['none', 'bearer', 'headers'].includes(b.auth_mode) ? b.auth_mode : 'none';
    let secret = null; let headers = {};
    if (mode === 'bearer') { const t = String(b.token || '').trim(); if (!t) throw bad('token is required'); secret = { token: t }; headers = { authorization: `Bearer ${t}` }; }
    if (mode === 'headers') {
      const hs = Object.fromEntries(Object.entries(b.headers || {}).filter(([k, v]) => /^[A-Za-z0-9-]{1,60}$/.test(k) && typeof v === 'string' && v.length < 2000).slice(0, 10));
      if (!Object.keys(hs).length) throw bad('add at least one request header'); secret = { headers: hs }; headers = hs;
    }
    if ((await one('SELECT COUNT(*) n FROM custom_connectors WHERE user_id = ?', u.id)).n >= 20) throw bad('Custom connector limit (20) reached');
    const info = await mcpTools(url.toString(), headers);
    const id = newId('mcp_');
    await run('INSERT INTO custom_connectors (id, user_id, name, url, auth_mode, secret_enc, tools, created_at, registry_name) VALUES (?,?,?,?,?,?,?,?,?)',
      id, u.id, name, url.toString(), mode, secret ? seal(JSON.stringify(secret)) : null, JSON.stringify(info.tools), now(), registryName);
    await audit(u.id, u.id, 'connector.custom_added', id, clientIp(req), { host: url.host, tools: info.tools.length });
    sendJson(res, 201, { connector: { id, name, host: url.host, auth_mode: mode, tools: info.tools }, server: info.server });
  });
  async function ownCustom(uid, id) { const c = await one('SELECT * FROM custom_connectors WHERE id = ? AND user_id = ?', String(id), uid); if (!c) throw notFound('Connector not found'); return c; }
  r.post('/api/connectors/custom/:id/refresh', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const c = await ownCustom(u.id, p.id);
    await assertMcpAllowed(c.url, c.registry_name);
    const info = await mcpTools(c.url, await customAuthHeaders(c));
    await run('UPDATE custom_connectors SET tools = ? WHERE id = ?', JSON.stringify(info.tools), c.id);
    sendJson(res, 200, { tools: info.tools });
  });
  // Run one tool (person-initiated, or by Approx for a conversation where this connector is enabled).
  r.post('/api/connectors/custom/:id/call', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const c = await ownCustom(u.id, p.id);
    await assertMcpAllowed(c.url, c.registry_name);
    await rateLimit(`mcpcall:${u.id}`, 120, 3600_000);
    const b = await readJson(req);
    const tool = String(b.tool || '');
    if (!JSON.parse(c.tools || '[]').some((t) => t.name === tool)) throw bad('Unknown tool for this connector');
    const result = await mcpCall(c.url, await customAuthHeaders(c), tool, b.arguments && typeof b.arguments === 'object' ? b.arguments : {});
    await audit(u.id, u.id, 'connector.tool_call', c.id, clientIp(req), { tool });
    sendJson(res, 200, { result });
  });
  r.delete('/api/connectors/custom/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const c = await ownCustom(u.id, p.id);
    await run('DELETE FROM custom_connectors WHERE id = ?', c.id);
    await run('DELETE FROM chat_connectors WHERE user_id = ? AND connector_key = ?', u.id, `mcp:${c.id}`);
    sendJson(res, 200, { status: 'removed' });
  });

  // Per conversation: which of the user's connections this chat may use (none by default).
  async function ownChat(uid, id) { const c = await one('SELECT id FROM chats WHERE id = ? AND user_id = ?', String(id), uid); if (!c) throw notFound('Chat not found'); return c; }
  r.get('/api/chats/:id/connectors', async (req, res, ctx, p) => {
    const u = requireUser(ctx); await ownChat(u.id, p.id);
    sendJson(res, 200, { enabled: (await all('SELECT connector_key FROM chat_connectors WHERE chat_id = ? AND user_id = ?', p.id, u.id)).map((x) => x.connector_key) });
  });
  r.put('/api/chats/:id/connectors', async (req, res, ctx, p) => {
    const u = requireUser(ctx); await ownChat(u.id, p.id);
    const b = await readJson(req);
    const want = [...new Set((Array.isArray(b.enabled) ? b.enabled : []).map(String))].slice(0, 30);
    const mine = new Set([...(await all("SELECT connector_id k FROM connector_accounts WHERE user_id = ? AND status = 'connected'", u.id)).map((x) => x.k),
      ...(await all('SELECT id FROM custom_connectors WHERE user_id = ?', u.id)).map((x) => `mcp:${x.id}`)]);
    const bad2 = want.filter((k) => !mine.has(k));
    if (bad2.length) throw bad(`Not connected: ${bad2.join(', ')}`);
    await run('DELETE FROM chat_connectors WHERE chat_id = ? AND user_id = ?', p.id, u.id);
    for (const k of want) await run('INSERT INTO chat_connectors (chat_id, user_id, connector_key, created_at) VALUES (?,?,?,?)', p.id, u.id, k, now());
    sendJson(res, 200, { enabled: want });
  });
}
