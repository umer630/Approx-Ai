// Admin → Emergency Alerts & Monitoring: error registry with per-code e-mail / SMS switches, test alert, delivery status; overall status (Online / Degraded / Down), component health, e-mail delivery; production readiness report, recovery monitoring (the monitor's real checks), incident
// history with root-cause notes, and the emergency alert contacts (superadmin). Plus the page an alert's emergency link
// opens: it shows the incident and asks for an explicit confirmation before Maintenance Mode is switched ON.
import { h, icon, toast, confirmDialog } from '/js/ui.js';
import { lineChart, labelCells } from './charts.js';

const when = (t) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const pill = (cls, text) => h('span', { class: `pill ic-st ${cls}` }, text);
const RSTAT = { pass: ['ok', 'Pass'], fail: ['bad', 'Fail'], warn: ['warn', 'Check'], unknown: ['neutral', 'Unknown'] };
const card = (title, ...kids) => h('section', { class: 'adm-card' }, h('h2', {}, ...[].concat(title)), ...kids);

export async function incidentsPage(main, { api, me }) {
  const isSuper = me?.role === 'superadmin';
  const health = h('div', { id: 'ic-health' }); const readiness = h('div', { id: 'ic-readiness' }); const monitor = h('div', { id: 'ic-monitor' });
  const list = h('div', { id: 'ic-list' }); const registry = h('div', { id: 'ic-registry' }); const delivery = h('div', { id: 'ic-delivery' }); const contacts = h('div', { id: 'ic-contacts' }); const detail = h('div', { id: 'ic-detail' });
  const checkBtn = h('button', { class: 'btn', id: 'ic-check', onclick: async () => {
    checkBtn.disabled = true;
    try { const r = await api('/api/admin/incidents/check', { method: 'POST', body: {} }); toast(r.ok ? 'Check passed — no problems found' : `Problems: ${r.problems.join(', ')}`); await load(); } catch (e) { toast(e.message); }
    checkBtn.disabled = false;
  } }, icon('refresh'), 'Run check now');
  main.replaceChildren(h('div', { class: 'lt' },
    h('p', { class: 'small muted' }, 'The incident monitor runs every 5 minutes (GitHub Actions): database round-trip, sign-in service health and server errors. It never stops or resets the database, and never switches anything off by itself.'),
    h('div', { class: 'row ic-actions' }, checkBtn), health, delivery, readiness, monitor, list, detail, contacts, registry));

  const load = async () => {
    const [sh, r, o, c] = await Promise.all([api('/api/admin/system-health'), api('/api/admin/readiness'), api('/api/admin/incidents'), api('/api/admin/emergency-contacts')]);
    health.replaceChildren(healthCard(sh));
    delivery.replaceChildren(deliveryCard(sh, isSuper, api, load));
    registry.replaceChildren(registryCard(sh.registry, isSuper, api, load));
    readiness.replaceChildren(readinessCard(r));
    monitor.replaceChildren(monitorCard(o));
    list.replaceChildren(incidentList(o, (id) => showIncident(id)));
    contacts.replaceChildren(contactsCard(c, isSuper, api, load));
  };
  const showIncident = async (id) => {
    const d = await api(`/api/admin/incidents/${id}`);
    detail.replaceChildren(incidentDetail(d, api, async () => { await load(); await showIncident(id); }));
    detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  readiness.replaceChildren(h('div', { class: 'skeleton' }));
  await load();
}

function readinessCard(r) {
  const tbl = h('table', { class: 'adm-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Check'), h('th', {}, 'Result'), h('th', {}, 'Details'))),
    h('tbody', {}, r.items.map((x) => h('tr', { 'data-id': x.id }, h('td', {}, x.label, x.blocking ? h('span', { class: 'small muted' }, ' · required') : null),
      h('td', {}, pill(RSTAT[x.status]?.[0] || 'neutral', RSTAT[x.status]?.[1] || x.status)), h('td', { class: 'small' }, x.detail)))));
  labelCells(tbl);
  return card('Production readiness',
    h('div', { class: `alert ${r.ready ? 'ok' : 'warn'} small`, id: 'ic-ready' }, r.ready ? 'All required checks pass.' : `Not ready: ${r.blocking.join(', ')}.`),
    h('div', { class: 'adm-table-wrap' }, tbl), h('p', { class: 'small muted' }, r.note, ` Generated ${when(r.generated_at)}.`));
}

