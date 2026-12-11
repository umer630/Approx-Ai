// Admin → Load & Performance. Shows what k6 measured (live while a test runs, then the stored results), lets an admin
// request a test within the server's limits, and keeps the full history. Every number comes from the server's stored
// k6 measurements; anything the platform cannot measure says "Not available" — nothing is estimated. Virtual users are
// simulated clients, never people.
import { h, icon, toast, confirmDialog } from '/js/ui.js';
import { lineChart, ring, gauge, fmtNum, fmtOffset, labelCells } from './charts.js';

const when = (t) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const clock = (t) => (t ? new Date(t).toLocaleTimeString(undefined, { timeStyle: 'medium' }) : '—');
const STATUS_ICON = { passed: '✓', failed: '✕', aborted: '■', cancelled: '–', expired: '–', queued: '…', running: '▶' };
const statusPill = (st) => h('span', { class: `pill lt-st ${st}` }, h('span', { 'aria-hidden': 'true' }, STATUS_ICON[st] || ''), st);
const CAT = { server_5xx: 'Server errors (5xx)', maintenance_503: 'Maintenance (503)', rate_limited_429: 'Rate limited (429)', client_4xx: 'Client errors (4xx)', timeout: 'Timeouts', network: 'Network errors', latency: 'Latency over the limit' };

let timer = null; let selected = null;

