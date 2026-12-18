// Approx Bot Helpers: a controlled task interface. Approx Bot (a separate product) coordinates; Approx AI does the work.
//
// Least privilege, end to end:
//  - The person creates a helper LINK in Settings → Helpers and picks the capabilities it may ask for. The link key
//    (apxh_…) is shown once, stored only as a SHA-256 hash, and can be revoked at any time. It is never a session: it
//    cannot read chats, memory, settings, other files or any other API, only the /api/helpers/v1 routes below.
//  - A helper task names its capability, an optional project, and the exact files it may read. Each file is checked to
//    belong to the person (and to that project), and to have passed the upload scan.
//  - Every task starts as awaiting_approval. Nothing runs until the person approves that task in Approx AI. A link key
//    can never approve anything.
//  - The run touches only the task's own files and writes its result to new documents listed in output_refs; the
//    helper can read back only those documents.
//
// Helper side (Authorization: Bearer apxh_…):
//   GET  /api/helpers/v1/capabilities
//   POST /api/helpers/v1/tasks                { client_task_id?, parent_task_id?, helper:{id,name}, capability, project_id?, permissions:{files:[]}, input:{text} }
//   GET  /api/helpers/v1/tasks/:id
//   GET  /api/helpers/v1/tasks/:id/logs
//   POST /api/helpers/v1/tasks/:id/run        approved tasks only
//   POST /api/helpers/v1/tasks/:id/retry      failed tasks, while attempts remain
//   POST /api/helpers/v1/tasks/:id/cancel
//   GET  /api/helpers/v1/tasks/:id/output     the documents this task produced, and nothing else
// Person side (signed-in session):
//   GET/POST /api/helpers/links, DELETE /api/helpers/links/:id
//   GET /api/helpers/tasks, GET /api/helpers/tasks/:id, POST /api/helpers/tasks/:id/decision {decision: approve|reject}
//   POST /api/helpers/tasks/:id/cancel
import { one, all, run, now, tx, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, unauthorized, forbidden, newId, clientIp, HttpError } from '../http.js';
import { requireUser, requireVerified, rateLimit, randomToken, sha256 } from '../security.js';
import { complete } from '../engine.js';
import { runResearch } from '../research.js';
import { notify } from '../notify.js';

// What a helper may ask for. Only capabilities with a real engine behind them can be granted; the rest are listed so
// Approx Bot can see what is planned, and are refused if requested.
export const CAPABILITIES = {
  research: { label: 'Research Helper: web research with cited sources', available: true },
  document: { label: 'Document Helper: summarise, compare and extract from the files it is given', available: true },
  data: { label: 'Data Helper: analyse the spreadsheets and data files it is given', available: true },
  education: { label: 'Education Helper: explanations, quizzes and lesson material from the files it is given', available: true },
  creative: { label: 'Creative Helper: written creative and social content', available: true },
  code: { label: 'Coding Helper: work in Approx Code projects', available: false },
  testing: { label: 'Testing Helper: run tests in development environments', available: false },
  deployment: { label: 'Deployment Helper: approved deployment integrations', available: false },
};
const ROLE = {
  document: 'You are a Document Helper working inside Approx AI for the person, at the request of Approx Bot. Work only from the attached files.',
  data: 'You are a Data Helper working inside Approx AI for the person, at the request of Approx Bot. Analyse only the attached files; show figures you computed and say what the data cannot answer.',
  education: 'You are an Education Helper working inside Approx AI for the person, at the request of Approx Bot. Teach clearly, step by step, from the attached files where given.',
  creative: 'You are a Creative Helper working inside Approx AI for the person, at the request of Approx Bot. Write original content; do not imitate real brands or people.',
};
const MAX_FILES = 10;
const MAX_LINKS = 10;
const TERMINAL = new Set(['completed', 'rejected', 'cancelled']);

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const ID_RE = /^[\w.:-]{1,80}$/;
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

