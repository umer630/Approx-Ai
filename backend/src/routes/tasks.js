// Tasks in Chat: assign a coding, browser, document or multi-step task inside a normal chat. The task is a list of
// real steps; each POST /advance runs exactly one step (fits a 60 s serverless request) and records it as activity with
// its real start, end and duration. Nothing is simulated: a step either ran and has its output, or failed with the
// reason, or is waiting for the person's approval. Coding tasks use the connected GitHub account — reading needs no
// approval; creating the task branch follows the tool level (Always allow / Needs approval / Blocked) and nothing is
// ever pushed, merged or deployed.
import { one, all, run, now, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, str, clientIp, HttpError } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';
import { activity, taskActivity, normalizeUsage, providerLabel } from '../activity.js';
import { complete } from '../engine.js';
import { runResearch } from '../research.js';
import { connectorAccessToken } from '../connectors.js';
import { createDoc } from './docs.js';

export const KINDS = ['code', 'browser', 'document', 'multi'];
const STEP_TYPES = ['research', 'think', 'read_repo', 'create_branch', 'save_doc', 'answer'];
const LABEL = { research: 'Research the web', think: 'Work it out', read_repo: 'Read the repository', create_branch: 'Create the task branch', save_doc: 'Save to Approx Doc', answer: 'Write the result' };
const ACT = { research: 'searching_web', read_repo: 'inspecting_code', create_branch: 'connecting_tool', save_doc: 'completing', think: 'reasoning', answer: 'responding' };
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const GH = () => (process.env.GITHUB_OAUTH_API_URL || 'https://api.github.com').replace(/\/$/, '');
const J = (x, d) => { try { return JSON.parse(x); } catch { return d; } };

const step = (type, label, extra = {}) => ({ id: newId('stp_'), type, label: label || LABEL[type], status: 'pending', started_at: null, finished_at: null, ...extra });
export function planFor(kind, { repo } = {}) {
  if (kind === 'browser') return [step('research'), step('answer')];
  if (kind === 'document') return [step('think', 'Draft the document'), step('save_doc'), step('answer')];
  if (kind === 'code') return [step('read_repo', `Read ${repo}`), step('think', 'Plan the code change'), step('create_branch'), step('answer')];
  return null; // multi: planned by the model (first advance)
}

const taskView = (t) => {
  const steps = J(t.steps, []);
  return { id: t.id, chat_id: t.chat_id, kind: t.kind, title: t.title, instruction: t.instruction, repo: t.repo, branch: t.branch, status: t.status,
    steps: steps.map(({ output, ...s }) => ({ ...s, has_output: !!output, preview: output ? String(output).slice(0, 600) : null })),
    result: t.result, doc_id: t.doc_id, approval_id: t.approval_id, error: t.error, created_at: t.created_at, started_at: t.started_at, finished_at: t.finished_at,
    elapsed_ms: t.started_at ? (t.finished_at || now()) - t.started_at : 0 };
};

async function gh(token, path, init = {}) {
  const r = await fetch(`${GH()}${path}`, { ...init, signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'Approx-AI', ...(init.body ? { 'content-type': 'application/json' } : {}) } });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new HttpError(401, 'connector_auth_expired', 'GitHub no longer accepts the connection. Reconnect GitHub in Settings → Connectors.');
  if (r.status === 404) throw new HttpError(404, 'repo_not_found', 'GitHub says this repository does not exist or the connected account cannot see it.');
  if (!r.ok) throw new HttpError(502, 'github_error', `GitHub answered HTTP ${r.status}${j.message ? `: ${String(j.message).slice(0, 160)}` : ''}`);
  return j;
}

async function toolLevel(userId, tool) {
  const x = await one("SELECT level FROM tool_permissions WHERE user_id = ? AND connector_key = 'github' AND tool = ?", userId, tool).catch(() => null);
  return x?.level || 'ask'; // writing to GitHub needs approval unless the person chose Always allow
}

