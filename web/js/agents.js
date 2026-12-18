// Custom agents, Google Meet integration, Live Meetings and the Live Activity monitor.
// Everything shown here comes from the server: real preparation stages, real activity events, provider-reported token
// usage ("Usage unavailable" otherwise) and capability states that are only "available" after a real check.
import { api, invalidate, csrfToken } from './api.js';
import { characterEvent } from './character.js';
import { h, icon, toast, sheet, confirmDialog, promptDialog, fmtTime, connectorErrorText } from './ui.js';
import { go, setMain, setHeaderTitle, setHeaderActions, setHeaderBack } from './app.js';
import { createMeetingPanel } from './meetpanel.js';

const page = (...kids) => h('div', { class: 'page st-page ag-page' }, ...kids);
const label = (t) => h('div', { class: 'st-label' }, t);
const group = (...rows) => h('div', { class: 'st-group' }, ...rows.flat().filter(Boolean));
const errBox = (e) => h('div', { class: 'alert error' }, e.message || String(e));
const skel = () => h('div', { class: 'st-group' }, [0, 1, 2].map(() => h('div', { class: 'st-row' }, h('div', { class: 'skeleton line' }))));
const STATUS = { creating: 'Creating', preparing: 'Preparing', testing: 'Testing', ready: 'Ready', needs_attention: 'Needs Attention', failed: 'Failed' };
const statusPill = (a) => h('span', { class: `ag-status s-${a.disabled ? 'disabled' : a.status}` }, a.disabled ? 'Disabled' : STATUS[a.status] || a.status);
const agentIcon = (a, big) => h('span', { class: `ag-icon${big ? ' big' : ''}`, 'aria-hidden': 'true' }, icon(a.icon || 'bot'));
const fmtDur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
const num = (n) => Number(n || 0).toLocaleString();
let meta = null;
const getMeta = async () => (meta ||= await api('/api/agents/meta'));
// A page's polling loop stops as soon as the person navigates away.
const alive = (hash) => () => location.hash === hash;

// ================================================================== Agents list (Settings → Agents and ⋯ → Agents)
export async function agentsPage({ fromSettings = false } = {}) {
  const here = location.hash;
  setHeaderTitle('Agents'); setHeaderBack(fromSettings ? '#/settings' : null);
  setHeaderActions(h('a', { class: 'icon-btn', href: '#/agents/new', 'aria-label': 'Create agent', title: 'Create agent' }, icon('plus')));
  const list = h('div', {}, skel()); const approvals = h('div', {});
  setMain(page(
    h('div', { class: 'ag-intro' }, h('p', { class: 'muted' }, 'Agents are assistants you create for one job. Each has its own instructions, knowledge, permissions, chat and task history.')),
    approvals, list,
    h('a', { class: 'btn primary block ag-create', href: '#/agents/new' }, icon('plus'), 'Create agent')));
  try {
    const [r, ap] = await Promise.all([api('/api/agents'), api('/api/agent-approvals').catch(() => ({ approvals: [] }))]);
    if (location.hash !== here) return;
    approvalsBlock(approvals, ap.approvals, () => agentsPage({ fromSettings }));
    if (!r.agents.length) { list.replaceChildren(h('div', { class: 'card empty-card' }, icon('bot'), h('h3', {}, 'No agents yet'), h('p', { class: 'muted' }, 'Create one for a job you do often — research, maths, hiring, meetings and more.'))); return; }
    list.replaceChildren(label('Your agents'), group(r.agents.map((a) => h('a', { class: 'st-row ag-row', href: `#/agents/${a.id}` }, agentIcon(a),
      h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, a.name), h('span', { class: 'st-sub' }, a.custom_type || a.type_label)), statusPill(a), icon('chevron')))),
    r.agents.filter((a) => !a.disabled && ['ready', 'needs_attention'].includes(a.status)).length >= 2
      ? h('button', { class: 'btn block', onclick: () => teamTask(r.agents) }, icon('people'), 'Team task with several agents') : null);
  } catch (e) { list.replaceChildren(errBox(e)); }
}
function approvalsBlock(el, items, refresh) {
  if (!items?.length) return el.replaceChildren();
  el.replaceChildren(label('Waiting for your approval'), group(items.map((x) => h('div', { class: 'st-row ag-approval' }, icon('shield'),
    h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, `${x.agent_name}: ${x.action === 'use_connectors' ? 'use your connected accounts' : x.action}`),
      h('span', { class: 'st-sub' }, x.detail?.request ? `“${x.detail.request.slice(0, 120)}” · ${fmtTime(x.created_at)}` : fmtTime(x.created_at))),
    h('button', { class: 'btn small', onclick: () => decide(x.id, 'reject').then(refresh) }, 'Reject'),
    h('button', { class: 'btn small primary', onclick: () => decide(x.id, 'approve').then(refresh) }, 'Approve')))));
}
async function decide(id, decision) {
  try { await api(`/api/agent-approvals/${id}`, { method: 'POST', body: { decision } }); toast(decision === 'approve' ? 'Approved — send the request again in the agent’s chat' : 'Rejected'); }
  catch (e) { toast(e.message); }
}

// ================================================================== Create
export async function agentCreatePage() {
  setHeaderTitle('Create agent'); setHeaderBack('#/agents');
  const m = await getMeta().catch((e) => { setMain(page(errBox(e))); return null; });
  if (!m) return;
  let type = 'research';
  const name = h('input', { class: 'input', maxlength: '60', placeholder: 'e.g. Literature Scout', 'aria-label': 'Agent name' });
  const custom = h('input', { class: 'input', maxlength: '40', placeholder: 'e.g. Grant Writer', 'aria-label': 'Custom agent type' });
  const customWrap = h('div', { class: 'field hidden' }, h('label', {}, 'Custom type'), custom);
  const purpose = h('textarea', { class: 'input', rows: '5', maxlength: '1000', placeholder: 'What should this agent do? Who is it for? What should it produce?', 'aria-label': 'Purpose' });
  const types = h('div', { class: 'ag-types', role: 'radiogroup', 'aria-label': 'Agent type' }, m.types.map((t) => h('button', { type: 'button', class: 'ag-type', role: 'radio', 'aria-checked': String(t.id === type), 'data-id': t.id,
    onclick: (e) => { type = t.id; types.querySelectorAll('.ag-type').forEach((b) => b.setAttribute('aria-checked', String(b === e.currentTarget))); customWrap.classList.toggle('hidden', type !== 'custom'); } },
  icon(t.icon), h('span', {}, t.label))));
  const msg = h('div', {});
  const btn = h('button', { class: 'btn primary block', onclick: async () => {
    msg.replaceChildren();
    if (name.value.trim().length < 2) return msg.replaceChildren(errBox(new Error('Give the agent a name (2–60 characters).')));
    if (purpose.value.trim().length < 10) return msg.replaceChildren(errBox(new Error('Describe the purpose in at least 10 characters.')));
    btn.disabled = true; btn.textContent = 'Creating…';
    try {
      const r = await api('/api/agents', { method: 'POST', body: { name: name.value.trim(), type, purpose: purpose.value.trim(), ...(type === 'custom' ? { custom_type: custom.value.trim() || 'Custom Agent' } : {}) } });
      invalidate('/api/agents'); go(`#/agents/${r.agent.id}`);
    } catch (e) { btn.disabled = false; btn.textContent = 'Create agent'; msg.replaceChildren(errBox(e)); }
  } }, 'Create agent');
  setMain(page(
    h('div', { class: 'field' }, h('label', {}, 'Name'), name),
    h('div', { class: 'field' }, h('label', {}, 'Type'), types), customWrap,
    h('div', { class: 'field' }, h('label', {}, 'Purpose'), purpose),
    h('p', { class: 'small muted' }, 'After you create it, Approx prepares the agent for real: it analyses the purpose, writes and checks its instructions, configures tools and permissions, then runs and grades test tasks. This usually takes several minutes, depending on the model and the tasks. You can leave and come back — it continues where it stopped. The underlying model is not fine-tuned.'),
    msg, btn));
  setTimeout(() => name.focus(), 50);
}

