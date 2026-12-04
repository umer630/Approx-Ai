// Plugin management: inspect a package, install it (disabled), review permissions and the script report, enable
// (= accept the declared permissions; its skills join the person's skills, its commands become /commands in chat),
// disable, update to a newer version and remove. Install from a file only — there is no public marketplace.
import { one, all, run, now, audit } from '../db.js';
import { readBody, readJson, sendJson, bad, notFound, newId, HttpError, clientIp } from '../http.js';
import { requireUser, rateLimit } from '../security.js';
import { validatePackage, unzipSafe, PluginError, MAX_PACKAGE, cmpVersion } from '../plugins.js';

const view = (p, full = false) => {
  const data = JSON.parse(p.data || '{}');
  return {
    id: p.id, slug: p.slug, name: p.name, version: p.version, description: p.description, author: p.author, enabled: !!p.enabled,
    permissions: JSON.parse(p.permissions || '[]'), connectors: data.manifest?.connectors || [], homepage: data.manifest?.homepage || '',
    skills: (data.skills || []).map((x) => ({ name: x.name, description: x.description, ...(full ? { instructions: x.instructions } : {}) })),
    commands: (data.commands || []).map((c) => ({ name: c.name, description: c.description, ...(full ? { prompt: c.prompt } : {}) })),
    scripts: (data.scripts || []).map((x) => ({ path: x.path, bytes: x.bytes, risk: x.risk, findings: x.findings, ...(full ? { source: x.source } : {}) })),
    warnings: data.warnings || [], scripts_executed: false, created_at: p.created_at, updated_at: p.updated_at,
  };
};

async function readPackage(req) {
  const buf = await readBody(req, MAX_PACKAGE + 1024);
  try {
    const v = validatePackage(buf);
    // Keep script sources for review in the app (they are text and are never executed).
    const files = unzipSafe(buf);
    for (const sc of v.scripts) { const k = [...files.keys()].find((x) => x === sc.path || x.endsWith(`/${sc.path}`)); sc.source = k ? files.get(k).toString('utf8').slice(0, 200_000) : ''; }
    return v;
  } catch (e) {
    if (e instanceof PluginError) throw new HttpError(422, 'invalid_plugin', e.message, e.details || {});
    throw e;
  }
}

async function syncSkills(userId, plugin, v) {
  await run('DELETE FROM skills WHERE user_id = ? AND plugin_id = ?', userId, plugin.id);
  if (!plugin.enabled) return;
  const own = await one('SELECT COUNT(*) n FROM skills WHERE user_id = ?', userId);
  if ((own?.n || 0) + v.skills.length > 100) throw new HttpError(409, 'too_many_skills', 'Enabling this plugin would exceed 100 skills. Remove some skills first.');
  const t = now();
  for (const sk of v.skills) await run('INSERT INTO skills (id,user_id,name,description,instructions,auto,plugin_id,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?,?)', newId('skl_'), userId, sk.name, sk.description, sk.instructions, plugin.id, t, t);
}

/** The slash command a chat message starts with, when an enabled plugin provides it: { name, plugin, prompt, input }. */
export async function pluginCommand(userId, text) {
  const m = /^\/([a-z][a-z0-9-]{1,31})(?:\s+([\s\S]*))?$/.exec(String(text || '').trim());
  if (!m) return null;
  for (const p of await all('SELECT name, data FROM plugins WHERE user_id = ? AND enabled = 1', userId).catch(() => [])) {
    const c = (JSON.parse(p.data || '{}').commands || []).find((x) => x.name === m[1]);
    if (c) return { name: c.name, plugin: p.name, prompt: c.prompt, input: (m[2] || '').trim() };
  }
  return null;
}