function monitorCard(o) {
  const checks = o.checks || [];
  if (!checks.length) return card('Recovery monitoring (24 h)', h('p', { class: 'muted small', id: 'ic-no-checks' }, 'No monitor checks recorded yet.'));
  const t0 = checks[0].at;
  const pts = (k) => checks.map((c) => ({ x: (c.at - t0) / 1000, y: c[k] }));
  const fails = checks.filter((c) => !c.ok).length;
  return card('Recovery monitoring (24 h)',
    h('p', { class: 'small' }, `${checks.length} checks · ${fails} with problems · last ${when(checks.at(-1).at)} (${checks.at(-1).ok ? 'clean' : checks.at(-1).problems.join(', ')})`),
    h('div', { class: 'lt-charts' },
      lineChart({ title: 'Database round-trip (ms)', desc: 'SELECT 1 time measured by each monitor check', series: [{ name: 'Database', tone: 's1', values: pts('db_ms') }], unit: ' ms', height: 160 }),
      lineChart({ title: 'Server errors (5xx) in the last 5 minutes', desc: 'Maintenance 503s excluded', series: [{ name: '5xx', tone: 's2', values: pts('errors_5xx') }], threshold: { y: o.threshold_5xx, label: 'Alert' }, height: 160 })));
}

function incidentList(o, open) {
  const rows = o.incidents;
  if (!rows.length) return card('Incident history', h('p', { class: 'muted small', id: 'ic-none' }, 'No incidents recorded.'));
  const tbl = h('table', { class: 'adm-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Incident'), h('th', {}, 'Severity'), h('th', {}, 'Status'), h('th', {}, 'Opened'), h('th', {}, 'Alerts'))),
    h('tbody', {}, rows.map((i) => h('tr', { 'data-incident': i.id, class: 'ic-row', tabindex: '0', onclick: () => open(i.id), onkeydown: (e) => { if (e.key === 'Enter') open(i.id); } },
      h('td', {}, h('b', {}, i.title), h('div', { class: 'small muted' }, i.id)), h('td', {}, pill(i.severity === 'critical' ? 'bad' : 'warn', i.severity)),
      h('td', {}, pill(i.status === 'open' ? 'bad' : 'ok', i.status)), h('td', { class: 'small' }, when(i.opened_at)),
      h('td', { class: 'small' }, `${i.alerts.filter((a) => a.accepted).length} accepted / ${i.alerts.length}`)))));
  labelCells(tbl);
  return card('Incident history', h('div', { class: 'adm-table-wrap' }, tbl));
}