// ================================================================== Agent page: preparation progress or details
export async function agentPage(id) {
  const here = location.hash;
  setHeaderTitle('Agent'); setHeaderBack('#/agents');
  setMain(page(skel()));
  let a;
  try { a = (await api(`/api/agents/${id}`)).agent; } catch (e) { setMain(page(errBox(e))); return; }
  if (location.hash !== here) return;
  setHeaderTitle(a.name);
  if (['creating', 'preparing', 'testing', 'failed'].includes(a.status)) return prepView(a, here);
  return detailView(a);
}

/** Live preparation screen: drives the server's resumable pipeline and shows only what it reports. */
function prepView(a0, here) {
  let a = a0; let seq = 0; let current = null; let driving = false; let stopped = false;
  const stagesEl = h('ol', { class: 'ag-stages' });
  const now = h('div', { class: 'ag-now' });
  const elapsed = h('span', { class: 'ag-elapsed' });
  const bar = h('div', { class: 'ag-bar' }, h('i'));
  const errEl = h('div', {});
  const head = h('div', { class: 'ag-head' }, agentIcon(a, true), h('div', { class: 'grow' }, h('h2', {}, a.name), h('div', { class: 'row-gap' }, statusPill(a), elapsed)));
  setMain(page(head, bar, now, stagesEl, errEl,
    h('p', { class: 'small muted' }, 'You can leave this page — preparation continues when you come back.')));
  const paint = () => {
    head.querySelector('.ag-status').replaceWith(statusPill(a));
    const done = a.prep.stages.filter((s) => s.status === 'completed').length;
    bar.firstChild.style.width = `${Math.round((done / a.prep.stages.length) * 100)}%`;
    bar.setAttribute('aria-label', `${done} of ${a.prep.stages.length} stages complete`);
    stagesEl.replaceChildren(...a.prep.stages.map((s, i) => h('li', { class: `ag-stage st-${s.status}${i === a.prep.stage && a.status !== 'failed' ? ' current' : ''}` },
      h('span', { class: 'ag-stage-ic', 'aria-hidden': 'true' }, s.status === 'completed' ? icon('check') : s.status === 'failed' ? icon('close') : i === a.prep.stage && a.status !== 'failed' ? h('i', { class: 'mini-spin' }) : h('i', { class: 'dot' })),
      h('span', { class: 'grow' }, h('span', { class: 'ag-stage-t' }, s.label), s.detail ? h('span', { class: 'ag-stage-d' }, s.detail) : null),
      s.duration_ms != null ? h('span', { class: 'ag-stage-ms' }, fmtDur(s.duration_ms)) : null)));
    now.replaceChildren(a.status === 'failed' ? h('span', {}, 'Stopped') : current ? [activityLogo(current.activity_type), h('span', {}, current.activity_label)] : [activityLogo('thinking'), h('span', {}, a.prep.stages[a.prep.stage]?.label || 'Starting…')]);
    errEl.replaceChildren(a.status === 'failed' ? h('div', { class: 'alert error' }, h('b', {}, 'Preparation failed. '), a.prep.error || 'Unknown error',
      h('div', { class: 'row-gap' }, h('button', { class: 'btn primary', onclick: retry }, icon('refresh'), 'Retry'),
        h('button', { class: 'btn', onclick: () => retry(true) }, 'Start over'), h('button', { class: 'btn danger', onclick: () => del(a) }, 'Delete'))) : null);
  };
  const tick = () => { if (a.prep_started_at) elapsed.textContent = `Elapsed ${fmtDur((a.prep_finished_at || Date.now()) - a.prep_started_at)}`; };
  const timer = setInterval(() => { if (location.hash !== here) return clearInterval(timer); tick(); }, 1000);
  async function pollActivity() {
    if (!a.prep.task_id) return;
    try {
      const r = await api(`/api/activity/tasks/${a.prep.task_id}?after=${seq}`);
      for (const e of r.events) { seq = Math.max(seq, e.seq); if (e.status === 'running') current = e; else if (current?.id === e.id) current = null; }
    } catch { /* next poll */ }
  }
  async function refresh() {
    try { a = (await api(`/api/agents/${a.id}`)).agent; } catch { return; }
    await pollActivity();
    if (location.hash === here) { paint(); tick(); }
  }
  async function drive() {
    if (driving) return; driving = true;
    const poll = setInterval(() => { if (location.hash !== here) return clearInterval(poll); refresh(); }, 2000);
    try {
      while (!stopped && location.hash === here && ['creating', 'preparing', 'testing'].includes(a.status)) {
        try { a = (await api(`/api/agents/${a.id}/prepare`, { method: 'POST' })).agent; }
        catch (e) { if (e.status !== 409) { errEl.replaceChildren(errBox(e)); await new Promise((r) => setTimeout(r, 4000)); } }
        await refresh();
      }
    } finally { clearInterval(poll); driving = false; }
    if (location.hash === here && ['ready', 'needs_attention'].includes(a.status)) { toast(`${a.name} is ${a.status === 'ready' ? 'ready' : 'prepared — it needs your attention'}`); agentPage(a.id); }
  }
  async function retry(fromStart = false) {
    try { a = (await api(`/api/agents/${a.id}/retry`, { method: 'POST', body: { from_start: fromStart === true } })).agent; current = null; paint(); drive(); }
    catch (e) { toast(e.message); }
  }
  paint(); tick();
  window.addEventListener('hashchange', () => { stopped = true; }, { once: true });
  if (a.status !== 'failed') drive();
}

async function del(a) {
  if (!await confirmDialog(`Delete ${a.name}?`, 'This deletes the agent, its chat, its task history and its activity. Meetings it assisted are kept.', 'Delete', true)) return;
  try { await api(`/api/agents/${a.id}`, { method: 'DELETE' }); invalidate('/api/agents'); toast('Agent deleted'); go('#/agents'); } catch (e) { toast(e.message); }
}

