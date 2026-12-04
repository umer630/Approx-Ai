// Tasks in Chat: assign a coding, browser, document or multi-step task inside a chat and follow its real steps.
// Each step's status and time come from the server (one real step per request); the elapsed time ticks from the
// server's start time. Nothing here is simulated.
import { api } from './api.js';
import { h, icon, toast, sheet } from './ui.js';

const KIND = { multi: 'Multi-step', browser: 'Browser research', document: 'Document', code: 'Coding (GitHub)' };
const ST = { pending: 'Waiting', running: 'Running', completed: 'Done', skipped: 'Skipped', failed: 'Failed', cancelled: 'Cancelled', waiting_approval: 'Needs your approval' };
const fmt = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
const running = new Map(); // task id → card controller

export function assignTaskSheet(chat, onStarted) {
  sheet('Assign a task', (s, close) => {
    let kind = 'multi';
    const ins = h('textarea', { class: 'input', rows: 4, maxlength: 4000, placeholder: 'Describe the task. Approx works through it step by step in this chat.', 'aria-label': 'Task' });
    const repo = h('input', { class: 'input', placeholder: 'owner/repository', 'aria-label': 'GitHub repository', autocomplete: 'off' });
    const repoBox = h('div', { class: 'ct-repo', hidden: true }, h('label', { class: 'small muted' }, 'Repository (uses your connected GitHub; a task branch is created only with your approval — nothing is pushed or merged)'), repo);
    const chips = h('div', { class: 'ct-kinds', role: 'radiogroup', 'aria-label': 'Task type' }, Object.entries(KIND).map(([k, label]) =>
      h('button', { type: 'button', class: `chip ${k === kind ? 'on' : ''}`, role: 'radio', 'aria-checked': String(k === kind), onclick: (e) => {
        kind = k; chips.querySelectorAll('.chip').forEach((c) => { c.classList.toggle('on', c === e.currentTarget); c.setAttribute('aria-checked', String(c === e.currentTarget)); });
        repoBox.hidden = k !== 'code';
      } }, label)));
    const err = h('div', { class: 'alert error', hidden: true });
    const go = h('button', { class: 'btn primary block', onclick: async () => {
      err.hidden = true; go.disabled = true;
      try {
        const r = await api(`/api/chats/${chat.id}/tasks`, { method: 'POST', body: { kind, instruction: ins.value, repo: kind === 'code' ? repo.value.trim() : undefined } });
        close(); onStarted?.(r.task);
      } catch (e) {
        err.replaceChildren(e.message, e.code === 'github_not_connected' || e.code === 'github_reconnect' ? h('a', { href: '#/settings/connector?id=github', onclick: close }, ' Open GitHub connector') : '');
        err.hidden = false; go.disabled = false;
      }
    } }, 'Start task');
    s.append(chips, ins, repoBox, err, go);
    setTimeout(() => ins.focus(), 50);
  });
}

function stepRow(s) {
  const ic = s.status === 'completed' ? 'check' : s.status === 'failed' ? 'close' : s.status === 'waiting_approval' ? 'shield' : s.status === 'pending' ? 'clock' : 'tasks';
  const took = s.started_at && s.finished_at ? ` · ${fmt(s.finished_at - s.started_at)}` : '';
  return h('li', { class: `ct-step ${s.status}` }, h('span', { class: 'ct-ic' }, icon(ic)),
    h('span', { class: 'grow' }, h('span', { class: 'ct-label' }, s.label), h('span', { class: 'ct-st' }, `${ST[s.status] || s.status}${took}`),
      s.error ? h('span', { class: 'ct-err' }, s.error) : null,
      s.url ? h('a', { class: 'ct-link', href: s.url, target: '_blank', rel: 'noopener' }, 'Open branch on GitHub') : null,
      s.doc_id ? h('a', { class: 'ct-link', href: `#/docs/${s.doc_id}` }, 'Open document') : null));
}

/** A live card for one task; keeps advancing it while it runs and this card is on screen. */
export function taskCard(task, { onFinished } = {}) {
  const el = h('div', { class: 'ct-card', 'data-task': task.id });
  let t = task; let stopped = false; let tick = null;
  const clock = h('span', { class: 'ct-clock' });
  const paint = () => {
    const live = ['running', 'waiting_approval'].includes(t.status);
    clock.textContent = t.started_at ? fmt((t.finished_at || (live ? Date.now() : t.started_at)) - t.started_at) : '';
    el.className = `ct-card ${t.status}`;
    el.replaceChildren(
      h('div', { class: 'ct-head' }, icon('tasks'), h('span', { class: 'grow ct-title' }, t.title), h('span', { class: `cx-pill ${t.status === 'completed' ? 'ok' : t.status === 'failed' ? 'warn' : ''}` }, ST[t.status] || t.status), clock),
      h('div', { class: 'small muted' }, `${KIND[t.kind]}${t.repo ? ` · ${t.repo}` : ''}${t.branch ? ` · branch ${t.branch}` : ''}`),
      h('ol', { class: 'ct-steps' }, t.steps.map(stepRow)),
      t.status === 'waiting_approval' ? h('div', { class: 'ct-approve' },
        h('p', {}, `Approx wants to create the branch ${t.branch} in ${t.repo} (from its default branch). Nothing is committed, pushed or merged.`),
        h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => decide('reject') }, 'Decline'), h('button', { class: 'btn primary', onclick: () => decide('approve') }, 'Approve'))) : null,
      live ? h('div', { class: 'row ct-actions' }, h('button', { class: 'btn small', onclick: cancel }, 'Cancel task')) : null);
  };
  const decide = async (decision) => {
    try { await api(`/api/tool-approvals/${t.approval_id}`, { method: 'POST', body: { decision } }); t = (await api(`/api/tasks/${t.id}/resume`, { method: 'POST' })).task; paint(); loop(); } catch (e) { toast(e.message); }
  };
  const cancel = async () => { try { t = (await api(`/api/tasks/${t.id}/cancel`, { method: 'POST' })).task; paint(); } catch (e) { toast(e.message); } };
  async function loop() {
    if (running.get(t.id)?.el !== el) running.set(t.id, { el });
    while (!stopped && el.isConnected && t.status === 'running') {
      try { const r = await api(`/api/tasks/${t.id}/advance`, { method: 'POST' }); t = r.task; if (r.busy) await new Promise((x) => setTimeout(x, 2000)); }
      catch (e) { toast(e.message); await new Promise((x) => setTimeout(x, 3000)); }
      paint();
    }
    if (['completed', 'failed', 'cancelled'].includes(t.status)) { clearInterval(tick); onFinished?.(t); }
  }
  paint();
  tick = setInterval(() => { if (!el.isConnected) { clearInterval(tick); stopped = true; return; } paint(); }, 1000);
  if (t.status === 'running') setTimeout(loop, 0);
  return el;
}

/** Shows this chat's unfinished and recent tasks under the messages. */
export async function mountChatTasks(chatId, list, onFinished) {
  try {
    const r = await api(`/api/chats/${chatId}/tasks`);
    const show = r.tasks.filter((x) => ['running', 'waiting_approval'].includes(x.status) || Date.now() - (x.finished_at || 0) < 10 * 60_000).reverse();
    for (const x of show) if (!list.querySelector(`[data-task="${x.id}"]`)) list.append(taskCard(x, { onFinished }));
  } catch { /* the chat still works without the task list */ }
}