function incidentDetail(d, api, reload) {
  const rc = h('textarea', { class: 'input', id: 'ic-root-cause', rows: 2, maxlength: 2000, 'aria-label': 'Root cause' }); rc.value = d.root_cause || '';
  const notes = h('textarea', { class: 'input', id: 'ic-notes', rows: 4, maxlength: 8000, 'aria-label': 'Notes' }); notes.value = d.notes || '';
  const save = async (resolve) => {
    try { const r = await api(`/api/admin/incidents/${d.id}`, { method: 'PATCH', body: { root_cause: rc.value, notes: notes.value, resolve } }); toast(resolve ? `Resolved${r.recovery_alerts ? ` · ${r.recovery_alerts.accepted} recovery email(s) accepted` : ''}` : 'Saved'); await reload(); } catch (e) { toast(e.message); }
  };
  const errs = d.detail?.errors?.top || [];
  return card([`Incident ${d.id}`],
    h('dl', { class: 'kv' },
      h('dt', {}, 'What'), h('dd', {}, d.title), h('dt', {}, 'Severity'), h('dd', {}, d.severity), h('dt', {}, 'Status'), h('dd', { id: 'ic-detail-status' }, d.status),
      h('dt', {}, 'Opened'), h('dd', {}, when(d.opened_at)), h('dt', {}, 'Last seen'), h('dd', {}, when(d.last_seen_at)),
      h('dt', {}, 'Resolved'), h('dd', {}, d.resolved_at ? `${when(d.resolved_at)} by ${d.resolved_by === 'recovery_monitor' ? 'recovery monitor (clean checks)' : d.resolved_by}` : '—'),
      h('dt', {}, 'Maintenance switched on'), h('dd', {}, d.maintenance_activated_at ? `${when(d.maintenance_activated_at)} (${d.maintenance_activated_by})` : 'No')),
    errs.length ? h('div', {}, h('h3', {}, 'Diagnostics: failing endpoints'), h('ul', { class: 'feed small' }, errs.map((e) => h('li', {}, `${e.route} — ${e.code} × ${e.n}`)))) : null,
    d.detail?.auth ? h('p', { class: 'small' }, `Sign-in service: ${d.detail.auth.status}${d.detail.auth.error ? ` (${d.detail.auth.error})` : ''}`) : null,
    h('h3', {}, 'Alerts'),
    d.alerts.length ? h('ul', { class: 'feed small' }, d.alerts.map((a) => h('li', {}, `${a.kind === 'alert' ? 'Alert' : 'Recovered'} → ${a.email}: ${a.accepted ? `accepted by the provider${a.provider_message_id ? ` (${a.provider_message_id})` : ''}` : `not accepted (${a.status}${a.provider_response ? `: ${a.provider_response}` : ''})`}`)))
      : h('p', { class: 'small muted' }, 'No active contacts were configured when this incident opened.'),
    h('p', { class: 'small muted' }, 'Accepted means the mail provider took the message; inbox delivery is not confirmed.'),
    d.emergency_links.length ? h('p', { class: 'small' }, `Emergency links: ${d.emergency_links.length} sent · ${d.emergency_links.filter((t) => t.used_at).length} used`) : null,
    h('label', { class: 'small' }, 'Root cause', rc), h('label', { class: 'small' }, 'Notes and recovery actions', notes),
    h('div', { class: 'row ic-actions' }, h('button', { class: 'btn', id: 'ic-save', onclick: () => save(false) }, icon('save'), 'Save notes'),
      d.status === 'open' ? h('button', { class: 'btn', id: 'ic-resolve', onclick: () => save(true) }, icon('check'), 'Mark resolved') : null));
}

