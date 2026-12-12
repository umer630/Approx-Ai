// Admin → Feature Catalogue: proposals, approval, priority, release assignment (D-number on the Tue/Fri calendar),
// implementation and staging-test tracking, production decision and release history. The server enforces every gate
// (production needs approval + passed staging tests; "released" needs finished work and released dependencies).
import { h, icon, toast } from '/js/ui.js';

const L = {
  proposed: 'Proposed', approved: 'Approved', rejected: 'Rejected', not_started: 'Not started', in_progress: 'In progress', done: 'Done',
  not_tested: 'Not tested', passed: 'Passed', failed: 'Failed', pending: 'Pending', approved_for_production: 'Approved for production', released: 'Released',
  critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low',
};
const lab = (v) => L[v] || v;
const tone = (v) => ({ approved: 'ok', passed: 'ok', released: 'ok', done: 'ok', approved_for_production: 'ok', rejected: 'bad', failed: 'bad', in_progress: 'warn', critical: 'bad', high: 'warn' }[v] || '');
const tag = (v) => h('span', { class: `fc-tag ${tone(v)}` }, lab(v));
const fmt = (t) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export async function featureCatalogPage(main, { api }) {
  const st = { q: '', category: '', approval: '', data: null, tab: 'catalogue', from: 0 };
  const body = h('div', { 'aria-live': 'polite' });
  const q = h('input', { class: 'input', type: 'search', placeholder: 'Search name, description or release (e.g. D12)', 'aria-label': 'Search features' });
  const cat = h('select', { class: 'input', 'aria-label': 'Category' }, h('option', { value: '' }, 'All categories'));
  const appr = h('select', { class: 'input', 'aria-label': 'Approval' }, h('option', { value: '' }, 'Any approval'), ...['proposed', 'approved', 'rejected'].map((v) => h('option', { value: v }, lab(v))));
  const tabs = h('div', { class: 'fc-tabs', role: 'tablist' });
  const prog = h('section', { class: 'adm-card fc-prog', id: 'fc-program' });
  let t;
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { st.q = q.value.trim(); load(); }, 250); });
  cat.addEventListener('change', () => { st.category = cat.value; load(); });
  appr.addEventListener('change', () => { st.approval = appr.value; load(); });

  const load = async () => {
    const u = new URLSearchParams(); for (const k of ['q', 'category', 'approval']) if (st[k]) u.set(k, st[k]);
    st.data = await api(`/api/admin/features?${u}`);
    if (cat.options.length === 1) cat.append(...st.data.options.categories.map((c) => h('option', { value: c }, c)));
    const p = st.data.program, c = st.data.counts;
    prog.replaceChildren(h('h2', {}, '12-year release programme', h('span', { class: 'muted' }, `${p.start} → ${p.end}`)),
      h('dl', { class: 'kv fc-kv' },
        h('dt', {}, 'Tuesdays'), h('dd', {}, String(p.tuesdays)), h('dt', {}, 'Fridays'), h('dd', {}, String(p.fridays)),
        h('dt', {}, 'Release slots'), h('dd', { id: 'fc-total' }, `${p.total_releases} (${p.first.id} ${p.first.date} … ${p.last.id} ${p.last.date})`),
        h('dt', {}, 'Features'), h('dd', {}, `${st.data.total} · proposed ${c.proposed || 0} · approved ${c.approved || 0} · rejected ${c.rejected || 0}`)),
      h('p', { class: 'small muted' }, 'A slot is a planned date, not a deployment. Only approved features whose staging tests passed can be approved for production.'));
    draw();
  };
  const draw = () => {
    tabs.replaceChildren(...[['catalogue', 'Catalogue'], ['calendar', 'Release calendar'], ['history', 'Release history']].map(([k, l]) =>
      h('button', { class: `fc-tab${st.tab === k ? ' on' : ''}`, role: 'tab', 'aria-selected': String(st.tab === k), onclick: () => { st.tab = k; draw(); } }, l)));
    if (st.tab === 'calendar') return calendar();
    if (st.tab === 'history') return history();
    const rows = st.data.features;
    body.replaceChildren(rows.length ? h('div', { class: 'adm-table-wrap' }, h('table', { class: 'adm-table fc-table' },
      h('thead', {}, h('tr', {}, ...['Release', 'Date', 'Feature', 'Category', 'Priority', 'Approval', 'Build', 'Staging', 'Production'].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...rows.map((f) => h('tr', { tabindex: '0', 'data-id': f.id, onclick: () => edit(f), onkeydown: (e) => { if (e.key === 'Enter') edit(f); } },
        h('td', { class: 'id' }, f.release_id || '—'), h('td', {}, f.planned_date || '—'), h('td', { class: 'fc-name' }, f.name), h('td', {}, f.category),
        h('td', {}, tag(f.priority)), h('td', {}, tag(f.approval)), h('td', {}, tag(f.impl_status)), h('td', {}, tag(f.test_status)), h('td', {}, tag(f.promotion)))))))
      : h('p', { class: 'muted' }, 'No feature matches these filters.'));
  };
  const calendar = async () => {
    const r = await api(`/api/admin/release-calendar?from=${st.from}&limit=24`);
    body.replaceChildren(h('div', { class: 'row fc-pager' },
      h('button', { class: 'btn', disabled: st.from === 0, onclick: () => { st.from = Math.max(0, st.from - 24); calendar(); } }, 'Earlier'),
      h('span', { class: 'muted small' }, `${r.slots[0]?.id} – ${r.slots.at(-1)?.id} of ${r.summary.total_releases}`),
      h('button', { class: 'btn', disabled: st.from + 24 >= r.summary.total_releases, onclick: () => { st.from += 24; calendar(); } }, 'Later')),
    h('div', { class: 'fc-cal' }, ...r.slots.map((s) => h('div', { class: 'fc-slot' }, h('div', { class: 'fc-slot-h' }, h('b', {}, s.id), h('span', { class: 'muted small' }, `${s.weekday} ${s.date}`)),
      s.features.length ? h('ul', {}, ...s.features.map((f) => h('li', {}, h('button', { class: 'linklike', onclick: () => edit(f) }, f.name), ' ', tag(f.approval)))) : h('p', { class: 'muted small' }, 'Nothing assigned')))));
  };
  const history = async () => {
    const r = await api('/api/admin/release-history');
    body.replaceChildren(r.features.length ? h('div', { class: 'adm-table-wrap' }, h('table', { class: 'adm-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Release'), h('th', {}, 'Feature'), h('th', {}, 'Production'), h('th', {}, 'Notes'), h('th', {}, 'Updated'))),
      h('tbody', {}, ...r.features.map((f) => h('tr', { onclick: () => edit(f) }, h('td', { class: 'id' }, f.release_id || '—'), h('td', {}, f.name), h('td', {}, tag(f.promotion)), h('td', {}, f.release_notes || '—'), h('td', {}, fmt(f.updated_at)))))))
      : h('p', { class: 'muted' }, 'No feature has been approved for production or released yet.'));
  };

  const edit = (f) => {
    const o = st.data.options;
    const sel = (name, list, v) => h('select', { class: 'input', name, 'aria-label': name }, ...list.map((x) => h('option', { value: x, selected: x === v }, lab(x))));
    const field = (label, el) => h('label', { class: 'fc-field' }, h('span', {}, label), el);
    const f_ = {
      name: h('input', { class: 'input', name: 'name', value: f.name, maxlength: '120' }),
      description: h('textarea', { class: 'input', name: 'description', rows: '3', maxlength: '2000' }, f.description),
      category: sel('category', o.categories, f.category), priority: sel('priority', o.priorities, f.priority),
      release_id: h('input', { class: 'input', name: 'release_id', value: f.release_id || '', placeholder: 'e.g. D12', maxlength: '8' }),
      dependencies: h('input', { class: 'input', name: 'dependencies', value: f.dependencies.join(', '), placeholder: 'Feature ids, comma separated' }),
      approval: sel('approval', o.approval, f.approval), impl_status: sel('impl_status', o.impl, f.impl_status), test_status: sel('test_status', o.tests, f.test_status),
      test_results: h('textarea', { class: 'input', name: 'test_results', rows: '2', maxlength: '4000' }, f.test_results),
      test_requirements: h('textarea', { class: 'input', name: 'test_requirements', rows: '3', maxlength: '4000' }, f.test_requirements),
      promotion: sel('promotion', o.promotion, f.promotion),
      release_notes: h('textarea', { class: 'input', name: 'release_notes', rows: '2', maxlength: '4000' }, f.release_notes),
    };
    const err = h('div', { class: 'alert error small hidden', role: 'alert' });
    const close = () => scrim.remove();
    const save = h('button', { class: 'btn primary', onclick: async () => {
      const b = {};
      for (const [k, el] of Object.entries(f_)) { const v = el.value; const cur = k === 'dependencies' ? f.dependencies.join(', ') : (f[k] ?? ''); if (v !== cur) b[k] = k === 'release_id' ? v.trim() || null : v; }
      if (!Object.keys(b).length) { close(); return; }
      // Production decision last, so approval/test changes in the same save are applied first.
      const { promotion, ...rest } = b;
      save.disabled = true;
      try {
        if (Object.keys(rest).length) await api(`/api/admin/features/${f.id}`, { method: 'PATCH', body: rest });
        if (promotion) await api(`/api/admin/features/${f.id}`, { method: 'PATCH', body: { promotion } });
        close(); toast('Feature saved'); await load();
      } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); save.disabled = false; }
    } }, 'Save');
    const panel = h('div', { class: 'fc-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Edit ${f.name}` },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, f.name), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('close'))),
      h('p', { class: 'small muted' }, `${f.id}${f.planned_date ? ` · planned ${f.planned_date}` : ''}`),
      h('div', { class: 'fc-grid' }, field('Name', f_.name), field('Category', f_.category), field('Priority', f_.priority), field('Release', f_.release_id),
        field('Approval', f_.approval), field('Implementation', f_.impl_status), field('Staging tests', f_.test_status), field('Production', f_.promotion)),
      field('Description', f_.description), field('Dependencies', f_.dependencies), field('Test requirements', f_.test_requirements),
      field('Staging test results', f_.test_results), field('Release notes', f_.release_notes), err,
      h('div', { class: 'row fc-actions' }, h('button', { class: 'btn', onclick: close }, 'Cancel'), save),
      h('details', { class: 'fc-hist' }, h('summary', {}, `History (${f.history.length})`), h('ul', {}, ...f.history.slice().reverse().map((x) => h('li', { class: 'small' }, `${fmt(x.at)} · ${x.by} · ${x.change}`)))));
    const scrim = h('div', { class: 'fc-scrim', onclick: (e) => { if (e.target === scrim) close(); } }, panel);
    document.body.append(scrim); f_.name.focus();
  };

  const add = h('button', { class: 'btn primary', id: 'fc-add', onclick: async () => {
    const name = prompt('New feature name'); if (!name) return;
    try { const r = await api('/api/admin/features', { method: 'POST', body: { name } }); await load(); edit(r.feature); } catch (e) { toast(e.message); }
  } }, icon('plus'), 'Propose a feature');
  main.replaceChildren(prog, h('div', { class: 'row fc-filters' }, q, cat, appr, add), tabs, body);
  body.replaceChildren(h('div', { class: 'skeleton' }));
  await load();
}
