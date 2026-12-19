// AI-managed workspace: when a chat message asks to create a project, start a thread in a project, add an update to
// an existing thread, or create, move or pause a schedule, the model proposes ONE structured action. Nothing changes
// until the person presses Confirm on the card in the chat (POST /api/workspace-actions/:id/confirm). Missing details
// (a date, a time, which project) are asked for in the answer instead of being guessed. Proposals are stored as
// tool_approvals rows with connector_key 'workspace', so no new table is needed.
import crypto from 'node:crypto';
import { one, all, run, now } from './db.js';
import { HttpError } from './http.js';

export const WS_KEY = 'workspace';
export const ACTIONS = ['create_project', 'create_thread', 'add_to_thread', 'create_schedule', 'reschedule', 'pause_schedule'];
const FREQ = ['once', 'hourly', 'daily', 'weekdays', 'weekly'];

// Cheap gate: only messages that talk about projects, threads or time-based plans pay for an extra planning call.
const GATE = /\b(projects?|threads?|discussions?|schedul\w*|remind\w*|reminders?|deadlines?|meetings?|recurring|every\s+(day|morning|evening|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|tomorrow|tonight|next\s+(week|month|monday|tuesday|wednesday|thursday|friday)|reschedul\w*|postpone|track progress|update (the|this|my) (project|thread))\b|کل|پروجیکٹ/i;
export function mentionsWorkspace(text) { return GATE.test(String(text || '')); }

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const norm = (v) => clean(v, 200).toLowerCase();

/** The person's projects, the threads of each and their schedules: names only, for the planner. */
async function workspaceIndex(userId) {
  const projects = await all("SELECT id, name FROM projects WHERE user_id = ? AND (workspace IS NULL OR workspace != 'fab500x') ORDER BY updated_at DESC LIMIT 40", userId);
  const threads = await all('SELECT id, title, project_id FROM chats WHERE user_id = ? AND project_id IS NOT NULL AND deleted_at IS NULL AND temporary = 0 ORDER BY updated_at DESC LIMIT 80', userId);
  const schedules = await all('SELECT id, name, project_id, frequency, enabled FROM scheduled_tasks WHERE user_id = ? ORDER BY created_at DESC LIMIT 40', userId);
  return { projects, threads, schedules };
}

export function intentPrompt(text, idx, { timezone, nowIso, currentProject }) {
  const pj = idx.projects.map((p) => `- ${p.name}`).join('\n') || '(none)';
  const th = idx.threads.map((t) => `- "${t.title}" in project "${idx.projects.find((p) => p.id === t.project_id)?.name || '?'}"`).join('\n') || '(none)';
  const sc = idx.schedules.map((s) => `- ${s.name} (${s.frequency}${s.enabled ? '' : ', paused'})`).join('\n') || '(none)';
  return 'You manage the person\'s Approx AI workspace. Decide whether their message asks you to change it.\n'
    + `Now: ${nowIso} in the person's time zone ${timezone || 'unknown'}.${currentProject ? ` They are inside the project "${currentProject}".` : ''}\n`
    + `Their projects:\n${pj}\nThreads (conversations inside projects):\n${th}\nScheduled items:\n${sc}\n\n`
    + `Message: """${String(text).slice(0, 3000)}"""\n\n`
    + 'Reply with ONLY one JSON object, no prose. Shape:\n'
    + '{"action":"none|create_project|create_thread|add_to_thread|create_schedule|reschedule|pause_schedule",'
    + '"project":"existing project name or new name","description":"","thread":"existing or new thread title","update":"text to add to the thread",'
    + '"schedule":"existing scheduled item name","name":"","instructions":"what should happen at that time","start_local":"YYYY-MM-DDTHH:MM",'
    + '"frequency":"once|hourly|daily|weekdays|weekly","missing":["date","time","project",...]}\n'
    + 'Rules: use "none" unless the message clearly asks to create or change a project, thread or schedule (questions, chat and '
    + 'ideas are "none"). Reuse an existing project or thread when the message refers to it; never invent a duplicate. '
    + 'start_local is wall-clock time in the person\'s time zone. If the date or time of a schedule is not given or not clear, '
    + 'leave start_local empty and list what is missing. If a thread action does not say which project and they are not inside one, '
    + 'list "project" as missing.';
}

export function parseIntent(out) {
  const m = /\{[\s\S]*\}/.exec(String(out || ''));
  if (!m) return { action: 'none' };
  let j; try { j = JSON.parse(m[0]); } catch { return { action: 'none' }; }
  const action = ACTIONS.includes(j.action) ? j.action : 'none';
  return {
    action,
    project: clean(j.project, 100), description: clean(j.description, 500), thread: clean(j.thread, 100), update: String(j.update ?? '').trim().slice(0, 4000),
    schedule: clean(j.schedule, 100), name: clean(j.name, 100), instructions: String(j.instructions ?? '').trim().slice(0, 2000),
    start_local: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(j.start_local || '')) ? String(j.start_local) : '',
    frequency: FREQ.includes(j.frequency) ? j.frequency : 'once',
    missing: Array.isArray(j.missing) ? j.missing.map((x) => clean(x, 30)).filter(Boolean).slice(0, 5) : [],
  };
}