async function log(taskId, actor, level, message) {
  await run('INSERT INTO helper_task_logs (task_id, at, actor, level, message) VALUES (?,?,?,?,?)', taskId, now(), actor, level, clean(message, 1000));
}

function taskView(t) {
  return {
    id: t.id, client_task_id: t.client_task_id, parent_task_id: t.parent_task_id,
    helper: { id: t.helper_id, name: t.helper_name }, capability: t.capability, project_id: t.project_id,
    permissions: parse(t.permissions, {}), input: { text: t.input_text, refs: parse(t.input_refs, []) }, output_refs: parse(t.output_refs, []),
    status: t.status, approval_state: t.approval_state, decided_at: t.decided_at,
    attempts: t.attempts, max_attempts: t.max_attempts, retryable: t.status === 'failed' && t.attempts < t.max_attempts,
    error: t.last_error || null, created_at: t.created_at, updated_at: t.updated_at, finished_at: t.finished_at,
  };
}

/** A helper request: the link key from Authorization, never a cookie or a person's session. */
async function requireLink(req) {
  const authz = String(req.headers.authorization || '');
  const tok = authz.startsWith('Bearer ') ? authz.slice(7).trim() : '';
  if (!tok.startsWith('apxh_')) throw unauthorized('A helper link key is required');
  const link = await one('SELECT * FROM helper_links WHERE key_hash = ? AND revoked_at IS NULL', sha256(tok));
  if (!link) throw unauthorized('This helper link key is not valid or was revoked');
  const user = await one("SELECT * FROM users WHERE id = ? AND status = 'active'", link.user_id);
  if (!user) throw unauthorized('This helper link key is not valid or was revoked');
  await run('UPDATE helper_links SET last_used_at = ? WHERE id = ?', now(), link.id);
  await rateLimit(`helper:${link.id}`, 120, 3600_000);
  return { link: { ...link, capabilities: parse(link.capabilities, []) }, user };
}
async function linkTask(link, id) {
  const t = await one('SELECT * FROM helper_tasks WHERE id = ? AND link_id = ?', String(id), link.id);
  if (!t) throw notFound('Task not found');
  return t;
}

/** Checks a task's project and files against what the person owns. */
async function checkScope(userId, projectId, fileIds) {
  if (projectId != null) {
    if (!ID_RE.test(String(projectId))) throw bad('project_id is not valid');
    if (!await one('SELECT id FROM projects WHERE id = ? AND user_id = ?', String(projectId), userId)) throw forbidden('That project is not available to this helper', 'project_not_permitted');
  }
  if (!Array.isArray(fileIds)) throw bad('permissions.files must be a list of file ids');
  if (fileIds.length > MAX_FILES) throw bad(`A helper task can use at most ${MAX_FILES} files`);
  const ids = [...new Set(fileIds.map(String))];
  for (const id of ids) {
    if (!ID_RE.test(id)) throw bad('A file id is not valid');
    const f = await one('SELECT id, project_id, scan_status FROM files WHERE id = ? AND user_id = ?', id, userId);
    if (!f) throw forbidden(`File ${id} is not available to this helper`, 'file_not_permitted');
    if (f.scan_status !== 'clean') throw forbidden(`File ${id} did not pass the security scan`, 'file_blocked');
    if (projectId != null && f.project_id !== String(projectId)) throw forbidden(`File ${id} is not in that project`, 'file_not_permitted');
  }
  return ids;
}

async function saveOutput(userId, projectId, title, md) {
  const aid = newId('art_');
  await tx(async () => {
    await run("INSERT INTO artifacts (id,user_id,project_id,chat_id,title,kind,language,created_at,updated_at) VALUES (?,?,?,NULL,?,'markdown','helper-output',?,?)",
      aid, userId, projectId || null, title, now(), now());
    await run('INSERT INTO artifact_versions (artifact_id,version,content,note,created_at) VALUES (?,?,?,?,?)', aid, 1, md, 'helper output', now());
  });
  return aid;
}

