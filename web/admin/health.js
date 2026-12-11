// Admin → API Health. One row per component with an honest status from the server (no AI generation in the basic
// check). "Configured" means the settings exist — it is never shown as working. The full AI diagnostic runs real
// generations, so it only runs when an administrator presses its button.
import { h, icon, toast } from '/js/ui.js';

const LABEL = { operational: 'Operational', configured: 'Configured', running: 'Running', not_configured: 'Not configured', not_running: 'Not running', not_verified: 'Not verified', error: 'Error' };
const MARK = { operational: '✓', running: '✓', configured: '○', not_verified: '?', not_configured: '–', not_running: '■', error: '✕' };
const GROUPS = [['core', 'Core service'], ['ai', 'AI models'], ['features', 'Features (Plans A, B, C and email)'], ['workers', 'Background workers']];
const when = (t) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }) : '—');
const pill = (st) => h('span', { class: `pill hl-st ${st}` }, h('span', { 'aria-hidden': 'true' }, MARK[st] || ''), LABEL[st] || st);

let timer = null;
export async function apiHealthPage(main, { api }) {
  clearTimeout(timer);
  const out = h('div', { 'aria-live': 'polite' });
  const diagOut = h('div', {});
  let busy = false;
  const load = async () => {
    const o = await api('/api/admin/health');
    out.replaceChildren(summary(o), ...GROUPS.map(([g, title]) => table(title, o.items.filter((x) => x.group === g))).filter(Boolean),
      h('p', { class: 'small muted' }, o.note));
    clearTimeout(timer);
    if (location.pathname.startsWith('/admin/health')) timer = setTimeout(() => load().catch(() => {}), 60_000);
  };
  const refreshBtn = h('button', { class: 'btn', onclick: async () => { refreshBtn.disabled = true; try { await load(); } catch (e) { toast(e.message); } refreshBtn.disabled = false; } }, icon('refresh'), 'Check now');
  const diagBtn = h('button', { class: 'btn', id: 'hl-diag', onclick: async () => {
    if (busy) return; busy = true; diagBtn.disabled = true; diagOut.replaceChildren(h('p', { class: 'small muted' }, 'Running real generation tests…'));
    try {
      const d = await api('/api/admin/health/diagnostics', { method: 'POST', body: {} });
      const fb = d.fallback || {};
      diagOut.replaceChildren(h('div', { class: `alert ${fb.ok ? 'ok' : 'error'} small`, id: 'hl-diag-result' },
        !fb.configured ? 'Internal fallback: not configured — nothing to test.'
          : fb.ok ? `Internal fallback: generation test passed (${fb.latency_ms} ms)${fb.image_understanding ? '; image check passed' : '; image check did not pass'}.`
            : `Internal fallback: generation test failed${fb.error ? ` (${fb.error})` : ''}.`));
      await load();
    } catch (e) { diagOut.replaceChildren(h('div', { class: 'alert error small' }, e.message)); }
    busy = false; diagBtn.disabled = false;
  } }, icon('spark'), 'Run full AI diagnostic');
  main.replaceChildren(
    h('div', { class: 'row hl-actions' }, refreshBtn, diagBtn),
    h('p', { class: 'small muted' }, 'The full AI diagnostic sends real test prompts to the internal fallback model (a small usage cost). Limited to 6 per hour.'),
    diagOut, out);
  out.replaceChildren(h('div', { class: 'skeleton' }));
  await load();
}

function summary(o) {
  const counts = {};
  for (const x of o.items) counts[x.status] = (counts[x.status] || 0) + 1;
  const overall = { ok: ['operational', 'All core services operational'], degraded: ['not_running', 'Core services up; some components report errors'], error: ['error', 'A core service is failing'] }[o.overall] || ['not_verified', o.overall];
  return h('section', { class: 'adm-card hl-summary', id: 'hl-summary' },
    h('div', { class: 'row' }, pill(overall[0]), h('b', {}, overall[1])),
    h('dl', { class: 'kv' },
      h('dt', {}, 'Checked'), h('dd', {}, when(o.checked_at)),
      h('dt', {}, 'Last successful check'), h('dd', { id: 'hl-last-ok' }, when(o.last_successful_check_at)),
      h('dt', {}, 'Statuses'), h('dd', {}, Object.entries(counts).map(([k, n]) => `${LABEL[k] || k}: ${n}`).join(' · '))),
    o.errors.length ? h('div', { class: 'alert error small', id: 'hl-errors' }, h('b', {}, 'Errors'), h('ul', {}, o.errors.map((e) => h('li', {}, `${e.name}: ${e.detail}`)))) : null);
}

function table(title, rows) {
  if (!rows.length) return null;
  return h('section', { class: 'adm-card' }, h('h2', {}, title),
    h('div', { class: 'adm-table-wrap' }, h('table', { class: 'adm-table hl-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Component'), h('th', {}, 'Status'), h('th', {}, 'Details'))),
      h('tbody', {}, rows.map((x) => h('tr', { 'data-id': x.id },
        h('td', { 'data-label': 'Component' }, x.name),
        h('td', { 'data-label': 'Status' }, pill(x.status)),
        h('td', { 'data-label': 'Details', class: 'small' }, x.detail)))))));
}