function contactsCard(c, isSuper, api, reload) {
  const STAT = { active: ['ok', 'Active'], pending: ['warn', 'Waiting for confirmation'], disabled: ['neutral', 'Disabled'] };
  const act = async (fn, msg) => { try { const r = await fn(); if (r?.verification) toast(r.verification.accepted ? `${msg} · confirmation email accepted by the provider` : `${msg} · confirmation email NOT sent (${r.verification.status})`); else toast(msg); await reload(); } catch (e) { toast(e.message); } };
  const rows = c.contacts.map((x) => h('tr', { 'data-contact': x.id },
    h('td', {}, x.email, x.name ? h('div', { class: 'small muted' }, `${x.name}${x.role ? ` · ${x.role}` : ''}`) : null),
    h('td', {}, pill(STAT[x.status][0], STAT[x.status][1]), x.status === 'pending' && x.verify_send_status && x.verify_send_status !== 'sent' ? h('div', { class: 'small muted' }, `Last email not sent: ${x.verify_send_status}`) : null),
    h('td', { class: 'small' }, x.verified_at ? `Confirmed ${when(x.verified_at)}` : x.verify_expires_at ? `Link expires ${when(x.verify_expires_at)}` : '—'),
    h('td', {}, isSuper ? h('div', { class: 'row ic-actions' },
      x.status === 'pending' ? h('button', { class: 'btn small', onclick: () => act(() => api(`/api/admin/emergency-contacts/${x.id}/resend`, { method: 'POST', body: {} }), 'New link') }, 'Resend link') : null,
      h('button', { class: 'btn small', onclick: () => editContact(x, api, act) }, 'Edit'),
      h('button', { class: 'btn small', onclick: () => act(() => api(`/api/admin/emergency-contacts/${x.id}`, { method: 'PATCH', body: { status: x.status === 'disabled' ? 'enabled' : 'disabled' } }), x.status === 'disabled' ? 'Re-enabled' : 'Disabled') }, x.status === 'disabled' ? 'Enable' : 'Disable'),
      h('button', { class: 'btn small danger', onclick: async () => { if (await confirmDialog('Remove contact?', `${x.email} will no longer receive emergency alerts.`, 'Remove', true)) act(() => api(`/api/admin/emergency-contacts/${x.id}`, { method: 'DELETE' }), 'Removed'); } }, 'Remove')) : null)));
  const tbl = h('table', { class: 'adm-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Contact'), h('th', {}, 'Status'), h('th', {}, 'Confirmation'), h('th', {}, ''))), h('tbody', {}, rows));
  labelCells(tbl);
  const used = c.contacts.filter((x) => x.status !== 'disabled').length;
  let form = null;
  if (isSuper) {
    const email = h('input', { class: 'input', id: 'ic-new-email', type: 'email', placeholder: 'oncall@example.com', 'aria-label': 'Email' });
    const name = h('input', { class: 'input', id: 'ic-new-name', placeholder: 'Name (optional)', 'aria-label': 'Name', maxlength: 80 });
    const role = h('input', { class: 'input', id: 'ic-new-role', placeholder: 'Role (optional)', 'aria-label': 'Role', maxlength: 80 });
    form = h('form', { class: 'ic-form', onsubmit: (e) => { e.preventDefault(); act(() => api('/api/admin/emergency-contacts', { method: 'POST', body: { email: email.value, name: name.value, role: role.value } }), 'Contact added'); } },
      email, name, role, h('button', { class: 'btn primary', type: 'submit', disabled: used >= c.max }, icon('plus'), 'Add contact'));
  }
  return card('Emergency alert contacts',
    h('p', { class: 'small muted' }, `${used} of ${c.max} used. Each address must confirm the link emailed to it before it receives alerts. Only superadmins can change this list; every change is audit-logged.`),
    c.contacts.length ? h('div', { class: 'adm-table-wrap' }, tbl) : h('p', { class: 'small muted', id: 'ic-no-contacts' }, 'No contacts yet.'),
    form || h('p', { class: 'small muted' }, 'Sign in as a superadmin to add or change contacts.'));
}

async function editContact(x, api, act) {
  const name = h('input', { class: 'input', value: x.name || '', 'aria-label': 'Name', maxlength: 80 });
  const role = h('input', { class: 'input', value: x.role || '', 'aria-label': 'Role', maxlength: 80 });
  const email = h('input', { class: 'input', type: 'email', placeholder: `${x.email} (unchanged)`, 'aria-label': 'New email (optional)' });
  const ok = await confirmDialog('Edit contact', h('span', { class: 'ic-edit' }, h('label', { class: 'small' }, 'Name', name), h('label', { class: 'small' }, 'Role', role), h('label', { class: 'small' }, 'New email — needs confirming again', email)), 'Save');
  if (!ok) return;
  act(() => api(`/api/admin/emergency-contacts/${x.id}`, { method: 'PATCH', body: { name: name.value, role: role.value, ...(email.value.trim() ? { email: email.value.trim() } : {}) } }), 'Saved');
}