/** Runs one step for real. Returns { output, extra?, waiting? }. */
async function runStep(u, t, s, steps, act, signal) {
  const prior = steps.filter((x) => x.status === 'completed' && x.output).map((x) => `### ${x.label}\n${String(x.output).slice(0, 6000)}`).join('\n\n');
  const ask = async (text, systemExtra) => {
    const t0 = Date.now();
    const out = await complete({ user: u, chat: null, text, requestedMode: 'medium', source: 'task', requestId: newId('req_'), history: [], skipMemoryCapture: true, systemExtra, signal });
    return { text: out.text, usage: normalizeUsage(out.usage, { provider: providerLabel(out.route?.model), model: out.route?.model?.name, durationMs: Date.now() - t0 }) };
  };
  switch (s.type) {
    case 'research': {
      const r = await runResearch({ user: u, query: s.query || t.instruction, requestId: newId('req_'), mode: 'medium', deadlineMs: 45_000, signal,
        generate: async ({ prompt, systemExtra, signal: sg }) => complete({ user: u, chat: null, text: prompt, systemExtra, requestedMode: 'medium', source: 'research', requestId: newId('req_'), history: [], skipMemoryCapture: true, signal: sg }) });
      return { output: r.report, usage: normalizeUsage(r.usage, {}), extra: { sources: (r.sources || []).slice(0, 10).map((x) => ({ title: x.title, url: x.url })) } };
    }
    case 'think': {
      const r = await ask(`TASK: ${t.instruction}\n\nCURRENT STEP: ${s.label}${s.detail ? ` — ${s.detail}` : ''}\n\n${prior ? `WORK SO FAR:\n${prior}` : ''}`,
        'You are carrying out one step of a task for the person. Do only this step, concretely. Use only the information given; say plainly what is unknown. Do not claim to have run code, opened pages or changed files.');
      return { output: r.text, usage: r.usage };
    }
    case 'read_repo': {
      const token = await connectorAccessToken(u.id, 'github');
      const repo = await gh(token, `/repos/${t.repo}`);
      const tree = await gh(token, `/repos/${t.repo}/contents/?ref=${encodeURIComponent(repo.default_branch)}`).catch(() => []);
      let readme = '';
      try { const rd = await gh(token, `/repos/${t.repo}/readme`); readme = Buffer.from(rd.content || '', 'base64').toString('utf8').slice(0, 6000); } catch { /* no README */ }
      const issues = await gh(token, `/repos/${t.repo}/issues?state=open&per_page=10`).catch(() => []);
      const out = [`Repository: ${repo.full_name} (${repo.private ? 'private' : 'public'}), default branch ${repo.default_branch}, language ${repo.language || 'unknown'}.`,
        repo.description ? `Description: ${repo.description}` : '',
        `Top-level files: ${(Array.isArray(tree) ? tree : []).map((f) => `${f.name}${f.type === 'dir' ? '/' : ''}`).join(', ') || '(none listed)'}`,
        issues.length ? `Open issues/PRs: ${issues.map((i) => `#${i.number} ${i.title}`).join('; ')}` : 'No open issues.',
        readme ? `README (start):\n${readme}` : 'No README.'].filter(Boolean).join('\n');
      return { output: out, extra: { default_branch: repo.default_branch } };
    }
    case 'create_branch': {
      const level = await toolLevel(u.id, 'create_branch');
      if (level === 'blocked') return { output: 'Not created: creating branches is set to Blocked in Settings → Connectors → GitHub. The plan above is ready to apply by hand.', extra: { skipped: true } };
      if (level === 'ask') {
        const ap = t.approval_id ? await one('SELECT status FROM tool_approvals WHERE id = ? AND user_id = ?', t.approval_id, u.id) : null;
        if (!ap || ap.status === 'used') {
          const id = 'tap_' + newId('').slice(-20);
          await run("INSERT INTO tool_approvals (id,user_id,chat_id,connector_key,connector_name,tool,args,status,created_at) VALUES (?,?,?,'github','GitHub','create_branch',?,'pending',?)",
            id, u.id, t.chat_id, JSON.stringify({ repo: t.repo, branch: t.branch }), now());
          await run('UPDATE chat_tasks SET approval_id = ? WHERE id = ?', id, t.id);
          return { waiting: true, approval_id: id };
        }
        if (ap.status === 'pending') return { waiting: true, approval_id: t.approval_id };
        if (ap.status === 'rejected') return { output: `Not created: you declined creating ${t.branch}. Nothing was changed on GitHub.`, extra: { skipped: true } };
        await run("UPDATE tool_approvals SET status = 'used' WHERE id = ?", t.approval_id);
      }
      const token = await connectorAccessToken(u.id, 'github');
      const base = steps.find((x) => x.type === 'read_repo')?.default_branch || (await gh(token, `/repos/${t.repo}`)).default_branch;
      const ref = await gh(token, `/repos/${t.repo}/git/ref/heads/${encodeURIComponent(base)}`);
      try {
        await gh(token, `/repos/${t.repo}/git/refs`, { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${t.branch}`, sha: ref.object.sha }) });
      } catch (e) { if (!/422/.test(e.message)) throw e; return { output: `Branch ${t.branch} already exists in ${t.repo}; it was left as it is.`, extra: { url: `https://github.com/${t.repo}/tree/${t.branch}` } }; }
      await audit(u.id, u.id, 'task.branch_created', `${t.repo}#${t.branch}`, null, { task: t.id });
      return { output: `Created branch ${t.branch} in ${t.repo} from ${base} (${ref.object.sha.slice(0, 7)}). Nothing was committed, pushed or merged.`, extra: { url: `https://github.com/${t.repo}/tree/${t.branch}` } };
    }
    case 'save_doc': {
      const draft = [...steps].reverse().find((x) => x.status === 'completed' && x.output && x.type !== 'save_doc')?.output;
      if (!draft) throw bad('There is no draft to save yet.');
      const doc = await createDoc(u, { title: t.title.slice(0, 200), content: draft, format: 'markdown' }, { note: 'Created by a chat task', source_type: 'task', source_id: t.id });
      await run('UPDATE chat_tasks SET doc_id = ? WHERE id = ?', doc.id, t.id);
      return { output: `Saved as "${doc.title}" in Approx Doc.`, extra: { doc_id: doc.id } };
    }
    case 'answer': {
      const r = await ask(`TASK: ${t.instruction}\n\nRESULTS OF THE STEPS:\n${prior || '(none)'}`,
        'Write the final result of this task for the person, using only the step results. State what was actually done (for example a branch created or a document saved) and what was not. Keep it clear and complete.');
      return { output: r.text, usage: r.usage };
    }
    default: throw bad(`Unknown step ${s.type}`);
  }
}

async function planMulti(u, t, signal) {
  const out = await complete({ user: u, chat: null, requestedMode: 'low', source: 'task-planner', requestId: newId('req_'), history: [], skipMemoryCapture: true, signal,
    text: `Break this task into 2 to 5 steps. Allowed step types: research (look something up on the web; give a search query), think (reason, write, analyse or compare), save_doc (save the latest written result as a document; at most once, only if the person wants a document).\nAnswer with JSON only: [{"type":"research","label":"…","query":"…"},{"type":"think","label":"…","detail":"…"}]\n\nTASK: ${t.instruction}` });
  const m = /\[[\s\S]*\]/.exec(out.text || '');
  let list = []; try { list = JSON.parse(m ? m[0] : '[]'); } catch { list = []; }
  const steps = list.filter((x) => x && ['research', 'think', 'save_doc'].includes(x.type)).slice(0, 5)
    .map((x) => step(x.type, String(x.label || LABEL[x.type]).slice(0, 100), { query: x.query ? String(x.query).slice(0, 300) : undefined, detail: x.detail ? String(x.detail).slice(0, 500) : undefined }));
  if (!steps.length) steps.push(step('think', 'Work on the task'));
  return [...steps, step('answer')];
}

async function ownTask(userId, id) { const t = await one('SELECT * FROM chat_tasks WHERE id = ? AND user_id = ?', String(id), userId); if (!t) throw notFound('Task not found'); return t; }

export function registerTaskRoutes(r) {
  r.get('/api/chats/:id/tasks', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { tasks: (await all('SELECT * FROM chat_tasks WHERE chat_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 20', p.id, u.id)).map(taskView) });
  });
  r.post('/api/chats/:id/tasks', async (req, res, ctx, p) => {
    const u = requireUser(ctx); requireVerified(u);
    await rateLimit(`tasks:${u.id}`, 30, 3600_000);
    const chat = await one('SELECT id FROM chats WHERE id = ? AND user_id = ?', p.id, u.id); if (!chat) throw notFound('Chat not found');
    const b = await readJson(req);
    const instruction = str(b.instruction, 'instruction', { min: 3, max: 4000 }).trim();
    const kind = KINDS.includes(b.kind) ? b.kind : 'multi';
    let repo = null; let branch = null;
    if (kind === 'code') {
      repo = String(b.repo || '').trim();
      if (!REPO_RE.test(repo)) throw bad('Choose a GitHub repository as owner/name.', 'repo_required');
      const acc = await one("SELECT status FROM connector_accounts WHERE user_id = ? AND connector_id = 'github'", u.id);
      if (!acc) throw new HttpError(409, 'github_not_connected', 'Connect GitHub in Settings → Connectors to run coding tasks.');
      if (acc.status !== 'connected') throw new HttpError(409, 'github_reconnect', 'GitHub needs to be reconnected in Settings → Connectors.');
    }
    if (await one("SELECT id FROM chat_tasks WHERE chat_id = ? AND user_id = ? AND status IN ('running','waiting_approval')", chat.id, u.id)) throw new HttpError(409, 'task_running', 'A task is already running in this chat. Wait for it or cancel it.');
    const id = newId('tsk_');
    if (kind === 'code') branch = `approx/task-${id.slice(-8).toLowerCase()}`;
    const steps = planFor(kind, { repo }) || [step('think', 'Plan the steps', { planner: true })];
    const t = now();
    await run(`INSERT INTO chat_tasks (id,user_id,chat_id,kind,title,instruction,repo,branch,status,steps,created_at,started_at) VALUES (?,?,?,?,?,?,?,?,'running',?,?,?)`,
      id, u.id, chat.id, kind, instruction.split('\n')[0].slice(0, 80), instruction, repo, branch, JSON.stringify(steps), t, t);
    await run("INSERT INTO messages (id,chat_id,user_id,role,content,status,created_at) VALUES (?,?,?,'user',?,'complete',?)", newId('msg_'), chat.id, u.id, `Task: ${instruction}`, t);
    await audit(u.id, u.id, 'task.created', id, clientIp(req), { kind, repo });
    sendJson(res, 201, { task: taskView(await one('SELECT * FROM chat_tasks WHERE id = ?', id)) });
  });
  r.get('/api/tasks/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const t = await ownTask(u.id, p.id);
    sendJson(res, 200, { task: taskView(t), activity: await taskActivity(u.id, t.id) });
  });
  // Runs the next step. One step per request; the app calls again while the task is running.
  r.post('/api/tasks/:id/advance', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    let t = await ownTask(u.id, p.id);
    if (!['running', 'waiting_approval'].includes(t.status)) return sendJson(res, 200, { task: taskView(t) });
    const lock = await run('UPDATE chat_tasks SET lock_until = ? WHERE id = ? AND lock_until < ?', now() + 58_000, t.id, now());
    if (!lock.changes) return sendJson(res, 200, { task: taskView(t), busy: true });
    const act = activity({ userId: u.id, taskId: t.id, conversationId: t.chat_id });
    const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), 52_000);
    try {
      let steps = J(t.steps, []);
      const i = steps.findIndex((s) => s.status === 'pending' || s.status === 'waiting_approval');
      if (i < 0) { await run("UPDATE chat_tasks SET status = 'completed', finished_at = ? WHERE id = ?", now(), t.id); return sendJson(res, 200, { task: taskView(await ownTask(u.id, t.id)) }); }
      const s = steps[i];
      if (!s.started_at) s.started_at = now();
      const ev = await act.start(ACT[s.type] || 'reasoning', s.label);
      try {
        if (s.planner) {
          const planned = await planMulti(u, t, abort.signal);
          steps = [{ ...s, status: 'completed', finished_at: now(), output: `Plan: ${planned.map((x) => x.label).join(' → ')}` }, ...planned];
          await act.end(ev, 'completed');
        } else {
          const out = await runStep(u, t, s, steps, act, abort.signal);
          if (out.waiting) {
            steps[i] = { ...s, status: 'waiting_approval' };
            await act.end(ev, 'completed', {}, { label: `${s.label} — waiting for your approval` });
            await run("UPDATE chat_tasks SET steps = ?, status = 'waiting_approval', approval_id = ? WHERE id = ?", JSON.stringify(steps), out.approval_id, t.id);
            return sendJson(res, 200, { task: taskView(await ownTask(u.id, t.id)) });
          }
          steps[i] = { ...s, ...(out.extra || {}), status: out.extra?.skipped ? 'skipped' : 'completed', finished_at: now(), output: String(out.output || '').slice(0, 12_000), usage: out.usage || null };
          await act.end(ev, 'completed', {}, { usage: out.usage || null });
        }
      } catch (e) {
        steps[i] = { ...s, status: 'failed', finished_at: now(), error: String(e.message || e).slice(0, 300) };
        await act.fail(ev, e.message);
        await run("UPDATE chat_tasks SET steps = ?, status = 'failed', error = ?, finished_at = ? WHERE id = ?", JSON.stringify(steps), steps[i].error, now(), t.id);
        await run("INSERT INTO messages (id,chat_id,user_id,role,content,status,created_at) VALUES (?,?,?,'assistant',?,'complete',?)", newId('msg_'), t.chat_id, u.id,
          `The task stopped at "${s.label}": ${steps[i].error}`, now());
        return sendJson(res, 200, { task: taskView(await ownTask(u.id, t.id)) });
      }
      const done = steps.every((x) => ['completed', 'skipped'].includes(x.status));
      const result = done ? steps.findLast((x) => x.type === 'answer')?.output || null : null;
      await run('UPDATE chat_tasks SET steps = ?, status = ?, result = ?, finished_at = ? WHERE id = ?', JSON.stringify(steps), done ? 'completed' : 'running', result, done ? now() : null, t.id);
      if (done && result) await run("INSERT INTO messages (id,chat_id,user_id,role,content,status,created_at) VALUES (?,?,?,'assistant',?,'complete',?)", newId('msg_'), t.chat_id, u.id, result, now());
      t = await ownTask(u.id, t.id);
      sendJson(res, 200, { task: taskView(t) });
    } finally {
      clearTimeout(timer);
      await run('UPDATE chat_tasks SET lock_until = 0 WHERE id = ?', t.id).catch(() => {});
    }
  });
  // After the person approves or declines the pending approval (POST /api/tool-approvals/:id), resume.
  r.post('/api/tasks/:id/resume', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const t = await ownTask(u.id, p.id);
    if (t.status !== 'waiting_approval') return sendJson(res, 200, { task: taskView(t) });
    const ap = await one('SELECT status FROM tool_approvals WHERE id = ? AND user_id = ?', t.approval_id, u.id);
    if (!ap || ap.status === 'pending') throw new HttpError(409, 'approval_pending', 'Approve or decline the request first.');
    await run("UPDATE chat_tasks SET status = 'running' WHERE id = ?", t.id);
    sendJson(res, 200, { task: taskView(await ownTask(u.id, t.id)) });
  });
  r.post('/api/tasks/:id/cancel', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const t = await ownTask(u.id, p.id);
    if (['completed', 'failed', 'cancelled'].includes(t.status)) return sendJson(res, 200, { task: taskView(t) });
    const steps = J(t.steps, []).map((s) => (['pending', 'waiting_approval'].includes(s.status) ? { ...s, status: 'cancelled' } : s));
    await run("UPDATE chat_tasks SET status = 'cancelled', steps = ?, finished_at = ? WHERE id = ?", JSON.stringify(steps), now(), t.id);
    if (t.approval_id) await run("UPDATE tool_approvals SET status = 'rejected', decided_at = ? WHERE id = ? AND status = 'pending'", now(), t.approval_id);
    await audit(u.id, u.id, 'task.cancelled', t.id, clientIp(req));
    sendJson(res, 200, { task: taskView(await ownTask(u.id, t.id)) });
  });
}