export async function loadPerformancePage(main, { api }) {
  clearTimeout(timer);
  let o = await api('/api/admin/loadtest');
  let view = null;   // the run shown in the charts
  const pick = async () => {
    const id = selected || o.active?.id || o.last?.id;
    view = !id ? null : o.active?.id === id ? o.active : o.last?.id === id ? o.last : await api(`/api/admin/loadtest/runs/${id}`).catch(() => null);
  };
  const refresh = async () => { o = await api('/api/admin/loadtest'); await pick(); draw(); schedule(); };
  // Built once: live refreshes redraw the numbers around it without touching what the admin is typing.
  const form = requestForm(() => o, api, () => refresh());
  const schedule = () => { clearTimeout(timer); if (o.active && location.pathname.startsWith('/admin/load')) timer = setTimeout(() => refresh().catch(schedule), 5000); };

  const draw = () => {
    const last = view?.series?.[view.series.length - 1] || null;
    const live = view && view.status === 'running';
    const sm = view?.summary || null;
    const infra = view?.infra?.samples?.length ? view.infra.samples[view.infra.samples.length - 1] : null;
    const th = view?.thresholds || {};
    const tile = (k, v, sub, cls = '') => h('div', { class: `adm-stat ${cls}` }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), sub ? h('div', { class: 'sub' }, sub) : null);
    const asOf = live && last ? `live · as of ${clock(last.t + 5000)}` : view ? `${view.status} test · ${when(view.finished_at || view.started_at)}` : 'no test yet';
    const cap = o.capacity;
    const capTxt = (t) => (cap[t] ? `${cap[t].max_vus_ok} VUs` : 'Not tested');

    main.replaceChildren(
      h('div', { class: 'lt' },
        h('p', { class: 'lt-intro' }, 'Load tests run with Grafana k6 on GitHub Actions and report what they measured. "Virtual users" (VUs) are simulated clients, not people. A capacity figure appears only after a test measured it.'),
        h('div', { class: 'adm-grid lt-tiles' },
          tile('Virtual users', live && last ? fmtNum(last.vus, 0) : view ? fmtNum(sm?.max_vus ?? last?.vus, 0) : '—', live ? asOf : view ? 'peak in this test' : 'no test yet', live ? 'accent' : ''),
          tile('Requests / s', live && last ? fmtNum(last.rps) : fmtNum(sm?.rps_avg), live ? asOf : 'average'),
          tile('Avg response', live && last ? `${fmtNum(last.avg)} ms` : sm?.avg_ms != null ? `${fmtNum(sm.avg_ms)} ms` : '—', asOf),
          tile('p95 latency', live && last ? `${fmtNum(last.p95)} ms` : sm?.p95_ms != null ? `${fmtNum(sm.p95_ms)} ms` : '—', th.abort_p95_ms ? `limit ${th.abort_p95_ms} ms` : ''),
          tile('p99 latency', live && last ? `${fmtNum(last.p99)} ms` : sm?.p99_ms != null ? `${fmtNum(sm.p99_ms)} ms` : '—', ''),
          tile('HTTP errors', live && last ? `${fmtNum(last.err)}%` : sm ? `${fmtNum(sm.err_pct)}%` : '—', th.abort_err_pct ? `limit ${th.abort_err_pct}%` : ''),
          tile('CPU / memory', infra ? `${fmtNum(infra.cpu_pct)}% · ${fmtNum(infra.rss_mb)} MB` : 'Not available', infra ? 'sandbox server process' : 'not exposed by Vercel serverless'),
          tile('DB connections / pool', 'Not available', 'database is reached over HTTP — no pool'),
          tile('Max VUs within limits', capTxt(view?.target || 'sandbox'), `measured on ${view?.target || 'sandbox'} · staging ${capTxt('staging')} · production ${capTxt('production')}`),
          tile('Last test', o.runs[0] ? when(o.runs[0].created_at) : '—', o.runs[0] ? `${o.runs[0].target} · ${o.runs[0].profile}` : `${o.runs.length} tests`)),
        view ? runPanel(view, live, th) : h('div', { class: 'empty' }, 'No load test has run yet. Start with a smoke test in the sandbox below.'),
        form,
        history(o, (id) => { selected = id; pick().then(draw); window.scrollTo({ top: 0, behavior: 'smooth' }); }),
        h('div', { class: 'lt-foot' }, h('b', {}, 'Infrastructure metrics. '), o.infrastructure.cpu_memory, ' ', o.infrastructure.db_connections)));
  };

  const runPanel = (r, live, th) => {
    const ser = r.series || [];
    const vals = (k) => ser.map((b) => ({ x: b.s, y: b[k] }));
    const peak = ser.length ? Math.max(...ser.map((b) => b.vus)) : r.summary?.max_vus ?? null;
    const lim = o.limits[r.target];
    const p95now = live ? ser[ser.length - 1]?.p95 : r.summary?.p95_ms;
    const bp = r.breakpoint;
    return h('section', { class: 'card lt-run' },
      h('div', { class: 'lt-run-head' },
        h('div', {}, h('h2', {}, `${r.profile[0].toUpperCase()}${r.profile.slice(1)} test on ${r.target}`), h('div', { class: 'hint' },
          `${r.id} · up to ${r.max_vus} VUs · ${r.duration_s} s · cap ${r.rps_cap} req/s · started ${when(r.started_at)}`, r.runner_url ? [' · ', h('a', { href: r.runner_url, target: '_blank', rel: 'noopener' }, 'GitHub Actions run')] : null)),
        h('div', { class: 'lt-run-actions' }, statusPill(r.status),
          ['queued', 'running'].includes(r.status) ? h('button', { class: 'btn small danger', id: 'lt-cancel', onclick: async () => {
            if (!(await confirmDialog('Stop this load test?', 'The runner stops k6 within about 10 seconds and keeps what was measured so far.', 'Stop test'))) return;
            try { await api(`/api/admin/loadtest/runs/${r.id}/cancel`, { method: 'POST' }); selected = r.id; toast(r.status === 'queued' ? 'Cancelled' : 'Stop requested'); await refresh(); } catch (e) { toast(e.message); }
          } }, icon('stop'), r.status === 'queued' ? 'Cancel' : 'Stop') : null)),
      r.abort_reason ? h('div', { class: 'lt-reason' }, h('b', {}, r.status === 'cancelled' ? 'Cancelled: ' : 'Stopped / failed: '), r.abort_reason) : null,
      bp ? h('div', { class: 'lt-break', id: 'lt-breakpoint' }, h('div', { class: 'lt-break-h' }, icon('warn'), ' Breakpoint detected'),
        h('dl', {}, h('dt', {}, 'Stage'), h('dd', {}, bp.stage || '—'), h('dt', {}, 'Time'), h('dd', {}, `${when(bp.at)} (${fmtOffset(bp.offset_s)} into the test)`),
          h('dt', {}, 'Virtual users'), h('dd', {}, fmtNum(bp.vus, 0)), h('dt', {}, 'Failing endpoint'), h('dd', {}, bp.path ? h('code', {}, bp.path) : '—'),
          h('dt', {}, 'Error category'), h('dd', {}, CAT[bp.category] || bp.category), h('dt', {}, 'At that moment'), h('dd', {}, `${fmtNum(bp.err_pct)}% errors · p95 ${fmtNum(bp.p95_ms)} ms`),
          h('dt', {}, 'Highest VUs within limits'), h('dd', {}, fmtNum(bp.max_vus_ok, 0)))) : null,
      h('div', { class: 'lt-dials' },
        ring({ title: 'Load utilization', value: peak, max: lim?.max_vus, valueLabel: `${fmtNum(peak, 0)} of ${lim?.max_vus} VUs`, note: `Peak virtual users vs the ${r.target} limit` }),
        gauge({ title: 'Server load (p95 vs limit)', value: p95now, max: th.abort_p95_ms, valueLabel: `${fmtNum(p95now)} of ${th.abort_p95_ms} ms`, note: 'Measured p95 response time against the abort limit' }),
        ring({ title: 'Error budget used', value: live ? ser[ser.length - 1]?.err : r.summary?.err_pct, max: th.abort_err_pct,
          valueLabel: `${fmtNum(live ? ser[ser.length - 1]?.err : r.summary?.err_pct)}% of ${th.abort_err_pct}%`, note: 'HTTP error rate against the abort limit' })),
      h('div', { class: 'lt-charts' },
        lineChart({ title: 'Load over time (virtual users)', desc: 'Virtual users per time window', series: [{ name: 'Virtual users', tone: 's1', values: vals('vus') }] }),
        lineChart({ title: 'Requests per second', desc: 'Completed requests per second per time window', series: [{ name: 'Requests / s', tone: 's1', values: vals('rps') }] }),
        lineChart({ title: 'Response time', desc: 'Average, p95 and p99 response time per window', unit: ' ms', threshold: th.abort_p95_ms ? { y: th.abort_p95_ms, label: `p95 limit ${th.abort_p95_ms} ms` } : null,
          series: [{ name: 'Average', tone: 's1', values: vals('avg') }, { name: 'p95', tone: 's2', values: vals('p95') }, { name: 'p99', tone: 's3', values: vals('p99') }] }),
        lineChart({ title: 'Error rate', desc: 'Share of failed HTTP requests per window', unit: '%', threshold: th.abort_err_pct ? { y: th.abort_err_pct, label: `Limit ${th.abort_err_pct}%` } : null,
          series: [{ name: 'Errors', tone: 's1', values: vals('err') }] }),
        r.infra?.samples?.length ? lineChart({ title: 'Sandbox server CPU', desc: 'CPU of the sandbox server process (one core = 100%)', unit: '%',
          series: [{ name: 'CPU', tone: 's1', values: r.infra.samples.map((p) => ({ x: Math.round((p.t - (r.started_at || p.t)) / 1000), y: p.cpu_pct })) }] }) : null,
        r.infra?.samples?.length ? lineChart({ title: 'Sandbox server memory', desc: 'Resident memory of the sandbox server process', unit: ' MB',
          series: [{ name: 'Memory', tone: 's1', values: r.infra.samples.map((p) => ({ x: Math.round((p.t - (r.started_at || p.t)) / 1000), y: p.rss_mb })) }] }) : null),
      r.summary ? h('div', { class: 'lt-endpoints' }, h('h3', {}, 'Per endpoint'), h('div', { class: 'adm-table-wrap' }, labelCells(h('table', { class: 'adm-table' },
        h('thead', {}, h('tr', {}, ['Endpoint', 'Requests', 'Errors', 'Avg ms', 'p95 ms'].map((x) => h('th', {}, x)))),
        h('tbody', {}, o.endpoints.filter((e) => r.summary.endpoints?.[e.name]).map((e) => { const x = r.summary.endpoints[e.name];
          return h('tr', {}, h('td', {}, h('code', {}, e.path)), h('td', {}, fmtNum(x.n, 0)), h('td', {}, fmtNum(x.err, 0)), h('td', {}, fmtNum(x.avg)), h('td', {}, fmtNum(x.p95))); }))))),
      Object.keys(r.summary.errors || {}).length ? h('p', { class: 'hint' }, 'Errors by category: ', Object.entries(r.summary.errors).map(([k, v]) => `${CAT[k] || k} ${v}`).join(' · ')) : null,
      r.summary.k6_version ? h('p', { class: 'hint' }, `Measured with ${r.summary.k6_version}.`) : null) : null);
  };

  await pick(); draw(); schedule();
}