// ---------------------------------------------------------------- /admin/emergency?token=…
let heldToken = null;
export async function emergencyPage(main, { api }) {
  const q = new URLSearchParams(location.search).get('token');
  if (q) { heldToken = q; history.replaceState(null, '', '/admin/emergency'); }   // keep the token out of history
  if (!heldToken) { main.replaceChildren(h('div', { class: 'alert warn' }, 'Open this page from the emergency link in an Approx AI alert email.')); return; }
  const p = await api('/api/admin/emergency/preview', { method: 'POST', body: { token: heldToken } });
  const out = h('div', { id: 'em-result', 'aria-live': 'polite' });
  if (p.state !== 'valid') {
    main.replaceChildren(h('div', { class: 'alert error', id: 'em-state' }, p.state === 'used' ? 'This emergency link has already been used.' : p.state === 'expired' ? 'This emergency link has expired (links are valid for 30 minutes).' : 'This emergency link is not valid.'),
      h('p', {}, h('a', { href: '/admin/maintenance', 'data-nav': '' }, 'Open Maintenance'), ' to switch Maintenance Mode yourself.'));
    return;
  }
  const btn = h('button', { class: 'btn danger', id: 'em-confirm', onclick: async () => {
    if (!await confirmDialog('Switch Maintenance Mode ON?', 'Every user loses access and sees the maintenance page until an administrator switches it off. Users are not emailed now.', 'Switch ON', true)) return;
    btn.disabled = true;
    try {
      const r = await api('/api/admin/emergency/maintenance', { method: 'POST', body: { token: heldToken, confirm: true } });
      heldToken = null;
      out.replaceChildren(h('div', { class: 'alert ok' }, r.result === 'already_on' ? 'Maintenance Mode was already ON. Nothing changed.' : 'Maintenance Mode is now ON. Users were not emailed; send the notice from Maintenance when you are ready.'),
        h('p', {}, h('a', { href: '/admin/maintenance', 'data-nav': '' }, 'Open Maintenance'), ' · ', h('a', { href: '/admin/incidents', 'data-nav': '' }, 'Incidents')));
    } catch (e) { out.replaceChildren(h('div', { class: 'alert error' }, e.message)); btn.disabled = false; }
  } }, icon('tool'), 'Switch Maintenance Mode ON');
  main.replaceChildren(card('Emergency action from an alert',
    h('dl', { class: 'kv' }, h('dt', {}, 'Incident'), h('dd', {}, p.incident ? `${p.incident.title} (${p.incident.severity}, ${p.incident.status})` : '—'),
      h('dt', {}, 'Opened'), h('dd', {}, when(p.incident?.opened_at)), h('dt', {}, 'Maintenance Mode now'), h('dd', { id: 'em-now' }, p.maintenance_on ? 'ON' : 'OFF'),
      h('dt', {}, 'Link expires'), h('dd', {}, when(p.expires_at))),
    h('p', { class: 'small muted' }, 'This link works once. The switch is recorded in the audit log with your administrator account.'),
    btn, out));
}