export function registerPluginRoutes(r) {
  r.get('/api/plugins', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { plugins: (await all('SELECT * FROM plugins WHERE user_id = ? ORDER BY created_at', u.id)).map((p) => view(p)), marketplace: false });
  });
  r.get('/api/plugins/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const x = await one('SELECT * FROM plugins WHERE id = ? AND user_id = ?', p.id, u.id); if (!x) throw notFound('Plugin not found');
    sendJson(res, 200, { plugin: view(x, true) });
  });
  // Validate a package without installing it.
  r.post('/api/plugins/inspect', async (req, res, ctx) => {
    const u = requireUser(ctx); await rateLimit(`plugins:${u.id}`, 60, 3600_000);
    const v = await readPackage(req);
    const existing = await one('SELECT version FROM plugins WHERE user_id = ? AND slug = ?', u.id, v.manifest.id);
    sendJson(res, 200, { ok: true, manifest: v.manifest, skills: v.skills.map((x) => ({ name: x.name, description: x.description })), commands: v.commands.map((c) => ({ name: c.name, description: c.description })),
      scripts: v.scripts.map(({ source, ...rest }) => rest), warnings: v.warnings, installed_version: existing?.version || null, scripts_executed: false });
  });
  // Install: stored disabled; nothing it contains is used until the person reviews and enables it.
  r.post('/api/plugins', async (req, res, ctx) => {
    const u = requireUser(ctx); await rateLimit(`plugins:${u.id}`, 60, 3600_000);
    const v = await readPackage(req);
    if (await one('SELECT id FROM plugins WHERE user_id = ? AND slug = ?', u.id, v.manifest.id)) throw new HttpError(409, 'already_installed', `${v.manifest.name} is already installed. Use Update to install a newer version.`);
    if (((await one('SELECT COUNT(*) n FROM plugins WHERE user_id = ?', u.id))?.n || 0) >= 30) throw bad('You can install up to 30 plugins.');
    const id = newId('plg_'); const t = now();
    await run('INSERT INTO plugins (id,user_id,slug,name,version,description,author,permissions,data,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,?)',
      id, u.id, v.manifest.id, v.manifest.name, v.manifest.version, v.manifest.description, v.manifest.author, JSON.stringify(v.manifest.permissions), JSON.stringify(v), t, t);
    await audit(u.id, u.id, 'plugin.installed', `${v.manifest.id}@${v.manifest.version}`, clientIp(req));
    sendJson(res, 201, { plugin: view(await one('SELECT * FROM plugins WHERE id = ?', id), true) });
  });
  // Update to a newer version of the same plugin. New permissions → disabled until approved again.
  r.put('/api/plugins/:id/package', async (req, res, ctx, p) => {
    const u = requireUser(ctx); await rateLimit(`plugins:${u.id}`, 60, 3600_000);
    const x = await one('SELECT * FROM plugins WHERE id = ? AND user_id = ?', p.id, u.id); if (!x) throw notFound('Plugin not found');
    const v = await readPackage(req);
    if (v.manifest.id !== x.slug) throw bad(`This package is "${v.manifest.id}", not "${x.slug}".`, 'wrong_plugin');
    if (cmpVersion(v.manifest.version, x.version) <= 0) throw new HttpError(409, 'not_newer', `Version ${v.manifest.version} is not newer than the installed ${x.version}.`);
    const before = new Set(JSON.parse(x.permissions)); const added = v.manifest.permissions.filter((q) => !before.has(q));
    const enabled = x.enabled && !added.length ? 1 : 0;
    await run('UPDATE plugins SET name = ?, version = ?, description = ?, author = ?, permissions = ?, data = ?, enabled = ?, updated_at = ? WHERE id = ?',
      v.manifest.name, v.manifest.version, v.manifest.description, v.manifest.author, JSON.stringify(v.manifest.permissions), JSON.stringify(v), enabled, now(), x.id);
    await syncSkills(u.id, { id: x.id, enabled }, v);
    await audit(u.id, u.id, 'plugin.updated', `${x.slug}@${x.version}→${v.manifest.version}`, clientIp(req), { added_permissions: added });
    sendJson(res, 200, { plugin: view(await one('SELECT * FROM plugins WHERE id = ?', x.id), true), added_permissions: added, needs_approval: !!(x.enabled && added.length) });
  });
  // Enable = the person accepts exactly the declared permissions (sent back by the app so an update cannot slip new ones in).
  r.post('/api/plugins/:id/enable', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const x = await one('SELECT * FROM plugins WHERE id = ? AND user_id = ?', p.id, u.id); if (!x) throw notFound('Plugin not found');
    const want = [...JSON.parse(x.permissions)].sort(); const got = [...new Set((Array.isArray(b.accept_permissions) ? b.accept_permissions : []).map(String))].sort();
    if (JSON.stringify(want) !== JSON.stringify(got)) throw new HttpError(409, 'permissions_changed', 'Review and accept the plugin\'s current permissions to enable it.', { permissions: want });
    await syncSkills(u.id, { id: x.id, enabled: 1 }, JSON.parse(x.data));
    await run('UPDATE plugins SET enabled = 1, updated_at = ? WHERE id = ?', now(), x.id);
    await audit(u.id, u.id, 'plugin.enabled', x.slug, clientIp(req), { permissions: want });
    sendJson(res, 200, { plugin: view(await one('SELECT * FROM plugins WHERE id = ?', x.id)) });
  });
  r.post('/api/plugins/:id/disable', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const x = await one('SELECT * FROM plugins WHERE id = ? AND user_id = ?', p.id, u.id); if (!x) throw notFound('Plugin not found');
    await run('UPDATE plugins SET enabled = 0, updated_at = ? WHERE id = ?', now(), x.id);
    await run('DELETE FROM skills WHERE user_id = ? AND plugin_id = ?', u.id, x.id);
    await audit(u.id, u.id, 'plugin.disabled', x.slug, clientIp(req));
    sendJson(res, 200, { plugin: view(await one('SELECT * FROM plugins WHERE id = ?', x.id)) });
  });
  r.delete('/api/plugins/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const x = await one('SELECT * FROM plugins WHERE id = ? AND user_id = ?', p.id, u.id); if (!x) throw notFound('Plugin not found');
    await run('DELETE FROM skills WHERE user_id = ? AND plugin_id = ?', u.id, x.id);
    await run('DELETE FROM plugins WHERE id = ?', x.id);
    await audit(u.id, u.id, 'plugin.removed', x.slug, clientIp(req));
    sendJson(res, 200, { removed: true });
  });
}