/** Runs one approved task with the real engine for its capability. Usage is recorded as Approx Bot's. */
async function execute(t, user, requestId) {
  const source = `approx-bot:${t.capability}`;
  const files = parse(t.permissions, {}).files || [];
  const text = t.input_text;
  const collect = async (args) => { let out = ''; const r = await complete({ ...args, onDelta: (d) => { out += d; } }); return { ...r, text: r.text ?? out }; };
  if (t.capability === 'research') {
    const r = await runResearch({ user, query: text, requestId,
      generate: ({ prompt, systemExtra, signal }) => collect({ user, chat: null, text: prompt, systemExtra, signal, source, requestId, history: [], skipMemoryCapture: true, requestedModel: 'auto', requestedMode: 'high' }) });
    return { title: `Research: ${clean(text, 100)}`, md: r.report, model: r.model_id };
  }
  const r = await collect({ user, chat: null, text, attachments: files, source, requestId, history: [], skipMemoryCapture: true, requestedModel: 'auto', requestedMode: 'high',
    systemExtra: `${ROLE[t.capability]} Requested by helper "${t.helper_name}". Do not claim to have done anything outside this answer.` });
  if (r.refused) throw new HttpError(422, 'refused', r.text);
  return { title: `${t.helper_name}: ${clean(text, 100)}`, md: r.text, model: r.route?.model?.id };
}