const findByName = (rows, name, key = 'name') => {
  const n = norm(name);
  if (!n) return null;
  return rows.find((r) => norm(r[key]) === n) || rows.find((r) => norm(r[key]).includes(n) || n.includes(norm(r[key])));
};

/**
 * Turn a parsed intent into a concrete, checked proposal: { ok, summary, args } or { ok: false, missing: [...] }.
 * Existing projects, threads and schedules are matched by name within the person's own data only.
 */
export function resolveIntent(it, idx, { timezone, currentProjectId }) {
  const missing = [...it.missing];
  const proj = it.project ? findByName(idx.projects, it.project) : (currentProjectId ? idx.projects.find((p) => p.id === currentProjectId) : null);
  switch (it.action) {
    case 'create_project': {
      if (!it.project) missing.push('project name');
      if (proj && norm(proj.name) === norm(it.project)) return { ok: false, exists: true, message: `A project named "${proj.name}" already exists.` };
      if (missing.length) return { ok: false, missing };
      return { ok: true, summary: `Create the project "${it.project}"`, args: { name: it.project, description: it.description } };
    }
    case 'create_thread': {
      if (!proj) missing.push('project');
      if (!it.thread) missing.push('thread title');
      if (missing.length) return { ok: false, missing };
      const dup = idx.threads.find((t) => t.project_id === proj.id && norm(t.title) === norm(it.thread));
      if (dup) return { ok: false, exists: true, message: `The project "${proj.name}" already has a thread "${dup.title}".` };
      return { ok: true, summary: `Start the thread "${it.thread}" in "${proj.name}"`, args: { project_id: proj.id, project: proj.name, title: it.thread, first: it.update } };
    }
    case 'add_to_thread': {
      const pool = proj ? idx.threads.filter((t) => t.project_id === proj.id) : idx.threads;
      const th = findByName(pool, it.thread, 'title');
      if (!th) missing.push('thread');
      if (!it.update) missing.push('update text');
      if (missing.length) return { ok: false, missing };
      const pName = idx.projects.find((p) => p.id === th.project_id)?.name || '';
      return { ok: true, summary: `Add an update to "${th.title}"${pName ? ` in "${pName}"` : ''}`, args: { chat_id: th.id, title: th.title, update: it.update } };
    }
    case 'create_schedule': {
      if (!it.start_local) missing.push('date and time');
      if (!timezone) missing.push('time zone');
      if (!it.instructions && !it.name) missing.push('what to schedule');
      if (it.project && !proj) missing.push('project');
      if (missing.length) return { ok: false, missing };
      const name = it.name || it.instructions.slice(0, 60);
      const when = `${it.start_local.replace('T', ' ')} (${timezone})${it.frequency === 'once' ? '' : `, ${it.frequency}`}`;
      return { ok: true, summary: `Schedule "${name}" for ${when}${proj ? ` in "${proj.name}"` : ''}`,
        args: { name, instructions: it.instructions || name, start_at: it.start_local, timezone, frequency: it.frequency, project_id: proj?.id || null } };
    }
    case 'reschedule':
    case 'pause_schedule': {
      const s = findByName(idx.schedules, it.schedule || it.name);
      if (!s) missing.push('which scheduled item');
      if (it.action === 'reschedule' && !it.start_local) missing.push('new date and time');
      if (it.action === 'reschedule' && !timezone) missing.push('time zone');
      if (missing.length) return { ok: false, missing };
      return it.action === 'reschedule'
        ? { ok: true, summary: `Move "${s.name}" to ${it.start_local.replace('T', ' ')} (${timezone})`, args: { id: s.id, name: s.name, start_at: it.start_local, timezone } }
        : { ok: true, summary: `Pause "${s.name}"`, args: { id: s.id, name: s.name } };
    }
    default: return { ok: false, none: true };
  }
}

/**
 * Run the planner for a chat message. Emits a 'workspace_action' event for a ready proposal. Returns text for the
 * answering model: what was proposed (and that it is NOT done yet), or which details to ask for.
 */