function detailView(a) {
  const ev = a.evaluation || {};
  const actions = h('div', {}, skel());
  setHeaderActions(h('button', { class: 'icon-btn', 'aria-label': 'Agent options', title: 'Agent options', onclick: () => agentMenu(a) }, icon('more')));
  setMain(page(
    h('div', { class: 'ag-head' }, agentIcon(a, true), h('div', { class: 'grow' }, h('h2', {}, a.name), h('div', { class: 'row-gap' }, h('span', { class: 'muted small' }, a.custom_type || a.type_label), statusPill(a)))),
    a.status === 'needs_attention' ? h('div', { class: 'alert warn' }, ev.total ? `Only ${ev.passed} of ${ev.total} test tasks passed. Review its instructions or prepare it again.` : 'The purpose changed — prepare the agent again so its instructions and tests match.',
      h('div', { class: 'row-gap' }, h('button', { class: 'btn small', onclick: async () => { try { await api(`/api/agents/${a.id}/retry`, { method: 'POST', body: { from_start: true } }); agentPage(a.id); } catch (e) { toast(e.message); } } }, icon('refresh'), 'Prepare again'))) : null,
    a.disabled ? h('div', { class: 'alert' }, 'This agent is disabled. Enable it to chat with it or give it tasks.') : null,
    h('div', { class: 'row-gap ag-actions' },
      a.chat_id && !a.disabled ? h('a', { class: 'btn primary', href: `#/c/${a.chat_id}` }, icon('chat'), 'Open chat') : null,
      h('a', { class: 'btn', href: `#/agents/${a.id}/permissions` }, icon('shield'), 'Permissions'),
      h('button', { class: 'btn', onclick: () => editSheet(a) }, icon('edit'), 'Edit')),
    label('Purpose'), h('div', { class: 'card' }, h('p', {}, a.purpose)),
    ev.total ? [label('Test results'), h('div', { class: 'card' }, h('p', {}, h('b', {}, `${ev.passed} of ${ev.total} test tasks passed`), ev.evaluated_at ? h('span', { class: 'muted small' }, ` · ${fmtTime(ev.evaluated_at)}`) : null),
      h('ul', { class: 'ag-tests' }, (ev.tests || []).map((t) => h('li', { class: t.passed ? 'ok' : 'bad' }, icon(t.passed ? 'check' : 'close'), h('span', { class: 'grow' }, h('b', {}, t.task), h('span', { class: 'muted small' }, ` — score ${t.score}/5${t.reason ? ` · ${t.reason}` : ''}`))))))] : null,
    label('Tools'), group((a.tools || []).map((t) => h('div', { class: 'st-row' }, h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, t.label), h('span', { class: 'st-sub' }, t.note)),
      h('span', { class: `ag-tool ${t.enabled ? 'on' : t.permission === 'off' ? 'off' : 'na'}` }, t.enabled ? (t.permission === 'ask' ? 'Asks first' : 'On') : t.permission === 'off' ? 'Off' : 'Unavailable')))),
    a.instructions ? [label('Instructions'), h('details', { class: 'card ag-instr' }, h('summary', {}, 'Show the agent’s instructions'), h('pre', {}, a.instructions))] : null,
    (a.knowledge || []).length ? [label('Knowledge'), h('div', { class: 'card' }, h('ul', { class: 'ag-know' }, a.knowledge.slice(0, 30).map((k) => h('li', {}, typeof k === 'string' ? k : [h('b', {}, k.term), ` — ${k.explanation || ''}`]))))] : null,
    label('Task history'), actions));
  api(`/api/agents/${a.id}/actions`).then((r) => {
    actions.replaceChildren(r.actions.length ? group(r.actions.slice(0, 50).map((x) => h('div', { class: 'st-row' }, icon(x.status === 'failed' || x.status === 'denied' || x.status === 'rejected' ? 'warn' : x.status === 'pending_approval' ? 'shield' : 'check'),
      h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, ACTION_LABEL[x.action] || x.action), h('span', { class: 'st-sub' }, `${fmtTime(x.created_at)} · ${x.status.replace(/_/g, ' ')}${x.detail?.error ? ` · ${x.detail.error}` : ''}`)))))
      : h('p', { class: 'muted small' }, 'No tasks yet.'));
  }).catch((e) => actions.replaceChildren(errBox(e)));
}
const ACTION_LABEL = { created: 'Created', updated: 'Settings changed', 'prepare.retry': 'Preparation restarted', 'prep.completed': 'Preparation finished', 'prep.failed': 'Preparation failed', 'chat.task': 'Chat task', use_connectors: 'Use connected accounts', 'permission.denied': 'Permission denied',
  'permissions.changed': 'Permissions changed', renamed: 'Renamed', disabled: 'Disabled', enabled: 'Enabled', 'meeting.linked': 'Linked to a meeting', 'meeting.assist': 'Meeting assistance started', 'meeting.summarized': 'Meeting summarised', 'workflow.step': 'Team task step' };

function agentMenu(a) {
  sheet(a.name, (s, close) => {
    const item = (ic, t, fn, danger) => h('button', { class: `list-item${danger ? ' danger' : ''}`, onclick: async () => { close(); try { await fn(); } catch (e) { toast(e.message); } } }, icon(ic), h('span', { class: 'grow' }, t));
    s.append(h('div', { class: 'list' },
      item('edit', 'Rename', async () => { const t = await promptDialog('Rename agent', 'Name', a.name); if (!t) return; await api(`/api/agents/${a.id}`, { method: 'PATCH', body: { name: t } }); invalidate('/api/agents'); toast('Renamed'); agentPage(a.id); }),
      item('edit', 'Edit purpose', () => editSheet(a)),
      item('shield', 'Permissions', () => go(`#/agents/${a.id}/permissions`)),
      item(a.disabled ? 'play' : 'pause', a.disabled ? 'Enable' : 'Disable', async () => { await api(`/api/agents/${a.id}`, { method: 'PATCH', body: { disabled: !a.disabled } }); invalidate('/api/agents'); toast(a.disabled ? 'Enabled' : 'Disabled'); agentPage(a.id); }),
      item('refresh', 'Prepare again', async () => { await api(`/api/agents/${a.id}/retry`, { method: 'POST', body: { from_start: true } }); agentPage(a.id); }),
      item('trash', 'Delete', () => del(a), true)));
  });
}
function editSheet(a) {
  sheet('Edit agent', (s, close) => {
    const name = h('input', { class: 'input', value: a.name, maxlength: '60', 'aria-label': 'Name' });
    const purpose = h('textarea', { class: 'input', rows: '5', maxlength: '1000', 'aria-label': 'Purpose' }); purpose.value = a.purpose;
    s.append(h('div', { class: 'field' }, h('label', {}, 'Name'), name), h('div', { class: 'field' }, h('label', {}, 'Purpose'), purpose),
      h('p', { class: 'small muted' }, 'Changing the purpose marks the agent “Needs Attention” until it is prepared again.'),
      h('button', { class: 'btn primary block', onclick: async () => {
        const body = {}; if (name.value.trim() !== a.name) body.name = name.value.trim(); if (purpose.value.trim() !== a.purpose) body.purpose = purpose.value.trim();
        if (!Object.keys(body).length) return close();
        try { const r = await api(`/api/agents/${a.id}`, { method: 'PATCH', body }); close(); invalidate('/api/agents'); if (r.note) toast(r.note); agentPage(a.id); } catch (e) { toast(e.message); }
      } }, 'Save'));
  });
}

// ================================================================== Permissions
export async function agentPermissionsPage(id) {
  setHeaderTitle('Permissions'); setHeaderBack(`#/agents/${id}`);
  setMain(page(skel()));
  let a; let m;
  try { [a, m] = await Promise.all([api(`/api/agents/${id}`).then((r) => r.agent), getMeta()]); } catch (e) { setMain(page(errBox(e))); return; }
  const tools = Object.fromEntries((a.tools || []).map((t) => [t.id, t]));
  const save = async (k, v, revert) => {
    try { const r = await api(`/api/agents/${id}`, { method: 'PATCH', body: { permissions: { [k]: v } } }); a = r.agent; toast('Saved'); }
    catch (e) { revert(); toast(e.message); }
  };
  const rowFor = (p) => {
    const t = tools[p.id];
    const cur = a.permissions[p.id] || 'off';
    let ctl;
    if (p.sensitive) {
      ctl = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': p.label }, [['off', 'Off'], ['ask', 'Ask each time']].map(([v, l]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(cur === v),
        onclick: (e) => { const prev = ctl.querySelector('[aria-checked="true"]'); ctl.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b === e.currentTarget))); save(p.id, v, () => { ctl.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b === prev))); }); } }, l)));
    } else {
      ctl = h('input', { type: 'checkbox', role: 'switch', class: 'st-switch', checked: cur === 'on', 'aria-label': p.label });
      ctl.addEventListener('change', () => save(p.id, ctl.checked ? 'on' : 'off', () => { ctl.checked = !ctl.checked; }));
    }
    return h('div', { class: 'st-row' }, h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, p.label, p.sensitive ? h('span', { class: 'st-badge' }, 'Sensitive') : null),
      t ? h('span', { class: `st-sub${t.available ? '' : ' warn-text'}` }, t.available ? t.note : `Unavailable: ${t.note}`) : null), ctl);
  };
  setMain(page(
    h('p', { class: 'muted small' }, 'Sensitive permissions can only be Off or Ask each time — the agent asks for your approval before every such action, and every action is recorded in its task history.'),
    label('Standard'), group(m.permissions.filter((p) => !p.sensitive).map(rowFor)),
    label('Sensitive'), group(m.permissions.filter((p) => p.sensitive).map(rowFor))));
}

