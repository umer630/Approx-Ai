// Widgets gallery (reference "Widgets · Beta"): the person's own widgets, shown in the web gallery (#/widgets) and on
// the Android home-screen widget (ApproxWidget.java reads GET /api/widgets/feed). Every value comes from the person's
// own rows at request time — usage from quota.js, chats, scheduled tasks, projects. Nothing is estimated, no model call.
import { one, all, run, now } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, str } from '../http.js';
import { requireUser } from '../security.js';
import { usageSummary } from '../quota.js';

export const WIDGET_TEMPLATES = [
  { kind: 'usage', title: 'Usage', description: 'How much of your request limit is used, and when it resets.' },
  { kind: 'quick_ask', title: 'Ask Approx', description: 'One tap to a new chat.' },
  { kind: 'recent_chats', title: 'Recent chats', description: 'Your three latest chats.' },
  { kind: 'next_scheduled', title: 'Next scheduled task', description: 'What runs next and when.' },
  { kind: 'project', title: 'Project', description: 'Open one project and see its latest thread.' },
];
// "Describe your own" becomes a prompt shortcut: a tap opens a new chat with the person's own words ready to send.
const KINDS = [...WIDGET_TEMPLATES.map((t) => t.kind), 'prompt'];
const MAX_WIDGETS = 12;

const parse = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };

/** Live data for one widget: { line, sub, route, pct? } — route is the web hash the tap opens. */
export async function widgetData(user, w) {
  const cfg = parse(w.config);
  switch (w.kind) {
    case 'usage': {
      const u = await usageSummary(user);
      const lims = [
        u.window.limit > 0 && { name: u.window.minutes === 60 ? 'hourly limit' : `${u.window.minutes}-minute limit`, used: u.window.used, limit: u.window.limit, resets_at: u.window.resets_at },
        u.cycle.limit > 0 && { name: `${u.cycle.days}-day limit`, used: u.cycle.used, limit: u.cycle.limit, resets_at: u.cycle.renews_at },
        u.weekly.limit > 0 && { name: 'weekly limit', used: u.weekly.used, limit: u.weekly.limit, resets_at: u.weekly.resets_at },
      ].filter(Boolean).map((x) => ({ ...x, pct: Math.min(100, Math.round((x.used / x.limit) * 100)) })).sort((a, b) => b.pct - a.pct);
      const top = lims[0];
      if (!top) return { line: 'No limit set', sub: '', route: '#/settings/usage' };
      return { line: `${top.pct}% of ${top.name}`, sub: `${top.used} of ${top.limit} requests`, pct: top.pct, resets_at: top.resets_at, route: '#/settings/usage' };
    }
    case 'quick_ask': return { line: 'Ask Approx', sub: 'New chat', route: '#/' };
    case 'prompt': return { line: w.title, sub: 'Tap to start', route: '#/', prompt: cfg.prompt || w.title };
    case 'recent_chats': {
      const rows = await all('SELECT id, title, updated_at FROM chats WHERE user_id = ? AND deleted_at IS NULL AND COALESCE(archived,0) = 0 AND temporary = 0 ORDER BY updated_at DESC LIMIT 3', user.id);
      return { line: rows[0]?.title || 'No chats yet', sub: rows.length > 1 ? rows.slice(1).map((r) => r.title).join(' · ') : '',
        route: rows[0] ? `#/c/${rows[0].id}` : '#/', items: rows.map((r) => ({ id: r.id, title: r.title, route: `#/c/${r.id}` })) };
    }
    case 'next_scheduled': {
      const t = await one('SELECT id, name, next_run_at FROM scheduled_tasks WHERE user_id = ? AND enabled = 1 AND next_run_at IS NOT NULL ORDER BY next_run_at ASC LIMIT 1', user.id);
      return t ? { line: t.name, sub: 'Next run', at: t.next_run_at, route: '#/scheduled' } : { line: 'Nothing scheduled', sub: '', route: '#/scheduled' };
    }
    case 'project': {
      const p = cfg.project_id ? await one('SELECT id, name FROM projects WHERE id = ? AND user_id = ?', cfg.project_id, user.id) : null;
      if (!p) return { line: 'Project removed', sub: '', route: '#/projects' };
      const c = await one('SELECT title FROM chats WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1', p.id, user.id);
      return { line: p.name, sub: c ? `Latest: ${c.title}` : 'No threads yet', route: `#/projects/${p.id}` };
    }
    default: return { line: w.title, sub: '', route: '#/' };
  }
}

const view = async (user, w) => ({ id: w.id, kind: w.kind, title: w.title, config: parse(w.config), position: w.position, created_at: w.created_at, data: await widgetData(user, w) });
const listOf = async (user) => Promise.all((await all('SELECT * FROM widgets WHERE user_id = ? ORDER BY position, created_at', user.id)).map((w) => view(user, w)));

export function registerWidgetRoutes(r) {
  r.get('/api/widgets', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { templates: WIDGET_TEMPLATES, widgets: await listOf(u), max: MAX_WIDGETS });
  });
  // Compact feed for the Android home-screen widget (same data, same owner check).
  r.get('/api/widgets/feed', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { widgets: (await listOf(u)).map((w) => ({ id: w.id, kind: w.kind, title: w.title, ...w.data })), at: now() });
  });
  r.post('/api/widgets', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    const kind = String(b.kind || '');
    if (!KINDS.includes(kind)) throw bad(`kind must be one of: ${KINDS.join(', ')}`);
    if ((await one('SELECT COUNT(*) c FROM widgets WHERE user_id = ?', u.id)).c >= MAX_WIDGETS) throw bad(`You can have up to ${MAX_WIDGETS} widgets`);
    const cfg = {};
    let title = WIDGET_TEMPLATES.find((t) => t.kind === kind)?.title || '';
    if (kind === 'prompt') {
      cfg.prompt = str(b.prompt, 'prompt', { min: 3, max: 500 });
      title = b.title ? str(b.title, 'title', { min: 1, max: 60 }) : cfg.prompt.replace(/\s+/g, ' ').slice(0, 40);
    }
    if (kind === 'project') {
      const p = await one('SELECT id, name FROM projects WHERE id = ? AND user_id = ?', String(b.project_id || ''), u.id);
      if (!p) throw notFound('Project not found');
      cfg.project_id = p.id; title = p.name;
    }
    const id = newId('wdg_');
    const pos = ((await one('SELECT MAX(position) m FROM widgets WHERE user_id = ?', u.id))?.m ?? -1) + 1;
    await run('INSERT INTO widgets (id,user_id,kind,title,config,position,created_at) VALUES (?,?,?,?,?,?,?)', id, u.id, kind, title, JSON.stringify(cfg), pos, now());
    sendJson(res, 201, { widget: await view(u, await one('SELECT * FROM widgets WHERE id = ?', id)) });
  });
  r.delete('/api/widgets/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    if (!(await run('DELETE FROM widgets WHERE id = ? AND user_id = ?', p.id, u.id)).changes) throw notFound('Widget not found');
    sendJson(res, 200, { status: 'deleted' });
  });
}