function requestForm(getO, api, refresh) {
  const st = { target: 'sandbox' };
  const box = h('section', { class: 'card lt-form', id: 'lt-form' });
  const render = () => {
    const o = getO(); const L = o.limits[st.target];
    const target = h('select', { class: 'input', id: 'lt-target', onchange: (e) => { st.target = e.target.value; render(); } },
      Object.entries(o.limits).map(([k, v]) => h('option', { value: k, selected: k === st.target, disabled: !o.targets[k].available }, `${v.label}${o.targets[k].available ? '' : ' — not configured'}`)));
    const profile = h('select', { class: 'input', id: 'lt-profile' }, L.profiles.map((p) => h('option', { value: p }, o.profiles[p])));
    const vus = h('input', { class: 'input', id: 'lt-vus', type: 'number', min: 1, max: L.max_vus, value: Math.min(st.target === 'production' ? 2 : 10, L.max_vus) });
    const dur = h('input', { class: 'input', id: 'lt-duration', type: 'number', min: o.min_duration_s, max: L.soak_max_duration_s || L.max_duration_s, value: 60 });
    const rps = h('input', { class: 'input', id: 'lt-rps', type: 'number', min: 1, max: L.max_rps, placeholder: `automatic (max ${L.max_rps})` });
    const prod = st.target === 'production';
    const start = h('input', { class: 'input', id: 'lt-window-start', type: 'datetime-local' });
    const hours = h('select', { class: 'input', id: 'lt-window-hours' }, [0.5, 1, 2].map((x) => h('option', { value: x, selected: x === 1 }, `${x} hour${x === 1 ? '' : 's'}`)));
    const confirm = h('input', { class: 'input', id: 'lt-confirm', placeholder: L.confirm_phrase || '', autocomplete: 'off' });
    const out = st.out ||= h('div', { class: 'lt-out', id: 'lt-request-result' });
    const submit = h('button', { class: `btn ${prod ? 'danger' : 'primary'}`, id: 'lt-submit', onclick: async () => {
      const body = { target: st.target, profile: profile.value, vus: Number(vus.value), duration_s: Number(dur.value), ...(rps.value ? { rps_cap: Number(rps.value) } : {}) };
      if (prod) {
        const s0 = start.value ? new Date(start.value).getTime() : Date.now();
        Object.assign(body, { confirm: confirm.value, window_start: s0, window_end: s0 + Number(hours.value) * 3600_000 });
        if (!(await confirmDialog('Schedule a production load test?', `Up to ${body.vus} virtual users for ${body.duration_s} s against the live site, inside the window you set. Real users may notice slower responses.`, 'Schedule'))) return;
      }
      submit.disabled = true;
      try {
        const r = await api('/api/admin/loadtest/runs', { method: 'POST', body });
        out.replaceChildren(r.dispatch.dispatched ? h('p', {}, `Test ${r.run.id} queued and started on GitHub Actions.`)
          : h('div', {}, h('p', {}, h('b', {}, `Test ${r.run.id} is queued. `), 'Automatic start is not configured (LOADTEST_GITHUB_TOKEN). Start it in GitHub:'),
            h('ol', {}, h('li', {}, 'Open ', h('a', { href: o.dispatch.workflow_url, target: '_blank', rel: 'noopener' }, 'Actions → load-test'), ' → Run workflow.'),
              h('li', {}, 'Paste ', h('code', {}, r.run.id), ' into "Test id" and click Run workflow.')),
            h('p', { class: 'hint' }, 'A queued test expires after 24 hours (production: when its window ends).')));
        toast('Load test queued'); selected = r.run.id; await refresh();
      } catch (e) { out.replaceChildren(h('p', { class: 'lt-err' }, e.message)); } finally { submit.disabled = false; }
    } }, icon('send'), prod ? 'Schedule production test' : 'Request test');
    box.replaceChildren(h('h2', {}, 'Run a load test'),
      h('p', { class: 'hint' }, st.target === 'sandbox' ? 'The sandbox is a copy of the backend started on the GitHub runner, with an empty database and no secrets. Aggressive profiles belong here or on staging.'
        : st.target === 'staging' ? `Staging: ${o.targets.staging.host}.` : 'Production allows small smoke and load tests only, for a superadmin, inside an authorised window, within the monthly request budget.'),
      h('div', { class: 'lt-fields' },
        h('label', {}, 'Target', target), h('label', {}, 'Profile', profile), h('label', {}, `Virtual users (max ${L.max_vus})`, vus),
        h('label', {}, `Duration, seconds (${o.min_duration_s}–${L.soak_max_duration_s || L.max_duration_s})`, dur), h('label', {}, `Request-rate cap / s (max ${L.max_rps})`, rps),
        prod ? [h('label', {}, 'Window starts (empty = now)', start), h('label', {}, 'Window length', hours), h('label', {}, `Type ${L.confirm_phrase}`, confirm)] : null),
      h('p', { class: 'hint' }, `Stops automatically when errors exceed ${L.abort_err_pct}% or p95 exceeds ${L.abort_p95_ms} ms for two consecutive windows, at the time limit, or when you press Stop. `,
        st.target === 'sandbox' ? '' : `Monthly request budget for real hosts: ${o.budget.month_used.toLocaleString()} of ${o.budget.month_limit.toLocaleString()} used.`),
      h('p', { class: 'hint' }, 'Endpoints requested (read-only, Approx only): ', o.endpoints.map((e) => h('code', {}, e.path)).reduce((a, x) => (a.length ? [...a, ', ', x] : [x]), []), '.'),
      h('div', { class: 'row' }, submit), out);
  };
  render();
  return box;
}

