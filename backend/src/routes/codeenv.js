// Approx Code environments: where a Code session's commands run and under which rules.
//
// An environment is a saved set of rules: network access (none / limited to listed domains / full, which needs explicit
// confirmation), whether package managers may download, and an optional setup script. "Default" is built in and is
// always available. Every other environment is one the person created, either from scratch or from a preset
// (Approx-AI, GitHub repository, Slack development). Nothing is listed that does not exist.
//
// What is actually enforced: commands run on the person's paired device (approx-device). The device runs the setup
// script once per session before the first command (a failure stops the command) and routes commands through a local
// allow-list proxy (Limited: listed domains + package registries if allowed; None: nothing). That covers tools that
// honour HTTP(S)_PROXY; Approx cannot firewall someone's own computer, and the app says so. A Slack *connector* (reading Slack) is a different thing from a Slack *environment*
// (network rules for code that talks to Slack's APIs). The preset is labelled that way and never claims the connector.
import { one, all, run, now as ts, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, str, HttpError, clientIp } from '../http.js';
import { requireUser, rateLimit } from '../security.js';
import { connectorAccessToken, oauthApp, connectorDef } from '../connectors.js';

export const NETWORK = ['none', 'limited', 'full'];
export const DEFAULT_ENV = Object.freeze({ id: 'default', name: 'Default', builtin: true, preset: null, network: 'limited', allowed_domains: [], package_managers: true, setup_script: '' });
export const PRESETS = [
  { id: 'approx-ai', name: 'Approx-AI', type: 'Approx-AI development', network: 'limited', package_managers: true,
    allowed_domains: ['approx-ai.vercel.app', 'github.com', 'api.github.com', 'codeload.github.com', '*.githubusercontent.com'],
    description: 'For working on Approx AI itself: the production app, GitHub and package registries.' },
  { id: 'github', name: 'GitHub repository', type: 'GitHub repository development', network: 'limited', package_managers: true,
    allowed_domains: ['github.com', 'api.github.com', 'codeload.github.com', '*.githubusercontent.com'],
    description: 'Clone, fetch and call the GitHub API from your commands.' },
  { id: 'slack', name: 'Slack development', type: 'Slack app development', network: 'limited', package_managers: true,
    allowed_domains: ['slack.com', 'api.slack.com', 'hooks.slack.com', 'files.slack.com'],
    description: 'Network rules for code that calls Slack’s APIs (for example a Slack bot). This is not the Slack connector.' },
];
const DOMAIN_RE = /^(\*\.)?(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Parse and check an allowed-domains list: one host per line; only a leading "*." wildcard; no URLs, ports or IPs. */
export function parseDomains(input) {
  const lines = (Array.isArray(input) ? input : String(input ?? '').split(/[\r\n,]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const errors = []; const out = [];
  for (const d of lines) {
    if (/^[a-z]+:\/\//.test(d) || d.includes('/')) errors.push(`${d}: enter a domain, not a URL`);
    else if (d.includes(':')) errors.push(`${d}: ports are not allowed`);
    else if (d === '*' || /\*/.test(d.replace(/^\*\./, ''))) errors.push(`${d}: only a leading "*." wildcard is supported (e.g. *.example.com)`);
    else if (/^\d+(\.\d+){3}$/.test(d)) errors.push(`${d}: IP addresses are not allowed; use a domain`);
    else if (!DOMAIN_RE.test(d)) errors.push(`${d}: not a valid domain`);
    else if (!out.includes(d)) out.push(d);
  }
  if (out.length > 50) errors.push('At most 50 domains');
  return { domains: out, errors };
}

/** Validate an environment definition; throws a 400 listing every problem. */
export function validateEnv(b, existingNames = []) {
  const errors = [];
  const name = String(b.name ?? '').trim();
  if (!name) errors.push('Give the environment a name');
  else if (name.length > 40) errors.push('Name: at most 40 characters');
  else if (/^default$/i.test(name)) errors.push('"Default" is the built-in environment; choose another name');
  else if (existingNames.some((n) => n.toLowerCase() === name.toLowerCase())) errors.push(`You already have an environment named "${name}"`);
  const network = String(b.network ?? 'limited');
  if (!NETWORK.includes(network)) errors.push('Network access must be None, Limited or Full');
  if (network === 'full' && b.confirm_full !== true) errors.push('Full network access lets commands reach any site; confirm it explicitly');
  const { domains, errors: de } = parseDomains(b.allowed_domains);
  errors.push(...de);
  if (network === 'none' && domains.length) errors.push('With no network access, leave Allowed domains empty');
  if (network === 'full' && domains.length) errors.push('Full network access allows every domain; leave Allowed domains empty');
  const script = String(b.setup_script ?? '');
  if (script.length > 16_000) errors.push('Setup script: at most 16,000 characters');
  if (/\0/.test(script)) errors.push('Setup script must be plain text');
  if (b.preset != null && !PRESETS.some((p) => p.id === b.preset)) errors.push('Unknown preset');
  if (errors.length) throw new HttpError(400, 'invalid_environment', errors.join('. '), { errors });
  return { name, network, allowed_domains: domains, package_managers: b.package_managers !== false, setup_script: script.replace(/\r\n/g, '\n'), preset: b.preset ?? null };
}

const view = (e) => ({ id: e.id, name: e.name, builtin: false, preset: e.preset || null, type: PRESETS.find((p) => p.id === e.preset)?.type || 'Custom',
  network: e.network, allowed_domains: JSON.parse(e.allowed_domains || '[]'), package_managers: !!e.package_managers,
  setup_script: e.setup_script || '', has_setup_script: !!(e.setup_script || '').trim(), created_at: e.created_at });

/** The environment a session uses ('default' / null → the built-in one); throws 404 for someone else's. */
export async function resolveEnv(uid, id) {
  if (!id || id === 'default') return { ...DEFAULT_ENV, type: 'Built in' };
  const e = await one('SELECT * FROM code_environments WHERE id = ? AND user_id = ?', String(id), uid);
  if (!e) throw notFound('Environment not found');
  return view(e);
}

/** The rules a device receives with a job of this session. */
export async function jobEnvironment(session) {
  if (!session) return null;
  const e = await resolveEnv(session.user_id, session.environment_id).catch(() => ({ ...DEFAULT_ENV }));
  return { id: e.id, name: e.name, network: e.network, allowed_domains: e.allowed_domains, package_managers: e.package_managers,
    // Always sent: the device runs it once per session working copy (it keeps a marker), and again if that copy is lost.
    setup_script: (e.setup_script || '').trim() ? e.setup_script : null };
}

export function registerCodeEnvRoutes(r) {
  r.get('/api/code/environments', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const rows = (await all('SELECT * FROM code_environments WHERE user_id = ? ORDER BY created_at', u.id)).map(view);
    const devices = await all("SELECT id, name, status, last_seen_at FROM devices WHERE user_id = ? AND status = 'connected'", u.id);
    const online = devices.filter((d) => d.last_seen_at && Date.now() - d.last_seen_at < 90_000);
    sendJson(res, 200, {
      environments: [{ ...DEFAULT_ENV, type: 'Built in' }, ...rows],
      presets: PRESETS.map((p) => ({ ...p, exists: rows.some((x) => x.preset === p.id) })),
      runner: { devices: devices.length, online: online.length, sandbox: false,
        summary: online.length ? `Commands run on your device${online.length > 1 ? 's' : ''}: ${online.map((d) => d.name).join(', ')}`
          : devices.length ? 'Your paired device is offline; commands run when it reconnects' : 'No device paired yet: add one in Code to run commands. Sessions still work for editing, commits and the agent.' },
      enforcement: 'On your device, Approx runs the setup script once per session and sends commands through a local allow-list proxy, so tools that use proxy settings (curl, git, npm, pip…) can only reach allowed domains. Programs that ignore proxy settings are not restricted: Approx cannot firewall your computer.',
    });
  });
  // Check a definition without saving it (the form shows every problem before Create).
  r.post('/api/code/environments/validate', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const names = (await all('SELECT name FROM code_environments WHERE user_id = ?', u.id)).map((x) => x.name);
    sendJson(res, 200, { ok: true, environment: validateEnv(await readJson(req), names) });
  });
  r.post('/api/code/environments', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await rateLimit(`codeenv:${u.id}`, 60, 3600_000);
    const names = (await all('SELECT name FROM code_environments WHERE user_id = ?', u.id)).map((x) => x.name);
    if (names.length >= 30) throw bad('At most 30 environments; delete one first', 'environment_limit');
    const e = validateEnv(await readJson(req), names);
    const id = newId('env_'); const t = ts();
    await run('INSERT INTO code_environments (id,user_id,name,preset,network,allowed_domains,package_managers,setup_script,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, u.id, e.name, e.preset, e.network, JSON.stringify(e.allowed_domains), e.package_managers ? 1 : 0, e.setup_script, t, t);
    await audit(u.id, u.id, 'code.environment_created', id, clientIp(req), { network: e.network, domains: e.allowed_domains.length, setup_script: !!e.setup_script.trim() });
    sendJson(res, 201, { environment: view(await one('SELECT * FROM code_environments WHERE id = ?', id)) });
  });
  r.delete('/api/code/environments/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const e = await one('SELECT id FROM code_environments WHERE id = ? AND user_id = ?', String(p.id), u.id);
    if (!e) throw notFound('Environment not found');
    const n = (await one("SELECT COUNT(*) n FROM work_sessions WHERE environment_id = ? AND status = 'active'", e.id)).n;
    await run("UPDATE work_sessions SET environment_id = NULL WHERE environment_id = ?", e.id);
    await run('DELETE FROM code_environments WHERE id = ?', e.id);
    sendJson(res, 200, { deleted: true, sessions_moved_to_default: Number(n) });
  });

  // GitHub repositories of the person's connected GitHub account (via the GitHub connector). Never invented: when GitHub
  // is not set up on this server, or not connected, that is what the answer says.
  r.get('/api/code/github/repos', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const def = connectorDef('github');
    if (!oauthApp(def)) return sendJson(res, 200, { status: 'setup_required', repos: [] });
    const acc = await one('SELECT status, account_label FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, 'github');
    if (!acc) return sendJson(res, 200, { status: 'not_connected', repos: [] });
    let token;
    try { token = await connectorAccessToken(u.id, 'github'); } catch { return sendJson(res, 200, { status: 'error', account: acc.account_label, repos: [] }); }
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 100);
    const gr = await gh(token, '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member');
    const repos = gr.filter((x) => !q || x.full_name.toLowerCase().includes(q)).slice(0, 60)
      .map((x) => ({ full_name: x.full_name, private: !!x.private, default_branch: x.default_branch, description: x.description || '', updated_at: x.pushed_at || x.updated_at }));
    sendJson(res, 200, { status: 'connected', account: acc.account_label, repos });
  });
  r.get('/api/code/github/branches', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const repo = repoName(url.searchParams.get('repo'));
    const token = await githubToken(u.id);
    sendJson(res, 200, { branches: (await gh(token, `/repos/${repo}/branches?per_page=100`)).map((b) => b.name) });
  });
}