export function registerHelperRoutes(r) {
  // ---------------------------------------------------------------- helper side
  r.get('/api/helpers/v1/capabilities', async (req, res) => {
    const { link } = await requireLink(req);
    sendJson(res, 200, { granted: link.capabilities, capabilities: Object.entries(CAPABILITIES).map(([id, c]) => ({ id, ...c, granted: link.capabilities.includes(id) })) });
  });

  r.post('/api/helpers/v1/tasks', async (req, res, ctx) => {
    const { link, user } = await requireLink(req);
    const b = await readJson(req, 64 * 1024);
    const capability = String(b.capability || '');
    if (!CAPABILITIES[capability]) throw bad('Unknown capability');
    if (!CAPABILITIES[capability].available) throw new HttpError(422, 'capability_not_available', `${capability} is not available to helpers yet`);
    if (!link.capabilities.includes(capability)) throw forbidden(`This helper link was not granted the ${capability} capability`, 'capability_not_granted');
    const helperId = clean(b.helper?.id, 80); const helperName = clean(b.helper?.name, 80);
    if (!helperId || !ID_RE.test(helperId)) throw bad('helper.id is required (letters, digits, . _ : -)');
    const clientId = b.client_task_id == null ? null : clean(b.client_task_id, 80);
    if (clientId != null && !ID_RE.test(clientId)) throw bad('client_task_id is not valid');
    const parentId = b.parent_task_id == null ? null : clean(b.parent_task_id, 80);
    if (parentId != null && !ID_RE.test(parentId)) throw bad('parent_task_id is not valid');
    const text = String(b.input?.text ?? '').trim();
    if (text.length < 3 || text.length > 20_000) throw bad('input.text must be 3 to 20,000 characters');
    // Retried requests from Approx Bot with the same client_task_id return the first task, never a second one.
    if (clientId) {
      const prev = await one('SELECT * FROM helper_tasks WHERE link_id = ? AND client_task_id = ?', link.id, clientId);
      if (prev) return sendJson(res, 200, { task: taskView(prev), duplicate: true });
    }
    const files = await checkScope(user.id, b.project_id ?? null, b.permissions?.files ?? []);
    if (capability === 'research' && files.length) throw bad('Research tasks read the web and take no files');
    const id = newId('htk_'); const at = now();
    try {
      await run(`INSERT INTO helper_tasks (id,user_id,link_id,client_task_id,parent_task_id,helper_id,helper_name,capability,project_id,permissions,input_text,input_refs,status,approval_state,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'awaiting_approval','pending',?,?)`, id, user.id, link.id, clientId, parentId, helperId, helperName || helperId, capability,
      b.project_id ?? null, JSON.stringify({ files }), text, JSON.stringify(files.map((f) => ({ type: 'file', id: f }))), at, at);
    } catch (e) {
      const prev = clientId && await one('SELECT * FROM helper_tasks WHERE link_id = ? AND client_task_id = ?', link.id, clientId);
      if (prev) return sendJson(res, 200, { task: taskView(prev), duplicate: true });
      throw e;
    }
    await log(id, `helper:${helperId}`, 'info', `Task created for ${capability}${files.length ? ` with ${files.length} file(s)` : ''}; waiting for the person's approval`);
    await notify(user.id, { kind: 'task', title: 'A helper is asking to work', body: `${helperName || helperId} (${capability}): ${clean(text, 120)}`, link: '#/settings/helpers' });
    sendJson(res, 201, { task: taskView(await one('SELECT * FROM helper_tasks WHERE id = ?', id)) });
  });

  r.get('/api/helpers/v1/tasks/:id', async (req, res, ctx, p) => {
    const { link } = await requireLink(req);
    sendJson(res, 200, { task: taskView(await linkTask(link, p.id)) });
  });
  r.get('/api/helpers/v1/tasks/:id/logs', async (req, res, ctx, p) => {
    const { link } = await requireLink(req);
    const t = await linkTask(link, p.id);
    sendJson(res, 200, { logs: await all('SELECT at, actor, level, message FROM helper_task_logs WHERE task_id = ? ORDER BY id LIMIT 500', t.id) });
  });

  r.post('/api/helpers/v1/tasks/:id/run', async (req, res, ctx, p) => {
    const { link, user } = await requireLink(req);
    const t = await linkTask(link, p.id);
    if (t.approval_state !== 'approved') throw new HttpError(409, 'approval_required', 'The person has not approved this task yet');
    if (!link.capabilities.includes(t.capability)) throw forbidden('This helper link no longer has that capability', 'capability_not_granted');
    // Claim the run atomically: only an approved, not-yet-running task moves to running.
    const claim = await run("UPDATE helper_tasks SET status = 'running', attempts = attempts + 1, last_error = NULL, updated_at = ? WHERE id = ? AND status = 'approved' AND attempts < max_attempts", now(), t.id);
    if (!claim.changes) throw new HttpError(409, 'not_runnable', `This task is ${t.status} and cannot run now`);
    await log(t.id, `helper:${t.helper_id}`, 'info', `Run ${t.attempts + 1} started`);
    try {
      // The person's files and project are checked again at run time, in case access changed after approval.
      await checkScope(user.id, t.project_id, parse(t.permissions, {}).files || []);
      const out = await execute(t, user, ctx.requestId);
      const aid = await saveOutput(user.id, t.project_id, clean(out.title, 150), out.md);
      const refs = [...parse(t.output_refs, []), { type: 'artifact', id: aid }];
      await run("UPDATE helper_tasks SET status = 'completed', output_refs = ?, updated_at = ?, finished_at = ? WHERE id = ?", JSON.stringify(refs), now(), now(), t.id);
      await log(t.id, 'approx-ai', 'info', `Completed${out.model ? ` with ${out.model}` : ''}; result saved as document ${aid}`);
      await notify(user.id, { kind: 'task', title: 'Helper task finished', body: `${t.helper_name}: ${clean(t.input_text, 100)}`, link: '#/settings/helpers' });
    } catch (e) {
      const code = e instanceof HttpError ? e.code : 'internal_error';
      const msg = e instanceof HttpError ? e.message : 'The task failed inside Approx AI';
      await run("UPDATE helper_tasks SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?", `${code}: ${clean(msg, 400)}`, now(), t.id);
      await log(t.id, 'approx-ai', 'error', `${code}: ${msg}`);
      if (!(e instanceof HttpError)) console.error('[helpers] run failed', t.id, e?.message);
    }
    sendJson(res, 200, { task: taskView(await one('SELECT * FROM helper_tasks WHERE id = ?', t.id)) });
  });

  r.post('/api/helpers/v1/tasks/:id/retry', async (req, res, ctx, p) => {
    const { link } = await requireLink(req);
    const t = await linkTask(link, p.id);
    const up = await run("UPDATE helper_tasks SET status = 'approved', updated_at = ? WHERE id = ? AND status = 'failed' AND attempts < max_attempts AND approval_state = 'approved'", now(), t.id);
    if (!up.changes) throw new HttpError(409, 'not_retryable', t.attempts >= t.max_attempts ? 'No attempts left for this task' : `This task is ${t.status} and cannot be retried`);
    await log(t.id, `helper:${t.helper_id}`, 'info', 'Retry requested; the earlier approval still applies');
    sendJson(res, 200, { task: taskView(await one('SELECT * FROM helper_tasks WHERE id = ?', t.id)) });
  });

  const cancel = async (t, actor) => {
    const up = await run("UPDATE helper_tasks SET status = 'cancelled', updated_at = ?, finished_at = ? WHERE id = ? AND status IN ('awaiting_approval','approved','failed')", now(), now(), t.id);
    if (!up.changes) throw new HttpError(409, 'not_cancellable', `This task is ${t.status} and cannot be cancelled`);
    await log(t.id, actor, 'info', 'Cancelled');
  };
  r.post('/api/helpers/v1/tasks/:id/cancel', async (req, res, ctx, p) => {
    const { link } = await requireLink(req);
    const t = await linkTask(link, p.id);
    await cancel(t, `helper:${t.helper_id}`);
    sendJson(res, 200, { task: taskView(await one('SELECT * FROM helper_tasks WHERE id = ?', t.id)) });
  });

  r.get('/api/helpers/v1/tasks/:id/output', async (req, res, ctx, p) => {
    const { link } = await requireLink(req);
    const t = await linkTask(link, p.id);
    const docs = [];
    for (const ref of parse(t.output_refs, []).filter((x) => x.type === 'artifact')) {
      const a = await one(`SELECT a.id, a.title, v.content FROM artifacts a JOIN artifact_versions v ON v.artifact_id = a.id AND v.version = a.current_version
        WHERE a.id = ? AND a.user_id = ?`, ref.id, t.user_id);
      if (a) docs.push(a);
    }
    sendJson(res, 200, { task_id: t.id, status: t.status, documents: docs });
  });

  // ---------------------------------------------------------------- person side
  r.get('/api/helpers/links', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const rows = await all('SELECT id, name, prefix, capabilities, created_at, last_used_at, revoked_at FROM helper_links WHERE user_id = ? ORDER BY created_at DESC', u.id);
    sendJson(res, 200, { links: rows.map((l) => ({ ...l, capabilities: parse(l.capabilities, []) })),
      capabilities: Object.entries(CAPABILITIES).map(([id, c]) => ({ id, ...c })) });
  });
  r.post('/api/helpers/links', async (req, res, ctx) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await rateLimit(`helper-links:${u.id}`, 20, 3600_000);
    const b = await readJson(req, 8 * 1024);
    const name = clean(b.name, 60) || 'Approx Bot';
    const caps = [...new Set((Array.isArray(b.capabilities) ? b.capabilities : []).map(String))];
    if (!caps.length) throw bad('Pick at least one capability');
    for (const c of caps) {
      if (!CAPABILITIES[c]) throw bad(`Unknown capability: ${c}`);
      if (!CAPABILITIES[c].available) throw bad(`${c} is not available to helpers yet`);
    }
    if ((await one('SELECT COUNT(*) n FROM helper_links WHERE user_id = ? AND revoked_at IS NULL', u.id)).n >= MAX_LINKS) throw bad(`At most ${MAX_LINKS} helper links`);
    const key = `apxh_${randomToken(32)}`;
    const id = newId('hlk_');
    await run('INSERT INTO helper_links (id,user_id,name,prefix,key_hash,capabilities,created_at) VALUES (?,?,?,?,?,?,?)', id, u.id, name, key.slice(0, 12), sha256(key), JSON.stringify(caps), now());
    await audit(u.id, u.id, 'helper_link.created', id, clientIp(req), { capabilities: caps });
    // The key is returned once; only its hash is kept.
    sendJson(res, 201, { link: { id, name, prefix: key.slice(0, 12), capabilities: caps }, key });
  });
  r.delete('/api/helpers/links/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const up = await run('UPDATE helper_links SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', now(), p.id, u.id);
    if (!up.changes) throw notFound('Helper link not found');
    // Revoking a link stops its waiting and approved tasks too.
    await run("UPDATE helper_tasks SET status = 'cancelled', updated_at = ?, finished_at = ? WHERE link_id = ? AND status IN ('awaiting_approval','approved','failed')", now(), now(), p.id);
    await audit(u.id, u.id, 'helper_link.revoked', p.id, clientIp(req));
    sendJson(res, 200, { revoked: true });
  });

  r.get('/api/helpers/tasks', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const status = url.searchParams.get('status');
    const rows = status
      ? await all('SELECT * FROM helper_tasks WHERE user_id = ? AND status = ? ORDER BY created_at DESC LIMIT 100', u.id, String(status).slice(0, 30))
      : await all('SELECT * FROM helper_tasks WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', u.id);
    sendJson(res, 200, { tasks: rows.map(taskView) });
  });
  r.get('/api/helpers/tasks/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const t = await one('SELECT * FROM helper_tasks WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!t) throw notFound('Task not found');
    sendJson(res, 200, { task: taskView(t), logs: await all('SELECT at, actor, level, message FROM helper_task_logs WHERE task_id = ? ORDER BY id LIMIT 500', t.id) });
  });
  r.post('/api/helpers/tasks/:id/decision', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const b = await readJson(req, 4 * 1024);
    if (!['approve', 'reject'].includes(b.decision)) throw bad('decision must be approve or reject');
    const t = await one('SELECT * FROM helper_tasks WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!t) throw notFound('Task not found');
    const approve = b.decision === 'approve';
    const up = await run(`UPDATE helper_tasks SET approval_state = ?, status = ?, decided_at = ?, updated_at = ?, finished_at = ?
      WHERE id = ? AND status = 'awaiting_approval' AND EXISTS (SELECT 1 FROM helper_links l WHERE l.id = helper_tasks.link_id AND l.revoked_at IS NULL)`,
    approve ? 'approved' : 'rejected', approve ? 'approved' : 'rejected', now(), now(), approve ? null : now(), t.id);
    if (!up.changes) throw new HttpError(409, 'already_decided', `This task is ${t.status}`);
    await log(t.id, 'person', 'info', approve ? 'Approved by the person' : 'Rejected by the person');
    await audit(u.id, u.id, approve ? 'helper_task.approved' : 'helper_task.rejected', t.id, clientIp(req), { capability: t.capability });
    sendJson(res, 200, { task: taskView(await one('SELECT * FROM helper_tasks WHERE id = ?', t.id)) });
  });
  r.post('/api/helpers/tasks/:id/cancel', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const t = await one('SELECT * FROM helper_tasks WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!t) throw notFound('Task not found');
    if (TERMINAL.has(t.status)) throw new HttpError(409, 'not_cancellable', `This task is ${t.status}`);
    await cancel(t, 'person');
    sendJson(res, 200, { task: taskView(await one('SELECT * FROM helper_tasks WHERE id = ?', t.id)) });
  });
}
