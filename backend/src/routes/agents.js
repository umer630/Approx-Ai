// Custom agents API: create → resumable preparation → own chat; permissions, approvals, audit, workflows; plus the
// Live Activity history endpoints. Every query is scoped to the signed-in owner.
import { one, all, run, now, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, str, clientIp, HttpError } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';
import { AGENT_TYPES, PERMISSIONS, STAGES, agentView, defaultPermissions, clampPermissions, advancePrep, retryPrep, toolStatus, logAction, agentSystem } from '../agents.js';
import { taskActivity, recentActivity, activity, normalizeUsage, providerLabel } from '../activity.js';
import { complete } from '../engine.js';

// In-process cancellation for running tasks on this instance (streams also stop when the client disconnects).
export const running = new Map();

async function ownAgent(uid, id) {
  const a = await one('SELECT * FROM agents WHERE id = ? AND user_id = ?', id, uid);
  if (!a) throw notFound('Agent not found');
  return a;
}
const J = (x, d) => { try { return JSON.parse(x); } catch { return d; } };

export function registerAgentRoutes(r) {
  r.get('/api/agents/meta', async (req, res, ctx) => {
    requireUser(ctx);
    sendJson(res, 200, { types: Object.entries(AGENT_TYPES).map(([id, t]) => ({ id, label: t.label, icon: t.icon })),
      permissions: Object.entries(PERMISSIONS).map(([id, p]) => ({ id, label: p.label, sensitive: p.sensitive })), stages: STAGES.map(([key, label]) => ({ key, label })) });
  });

  r.get('/api/agents', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { agents: (await all('SELECT * FROM agents WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', u.id)).map(agentView) });
  });

  r.post('/api/agents', async (req, res, ctx) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await rateLimit(`agent-create:${u.id}`, 20, 3600_000);
    const b = await readJson(req);
    const name = str(b.name, 'name', { min: 2, max: 60 });
    const type = String(b.type || '');
    if (!AGENT_TYPES[type]) throw bad(`type must be one of: ${Object.keys(AGENT_TYPES).join(', ')}`);
    const customType = type === 'custom' ? str(b.custom_type || 'Custom Agent', 'custom_type', { min: 2, max: 40 }) : null;
    const purpose = str(b.purpose, 'purpose', { min: 10, max: 1000 });
    if ((await one('SELECT COUNT(*) n FROM agents WHERE user_id = ?', u.id)).n >= 50) throw bad('You can have up to 50 agents.');
    const id = newId('agt_'); const t = now();
    const perms = defaultPermissions(type);
    await run(`INSERT INTO agents (id,user_id,name,type,purpose,icon,status,permissions,config,prep,created_at,updated_at)
      VALUES (?,?,?,?,?,?,'creating',?,?,?,?,?)`, id, u.id, name, type, purpose, AGENT_TYPES[type].icon, JSON.stringify(perms),
    JSON.stringify({ custom_type: customType }), JSON.stringify({ stage: 0, stages: [] }), t, t);
    await logAction(id, u.id, 'created', { name, type });
    await audit(u.id, u.id, 'agent.created', id, clientIp(req));
    sendJson(res, 201, { agent: agentView(await one('SELECT * FROM agents WHERE id = ?', id)) });
  });

  r.get('/api/agents/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { agent: agentView(await ownAgent(u.id, p.id)) });
  });

  // Runs the next preparation stages (as many as fit in this request). The app calls this while the progress screen
  // is open; leaving and returning simply continues from the stored stage.
  r.post('/api/agents/:id/prepare', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await ownAgent(u.id, p.id);
    await rateLimit(`agent-prep:${u.id}`, 240, 3600_000);
    const a = await advancePrep(p.id, u);
    sendJson(res, 200, { agent: agentView(a) });
  });
  r.post('/api/agents/:id/retry', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const a = await ownAgent(u.id, p.id);
    const b = await readJson(req).catch(() => ({}));
    if (!['failed', 'needs_attention', 'ready'].includes(a.status)) throw bad('Preparation is still running.');
    await retryPrep(a.id, u.id, { fromStart: !!b.from_start || a.status !== 'failed' });
    await logAction(a.id, u.id, 'prepare.retry', { from_start: !!b.from_start });
    sendJson(res, 200, { agent: agentView(await one('SELECT * FROM agents WHERE id = ?', a.id)) });
  });

  r.patch('/api/agents/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const a = await ownAgent(u.id, p.id);
    const b = await readJson(req);
    const sets = {}; const changes = {};
    if (b.name !== undefined) { sets.name = str(b.name, 'name', { min: 2, max: 60 }); changes.name = sets.name; }
    if (b.disabled !== undefined) { sets.disabled = b.disabled ? 1 : 0; changes.disabled = !!b.disabled; }
    if (b.purpose !== undefined) {
      sets.purpose = str(b.purpose, 'purpose', { min: 10, max: 1000 });
      if (sets.purpose !== a.purpose) { changes.purpose = true; if (['ready', 'needs_attention'].includes(a.status)) sets.status = 'needs_attention'; }
    }
    if (b.permissions !== undefined) {
      const next = clampPermissions({ ...J(a.permissions, {}), ...b.permissions });
      sets.permissions = JSON.stringify(next); sets.tools = JSON.stringify(await toolStatus(u.id, next)); changes.permissions = next;
    }
    if (!Object.keys(sets).length) throw bad('Nothing to change');
    sets.updated_at = now();
    await run(`UPDATE agents SET ${Object.keys(sets).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(sets), a.id);
    if (sets.name && a.chat_id) await run('UPDATE chats SET title = ? WHERE id = ? AND user_id = ?', sets.name, a.chat_id, u.id);
    await logAction(a.id, u.id, 'updated', changes);
    sendJson(res, 200, { agent: agentView(await one('SELECT * FROM agents WHERE id = ?', a.id)), ...(changes.purpose ? { note: 'Purpose changed — prepare the agent again so its instructions and tests match.' } : {}) });
  });

  r.delete('/api/agents/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const a = await ownAgent(u.id, p.id);
    // Secure deletion: the agent, its chat and messages, its action history and activity are removed.
    await run('DELETE FROM chats WHERE agent_id = ? AND user_id = ?', a.id, u.id);
    await run('DELETE FROM activity_events WHERE agent_id = ? AND user_id = ?', a.id, u.id);
    await run('UPDATE meetings SET agent_id = NULL WHERE agent_id = ? AND user_id = ?', a.id, u.id);
    await run('DELETE FROM agents WHERE id = ? AND user_id = ?', a.id, u.id);
    await audit(u.id, u.id, 'agent.deleted', a.id, clientIp(req));
    sendJson(res, 200, { status: 'deleted' });
  });

  r.get('/api/agents/:id/actions', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const a = await ownAgent(u.id, p.id);
    sendJson(res, 200, { actions: (await all('SELECT * FROM agent_actions WHERE agent_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 200', a.id, u.id))
      .map((x) => ({ id: x.id, action: x.action, status: x.status, detail: J(x.detail, {}), created_at: x.created_at, decided_at: x.decided_at })) });
  });

  // ---- approval gate for sensitive operations ----
  r.get('/api/agent-approvals', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const rows = await all("SELECT x.*, a.name agent_name, a.icon agent_icon FROM agent_actions x JOIN agents a ON a.id = x.agent_id WHERE x.user_id = ? AND x.status = 'pending_approval' ORDER BY x.created_at DESC LIMIT 50", u.id);
    sendJson(res, 200, { approvals: rows.map((x) => ({ id: x.id, agent_id: x.agent_id, agent_name: x.agent_name, agent_icon: x.agent_icon, action: x.action, detail: J(x.detail, {}), created_at: x.created_at })) });
  });
  r.post('/api/agent-approvals/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    const decision = b.decision === 'approve' ? 'approved' : b.decision === 'reject' ? 'rejected' : null;
    if (!decision) throw bad('decision must be approve or reject');
    const x = await run("UPDATE agent_actions SET status = ?, decided_at = ? WHERE id = ? AND user_id = ? AND status = 'pending_approval'", decision, now(), p.id, u.id);
    if (!x.changes) throw notFound('No pending approval with this id');
    await audit(u.id, u.id, `agent.approval.${decision}`, p.id, clientIp(req));
    sendJson(res, 200, { status: decision });
  });

  // ---- orchestration: sequential hand-off or parallel work by several agents, then an orchestrator synthesis ----
  r.post('/api/agent-workflows', async (req, res, ctx) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await rateLimit(`agent-wf:${u.id}`, 30, 3600_000);
    const b = await readJson(req);
    const task = str(b.task, 'task', { min: 3, max: 4000 });
    const mode = b.mode === 'parallel' ? 'parallel' : 'sequential';
    const ids = [...new Set(Array.isArray(b.agent_ids) ? b.agent_ids : [])].slice(0, 4);
    if (!ids.length) throw bad('Choose at least one agent');
    const agents = [];
    for (const id of ids) {
      const a = await ownAgent(u.id, id);
      if (a.disabled) throw bad(`${a.name} is disabled`);
      if (!['ready', 'needs_attention'].includes(a.status)) throw bad(`${a.name} is not prepared yet`);
      agents.push(a);
    }
    const id = newId('awf_');
    const steps = agents.map((a) => ({ agent_id: a.id, agent_name: a.name, status: 'pending' }));
    if (agents.length > 1) steps.push({ agent_id: null, agent_name: 'Orchestrator', status: 'pending', synthesis: true });
    await run("INSERT INTO agent_workflows (id,user_id,task,mode,steps,status,created_at) VALUES (?,?,?,?,?,'running',?)", id, u.id, task, mode, JSON.stringify(steps), now());
    sendJson(res, 201, { workflow: { id, task, mode, steps, status: 'running' } });
  });
  r.post('/api/agent-workflows/:id/advance', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const w = await one('SELECT * FROM agent_workflows WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!w) throw notFound('Workflow not found');
    if (w.status !== 'running') return sendJson(res, 200, { workflow: wfView(w) });
    const steps = J(w.steps, []);
    const act = activity({ userId: u.id, taskId: w.id });
    const pending = steps.map((s, i) => [s, i]).filter(([s]) => s.status === 'pending' && !s.synthesis);
    const runStep = async (s, i, context) => {
      const a = await ownAgent(u.id, s.agent_id);
      const step = await act.start('thinking', `${a.name} is working`, { agent: a.name });
      const t0 = Date.now();
      try {
        const out = await complete({ user: u, chat: null, text: context ? `${w.task}\n\nHANDOFF FROM PREVIOUS AGENTS (use it, do not repeat it):\n${context}` : w.task,
          requestedMode: 'medium', source: 'agent', requestId: newId('req_'), history: [], skipMemoryCapture: true, systemExtra: agentSystem(a) });
        const usage = normalizeUsage(out.usage, { provider: providerLabel(out.route?.model), model: out.route?.model?.name, durationMs: Date.now() - t0 });
        steps[i] = { ...s, status: 'completed', output: out.text.slice(0, 8000), usage, completed_at: now() };
        await act.end(step, 'completed', { agent: a.name }, { usage, provider: usage?.provider, model: usage?.model });
        await logAction(a.id, u.id, 'workflow.step', { workflow: w.id });
      } catch (e) { steps[i] = { ...s, status: 'failed', error: String(e.message || e).slice(0, 300) }; await act.fail(step, e.message); }
    };
    if (pending.length) {
      if (w.mode === 'parallel') await Promise.all(pending.map(([s, i]) => runStep(s, i, null)));
      else {
        const [s, i] = pending[0];
        const ctxText = steps.filter((x) => x.status === 'completed' && x.output).map((x) => `### ${x.agent_name}\n${x.output.slice(0, 3000)}`).join('\n\n');
        await runStep(s, i, ctxText || null);
      }
    } else {
      const si = steps.findIndex((s) => s.synthesis && s.status === 'pending');
      if (si >= 0) {
        const step = await act.start('analyzing', 'Orchestrator is combining the results');
        try {
          const out = await complete({ user: u, chat: null, text: `TASK: ${w.task}\n\n${steps.filter((x) => x.output).map((x) => `### ${x.agent_name}\n${x.output.slice(0, 4000)}`).join('\n\n')}`,
            requestedMode: 'medium', source: 'agent', requestId: newId('req_'), history: [], skipMemoryCapture: true,
            systemExtra: 'You are the Approx AI orchestrator. Combine the specialist agents’ work into one final answer for the task: resolve conflicts, keep what is correct, and say which agent contributed what.' });
          const usage = normalizeUsage(out.usage, { provider: providerLabel(out.route?.model), model: out.route?.model?.name });
          steps[si] = { ...steps[si], status: 'completed', output: out.text.slice(0, 8000), usage };
          await act.end(step, 'completed', {}, { usage });
        } catch (e) { steps[si] = { ...steps[si], status: 'failed', error: String(e.message || e).slice(0, 300) }; await act.fail(step, e.message); }
      }
    }
    const done = steps.every((s) => s.status !== 'pending');
    const failed = steps.some((s) => s.status === 'failed');
    const result = done ? (steps.find((s) => s.synthesis)?.output || steps.filter((s) => s.output).map((s) => s.output).join('\n\n')) : null;
    await run('UPDATE agent_workflows SET steps = ?, status = ?, result = ?, finished_at = ? WHERE id = ?', JSON.stringify(steps), done ? (failed ? 'failed' : 'completed') : 'running', result, done ? now() : null, w.id);
    sendJson(res, 200, { workflow: wfView(await one('SELECT * FROM agent_workflows WHERE id = ?', w.id)) });
  });
  r.get('/api/agent-workflows/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const w = await one('SELECT * FROM agent_workflows WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!w) throw notFound('Workflow not found');
    sendJson(res, 200, { workflow: wfView(w) });
  });

  // ---- Live Activity history ----
  r.get('/api/activity/tasks/:id', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { task_id: p.id, events: await taskActivity(u.id, p.id, Number(url.searchParams.get('after')) || 0) });
  });
  r.get('/api/activity', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { events: await recentActivity(u.id, { since: Number(url.searchParams.get('since')) || 0, limit: Math.min(200, Number(url.searchParams.get('limit')) || 100) }) });
  });
  r.post('/api/activity/tasks/:id/cancel', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const ctl = running.get(p.id);
    if (ctl && ctl.userId === u.id) ctl.abort.abort();
    const c = await run("UPDATE activity_events SET status = 'cancelled', completed_at = ?, error = 'Cancelled by you' WHERE task_id = ? AND user_id = ? AND status = 'running'", now(), p.id, u.id);
    const wf = await run("UPDATE agent_workflows SET status = 'cancelled', finished_at = ? WHERE id = ? AND user_id = ? AND status = 'running'", now(), p.id, u.id);
    if (!ctl && !c.changes && !wf.changes) throw new HttpError(404, 'not_running', 'This task is not running.');
    sendJson(res, 200, { status: 'cancel_requested', stopped_streams: ctl ? 1 : 0 });
  });
}
const wfView = (w) => ({ id: w.id, task: w.task, mode: w.mode, status: w.status, steps: J(w.steps, []), result: w.result || null, created_at: w.created_at, finished_at: w.finished_at });