export async function proposeWorkspaceAction({ user, chat, text, ask, emit, timezone }) {
  if (!mentionsWorkspace(text)) return '';
  const idx = await workspaceIndex(user.id);
  const currentProject = chat?.project_id ? idx.projects.find((p) => p.id === chat.project_id) : null;
  let it;
  try { it = parseIntent(await ask(intentPrompt(text, idx, { timezone, nowIso: new Date().toISOString(), currentProject: currentProject?.name }))); }
  catch { return ''; }
  if (it.action === 'none') return '';
  const r = resolveIntent(it, idx, { timezone, currentProjectId: currentProject?.id || null });
  if (r.none) return '';
  if (!r.ok) {
    return r.exists
      ? `WORKSPACE NOTE: ${r.message} Nothing was created. Tell the person and offer to use the existing one.`
      : `WORKSPACE NOTE: The person seems to want to ${it.action.replace('_', ' ')}, but these details are missing: ${r.missing.join(', ')}. `
        + 'Ask for them briefly. Do not say anything was created or scheduled.';
  }
  const id = 'wsa_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  await run('INSERT INTO tool_approvals (id,user_id,chat_id,connector_key,connector_name,tool,args,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, user.id, chat?.id || null, WS_KEY, 'Approx workspace', it.action, JSON.stringify({ ...r.args, summary: r.summary }).slice(0, 6000), 'pending', now());
  emit('workspace_action', { id, action: it.action, summary: r.summary });
  return `WORKSPACE NOTE: A confirmation card was shown to the person: "${r.summary}". It has NOT been done yet; it happens only when they press Confirm. `
    + 'Mention it in one short sentence and do not claim it is done.';
}

/** Execute a confirmed proposal (called by the confirm route). Returns { result, link }. */
export async function executeWorkspaceAction(user, row, { createScheduled, ownTask, validTask, nextRun, newId }) {
  const a = JSON.parse(row.args || '{}');
  const t = now();
  switch (row.tool) {
    case 'create_project': {
      if ((await one('SELECT COUNT(*) c FROM projects WHERE user_id = ?', user.id)).c >= 100) throw new HttpError(400, 'invalid_request', 'Project limit reached');
      const id = newId('prj_');
      await run('INSERT INTO projects (id,user_id,name,description,instructions,kind,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)', id, user.id, a.name, a.description || '', '', 'knowledge', t, t);
      return { result: `Created the project "${a.name}".`, link: `#/projects/${id}`, project_id: id };
    }
    case 'create_thread': {
      const p = await one('SELECT id, name FROM projects WHERE id = ? AND user_id = ?', a.project_id, user.id);
      if (!p) throw new HttpError(404, 'not_found', 'That project no longer exists');
      // Same model and mode as a new chat would get (the person's defaults); never training-eligible by default.
      const s = await one('SELECT default_model, default_mode FROM settings WHERE user_id = ?', user.id);
      const id = newId('cht_');
      await run('INSERT INTO chats (id,user_id,project_id,title,model_id,mode,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)', id, user.id, p.id, a.title, s?.default_model || 'nick-4.8', s?.default_mode || 'medium', t, t);
      if (a.first) await run("INSERT INTO messages (id,chat_id,user_id,role,content,status,created_at) VALUES (?,?,?,'user',?,'complete',?)", newId('msg_'), id, user.id, a.first, t);
      await run('UPDATE projects SET updated_at = ? WHERE id = ?', t, p.id);
      return { result: `Started the thread "${a.title}" in "${p.name}".`, link: `#/c/${id}`, chat_id: id };
    }
    case 'add_to_thread': {
      const c = await one('SELECT id, project_id FROM chats WHERE id = ? AND user_id = ? AND deleted_at IS NULL', a.chat_id, user.id);
      if (!c) throw new HttpError(404, 'not_found', 'That thread no longer exists');
      await run("INSERT INTO messages (id,chat_id,user_id,role,content,status,created_at) VALUES (?,?,?,'user',?,'complete',?)", newId('msg_'), c.id, user.id, `Update: ${a.update}`, t);
      await run('UPDATE chats SET updated_at = ? WHERE id = ?', t, c.id);
      return { result: `Added the update to "${a.title}".`, link: `#/c/${c.id}`, chat_id: c.id };
    }
    case 'create_schedule': {
      const task = await createScheduled(user, { name: a.name, instructions: a.instructions.length >= 3 ? a.instructions : `${a.instructions} (scheduled)`, start_at: a.start_at, timezone: a.timezone, frequency: a.frequency, project_id: a.project_id || undefined });
      return { result: `Scheduled "${task.name}".`, link: '#/scheduled', task_id: task.id, next_run_at: task.next_run_at };
    }
    case 'reschedule': {
      const cur = await ownTask(user.id, a.id);
      const v = await validTask(user, { start_at: a.start_at, timezone: a.timezone }, cur);
      const nxt = v.enabled ? nextRun({ ...v, last_run_at: null }, t) : null;
      await run('UPDATE scheduled_tasks SET start_at = ?, timezone = ?, next_run_at = ?, updated_at = ? WHERE id = ? AND user_id = ?', v.start_at, v.timezone, nxt, t, cur.id, user.id);
      return { result: `Moved "${cur.name}".`, link: '#/scheduled', task_id: cur.id, next_run_at: nxt };
    }
    case 'pause_schedule': {
      const cur = await ownTask(user.id, a.id);
      await run('UPDATE scheduled_tasks SET enabled = 0, next_run_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?', t, cur.id, user.id);
      return { result: `Paused "${cur.name}". It can be turned back on in Scheduled.`, link: '#/scheduled', task_id: cur.id };
    }
    default: throw new HttpError(400, 'invalid_request', 'Unknown action');
  }
}