function history(o, open) {
  return h('section', { class: 'card lt-history' }, h('h2', {}, 'Test history'),
    o.runs.length ? h('div', { class: 'adm-table-wrap' }, labelCells(h('table', { class: 'adm-table', id: 'lt-history' },
      h('thead', {}, h('tr', {}, ['When', 'Target', 'Profile', 'Peak VUs', 'Requests', 'p95 ms', 'Errors', 'Max VUs within limits', 'Status'].map((x) => h('th', {}, x)))),
      h('tbody', {}, o.runs.map((r) => h('tr', { class: 'clickable', tabindex: 0, onclick: () => open(r.id), onkeydown: (e) => { if (e.key === 'Enter') open(r.id); } },
        h('td', {}, when(r.created_at)), h('td', {}, r.target), h('td', {}, r.profile), h('td', {}, fmtNum(r.summary?.max_vus, 0)), h('td', {}, fmtNum(r.total_requests ?? r.summary?.requests, 0)),
        h('td', {}, fmtNum(r.summary?.p95_ms)), h('td', {}, r.summary ? `${fmtNum(r.summary.err_pct)}%` : '—'), h('td', {}, r.max_vus_ok != null ? fmtNum(r.max_vus_ok, 0) : '—'), h('td', {}, statusPill(r.status))))))))
      : h('div', { class: 'empty' }, 'No tests yet.'));
}