// ================================================================== Team task (orchestration)
function teamTask(agents) {
  const usable = agents.filter((a) => !a.disabled && ['ready', 'needs_attention'].includes(a.status));
  sheet('Team task', (s) => {
    const picked = new Set();
    let mode = 'sequential';
    const task = h('textarea', { class: 'input', rows: '4', maxlength: '4000', placeholder: 'What should the agents do together?', 'aria-label': 'Task' });
    const out = h('div', {});
    const btn = h('button', { class: 'btn primary block', onclick: run }, 'Start');
    s.append(h('div', { class: 'field' }, h('label', {}, 'Task'), task),
      h('div', { class: 'field' }, h('label', {}, 'Agents (up to 4, in order)'), h('div', { class: 'ag-pick' }, usable.map((a) => {
        const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: () => { if (picked.has(a.id)) picked.delete(a.id); else if (picked.size < 4) picked.add(a.id); b.setAttribute('aria-pressed', String(picked.has(a.id))); } }, icon(a.icon), a.name);
        return b;
      }))),
      h('div', { class: 'field' }, h('label', {}, 'How'), h('div', { class: 'seg', role: 'radiogroup' }, [['sequential', 'One after another (hand-off)'], ['parallel', 'At the same time']].map(([v, l]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(v === mode),
        onclick: (e) => { mode = v; e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b === e.currentTarget))); } }, l)))),
      btn, out);
    async function run() {
      if (!picked.size || task.value.trim().length < 3) return toast('Choose agents and describe the task');
      btn.disabled = true;
      try {
        let w = (await api('/api/agent-workflows', { method: 'POST', body: { task: task.value.trim(), agent_ids: [...picked], mode } })).workflow;
        const paint = () => out.replaceChildren(h('ol', { class: 'ag-stages' }, w.steps.map((st) => h('li', { class: `ag-stage st-${st.status}` },
          h('span', { class: 'ag-stage-ic' }, st.status === 'completed' ? icon('check') : st.status === 'failed' ? icon('close') : st.status === 'running' ? h('i', { class: 'mini-spin' }) : h('i', { class: 'dot' })),
          h('span', { class: 'grow' }, h('span', { class: 'ag-stage-t' }, st.agent_name), st.error ? h('span', { class: 'ag-stage-d' }, st.error) : null)))),
        w.result ? h('div', { class: 'card md-plain' }, h('pre', {}, w.result)) : null);
        paint();
        while (w.status === 'running' && out.isConnected) { w = (await api(`/api/agent-workflows/${w.id}/advance`, { method: 'POST' })).workflow; paint(); }
      } catch (e) { out.replaceChildren(errBox(e)); }
      btn.disabled = false;
    }
  });
}

// ================================================================== Settings → Integrations → Google Meet
const CAPS = [['google_account_connected', 'Google Account Connected'], ['meeting_linked', 'Meeting Linked'], ['meeting_assistant_available', 'Meeting Assistant Available'],
  ['transcript_available', 'Transcript Available'], ['live_audio_available', 'Live Audio Available'], ['live_speaking_available', 'Live Speaking Available']];
export async function meetSettingsPage() {
  const here = location.hash;
  setHeaderTitle('Google Meet'); setHeaderBack('#/settings');
  setMain(page(skel()));
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  if (q.get('connected')) toast('Google account connected');
  if (q.get('connector_error')) toast(connectorErrorText(q));
  let st;
  try { st = await api('/api/meet/status'); } catch (e) { setMain(page(errBox(e))); return; }
  if (location.hash !== here) return;
  const acc = st.account;
  const connected = acc?.status === 'connected';
  const testOut = h('div', {});
  const connect = async (btn) => {
    btn.disabled = true;
    try { const r = await api('/api/connectors/google-meet/connect', { method: 'POST' }); location.assign(r.authorize_url); }
    catch (e) { btn.disabled = false; toast(e.message); }
  };
  setMain(page(
    h('div', { class: 'ag-head' }, h('span', { class: 'ag-icon big' }, icon('meet')), h('div', { class: 'grow' }, h('h2', {}, 'Google Meet'),
      h('span', { class: 'muted small' }, 'Meeting details, participants and transcripts through Google’s official Meet API.'))),
    !st.configured ? h('div', { class: 'alert warn' }, h('b', {}, 'Not set up on this server. '), `Missing: ${st.missing.join(', ')}. An administrator adds these as server environment variables (see docs/GOOGLE_MEET.md).`) : null,
    label('Account'),
    group(h('div', { class: 'st-row' }, icon('user'), h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, acc?.email || 'No Google account connected'),
      h('span', { class: 'st-sub' }, connected ? `Connected ${fmtTime(acc.connected_at)}` : acc?.status === 'expired' ? 'The connection expired — reconnect' : 'Not connected')),
    h('span', { class: `ag-tool ${connected ? 'on' : 'off'}` }, connected ? 'Connected' : acc?.status === 'expired' ? 'Expired' : 'Not connected'))),
    h('div', { class: 'row-gap ag-actions' },
      st.configured ? h('button', { class: `btn ${connected ? '' : 'primary'}`, onclick: (e) => connect(e.currentTarget) }, icon('link'), connected ? 'Reconnect' : acc ? 'Reconnect' : 'Connect Google account') : null,
      connected ? h('button', { class: 'btn', onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true; testOut.replaceChildren(h('p', { class: 'muted small' }, 'Testing with a real Meet API call…'));
        try { const r = await api('/api/meet/test', { method: 'POST' }); testOut.replaceChildren(h('div', { class: `alert ${r.ok ? 'ok' : 'error'}` }, r.ok ? 'Test passed: the Meet API answered for this account.' : `Test failed: ${r.message}`)); setTimeout(() => meetSettingsPage(), 1200); }
        catch (err) { testOut.replaceChildren(errBox(err)); }
        b.disabled = false;
      } }, icon('check'), 'Test connection') : null,
      acc ? h('button', { class: 'btn danger', onclick: async () => {
        if (!await confirmDialog('Disconnect Google Meet?', 'Approx revokes its access at Google and deletes the stored tokens. Your saved meeting reports are kept.', 'Disconnect', true)) return;
        try { const r = await api('/api/connectors/google-meet', { method: 'DELETE' }); toast(r.revoked ? 'Disconnected and access revoked at Google' : 'Disconnected (Google did not confirm the revoke — you can also remove access in your Google Account)'); meetSettingsPage(); }
        catch (e) { toast(e.message); }
      } }, 'Disconnect') : null),
    testOut,
    st.last_test ? h('p', { class: 'small muted' }, `Last test ${fmtTime(st.last_test.at)}: ${st.last_test.ok ? 'passed' : `failed${st.last_test.detail?.message ? ` — ${st.last_test.detail.message}` : ''}`}`) : null,
    label('Capabilities'),
    group(CAPS.map(([k, l]) => { const c = st.capabilities[k]; return h('div', { class: 'st-row' }, h('span', { class: `cap-dot ${c.available ? 'on' : 'off'}`, 'aria-hidden': 'true' }),
      h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, l), h('span', { class: 'st-sub' }, c.note)), h('span', { class: `ag-tool ${c.available ? 'on' : 'off'}` }, c.available ? 'Available' : k.startsWith('live_') ? 'Not supported' : 'Not available')); })),
    label('Permissions requested'),
    group(st.scopes.map((s) => h('div', { class: 'st-row' }, h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, SCOPE_LABEL[s] || s), h('span', { class: 'st-sub' }, s))))),
    h('p', { class: 'small muted' }, 'Approx never joins, listens to or speaks in a meeting. Transcripts exist only when transcription is turned on in Google Meet, and become available after the meeting.'),
    h('a', { class: 'btn block', href: '#/meetings' }, icon('meet'), 'Open Live Meetings')));
}
const SCOPE_LABEL = { openid: 'Sign-in identity', email: 'Your email address (to show which account is connected)', 'https://www.googleapis.com/auth/meetings.space.readonly': 'Read your Meet meetings, participants and transcripts (read-only)' };