const OVERALL = { online: ['ok', 'Online'], degraded: ['warn', 'Degraded'], down: ['bad', 'Down'] };
const COMP = { ok: ['ok', 'OK'], failing: ['bad', 'Failing'], not_configured: ['neutral', 'Not configured'], unknown: ['neutral', 'Unknown'] };
function healthCard(s) {
  const [cls, label] = OVERALL[s.status] || ['neutral', s.status];
  const comp = (name, key) => { const [c, t] = COMP[s.components[key]] || COMP.unknown; return h('li', {}, h('span', {}, name), pill(c, t)); };
  const e = s.email;
  return card(['System health ', pill(cls, label)],
    s.monitor_stale ? h('p', { class: 'small muted', id: 'ic-stale' }, 'No monitor check in the last 30 minutes — status may be out of date. Use "Run check now".') : null,
    h('ul', { class: 'feed', id: 'ic-components' }, comp('Backend', 'backend'), comp('Database', 'database'), comp('Authentication', 'auth'), comp('AI service', 'ai')),
    h('p', { class: 'small' }, `Last check: ${when(s.last_check?.at)}${s.last_check ? ` (${s.last_check.ok ? 'passed' : 'problems found'})` : ''} · Last successful check: ${when(s.last_successful_check_at)}`),
    h('p', { class: 'small' }, `Active incidents: ${s.active_incidents.length} · Incidents recorded: ${s.alert_history.length}`),
    h('p', { class: 'small', id: 'ic-email' }, `Alert e-mails: ${e.accepted} accepted by the mail provider, ${e.failed} failed (of ${e.total}) · ${e.active_contacts} verified contact(s) · last accepted ${when(e.last_accepted_at)}. ${e.note}`),
    h('p', { class: 'small muted' }, s.external_monitor));
}

