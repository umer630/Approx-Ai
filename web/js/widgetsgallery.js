// Widgets gallery (reference "Widgets · Beta"): templates, "Describe your own", and the person's widgets with live
// data from GET /api/widgets (backend/src/routes/widgets.js). The same widgets appear on the Android home-screen widget.
import { api } from './api.js';
import { h, icon, toast, sheet, confirmDialog } from './ui.js';
import { state, setMain, setHeaderTitle, setHeaderBack, setHeaderActions, hideComposer } from './app.js';

const KIND_ICON = { usage: 'gauge', quick_ask: 'chat', recent_chats: 'clock', next_scheduled: 'clock', project: 'folder', prompt: 'spark' };

function open(w) {
  const d = w.data || {};
  if (d.prompt) state.draftPrompt = d.prompt;
  if (d.route === '#/' || d.prompt) { state.chat = null; state.messages = []; state.projectId = null; }
  location.hash = d.route || '#/';
}

function card(w, reload) {
  const d = w.data || {};
  const ring = d.pct != null ? h('span', { class: `usage-ring ${d.pct >= 100 ? 'full' : d.pct >= 75 ? 'warn' : ''}`, style: `--p:${d.pct}`, 'aria-hidden': 'true' }, h('span', { class: 'usage-ring-val' }, `${d.pct}%`)) : null;
  return h('div', { class: 'wg-card', 'data-kind': w.kind },
    h('button', { class: 'wg-open', type: 'button', 'aria-label': `Open ${w.title}`, onclick: () => open(w) },
      h('span', { class: 'wg-top' }, h('span', { class: 'wg-ic', 'aria-hidden': 'true' }, icon(KIND_ICON[w.kind] || 'spark')), h('span', { class: 'wg-name' }, w.title)),
      h('span', { class: 'wg-body' }, ring, h('span', { class: 'wg-text' }, h('span', { class: 'wg-line' }, d.line || ''),
        d.sub ? h('span', { class: 'wg-sub' }, d.sub) : null, d.at ? h('span', { class: 'wg-sub' }, new Date(d.at).toLocaleString()) : null))),
    h('button', { class: 'icon-btn sm wg-del', 'aria-label': `Remove ${w.title}`, onclick: async () => {
      if (!(await confirmDialog('Remove widget?', `“${w.title}” is removed here and from your phone's home-screen widget.`, 'Remove', true))) return;
      await api(`/api/widgets/${w.id}`, { method: 'DELETE' }); toast('Removed'); reload();
    } }, icon('close')));
}

async function pickProject() {
  const r = await api('/api/projects');
  if (!r.projects.length) { toast('Create a project first'); return null; }
  return new Promise((resolve) => {
    let picked = null;
    sheet('Choose a project', (s, close) => s.append(h('div', { class: 'list' }, r.projects.map((p) => h('button', { class: 'list-item', onclick: () => { picked = p.id; close(); } }, icon('folder'), h('span', { class: 'grow title' }, p.name))))),
      { onClose: () => resolve(picked) });
  });
}

export async function widgetsPage() {
  hideComposer();
  setHeaderTitle('Widgets'); setHeaderBack('#/settings'); setHeaderActions();
  const r = await api('/api/widgets');
  const reload = () => widgetsPage();
  const add = async (body) => {
    try { await api('/api/widgets', { method: 'POST', body }); toast('Widget added'); reload(); } catch (e) { toast(e.message); }
  };
  const desc = h('textarea', { class: 'input wg-desc', rows: '3', maxlength: '500', placeholder: 'For example: “Plan my day from my calendar and tasks”', 'aria-label': 'Describe your own widget' });
  const full = r.widgets.length >= r.max;
  setMain(h('div', { class: 'page wg-page' },
    h('div', { class: 'wg-head' }, h('h2', {}, 'Widgets'), h('span', { class: 'beta-pill' }, 'Beta')),
    h('p', { class: 'muted' }, 'Widgets show live details from your account here and on the Approx home-screen widget on Android. Add the Approx widget from your phone’s home screen to see them there.'),
    h('h3', { class: 'wg-h' }, 'Your widgets'),
    r.widgets.length ? h('div', { class: 'wg-grid' }, r.widgets.map((w) => card(w, reload))) : h('p', { class: 'muted small' }, 'No widgets yet. Add one from the gallery below.'),
    h('h3', { class: 'wg-h' }, 'Gallery'),
    h('div', { class: 'wg-grid' }, r.templates.map((t) => h('button', { class: 'wg-tpl', type: 'button', disabled: full, 'aria-label': `Add ${t.title}`, onclick: async () => {
      if (t.kind === 'project') { const pid = await pickProject(); if (pid) add({ kind: 'project', project_id: pid }); return; }
      add({ kind: t.kind });
    } }, h('span', { class: 'wg-ic', 'aria-hidden': 'true' }, icon(KIND_ICON[t.kind])), h('span', { class: 'wg-name' }, t.title), h('span', { class: 'wg-sub' }, t.description), h('span', { class: 'wg-add' }, icon('plus'), 'Add')))),
    h('h3', { class: 'wg-h' }, 'Describe your own'),
    h('div', { class: 'wg-own' }, desc, h('p', { class: 'small muted' }, 'Approx makes it a one-tap shortcut: tapping it starts a new chat with your words, ready to send.'),
      h('button', { class: 'btn primary', disabled: full, onclick: () => { const t = desc.value.trim(); if (t.length < 3) { toast('Describe it in a few words'); return; } add({ kind: 'prompt', prompt: t }); } }, 'Create widget')),
    full ? h('p', { class: 'small muted' }, `You have the maximum of ${r.max} widgets. Remove one to add another.`) : null));
}