// ================================================================== Work → Live Meetings
export async function meetingsPage() {
  const here = location.hash;
  setHeaderTitle('Live Meetings'); setHeaderBack('#/work');
  setMain(page(skel()));
  let st; let ms; let agents;
  // The link box and "Start meeting" must work even if Google / the meetings list can't be loaded right now.
  const [r1, r2, r3] = await Promise.allSettled([api('/api/meet/status'), api('/api/meetings'), api('/api/agents').then((r) => r.agents)]);
  st = r1.status === 'fulfilled' ? r1.value : null; ms = r2.status === 'fulfilled' ? r2.value : { meetings: [] }; agents = r3.status === 'fulfilled' ? r3.value : [];
  const loadError = [r1, r2, r3].find((r) => r.status === 'rejected')?.reason;
  if (location.hash !== here) return;
  const link = h('input', { class: 'input', placeholder: 'https://meet.google.com/abc-defg-hij', 'aria-label': 'Google Meet link', inputmode: 'url' });
  const title = h('input', { class: 'input', placeholder: 'Title (optional)', maxlength: '120', 'aria-label': 'Meeting title' });
  // Agents for the meeting panel: tap to choose (in order; the first one also becomes the meeting assistant). Prepared agents
  // whose meeting permission is "off" are listed with a one-tap "Allow in meetings" instead of being hidden.
  const picked = [];
  const ready = agents.filter((a) => !a.disabled && ['ready', 'needs_attention'].includes(a.status));
  const pickBox = h('div', { class: 'mp-opts', id: 'meet-agents', role: 'group', 'aria-label': 'Agents' });
  const startLabel = () => (picked.length ? `Start meeting with ${picked.length} agent${picked.length > 1 ? 's' : ''}` : 'Start meeting');
  const drawPicker = () => {
    pickBox.replaceChildren(...ready.map((a) => {
      const allowed = a.permissions.meetings !== 'off'; const n = picked.indexOf(a.id) + 1;
      const o = h('div', allowed ? { class: `mp-opt${n ? ' on' : ''}`, role: 'checkbox', tabindex: '0', 'aria-checked': String(!!n), 'data-agent': a.id } : { class: 'mp-opt off', 'data-agent': a.id },
        h('span', { class: 'mp-check' }, n ? String(n) : icon('check')), agentIcon(a), h('span', { class: 'grow' }, a.name, allowed ? null : h('span', { class: 'small muted' }, ' · Not allowed in meetings')),
        allowed ? null : h('button', { class: 'btn small', type: 'button', 'data-allow': a.id, onclick: async (e) => {
          e.stopPropagation(); e.currentTarget.disabled = true;
          try { const r = await api(`/api/agents/${a.id}`, { method: 'PATCH', body: { permissions: { meetings: 'ask' } } }); Object.assign(a, r.agent || {}); a.permissions = { ...a.permissions, meetings: 'ask' }; drawPicker(); }
          catch (err) { toast(err.message); e.currentTarget.disabled = false; }
        } }, 'Allow in meetings'));
      const toggle = () => { if (!allowed) return; const i = picked.indexOf(a.id); if (i >= 0) picked.splice(i, 1); else if (picked.length < 8) picked.push(a.id); else toast('Up to 8 agents can take part in one meeting.'); drawPicker(); };
      o.addEventListener('click', toggle); o.addEventListener('keydown', (e) => { if (e.target === o && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); toggle(); } });
      return o;
    }));
    if (!add.disabled) add.textContent = startLabel();
  };
  const hint = h('div', { class: 'small muted' });
  // Checked here as you type (the same rule the server applies again when the meeting is linked).
  const check = () => {
    if (!link.value.trim()) return hint.replaceChildren();
    const code = meetCode(link.value);
    if (code) { hint.replaceChildren(icon('check'), ` Valid Meet link · ${code}`); hint.className = 'small ok-text'; }
    else { hint.textContent = 'Enter a Google Meet link like https://meet.google.com/abc-defg-hij.'; hint.className = 'small warn-text'; }
  };
  link.addEventListener('blur', check); link.addEventListener('input', () => { if (hint.childNodes.length) check(); });
  const msg = h('div', { class: 'hidden', role: 'alert' });
  const fallback = h('div', { class: 'hidden' });
  // Start meeting: validate → open the ORIGINAL Google Meet page in this tab. The meeting is also recorded in Approx
  // (for the assistant / transcript later), but that request is fire-and-forget: it can never delay or block the redirect.
  const add = h('button', { class: 'btn primary block', type: 'button', id: 'meet-start', onclick: () => {
    if (add.disabled) return;
    const ml = meetLink(link.value);
    if (!ml) { msg.className = 'alert error'; msg.textContent = 'That isn’t a Google Meet link. Paste a link like https://meet.google.com/abc-defg-hij.'; link.focus(); return; }
    msg.className = 'hidden';
    if (picked.length) return startWithAgents(ml);
    add.disabled = true; add.classList.add('loading'); add.textContent = 'Opening Google Meet…';
    try {
      fetch('/api/meetings', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() || '' },
        body: JSON.stringify({ url: ml.url, title: title.value.trim() || undefined }) }).catch(() => {});
    } catch { /* recording the meeting is optional */ }
    try { openGoogleMeet(ml.url); }
    catch {
      add.disabled = false; add.classList.remove('loading'); add.textContent = startLabel();
      msg.className = 'alert error'; msg.textContent = 'Your browser didn’t open Google Meet.';
    }
    // If the page is still here after a moment (navigation blocked), offer a plain link the person can tap.
    setTimeout(() => {
      if (document.visibilityState === 'hidden') return;
      add.disabled = false; add.classList.remove('loading'); add.textContent = startLabel();
      fallback.className = 'small'; fallback.replaceChildren('Google Meet didn’t open? ', h('a', { href: ml.url, rel: 'noopener noreferrer', id: 'meet-fallback' }, 'Open Google Meet'));
    }, 2500);
  } }, 'Start meeting');
  // With agents: Google Meet opens in a NEW tab (synchronously, inside the click, so pop-up blockers allow it) and this tab
  // becomes the meeting panel, where the agents take part. If the new tab is blocked, the panel still opens with a link.
  async function startWithAgents(ml) {
    const win = window.open(ml.url, '_blank', 'noopener');
    add.disabled = true; add.classList.add('loading'); add.textContent = 'Starting the agents…';
    try {
      const r = await api('/api/meetings', { method: 'POST', body: { url: ml.url, title: title.value.trim() || undefined, agent_ids: picked } });
      if (!win) toast('Your browser blocked the new Google Meet tab — use “Open Google Meet” on the panel.');
      go(`#/meetings/${r.meeting.id}/live`);
    } catch (e) {
      add.disabled = false; add.classList.remove('loading'); add.textContent = startLabel();
      msg.className = 'alert error'; msg.textContent = e.message;
    }
  }
  const save = h('button', { class: 'btn block', type: 'button', onclick: async () => {
    if (!meetLink(link.value)) { msg.className = 'alert error'; msg.textContent = 'That isn’t a Google Meet link. Paste a link like https://meet.google.com/abc-defg-hij.'; return; }
    save.disabled = true;
    try {
      const r = await api('/api/meetings', { method: 'POST', body: { url: meetLink(link.value).url, title: title.value.trim() || undefined, agent_ids: picked.length ? picked : undefined } });
      go(picked.length ? `#/meetings/${r.meeting.id}/live` : `#/meetings/${r.meeting.id}`);
    } catch (e) { toast(e.message); save.disabled = false; }
  } }, 'Link without opening');
  const connected = !!st?.capabilities?.google_account_connected?.available;
  link.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add.click(); } });
  drawPicker();
  setMain(page(
    loadError ? h('div', { class: 'alert warn' }, `Some meeting details couldn’t be loaded (${loadError.message || 'network error'}). You can still start a meeting.`) : null,
    connected ? null : h('div', { class: 'alert warn' }, 'Starting a meeting works without this. To let Approx read participants and transcripts, connect a Google account in ', h('a', { href: '#/settings/meet' }, 'Settings → Google Meet'), '.'),
    h('a', { class: 'st-row card vr-link', href: '#/rooms', id: 'open-voice-rooms' }, icon('mic'), h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, 'Voice rooms'),
      h('span', { class: 'st-sub' }, 'Talk with people and your agents by voice, in an Approx room')), icon('chevron')),
    label('Link a meeting'),
    h('div', { class: 'card' }, h('div', { class: 'field' }, h('label', {}, 'Google Meet link'), link, hint), h('div', { class: 'field' }, h('label', {}, 'Title'), title),
      h('div', { class: 'field' }, h('label', {}, 'Agents (optional)'), ready.length ? pickBox : null,
        ready.length ? h('span', { class: 'small muted' }, 'Chosen agents take part in this tab’s meeting panel, where you can type or talk to them. They do not join the Google Meet call itself.')
          : h('span', { class: 'small muted' }, 'No prepared agents yet. Create one in ', h('a', { href: '#/agents/new' }, 'Agents'), '.')), msg, add, fallback, save),
    label('Meetings'),
    ms.meetings.length ? group(ms.meetings.map((m) => h('a', { class: 'st-row', href: `#/meetings/${m.id}` }, icon('meet'),
      h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, m.title), h('span', { class: 'st-sub' }, `${m.meeting_code}${m.agent ? ` · ${m.agent.name}` : ''} · ${fmtTime(m.created_at)}`)),
      h('span', { class: `ag-status s-${m.status}` }, MEET_STATUS[m.status] || m.status), icon('chevron')))) : h('p', { class: 'muted small' }, 'No meetings linked yet.')));
}
const CODE_RE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
/**
 * A genuine Google Meet link or bare meeting code → { code, url } (url = the ORIGINAL meeting page,
 * https://meet.google.com/<code>, keeping only ?authuser= so the right Google account opens). null otherwise.
 * Only meet.google.com over http(s) is accepted (no look-alike hosts, no other paths, no javascript: etc.).
 */