// ---------------------------------------------------------------- GitHub helpers (shared with the import route)
export const repoName = (v) => { const s = String(v || '').trim(); if (!/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(s)) throw bad('Repository must look like owner/name'); return s; };
export async function githubToken(uid) {
  if (!oauthApp(connectorDef('github'))) throw new HttpError(409, 'github_setup_required', 'GitHub is not set up on this server yet (Settings → Connectors → GitHub shows what an administrator must add).');
  try { return await connectorAccessToken(uid, 'github'); }
  catch { throw new HttpError(409, 'github_not_connected', 'Connect your GitHub account first (Settings → Connectors → GitHub).'); }
}
export async function gh(token, path, { raw = false } = {}) {
  const base = (process.env.GITHUB_OAUTH_API_URL || 'https://api.github.com').replace(/\/$/, '');
  const r = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}`, accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', 'user-agent': 'Approx-AI', 'x-github-api-version': '2022-11-28' }, signal: AbortSignal.timeout(20_000) });
  if (r.status === 404) throw notFound('Not found on GitHub (or your account cannot see it)');
  if (r.status === 401) throw new HttpError(409, 'github_not_connected', 'GitHub no longer accepts the saved sign-in. Reconnect GitHub in Settings → Connectors.');
  if (!r.ok) throw new HttpError(502, 'github_error', `GitHub answered HTTP ${r.status}`);
  return raw ? Buffer.from(await r.arrayBuffer()) : r.json();
}
