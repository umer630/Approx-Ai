// Settings, profile, memory, projects, notifications, data export.
import { one, all, run, now, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, str, oneOf, clientIp } from '../http.js';
import { requireUser } from '../security.js';
import { getModel, canUseModel, MODES } from '../models.js';
import { publicUser } from './auth.js';
import { readWorkspacePrefs, mergeWorkspacePrefs, RETENTION_DAYS, enforceRetention } from '../notify.js';
import { readPrefs, mergePrefs } from '../prefs.js';

export function registerAccountRoutes(r) {
  // ---------- settings & profile ----------
  r.get('/api/settings', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const s = await one('SELECT * FROM settings WHERE user_id = ?', u.id);
    sendJson(res, 200, { user: await publicUser(u), settings: {
      default_model: s.default_model, default_mode: s.default_mode, memory_enabled: !!s.memory_enabled,
      training_opt_in: !!s.training_opt_in, notifications_email: !!s.notifications_email, personalization: s.personalization, theme: s.theme,
      permissions_mode: s.permissions_mode || 'manual', notify_task_updates: s.notify_task_updates !== 0,
      chat_retention_days: s.chat_retention_days || 0, text_size: s.text_size || 'medium', default_workspace: s.default_workspace || 'home',
      workspace_prefs: readWorkspacePrefs(s.workspace_prefs), prefs: readPrefs(s.prefs),
    } });
  });

  r.patch('/api/settings', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    const sets = [];
    const args = [];
    if (b.default_model !== undefined) {
      const m = await getModel(b.default_model);
      if (!m || !await canUseModel(u, m)) throw bad('Model not available for this account');
      sets.push('default_model = ?'); args.push(m.id);
    }
    if (b.default_mode !== undefined) { sets.push('default_mode = ?'); args.push(oneOf(b.default_mode, 'default_mode', MODES)); }
    for (const k of ['memory_enabled', 'training_opt_in', 'notifications_email', 'notify_task_updates']) {
      if (b[k] !== undefined) { sets.push(`${k} = ?`); args.push(b[k] ? 1 : 0); }
    }
    if (b.personalization !== undefined) { sets.push('personalization = ?'); args.push(str(b.personalization, 'personalization', { max: 1500, required: false }) || ''); }
    if (b.theme !== undefined) { sets.push('theme = ?'); args.push(oneOf(b.theme, 'theme', ['dark', 'light', 'system'])); }
    if (b.chat_retention_days !== undefined) {
      if (!RETENTION_DAYS.includes(b.chat_retention_days)) throw bad(`chat_retention_days must be one of: ${RETENTION_DAYS.join(', ')} (0 = keep forever)`);
      sets.push('chat_retention_days = ?'); args.push(b.chat_retention_days);
    }
    if (b.text_size !== undefined) { sets.push('text_size = ?'); args.push(oneOf(b.text_size, 'text_size', ['small', 'medium', 'large'])); }
    if (b.default_workspace !== undefined) { sets.push('default_workspace = ?'); args.push(oneOf(b.default_workspace, 'default_workspace', ['home', 'work', 'code', 'education'])); }
    if (b.workspace_prefs !== undefined) {
      const cur = await one('SELECT workspace_prefs FROM settings WHERE user_id = ?', u.id);
      sets.push('workspace_prefs = ?'); args.push(mergeWorkspacePrefs(cur?.workspace_prefs, b.workspace_prefs));
    }
    if (b.permissions_mode !== undefined) { sets.push('permissions_mode = ?'); args.push(oneOf(b.permissions_mode, 'permissions_mode', ['manual', 'automatic'])); }
    if (b.prefs !== undefined) {
      const cur = await one('SELECT prefs FROM settings WHERE user_id = ?', u.id);
      sets.push('prefs = ?'); args.push(mergePrefs(cur?.prefs, b.prefs));
    }
    if (sets.length) await run(`UPDATE settings SET ${sets.join(', ')} WHERE user_id = ?`, ...args, u.id);
    if (b.training_opt_in === false) {
      // Withdrawing consent removes every chat from training eligibility immediately.
      await run('UPDATE chats SET training_eligible = 0 WHERE user_id = ?', u.id);
    }
    if (b.chat_retention_days) await enforceRetention(u.id);   // applies immediately, not only on the next visit
    if (b.training_opt_in !== undefined) await audit(u.id, u.id, b.training_opt_in ? 'consent.training_granted' : 'consent.training_withdrawn', u.id, clientIp(req));
    if (b.display_name !== undefined) await run('UPDATE profiles SET display_name = ? WHERE user_id = ?', str(b.display_name, 'display_name', { max: 80, required: false }) || '', u.id);
    if (b.full_name !== undefined) await run('UPDATE profiles SET full_name = ? WHERE user_id = ?', str(b.full_name, 'full_name', { max: 120, required: false }) || '', u.id);
    if (b.avatar_file_id !== undefined) {
      // The photo must be an image the person uploaded themselves (null removes it).
      if (b.avatar_file_id !== null && !await one("SELECT id FROM files WHERE id = ? AND user_id = ? AND kind = 'image' AND scan_status = 'clean'", String(b.avatar_file_id), u.id)) throw bad('Profile photo must be one of your uploaded images');
      await run('UPDATE profiles SET avatar_file_id = ? WHERE user_id = ?', b.avatar_file_id, u.id);
    }
    if (b.language !== undefined) await run('UPDATE profiles SET language = ? WHERE user_id = ?', oneOf(b.language, 'language', ['auto', 'en', 'ur', 'roman-ur']), u.id);
    res.statusCode = 200;
    const s = await one('SELECT * FROM settings WHERE user_id = ?', u.id);
    sendJson(res, 200, { status: 'saved', settings: { ...s, user_id: undefined, memory_enabled: !!s.memory_enabled, training_opt_in: !!s.training_opt_in,
      notifications_email: !!s.notifications_email, notify_task_updates: s.notify_task_updates !== 0, workspace_prefs: readWorkspacePrefs(s.workspace_prefs), prefs: readPrefs(s.prefs) },
      user: await publicUser(u) });
  });

  // Data export (privacy / portability)
  r.get('/api/account/export', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const data = {
      user: await publicUser(u),
      settings: await one('SELECT * FROM settings WHERE user_id = ?', u.id),
      memories: await all('SELECT id, content, created_at FROM memories WHERE user_id = ?', u.id),
      projects: await all('SELECT id, name, description, instructions, kind, created_at FROM projects WHERE user_id = ?', u.id),
      chats: await Promise.all((await all('SELECT id, title, model_id, mode, created_at FROM chats WHERE user_id = ?', u.id)).map(async (c) => ({
        ...c, messages: await all('SELECT role, content, model_id, created_at FROM messages WHERE chat_id = ? AND user_id = ? ORDER BY created_at', c.id, u.id),
      }))),
      files: await all('SELECT id, filename, size, sha256, created_at FROM files WHERE user_id = ?', u.id),
    };
    res.setHeader('Content-Disposition', 'attachment; filename="approx-ai-export.json"');
    sendJson(res, 200, data);
  });

  // ---------- memory (spec §17) ----------
  r.get('/api/memory', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const s = await one('SELECT memory_enabled FROM settings WHERE user_id = ?', u.id);
    sendJson(res, 200, { enabled: !!s.memory_enabled, memories: await all('SELECT id, content, source, created_at, updated_at FROM memories WHERE user_id = ? ORDER BY updated_at DESC', u.id) });
  });
  r.post('/api/memory', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    if ((await one('SELECT COUNT(*) c FROM memories WHERE user_id = ?', u.id)).c >= 200) throw bad('Memory limit (200 items) reached');
    const id = newId('mem_');
    await run('INSERT INTO memories (id,user_id,content,source,created_at,updated_at) VALUES (?,?,?,?,?,?)', id, u.id, str(b.content, 'content', { min: 2, max: 500 }), 'user', now(), now());
    sendJson(res, 201, { memory: await one('SELECT id, content, source, created_at, updated_at FROM memories WHERE id = ?', id) });
  });
  r.patch('/api/memory/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    const c = await run('UPDATE memories SET content = ?, updated_at = ? WHERE id = ? AND user_id = ?', str(b.content, 'content', { min: 2, max: 500 }), now(), p.id, u.id);
    if (!c.changes) throw notFound('Memory not found');
    sendJson(res, 200, { status: 'updated' });
  });
  r.delete('/api/memory/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    if (!(await run('DELETE FROM memories WHERE id = ? AND user_id = ?', p.id, u.id)).changes) throw notFound('Memory not found');
    sendJson(res, 200, { status: 'deleted' });
  });
  r.delete('/api/memory', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await run('DELETE FROM memories WHERE user_id = ?', u.id);
    await audit(u.id, u.id, 'memory.cleared', u.id, clientIp(req));
    sendJson(res, 200, { status: 'cleared' });
  });

  // ---------- projects / knowledge spaces (spec §16) ----------
  // Context repositories: up to 10 "owner/name" strings (validated; never fetched here).
  const reposIn = (v) => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.length > 10) throw bad('context_repos must be a list of at most 10 repositories');
    const out = [...new Set(v.map((x) => String(x || '').trim()))];
    for (const x of out) if (!/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(x)) throw bad('Repository must look like owner/name');
    return out;
  };
  const projView = async (p) => ({ ...p, context_repos: (() => { try { return JSON.parse(p.context_repos || '[]'); } catch { return []; } })(),
    chat_count: (await one('SELECT COUNT(*) c FROM chats WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL', p.id, p.user_id)).c,
    file_count: (await one('SELECT COUNT(*) c FROM files WHERE project_id = ? AND user_id = ?', p.id, p.user_id)).c,
    user_id: undefined });
  const projectSuggestions = async (uid, pr) => {
    const out = [];
    const clip = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);
    const goal = String(pr.description || '').replace(/\s+/g, ' ').trim();
    if (goal) out.push({ kind: 'goal', title: `Plan next steps: ${clip(goal, 60)}`, prompt: `Help me plan the next steps for this project. The goal is: ${goal}` });
    const files = await all("SELECT id, filename FROM files WHERE project_id = ? AND user_id = ? AND scan_status = 'clean' ORDER BY created_at DESC LIMIT 2", pr.id, uid);
    for (const f of files) out.push({ kind: 'file', file_id: f.id, title: `Summarise ${clip(f.filename, 50)}`, prompt: `Summarise the key points of the project file "${f.filename}" and list anything I should act on.` });
    for (const repo of (pr.context_repos || []).slice(0, 1)) out.push({ kind: 'repo', repo, title: `What to work on next in ${repo}`, prompt: `Look at the linked repository ${repo} and suggest what to work on next in this project.` });
    const stale = await one("SELECT id, title FROM chats WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL AND COALESCE(archived,0) = 0 AND temporary = 0 AND updated_at < ? ORDER BY updated_at DESC LIMIT 1", pr.id, uid, now() - 3 * 86_400_000);
    if (stale) out.push({ kind: 'continue', chat_id: stale.id, title: `Pick up “${clip(stale.title || 'Untitled', 50)}”`, prompt: null });
    return out.slice(0, 4);
  };
  const ownProject = async (uid, id) => { const p = await one('SELECT * FROM projects WHERE id = ? AND user_id = ?', id, uid); if (!p) throw notFound('Project not found'); return p; };

  r.get('/api/projects', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const kind = url.searchParams.get('kind');
    // FAB 500X workspace projects are listed by /api/fab500x/projects (grant-checked), not here.
    const rows = kind ? await all("SELECT * FROM projects WHERE user_id = ? AND kind = ? AND (workspace IS NULL OR workspace != 'fab500x') ORDER BY updated_at DESC", u.id, kind)
      : await all("SELECT * FROM projects WHERE user_id = ? AND (workspace IS NULL OR workspace != 'fab500x') ORDER BY updated_at DESC", u.id);
    // Pinned projects first (pins are kept in the person's preferences), then the most recently updated.
    const pins = readPrefs((await one('SELECT prefs FROM settings WHERE user_id = ?', u.id))?.prefs).pinned_projects || [];
    const ordered = [...pins.map((id) => rows.find((x) => x.id === id)).filter(Boolean), ...rows.filter((x) => !pins.includes(x.id))];
    sendJson(res, 200, { projects: await Promise.all(ordered.map(async (x) => ({ ...(await projView(x)), pinned: pins.includes(x.id) }))) });
  });
  r.post('/api/projects', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    if ((await one('SELECT COUNT(*) c FROM projects WHERE user_id = ?', u.id)).c >= 100) throw bad('Project limit reached');
    const id = newId('prj_');
    const repos = reposIn(b.context_repos);
    await run('INSERT INTO projects (id,user_id,name,description,instructions,kind,context_repos,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, u.id, str(b.name, 'name', { min: 1, max: 100 }), str(b.description, 'description', { max: 1000, required: false }) || '',
      str(b.instructions, 'instructions', { max: 8000, required: false }) || '', oneOf(b.kind, 'kind', ['knowledge', 'fabbox', 'coeprox'], 'knowledge'),
      repos?.length ? JSON.stringify(repos) : null, now(), now());
    // Existing files chosen as context move into the project (only the person's own files, not already in another project).
    if (b.file_ids !== undefined) {
      if (!Array.isArray(b.file_ids) || b.file_ids.length > 50 || b.file_ids.some((x) => typeof x !== 'string')) throw bad('file_ids must be a list of at most 50 file ids');
      for (const fid of new Set(b.file_ids)) await run('UPDATE files SET project_id = ? WHERE id = ? AND user_id = ? AND project_id IS NULL', id, fid, u.id);
    }
    sendJson(res, 201, { project: await projView(await ownProject(u.id, id)) });
  });
  // Suggested threads (reference project screen): built only from this project's own data — its goal, its newest
  // scanned files, its linked repositories and its own threads left untouched for 3+ days. No model call, no credits.
  r.get('/api/projects/:id/suggestions', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const pr = await projView(await ownProject(u.id, p.id));
    sendJson(res, 200, { suggestions: await projectSuggestions(u.id, pr) });
  });
  r.get('/api/projects/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const pr = await ownProject(u.id, p.id);
    sendJson(res, 200, {
      project: await projView(pr),
      // Threads of the project: pinned first (pins in preferences), each with its archived state.
      chats: await (async () => {
        const pins = readPrefs((await one('SELECT prefs FROM settings WHERE user_id = ?', u.id))?.prefs).pinned_threads || [];
        const rows = await all('SELECT id, title, model_id, archived, updated_at FROM chats WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL AND temporary = 0 ORDER BY updated_at DESC', pr.id, u.id);
        return [...pins.map((id) => rows.find((x) => x.id === id)).filter(Boolean), ...rows.filter((x) => !pins.includes(x.id))]
          .map((x) => ({ ...x, archived: !!x.archived, pinned: pins.includes(x.id) }));
      })(),
      scheduled: await all('SELECT id, name, frequency, start_at, timezone, enabled, next_run_at FROM scheduled_tasks WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC', pr.id, u.id),
      files: await all('SELECT id, filename, kind, size, scan_status, created_at FROM files WHERE project_id = ? AND user_id = ?', pr.id, u.id),
    });
  });
  r.patch('/api/projects/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const pr = await ownProject(u.id, p.id);
    const b = await readJson(req);
    const repos = reposIn(b.context_repos);
    if (repos !== undefined) await run('UPDATE projects SET context_repos = ? WHERE id = ?', repos.length ? JSON.stringify(repos) : null, pr.id);
    await run('UPDATE projects SET name = ?, description = ?, instructions = ?, updated_at = ? WHERE id = ?',
      b.name !== undefined ? str(b.name, 'name', { min: 1, max: 100 }) : pr.name,
      b.description !== undefined ? str(b.description, 'description', { max: 1000, required: false }) || '' : pr.description,
      b.instructions !== undefined ? str(b.instructions, 'instructions', { max: 8000, required: false }) || '' : pr.instructions,
      now(), pr.id);
    sendJson(res, 200, { project: await projView(await ownProject(u.id, pr.id)) });
  });
  r.delete('/api/projects/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await ownProject(u.id, p.id);
    const { removeFileBlobs } = await import('./files.js');
    await removeFileBlobs(await all('SELECT storage_key FROM files WHERE project_id = ? AND user_id = ?', p.id, u.id));
    await run('DELETE FROM projects WHERE id = ? AND user_id = ?', p.id, u.id);
    sendJson(res, 200, { status: 'deleted' });
  });

  // ---------- notifications ----------
  r.get('/api/notifications', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { notifications: (await all('SELECT id, title, body, kind, link, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', u.id)),
      unread: (await one('SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL', u.id)).n });
  });
  r.post('/api/notifications/read-all', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), u.id);
    sendJson(res, 200, { status: 'ok' });
  });
  r.delete('/api/notifications/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const r2 = await run('DELETE FROM notifications WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!r2.changes) throw notFound('Notification not found');
    sendJson(res, 200, { status: 'deleted' });
  });
  r.delete('/api/notifications', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await run('DELETE FROM notifications WHERE user_id = ?', u.id);
    sendJson(res, 200, { status: 'cleared' });
  });

  // ---------- data controls ----------
  // Archive every active conversation, or permanently delete all conversations and work sessions (typed confirmation).
  r.post('/api/account/data/archive-chats', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const r2 = await run('UPDATE chats SET archived = 1 WHERE user_id = ? AND archived = 0 AND deleted_at IS NULL', u.id);
    await audit(u.id, u.id, 'data.chats_archived', u.id, clientIp(req), { count: r2.changes });
    sendJson(res, 200, { status: 'archived', count: r2.changes });
  });
  r.post('/api/account/data/delete-chats', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    if (b.confirm !== 'DELETE') throw bad('Type DELETE to confirm', 'confirmation_required');
    const r2 = await run('DELETE FROM chats WHERE user_id = ?', u.id);
    await run('DELETE FROM work_sessions WHERE user_id = ?', u.id);
    await audit(u.id, u.id, 'data.chats_deleted', u.id, clientIp(req), { count: r2.changes });
    sendJson(res, 200, { status: 'deleted', count: r2.changes });
  });
  r.post('/api/notifications/:id/read', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?', now(), p.id, u.id);
    sendJson(res, 200, { status: 'ok' });
  });
}