export function meetLink(input) {
  const raw = String(input || '').trim();
  if (!raw || raw.length > 2048) return null;
  if (CODE_RE.test(raw.toLowerCase())) return { code: raw.toLowerCase(), url: `https://meet.google.com/${raw.toLowerCase()}` };
  let u; try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  if (u.hostname.toLowerCase() !== 'meet.google.com' || !/^https?:$/.test(u.protocol) || u.username || u.password || u.port) return null;
  const segs = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
  const code = (segs[0] || '').toLowerCase();
  if (segs.length !== 1 || !CODE_RE.test(code)) return null;
  const au = u.searchParams.get('authuser');
  const q = au && /^(\d{1,2}|[^\s@/?#&]{1,64}@[^\s@/?#&]{1,190})$/.test(au) ? `?authuser=${encodeURIComponent(au)}` : '';
  return { code, url: `https://meet.google.com/${code}${q}` };
}
/** Mirrors the server's parseMeetLink: a meet.google.com link or a bare meeting code. */
export function meetCode(input) { return meetLink(input)?.code || null; }
/**
 * Open the original Google Meet page in this tab (top-level navigation — no popup to block). Google Meet then shows its
 * own join page (camera / microphone permission, "Join now" / "Ask to join"). Never waits for any Approx or Google API.
 */
export function openGoogleMeet(url, { assign = (u) => window.location.assign(u) } = {}) {
  const link = meetLink(url);
  if (!link) return false;
  assign(link.url);
  return true;
}

const MEET_STATUS = { linked: 'Linked', assisting: 'Assisting', paused: 'Paused', ended: 'Ended', summarized: 'Summarised', failed: 'Failed' };
const TRANSCRIPT = { unknown: 'Not checked yet', available: 'Available', in_progress: 'Being recorded (available after the meeting)', processing: 'Google is processing it',
  not_recorded: 'No transcript — transcription was not turned on', no_conference: 'The meeting has not started yet', empty: 'Transcript is empty' };

export async function meetingPage(id) {
  const here = location.hash;
  setHeaderTitle('Meeting'); setHeaderBack('#/meetings');
  setMain(page(skel()));
  let m;
  try { m = (await api(`/api/meetings/${id}`)).meeting; } catch (e) { setMain(page(errBox(e))); return; }
  if (location.hash !== here) return;
  setHeaderTitle(m.title);
  const busy = (btn, fn) => async () => { btn.disabled = true; try { await fn(); } catch (e) { toast(e.message); } btn.disabled = false; };
  const act = (action, extra = {}) => api(`/api/meetings/${id}/assistant`, { method: 'POST', body: { action, ...extra } }).then((r) => { m = r.meeting; meetingPage(id); });
  const ctrl = (show, ic, t, fn, cls = '') => { if (!show) return null; const b = h('button', { class: `btn ${cls}` }, icon(ic), t); b.onclick = busy(b, fn); return b; };
  const startConsent = () => new Promise((resolve) => {
    sheet('Start meeting assistant', (s, close) => {
      const cb = h('input', { type: 'checkbox', id: 'mt-consent' });
      const go2 = h('button', { class: 'btn primary block', disabled: true, onclick: () => { close(); resolve(true); } }, 'Start');
      cb.addEventListener('change', () => { go2.disabled = !cb.checked; });
      s.append(h('p', {}, `${m.agent ? m.agent.name : 'Approx'} will read this meeting’s details, participants and — after the meeting — its transcript from Google Meet, then write a summary, decisions and action items.`),
        h('p', { class: 'small muted' }, 'It does not join the call, listen live or speak. Google only provides a transcript if transcription was turned on in the meeting.'),
        h('label', { class: 'check-row', for: 'mt-consent' }, cb, h('span', {}, 'Everyone in the meeting has been told that an AI assistant will process the meeting transcript.')), go2);
    }, { onClose: () => resolve(false) });
  });
  const c = m.controls;
  setMain(page(
    h('div', { class: 'ag-head' }, h('span', { class: 'ag-icon big' }, icon('meet')), h('div', { class: 'grow' }, h('h2', {}, m.title),
      h('div', { class: 'row-gap' }, h('span', { class: `ag-status s-${m.status}` }, MEET_STATUS[m.status] || m.status), h('a', { class: 'small', href: m.meet_url, rel: 'noopener noreferrer' }, m.meeting_code)))),
    m.error ? h('div', { class: 'alert warn' }, m.error) : null,
    h('div', { class: 'row-gap ag-actions' },
      h('a', { class: 'btn primary', href: meetLink(m.meet_url)?.url || m.meet_url, rel: 'noopener noreferrer', id: 'meet-open', onclick: (e) => { if (openGoogleMeet(m.meet_url)) e.preventDefault(); } }, icon('meet'), 'Open Google Meet'),
      h('a', { class: 'btn', href: `#/meetings/${id}/live`, id: 'meet-panel' }, icon('bot'), 'Meeting panel'),
      ctrl(c.start, 'play', 'Start assistant', async () => { if (await startConsent()) await act('start', { consent: true }); }),
      ctrl(c.pause, 'pause', 'Pause', () => act('pause')), ctrl(c.resume, 'play', 'Resume', () => act('resume'), 'primary'), ctrl(c.stop, 'stop', 'Stop', () => act('stop')),
      ctrl(true, 'refresh', 'Check Google Meet', () => api(`/api/meetings/${id}/sync`, { method: 'POST' }).then(() => meetingPage(id))),
      ctrl(c.summarize, 'spark', m.summary ? 'Summarise again' : 'Summarise', async () => { toast('Reading the transcript and summarising…'); await api(`/api/meetings/${id}/summarize`, { method: 'POST' }); meetingPage(id); }, m.summary ? '' : 'primary')),
    label('Status'),
    group(
      infoRow('Agent', m.agent ? `${m.agent.name} (${STATUS[m.agent.status] || m.agent.status})` : 'None'),
      m.conference_start ? infoRow('Date', `${new Date(m.conference_start).toLocaleString()}${m.duration_ms ? ` · ${Math.round(m.duration_ms / 60000)} min` : ' · still running'}`) : null,
      infoRow('Participants', m.participants.length ? m.participants.map((p) => p.display_name).join(', ') : 'None reported yet'),
      infoRow('Transcript', `${TRANSCRIPT[m.transcript_status] || m.transcript_status}${m.transcript_entries ? ` · ${m.transcript_entries} entries` : ''}`),
      infoRow('Live notes', 'Not supported — Google provides the transcript after the meeting, not live'),
      infoRow('Live audio / speaking', 'Not supported by any official Google Meet API'),
      m.checked_at ? infoRow('Last checked', fmtTime(m.checked_at)) : null),
    m.summary ? [label('Summary'), h('div', { class: 'card' }, h('p', {}, m.summary)),
      label('Decisions'), h('div', { class: 'card' }, m.decisions.length ? h('ul', {}, m.decisions.map((d) => h('li', {}, d))) : h('p', { class: 'muted small' }, 'None recorded')),
      label('Action items'), h('div', { class: 'card' }, m.action_items.length ? h('ul', { class: 'mt-items' }, m.action_items.map((x) => h('li', {}, h('b', {}, x.task), x.owner ? ` — ${x.owner}` : '', x.due ? h('span', { class: 'muted small' }, ` (due ${x.due})`) : null))) : h('p', { class: 'muted small' }, 'None recorded')),
      h('div', { class: 'row-gap ag-actions' }, m.artifact_id ? h('a', { class: 'btn', href: `#/workspace/${m.artifact_id}` }, icon('doc'), 'Report in Work') : null,
        m.chat_id ? h('a', { class: 'btn primary', href: `#/c/${m.chat_id}` }, icon('chat'), m.agent ? `Continue with ${m.agent.name}` : 'Continue in chat') : null)] : null,
    label('Transcript'), transcriptBox(id),
    label('Ask about this meeting'), askBox(id),
    h('button', { class: 'btn danger block', onclick: async () => {
      if (!await confirmDialog('Remove this meeting?', 'The meeting link and its status are removed from Approx. Saved reports in Work are kept.', 'Remove', true)) return;
      try { await api(`/api/meetings/${id}`, { method: 'DELETE' }); go('#/meetings'); } catch (e) { toast(e.message); }
    } }, 'Remove meeting')));
  // While the assistant is active, check Google Meet every 30 s (participants, end of meeting, transcript state).
  if (['assisting', 'paused'].includes(m.status)) {
    const t = setTimeout(async () => { if (location.hash !== here) return; try { await api(`/api/meetings/${id}/sync`, { method: 'POST' }); } catch { /* shown on the page next time */ } if (location.hash === here) meetingPage(id); }, 30_000);
    window.addEventListener('hashchange', () => clearTimeout(t), { once: true });
  }
}
// ================================================================== Meeting panel (agents + optional audio bridge)
export async function meetingPanelPage(id) {
  const here = location.hash;
  setHeaderTitle('Meeting panel'); setHeaderBack(`#/meetings/${id}`);
  const meetBtn = h('a', { class: 'btn small', id: 'mp-meet-open', target: '_blank', rel: 'noopener noreferrer', hidden: true }, icon('meet'), 'Open Google Meet');
  const panel = createMeetingPanel({ id, alive: alive(here), onMeeting: (m) => {
    if (location.hash !== here) return;
    setHeaderTitle(m.title);
    if (m.meet_url && meetBtn.hidden) { meetBtn.href = meetLink(m.meet_url)?.url || m.meet_url; meetBtn.hidden = false; }
  } });
  setMain(page(h('div', { class: 'row-gap ag-actions' }, meetBtn, h('a', { class: 'btn small', href: `#/meetings/${id}` }, icon('info'), 'Meeting details')), panel));
}
// The transcript as Google Meet returned it (speaker + text), loaded on demand, with retry and honest empty states.
function transcriptBox(id) {
  const box = h('div', { class: 'card mt-tx' });
  const load = async () => {
    box.replaceChildren(h('p', { class: 'muted small' }, 'Loading the transcript from Google Meet…'));
    try {
      const r = await api(`/api/meetings/${id}/transcript`);
      if (!r.available) { box.replaceChildren(h('p', { class: 'muted small' }, r.reason), h('button', { class: 'btn small', onclick: load }, 'Check again')); return; }
      box.replaceChildren(h('p', { class: 'small muted' }, `${r.entries.length} entries · speakers: ${r.speakers.join(', ')}`),
        h('div', { class: 'mt-tx-list' }, r.entries.map((e) => h('p', { class: 'mt-tx-line' }, h('b', {}, `${e.speaker}: `), e.text))));
    } catch (e) { box.replaceChildren(h('div', { class: 'alert error' }, e.message), h('button', { class: 'btn small', onclick: load }, 'Retry')); }
  };
  box.append(h('button', { class: 'btn', onclick: load }, icon('doc'), 'Show transcript'));
  return box;
}
function askBox(id) {
  const q = h('input', { class: 'input', placeholder: 'For example: what did we decide about the launch date?', maxlength: 1000, 'aria-label': 'Question about this meeting' });
  const out = h('div', {});
  const ask = async (btn) => {
    if (!q.value.trim()) return;
    btn.disabled = true; out.replaceChildren(h('p', { class: 'muted small' }, 'Reading the transcript…'));
    try { const r = await api(`/api/meetings/${id}/ask`, { method: 'POST', body: { question: q.value } }); out.replaceChildren(h('div', { class: 'card' }, h('p', {}, r.answer), h('p', { class: 'small muted' }, `Answered from ${r.entries_used} transcript entries.`))); }
    catch (e) { out.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
    btn.disabled = false;
  };
  const b = h('button', { class: 'btn primary', onclick: (e) => ask(e.currentTarget) }, 'Ask');
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') ask(b); });
  return h('div', { class: 'mt-ask' }, h('div', { class: 'row-gap' }, q, b), out);
}
const infoRow = (t, v) => h('div', { class: 'st-row' }, h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, t), h('span', { class: 'st-sub' }, v)));

// ================================================================== Live Activity & Token Usage monitor
export const ACT_LABEL = {
  thinking: 'Thinking', reasoning: 'Reasoning', searching_web: 'Searching the Web', opening_source: 'Opening Source', reading_source: 'Reading Source', analyzing: 'Analyzing Information',
  reading_files: 'Reading Files', inspecting_code: 'Inspecting Code', writing_code: 'Writing Code', running_tests: 'Running Tests', calculating: 'Calculating', scientific_analysis: 'Scientific Analysis',
  generating_image: 'Generating Image', generating_video: 'Generating Video', processing_voice: 'Processing Voice', connecting_tool: 'Connecting Tool', verifying: 'Verifying Results',
  completing: 'Completing Task', responding: 'Writing the Response', preparing_agent: 'Preparing Agent', waiting_approval: 'Waiting for Approval', meeting: 'Meeting',
};
/**
 * The animated Approx logo (the real mark + three orbiting dots, pure SVG/CSS, one 3-ish-second loop):
 * orbit → accelerate → compress → dots → reconstruct → loop. The pace follows the activity type
 * (CSS: .act-logo[data-type=…]); done / failed stop the loop; prefers-reduced-motion shows it still.
 */
const SVGNS = 'http://www.w3.org/2000/svg';
export function activityLogo(type = 'thinking') {
  const svg = document.createElementNS(SVGNS, 'svg'); svg.setAttribute('viewBox', '0 0 28 28'); svg.setAttribute('class', 'al-dots');
  const g = document.createElementNS(SVGNS, 'g'); g.setAttribute('class', 'al-g');
  for (let i = 1; i <= 3; i++) { const c = document.createElementNS(SVGNS, 'circle'); c.setAttribute('class', `al-d al-d${i}`); c.setAttribute('cx', '14'); c.setAttribute('cy', '14'); c.setAttribute('r', '2'); g.append(c); }
  svg.append(g);
  return h('span', { class: 'act-logo', 'data-type': type, 'aria-hidden': 'true' }, h('img', { class: 'al-mark', src: '/assets/logo-mark-64.png', alt: '' }), svg, h('i', { class: 'act-orbit' }));
}
/** 2–5 small keyword tags describing the task (from the request itself; stored on the task's first step). */
export function taskTags(tags) {
  return Array.isArray(tags) && tags.length ? h('div', { class: 'am-tags' }, ...tags.slice(0, 5).map((t) => h('span', { class: 'am-tag' }, t))) : null;
}
export function usageLine(u) {
  if (!u || u.unavailable) return h('span', { class: 'usage-line na' }, 'Usage unavailable', u?.model ? ` · ${u.model}` : '', u?.duration_ms ? ` · ${(u.duration_ms / 1000).toFixed(1)} s` : '');
  return h('span', { class: 'usage-line' }, `${num(u.total_tokens)} tokens`, h('span', { class: 'muted' }, ` · in ${num(u.input_tokens)} · out ${num(u.output_tokens)}${u.cached_tokens ? ` · cached ${num(u.cached_tokens)}` : ''}`),
    u.model ? ` · ${u.model}` : '', u.provider ? h('span', { class: 'muted' }, ` (${u.provider})`) : '', u.duration_ms ? ` · ${(u.duration_ms / 1000).toFixed(1)} s` : '');
}
function stepItem(e) {
  const md = e.safe_metadata || {};
  const extra = [md.site || md.title, md.file_count ? `${md.file_count} file${md.file_count === 1 ? '' : 's'}` : null, md.tool, md.count != null ? `${md.count}` : null, md.result].filter(Boolean).join(' · ');
  return h('li', { class: `act-step st-${e.status}`, 'data-id': e.id },
    h('span', { class: 'act-step-ic', 'aria-hidden': 'true' }, e.status === 'running' ? h('i', { class: 'mini-spin' }) : e.status === 'completed' ? icon('check') : icon('close')),
    h('span', { class: 'grow' }, h('span', { class: 'act-step-t' }, e.activity_label || ACT_LABEL[e.activity_type] || e.activity_type),
      extra ? h('span', { class: 'act-step-d' }, extra) : null, md.url ? h('a', { class: 'act-step-d', href: md.url, target: '_blank', rel: 'noopener noreferrer' }, md.url.replace(/^https?:\/\//, '').slice(0, 60)) : null,
      e.error ? h('span', { class: 'act-step-d err' }, e.error) : null, e.token_usage ? h('span', { class: 'act-step-d' }, usageLine(e.token_usage)) : null),
    h('span', { class: 'act-step-ms' }, e.duration_ms != null ? fmtDur(e.duration_ms) : new Date(e.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })));
}
/** Live monitor for one task (a chat turn): fed by `activity` stream events; the timeline expands on tap. */
export function activityMonitor() {
  const steps = new Map();
  const logo = activityLogo('thinking');
  const lbl = h('span', { class: 'am-label' }, 'Thinking');
  const time = h('span', { class: 'am-time' });
  const list = h('ol', { class: 'am-steps' });
  const usage = h('div', { class: 'am-usage' });
  const toggle = h('button', { class: 'am-head', type: 'button', 'aria-expanded': 'false' }, logo, lbl, time, icon('down'));
  const tagRow = h('div', { class: 'am-tagrow' });
  const el = h('div', { class: 'act-monitor running', role: 'status', 'aria-live': 'polite' }, toggle, tagRow, h('div', { class: 'am-body' }, list, usage));
  toggle.addEventListener('click', () => { const o = el.classList.toggle('open'); toggle.setAttribute('aria-expanded', String(o)); });
  const t0 = Date.now(); let finished = false;
  const timer = setInterval(() => { if (finished || !el.isConnected && Date.now() - t0 > 5000) return clearInterval(timer); time.textContent = fmtDur(Date.now() - t0); }, 500);
  const current = () => [...steps.values()].filter((e) => e.status === 'running').at(-1);
  return {
    el,
    event(e) {
      if (!tagRow.childElementCount && e.safe_metadata?.tags) { const t = taskTags(e.safe_metadata.tags); if (t) tagRow.append(t); }
      steps.set(e.id, e);
      const li = stepItem(e); const old = list.querySelector(`[data-id="${e.id}"]`);
      if (old) old.replaceWith(li); else list.append(li);
      const c = current();
      if (c && !finished) { lbl.textContent = c.activity_label || ACT_LABEL[c.activity_type]; logo.dataset.type = c.activity_type; }
    },
    has: () => steps.size > 0,
    finish(status = 'completed', tokenUsage, usageStatus) {
      finished = true; clearInterval(timer);
      el.classList.remove('running'); el.classList.add(status === 'completed' ? 'done' : 'failed');
      const n = steps.size;
      lbl.textContent = status === 'completed' ? `Completed${n ? ` · ${n} step${n === 1 ? '' : 's'}` : ''}` : status === 'cancelled' ? 'Stopped' : 'Failed';
      logo.dataset.type = status === 'completed' ? 'done' : 'failed';
      time.textContent = fmtDur(Date.now() - t0);
      if (usageStatus) usage.replaceChildren(usageLine(tokenUsage || { unavailable: true }));
    },
  };
}
/** A saved reply: its usage line, and the full timeline loaded from the server on demand. */
export function savedActivity(m) {
  if (m.role !== 'assistant' || !m.id || !m.usage) return null;
  const list = h('ol', { class: 'am-steps' });
  const d = h('details', { class: 'act-monitor saved' }, h('summary', { class: 'am-head' }, activityLogo('done'), h('span', { class: 'am-label' }, usageLine(m.usage)), icon('down')), h('div', { class: 'am-body' }, list));
  d.addEventListener('toggle', async () => {
    if (!d.open || list.childElementCount) return;
    list.append(h('li', { class: 'muted small' }, 'Loading…'));
    try {
      const r = await api(`/api/activity/tasks/${m.id}`);
      const tags = taskTags(r.events.find((e) => e.safe_metadata?.tags)?.safe_metadata.tags);
      list.replaceChildren(...(tags ? [h('li', { class: 'am-tagli' }, tags)] : []), ...(r.events.length ? r.events.map(stepItem) : [h('li', { class: 'muted small' }, 'No recorded steps for this reply.')]));
    }
    catch (e) { list.replaceChildren(h('li', { class: 'muted small' }, e.message)); }
  });
  return d;
}
/** An agent asks before using connected accounts: Approve sends the same request again with the approval. */
export function approvalCard(d, onApprove) {
  const card = h('div', { class: 'card ag-approve' }, icon('shield'), h('div', { class: 'grow' }, h('b', {}, 'Approval needed'), h('p', {}, d.label || `${d.agent_name} wants to use your connected accounts for this request.`),
    h('div', { class: 'row-gap' },
      h('button', { class: 'btn small', onclick: async () => { await decide(d.approval_id, 'reject'); characterEvent('approval:resolved'); card.replaceWith(h('p', { class: 'muted small' }, 'Rejected — nothing was used.')); } }, 'Reject'),
      h('button', { class: 'btn small primary', onclick: async () => {
        try { await api(`/api/agent-approvals/${d.approval_id}`, { method: 'POST', body: { decision: 'approve' } }); onApprove(d.approval_id); } catch (e) { toast(e.message); }
      } }, 'Approve and continue'))));
  return card;
}