const SEVCLS = { Critical: 'bad', High: 'warn', Medium: 'warn', Low: 'neutral', Info: 'ok' };
/** Delivery status: failed attempts (with retry state), recovery notifications, SMS state and the "Send test alert" button. */
function deliveryCard(s, isSuper, api, reload) {
  const codes = s.registry.errors.map((e) => h('option', { value: e.code }, `${e.code} · ${e.name}`));
  const sel = h('select', { class: 'input', id: 'ic-test-code', 'aria-label': 'Alert to test' }, codes);
  const smsBox = h('input', { type: 'checkbox', id: 'ic-test-sms', disabled: !s.sms.configured });
  const btn = h('button', { class: 'btn primary', id: 'ic-test-send', disabled: !isSuper || !s.email.active_contacts, onclick: async () => {
    btn.disabled = true;
    try {
      const r = await api('/api/admin/alerts/test', { method: 'POST', body: { code: sel.value, sms: smsBox.checked } });
      toast(`${r.results.filter((x) => x.accepted).length} of ${r.results.length} accepted by the provider`); await reload();
    } catch (e) { toast(e.message); }
    btn.disabled = false;
  } }, icon('send'), 'Send test alert');
  const failed = s.failed_attempts.length
    ? h('ul', { class: 'feed', id: 'ic-failed' }, s.failed_attempts.map((f) => h('li', {}, h('time', {}, when(f.created_at)), h('div', {}, `${f.kind} → ${f.email}: `, pill('bad', f.status), ` attempt ${f.attempts}${f.retrying ? ' · will retry' : ' · no more retries'}`, f.provider_response ? h('div', { class: 'small muted' }, f.provider_response) : null))))
    : h('p', { class: 'small muted', id: 'ic-failed' }, 'No failed alert e-mails.');
  const rec = s.recovery_notifications.length
    ? h('ul', { class: 'feed', id: 'ic-recoveries' }, s.recovery_notifications.map((r) => h('li', {}, h('time', {}, when(r.created_at)), h('div', {}, `${r.title} → ${r.email}: `, pill(r.accepted ? 'ok' : 'bad', r.accepted ? 'accepted' : r.status)))))
    : h('p', { class: 'small muted', id: 'ic-recoveries' }, 'No recovery notifications yet.');
  return card('Alert delivery',
    h('h3', {}, 'Send test alert'),
    h('p', { class: 'small muted' }, 'Sends the selected template to every verified emergency contact (never to customers) and shows the provider\'s answer. Superadmins only; 5 per hour.'),
    h('div', { class: 'row ic-actions' }, sel, h('label', { class: 'small' }, smsBox, ' also SMS'), btn),
    s.last_test ? h('div', { class: 'small', id: 'ic-last-test' }, `Last test ${when(s.last_test.at)} (${s.last_test.code}): `, testResult(s.last_test)) : null,
    h('h3', {}, 'Failed attempts'), failed,
    h('h3', {}, 'Recovery notifications'), rec,
    h('h3', {}, 'SMS (one-way)'),
    h('p', { class: 'small', id: 'ic-sms' }, s.sms.configured ? `Configured (${s.sms.provider}) · recipients ${s.sms.recipients.join(', ')}` : 'Not configured. SMS alerts stay off until SMS_PROVIDER, the provider credentials and ALERT_SMS_TO are set in the server environment. No SMS is sent and nothing is charged until then.'),
    s.sms.recent.length ? h('ul', { class: 'feed' }, s.sms.recent.map((x) => h('li', {}, h('time', {}, when(x.created_at)), h('div', {}, `${x.event} → ${x.recipient}: `, pill(x.status === 'sent' ? 'ok' : 'bad', x.status === 'sent' ? 'accepted' : x.status))))) : null);
}
function testResult(r) {
  return h('ul', { class: 'feed' }, r.results.map((x) => h('li', {}, h('div', {}, `${x.channel} → ${x.to || '—'}: `, pill(x.accepted ? 'ok' : 'bad', x.accepted ? 'accepted by provider' : x.status),
    x.provider_message_id ? h('span', { class: 'small muted' }, ` id ${x.provider_message_id}`) : null, x.provider_response ? h('div', { class: 'small muted' }, x.provider_response) : null))));
}
/** The permanent error registry with per-code e-mail / SMS switches (superadmin). */
function registryCard(reg, isSuper, api, reload) {
  const q = h('input', { class: 'input', id: 'ic-reg-search', type: 'search', placeholder: 'Search codes, names, services', 'aria-label': 'Search the error registry' });
  const toggle = (e, ch) => h('input', { type: 'checkbox', 'data-code': e.code, 'data-ch': ch, checked: reg.prefs[e.code]?.[ch], disabled: !isSuper, 'aria-label': `${ch} for ${e.name}`,
    onchange: async (ev) => { try { await api('/api/admin/alerts/prefs', { method: 'PATCH', body: { prefs: { [e.code]: { [ch]: ev.target.checked } } } }); toast(`${e.code} ${ch} ${ev.target.checked ? 'on' : 'off'}`); } catch (err) { ev.target.checked = !ev.target.checked; toast(err.message); } } });
  const rows = reg.errors.map((e) => h('tr', { 'data-row': `${e.code} ${e.name} ${e.service} ${e.category}`.toLowerCase().replace(/_/g, ' ') },
    h('td', {}, h('strong', {}, e.code), h('div', { class: 'small' }, e.name)),
    h('td', {}, pill(SEVCLS[e.severity] || 'neutral', e.severity), h('div', { class: 'small muted' }, e.service)),
    h('td', { class: 'small' }, e.description, h('div', { class: 'muted' }, `Detected: ${e.detection}`), h('div', {}, `Action: ${e.action}`)),
    h('td', {}, toggle(e, 'email')), h('td', {}, toggle(e, 'sms'))));
  const tbl = h('table', { class: 'adm-table', id: 'ic-registry-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Code'), h('th', {}, 'Severity'), h('th', {}, 'Description and action'), h('th', {}, 'E-mail'), h('th', {}, 'SMS'))), h('tbody', {}, rows));
  labelCells(tbl);
  q.oninput = () => { const v = q.value.trim().toLowerCase(); rows.forEach((r) => { r.hidden = v && !r.dataset.row.includes(v); }); };
  return card(['Error registry ', h('span', { class: 'small muted' }, `v${reg.version} · ${reg.errors.length} codes`)],
    h('p', { class: 'small muted' }, 'Every alert uses one of these predefined codes and its own e-mail template. The same registry is used by the in-app monitor and the independent GitHub Actions monitor. ' + (isSuper ? 'Switch e-mail or SMS off for codes you do not want to be notified about.' : 'Only superadmins can change the switches.')),
    q, h('div', { class: 'adm-table-wrap' }, tbl));
}
