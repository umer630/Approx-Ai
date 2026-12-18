// Settings → Helpers (#/settings/helpers): connect Approx Bot's Helpers with a link limited to the capabilities the
// person picks, approve or reject each task a helper asks for, and revoke a link. All data comes from /api/helpers.
// A helper never runs anything until the person approves that task here.
import { api } from './api.js';
import { h, icon, toast, sheet, confirmDialog, fmtTime } from './ui.js';
import { setMain, setHeaderTitle, setHeaderBack } from './app.js';

const STATUS = { awaiting_approval: ['Needs your approval', 'warn'], approved: ['Approved', 'green'], running: ['Running', 'warn'],
  completed: ['Done', 'green'], failed: ['Failed', 'error'], rejected: ['Rejected', ''], cancelled: ['Cancelled', ''] };

export async function helpersSettings() {
  setHeaderTitle('Helpers'); setHeaderBack('#/settings');
  const tasks = h('div', { class: 'st-group' }, h('div', { class: 'st-row' }, h('div', { class: 'skeleton line' })));
  const links = h('div', { class: 'st-group' });
  let caps = [];
  setMain(h('div', { class: 'page st-page st-helpers' },
    h('p', { class: 'st-help' }, 'Approx Bot’s Helpers can do approved work here, such as research or summarising files. A link only lets a helper ask; each task waits for your approval and uses only the files it names.'),
    h('div', { class: 'st-label' }, 'Tasks'), tasks,
    h('div', { class: 'st-label' }, 'Connected links'), links,
    h('button', { class: 'btn primary block', onclick: () => newLink() }, icon('plus'), 'Connect Approx Bot')));

  async function load() {
    try {
      const [l, t] = await Promise.all([api('/api/helpers/links'), api('/api/helpers/tasks')]);
      caps = l.capabilities;
      const active = l.links.filter((x) => !x.revoked_at);
      links.replaceChildren(...(active.length ? active.map(linkRow) : [h('div', { class: 'st-row muted small' }, 'No helpers connected.')]));
      tasks.replaceChildren(...(t.tasks.length ? t.tasks.map(taskRow) : [h('div', { class: 'st-row muted small' }, 'No helper tasks yet.')]));
    } catch (e) { tasks.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
  }
  const capLabel = (id) => caps.find((c) => c.id === id)?.label.split(':')[0] || id;

  function linkRow(l) {
    return h('div', { class: 'st-row' },
      h('div', { class: 'grow' }, h('div', { class: 'title' }, l.name), h('div', { class: 'sub small muted' },
        `${l.capabilities.map(capLabel).join(', ')} · key ${l.prefix}… · ${l.last_used_at ? `last used ${fmtTime(l.last_used_at)}` : 'not used yet'}`)),
      h('button', { class: 'btn small', onclick: async () => {
        if (!await confirmDialog('Revoke this link?', 'The helper can no longer ask for work, and its waiting tasks are cancelled.', 'Revoke', true)) return;
        await api(`/api/helpers/links/${l.id}`, { method: 'DELETE' }); toast('Link revoked'); load();
      } }, 'Revoke'));
  }

  function taskRow(t) {
    const [label, cls] = STATUS[t.status] || [t.status, ''];
    const files = t.permissions.files?.length || 0;
    const decide = async (decision) => {
      try { await api(`/api/helpers/tasks/${t.id}/decision`, { method: 'POST', body: { decision } }); toast(decision === 'approve' ? 'Approved' : 'Rejected'); load(); }
      catch (e) { toast(e.message); }
    };
    return h('div', { class: 'st-row helper-task' },
      h('div', { class: 'grow' },
        h('div', { class: 'title' }, `${t.helper.name} · ${capLabel(t.capability)}`, h('span', { class: `badge ml6 ${cls}` }, label)),
        h('p', { class: 'small' }, t.input.text.length > 240 ? `${t.input.text.slice(0, 240)}…` : t.input.text),
        h('div', { class: 'sub small muted' }, `${files ? `${files} file${files === 1 ? '' : 's'}` : 'No files'} · ${fmtTime(t.created_at)}${t.error ? ` · ${t.error}` : ''}`)),
      t.status === 'awaiting_approval' ? h('div', { class: 'row' },
        h('button', { class: 'btn small primary', onclick: () => decide('approve') }, 'Approve'),
        h('button', { class: 'btn small', onclick: () => decide('reject') }, 'Reject')) : null);
  }

  function newLink() {
    sheet('Connect Approx Bot', (root) => {
      const name = h('input', { class: 'input', value: 'Approx Bot', maxlength: '60', 'aria-label': 'Name' });
      const boxes = caps.map((c) => {
        const box = h('input', { type: 'checkbox', value: c.id, disabled: !c.available });
        return { box, el: h('label', { class: `st-row helper-cap ${c.available ? '' : 'muted'}` }, box, h('span', { class: 'grow' }, c.label, c.available ? '' : ' (not available yet)')) };
      });
      const msg = h('div', {});
      const body = h('div', { class: 'sheet-body' });
      const create = h('button', { class: 'btn primary block', onclick: async () => {
        const picked = boxes.filter((b) => b.box.checked).map((b) => b.box.value);
        if (!picked.length) { msg.replaceChildren(h('div', { class: 'alert error' }, 'Pick at least one capability.')); return; }
        create.disabled = true;
        try {
          const r = await api('/api/helpers/links', { method: 'POST', body: { name: name.value.trim(), capabilities: picked } });
          const key = h('input', { class: 'input mono', readonly: true, value: r.key, 'aria-label': 'Helper link key' });
          body.replaceChildren(h('p', {}, 'Copy this key into Approx Bot now. It is shown only once.'), key,
            h('button', { class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(r.key); toast('Copied'); } catch { key.select(); } } }, icon('copy'), 'Copy key'));
          load();
        } catch (e) { create.disabled = false; msg.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
      } }, 'Create link');
      body.append(h('label', { class: 'small muted' }, 'Name'), name, h('p', { class: 'small muted' }, 'Pick only what this helper needs.'), ...boxes.map((b) => b.el), msg, create);
      root.append(body);
    });
  }

  load();
}
