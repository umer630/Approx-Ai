// Approx AI Admin panel (separate from the client app). It holds NO credentials and makes NO authorization decisions:
// the server checks the admin session on every /api/admin request. Hiding a button here is cosmetic only.
import { h, icon, toast, confirmDialog, promptDialog } from '/js/ui.js';
import { loadPerformancePage } from './loadtest.js';
import { apiHealthPage } from './health.js';
import { incidentsPage, emergencyPage } from './incidents.js';
import { featureCatalogPage } from './features.js';

const root = document.getElementById('admin');
let csrf = '';
let me = null;

// ---------------- API ----------------
class AdminError extends Error { constructor(status, body) { super(body?.error?.message || `Request failed (${status})`); this.status = status; this.code = body?.error?.code; } }
async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (method !== 'GET') headers['X-Admin-CSRF'] = csrf;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try { res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin', signal: AbortSignal.timeout(30_000) }); }
  catch { throw new AdminError(0, { error: { message: 'Cannot reach the server. Check your connection.' } }); }
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  if (res.status === 401 && path !== '/api/admin/auth/login') {
    // An emergency link from an alert email opened while signed out comes back to its confirmation page after sign-in.
    if (location.pathname === '/admin/emergency') { try { sessionStorage.setItem('admin_next', location.pathname + location.search); } catch { /* storage unavailable */ } }
    me = null; csrf = ''; navigate('/admin/login', { replace: true, expired: true }); throw new AdminError(401, data);
  }
  if (!res.ok) throw new AdminError(res.status, data);
  return data;
}

// ---------------- formatting ----------------
const num = (n) => (n ?? 0).toLocaleString();
const when = (t) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const day = (t) => (t ? new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');
const pill = (v, cls = v) => h('span', { class: `pill ${cls}` }, v);
const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
let regionNames; try { regionNames = new Intl.DisplayNames(undefined, { type: 'region' }); } catch { regionNames = null; }
const countryName = (c) => (!c || c === 'Unknown' ? 'Unknown' : `${regionNames?.of(c) || c} (${c})`);
const EVENT_LABELS = {
  'auth.signup': 'Registered', 'auth.email_verified': 'Verified email', 'auth.login': 'Logged in', 'auth.logout': 'Logged out',
  'model.request': 'Model request', 'auth.password_reset': 'Password reset', 'auth.password_reset_requested': 'Password reset requested',
  'admin.client_approved': 'Approved', 'admin.client_suspended': 'Suspended', 'admin.client_rejected': 'Rejected', 'admin.client_disabled': 'Disabled',
  'admin.client_pending': 'Set to pending', 'admin.login': 'Admin signed in', 'admin.logout': 'Admin signed out', 'admin.login_failed': 'Failed admin sign-in',
  'admin.model_enabled': 'Model enabled', 'admin.model_restricted': 'Model restricted', 'admin.model_default': 'Model access reset',
  'admin.quota_changed': 'Quota changed', 'admin.client_updated': 'Client updated', 'admin.setting_changed': 'Setting changed',
};
const label = (e) => EVENT_LABELS[e] || e.replace(/[._]/g, ' ');

// ---------------- router (path based: /admin, /admin/clients/:id, …) ----------------
const ROUTES = [
  [/^\/admin\/login\/?$/, () => loginPage()],
  [/^\/admin\/?$/, () => page('Dashboard', dashboard)],
  [/^\/admin\/clients\/?$/, () => page('Clients', clientsPage)],
  [/^\/admin\/clients\/([\w-]+)\/?$/, (m) => page('Client', (el) => clientPage(el, m[1]), '/admin/clients')],
  [/^\/admin\/usage\/?$/, () => page('Usage', usagePage)],
  [/^\/admin\/models\/?$/, () => page('Models', modelsPage)],
  [/^\/admin\/connectors\/?$/, () => page('Connectors', connectorsPage)],
  [/^\/admin\/activity\/?$/, () => page('Activity', activityPage)],
  [/^\/admin\/audit\/?$/, () => page('Audit log', auditPage)],
  [/^\/admin\/maintenance\/?$/, () => page('Maintenance', maintenanceAdminPage)],
  [/^\/admin\/load\/?$/, () => page('Load & Performance', (el) => loadPerformancePage(el, { api }))],
  [/^\/admin\/health\/?$/, () => page('API Health', (el) => apiHealthPage(el, { api }))],
  [/^\/admin\/incidents\/?$/, () => page('Emergency Alerts & Monitoring', (el) => incidentsPage(el, { api, me }))],
  [/^\/admin\/features\/?$/, () => page('Feature Catalogue', (el) => featureCatalogPage(el, { api }))],
  [/^\/admin\/emergency\/?$/, () => page('Emergency action', (el) => emergencyPage(el, { api }), '/admin/incidents')],
];
const NAV = [['/admin', 'Dashboard', 'gauge'], ['/admin/clients', 'Clients', 'user'], ['/admin/usage', 'Usage', 'data'], ['/admin/models', 'Models', 'layers'], ['/admin/connectors', 'Connectors', 'blocks'],
  ['/admin/activity', 'Activity', 'history'], ['/admin/audit', 'Audit log', 'shield'], ['/admin/maintenance', 'Maintenance', 'tool'], ['/admin/load', 'Load & Performance', 'waveform'], ['/admin/health', 'API Health', 'checkbadge'], ['/admin/incidents', 'Emergency Alerts & Monitoring', 'bell'], ['/admin/features', 'Feature Catalogue', 'kanban']];
let flash = null;

function navigate(path, { replace = false, expired = false } = {}) {
  if (expired) flash = 'Your admin session ended. Please sign in again.';
  if (replace) history.replaceState(null, '', path); else history.pushState(null, '', path);
  render();
}
window.addEventListener('popstate', render);
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-nav]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault(); navigate(a.getAttribute('href'));
});

async function render() {
  const path = location.pathname;
  if (!path.startsWith('/admin/login') && !me) {
    try { const r = await api('/api/admin/auth/me'); me = r.admin; csrf = r.csrf_token; } catch { return; }
  }
  if (path.startsWith('/admin/login') && me) return navigate('/admin', { replace: true });
  for (const [re, fn] of ROUTES) { const m = re.exec(path); if (m) return fn(m); }
  navigate('/admin', { replace: true });
}

// ---------------- sign-in ----------------
function loginPage() {
  document.title = 'Administrator Sign In · Approx AI Admin';
  const email = h('input', { class: 'input', type: 'email', id: 'admin-email', name: 'email', autocomplete: 'username', required: true, maxlength: 254 });
  const password = h('input', { class: 'input', type: 'password', id: 'admin-password', name: 'password', autocomplete: 'current-password', required: true, maxlength: 256 });
  const msg = h('div', { role: 'alert', 'aria-live': 'polite' }, flash ? h('div', { class: 'alert warn small' }, flash) : null);
  flash = null;
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Sign in');
  const form = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    if (!email.value.trim() || !password.value) { msg.replaceChildren(h('div', { class: 'alert error small' }, 'Enter your admin email and password.')); return; }
    submit.disabled = true; submit.textContent = 'Signing in…';
    try {
      const r = await api('/api/admin/auth/login', { method: 'POST', body: { email: email.value.trim(), password: password.value } });
      password.value = '';
      me = r.admin; csrf = r.csrf_token;
      let next = null; try { next = sessionStorage.getItem('admin_next'); sessionStorage.removeItem('admin_next'); } catch { next = null; }
      navigate(next && /^\/admin\/emergency(\?token=[\w%.~-]*)?$/.test(next) ? next : '/admin', { replace: true });
    } catch (err) {
      password.value = '';
      const text = err.status === 429 ? 'Too many attempts. Please wait a few minutes and try again.'
        : err.code === 'admin_not_configured' ? 'Administrator sign-in is not configured on this server.'
        : err.status === 0 || err.status >= 500 ? err.message : 'Invalid administrator credentials';
      msg.replaceChildren(h('div', { class: 'alert error small' }, text));
      submit.disabled = false; submit.textContent = 'Sign in';
    }
  } },
  h('div', { class: 'brand' }, h('img', { src: '/assets/logo-mark-192.png', alt: '' }), h('div', { class: 'sub' }, 'Approx AI Admin'), h('h1', {}, 'Administrator Sign In')),
  h('label', { for: 'admin-email' }, 'Admin email'), email,
  h('label', { for: 'admin-password' }, 'Admin password'), password,
  msg, submit,
  h('p', { class: 'note' }, h('a', { href: '#', id: 'admin-forgot', onclick: (e) => { e.preventDefault(); forgotPage(email.value.trim()); } }, 'Forgot password?')),
  h('p', { class: 'note' }, 'Restricted area. Sign-ins are logged.'));
  root.replaceChildren(h('div', { class: 'adm-login' }, form));
  email.focus();
}

// Password recovery for administrators: the SAME Supabase account recovery as everywhere in Approx (the admin password
// is the account's Supabase password). The answer never reveals whether the address exists or is an administrator;
// the allowlist and two-step verification still apply at the next sign-in.
function forgotPage(prefill = '') {
  document.title = 'Reset password · Approx AI Admin';
  const email = h('input', { class: 'input', type: 'email', id: 'admin-reset-email', autocomplete: 'username', required: true, maxlength: 254, value: prefill });
  const msg = h('div', { role: 'alert', 'aria-live': 'polite' });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Send reset link');
  const form = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { msg.replaceChildren(h('div', { class: 'alert error small' }, 'Enter your admin email address.')); return; }
    submit.disabled = true; submit.textContent = 'Sending…';
    try {
      // Sent WITHOUT cookies: recovery needs no session, and a normal Approx session cookie in the same browser would
      // otherwise make the request fail the client CSRF check.
      const res = await fetch('/api/auth/forgot-password', { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email.value.trim() }) });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(r.error?.message || `Request failed (${res.status})`), { status: res.status });
      msg.replaceChildren(h('div', { class: 'alert ok small' }, r.message || 'If an account exists for this email, a reset link has been sent.',
        h('div', {}, 'Open the link in that email, choose a new password, then come back here to sign in. Check Spam too.')));
      submit.textContent = 'Sent';
    } catch (err) {
      msg.replaceChildren(h('div', { class: 'alert error small' }, err.status === 429 ? 'Too many requests. Please wait and try again later.' : err.message));
      submit.disabled = false; submit.textContent = 'Send reset link';
    }
  } },
  h('div', { class: 'brand' }, h('img', { src: '/assets/logo-mark-192.png', alt: '' }), h('div', { class: 'sub' }, 'Approx AI Admin'), h('h1', {}, 'Reset password')),
  h('label', { for: 'admin-reset-email' }, 'Admin email'), email, msg, submit,
  h('p', { class: 'note' }, h('a', { href: '/admin/login', 'data-nav': '' }, '← Back to administrator sign in')));
  root.replaceChildren(h('div', { class: 'adm-login' }, form));
  email.focus();
}

// ---------------- shell ----------------
function page(title, build, activeOverride) {
  document.title = `${title} · Approx AI Admin`;
  const active = activeOverride || location.pathname.replace(/\/$/, '') || '/admin';
  const shell = h('div', { class: 'adm-shell' });
  const closeNav = () => shell.classList.remove('nav-open');
  const side = h('aside', { class: 'adm-side' },
    h('div', { class: 'brand' }, h('img', { src: '/assets/logo-mark-192.png', alt: '' }), h('div', {}, 'Approx AI', h('small', {}, 'Admin'))),
    h('nav', { class: 'adm-nav', 'aria-label': 'Admin' }, NAV.map(([href, text, ic]) => h('a', { href, 'data-nav': '', class: active === href ? 'active' : '', onclick: closeNav }, icon(ic), text))),
    h('div', { class: 'me' }, h('div', {}, me.email), h('div', {}, me.role),
      h('button', { class: 'btn', onclick: logout }, icon('logout'), 'Sign out')));
  const main = h('main', { class: 'adm-main' }, h('div', { class: 'skeleton' }));
  shell.append(side, h('div', { class: 'adm-scrim', onclick: closeNav }),
    h('div', { class: 'adm-body' }, h('header', { class: 'adm-top' }, h('button', { class: 'icon-btn', 'aria-label': 'Menu', onclick: () => shell.classList.add('nav-open') }, icon('menu')), h('b', {}, title)), main));
  root.replaceChildren(shell);
  Promise.resolve(build(main)).catch((e) => { if (e.status !== 401) main.replaceChildren(h('div', { class: 'alert error' }, e.message)); });
}
async function logout() {
  try { await api('/api/admin/auth/logout', { method: 'POST', body: {} }); } catch { /* the session is gone either way */ }
  me = null; csrf = '';
  navigate('/admin/login', { replace: true });
}
const head = (title, ...extra) => h('div', { class: 'adm-head' }, h('h1', {}, title), ...extra);
const stat = (k, v, accent) => h('div', { class: `adm-stat${accent ? ' accent' : ''}` }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, num(v)));
const card = (title, ...kids) => h('section', { class: 'adm-card' }, h('h2', {}, ...[].concat(title)), ...kids);
const empty = (t) => h('div', { class: 'empty' }, t);

// ---------------- charts (inline SVG, real data only) ----------------
const SVG = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); el.append(...kids); return el; };
function barChart(rows, keys) {
  const W = 600; const H = 170; const pad = { l: 30, r: 6, t: 8, b: 20 };
  const max = Math.max(1, ...rows.flatMap((r) => keys.map((k) => r[k])));
  const bw = (W - pad.l - pad.r) / rows.length;
  const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `Daily ${keys.join(' and ')}, last ${rows.length} days` });
  for (const f of [0, 0.5, 1]) {
    const y = pad.t + (H - pad.t - pad.b) * (1 - f);
    svg.append(s('line', { class: 'grid', x1: pad.l, x2: W - pad.r, y1: y, y2: y }), s('text', { class: 'axis', x: 2, y: y + 3 }, String(Math.round(max * f))));
  }
  rows.forEach((r, i) => {
    keys.forEach((k, j) => {
      const hgt = ((H - pad.t - pad.b) * r[k]) / max;
      const w = (bw - 2) / keys.length;
      svg.append(s('rect', { class: j ? 'bar2' : 'bar', x: pad.l + i * bw + 1 + j * w, y: H - pad.b - hgt, width: Math.max(1, w - 1), height: hgt, rx: 1.5 }, s('title', {}, `${r.date}: ${r[k]} ${k}`)));
    });
    if ((rows.length - 1 - i) % 7 === 0) svg.append(s('text', { class: 'axis', x: pad.l + i * bw, y: H - 5 }, r.date.slice(5)));
  });
  return svg;
}
function hbars(items, { labelOf, valueOf, extra }) {
  if (!items.length) return empty('No data yet.');
  const max = Math.max(1, ...items.map(valueOf));
  return h('div', {}, items.map((x) => h('div', { class: 'hbar' }, h('span', {}, labelOf(x)),
    h('div', { class: 'track' }, (() => { const f = h('div', { class: 'fill' }); f.style.width = `${(100 * valueOf(x)) / max}%`; return f; })()), h('span', { class: 'n' }, extra ? extra(x) : num(valueOf(x))))));
}

// ---------------- dashboard ----------------
async function dashboard(main) {
  const o = await api('/api/admin/overview');
  const c = o.clients;
  const mt = await api('/api/admin/maintenance').catch(() => null);
  main.replaceChildren(
    head('Dashboard', h('span', { class: 'hint' }, `Live data · ${when(Date.now())}`)),
    mt ? h('a', { href: '/admin/maintenance', 'data-nav': '', class: `adm-maint-banner ${mt.maintenance.on ? 'on' : 'off'}`, id: 'adm-maint-banner' }, icon('tool'),
      mt.maintenance.on ? ` Maintenance Mode is ON since ${when(mt.maintenance.since)} — users see the maintenance page.` : ' Maintenance Mode is OFF — the app is open to users.') : null,
    h('div', { class: 'adm-grid' }, stat('Total clients', c.total, true), stat('Active (30 days)', c.active_30d), stat('New (7 days)', c.new_7d), stat('Online now', c.online_now),
      stat('Verified', c.verified), stat('Unverified', c.unverified), stat('Pending approval', c.pending), stat('Suspended', c.suspended)),
    h('div', { class: 'adm-grid' }, stat('Requests total', o.requests.total, true), stat('Requests today', o.requests.today), stat('Requests this month', o.requests.month),
      h('div', { class: 'adm-stat' }, h('div', { class: 'k' }, 'Storage'), h('div', { class: 'v' }, bytes(o.storage.bytes)), h('div', { class: 'k' }, `${num(o.storage.files)} file${o.storage.files === 1 ? '' : 's'}`))),
    card(['Last 30 days'], barChart(o.daily, ['requests', 'signups']), h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'sw1' }), 'Model requests'), h('span', {}, h('i', { class: 'sw2' }), 'Sign-ups'))),
    h('div', { class: 'adm-cols adm-section' },
      card(['Model usage', h('span', { class: 'muted' }, 'this month')], hbars(o.model_usage_month, { labelOf: (x) => x.model_id, valueOf: (x) => x.requests })),
      card(['Users by country', h('span', { class: 'muted' }, 'from sign-in edge data')], hbars(o.countries, { labelOf: (x) => countryName(x.country), valueOf: (x) => x.users, extra: (x) => `${num(x.users)} · ${x.percent}%` }))),
    h('p', { class: 'hint small muted' }, `Active = ${o.definitions.active_30d}. Online = ${o.definitions.online_now}. Country comes from the hosting edge at sign-in; "Unknown" when it was not available.`),
    me.role === 'superadmin' ? await approvalSetting() : null);
}
async function approvalSetting() {
  const r = await api('/api/admin/platform-settings');
  const box = h('input', { type: 'checkbox', checked: r.require_approval, onchange: async (e) => {
    try { const x = await api('/api/admin/platform-settings', { method: 'PUT', body: { require_approval: e.target.checked } }); toast(x.require_approval ? 'New sign-ups now need approval' : 'New sign-ups are approved automatically'); }
    catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
  } });
  return card(['Platform'], h('label', { class: 'check-row' }, box, h('span', {}, 'Require admin approval for new sign-ups')));
}

// ---------------- maintenance ----------------
// Server-controlled: the switch calls PUT /api/admin/maintenance; the server stores the state, gates the client API with
// 503 and, only when "Notify users by email" is ticked and the recipient count confirmed, queues one email per eligible user per ON/OFF event. Counts shown are the server's delivery records.
let maintTimer = null;
async function maintenanceAdminPage(main) {
  clearTimeout(maintTimer);
  let st = await api('/api/admin/maintenance');
  const draw = () => {
    const m = st.maintenance; const on = m.on;
    const msg = h('textarea', { class: 'input', id: 'mt-message', rows: 3, maxlength: 2000, placeholder: 'Optional note for users (shown on the page and in the email)' }, on ? m.message || '' : '');
    const ret = h('input', { class: 'input', id: 'mt-return', maxlength: 120, placeholder: 'Optional, e.g. "about 2 hours" or "by 18:00 PKT"', value: on ? m.return_window || '' : '' });
    const upd = h('textarea', { class: 'input', id: 'mt-updates', rows: 4, maxlength: 1500, placeholder: 'Only updates that are deployed and verified, one per line' });
    // "Notify users by email" is OFF by default: switching without it queues no notice at all. With it, the server's own
    // recipient count is shown and must be confirmed (the PUT carries that count; the server rejects a stale one).
    const notify = h('input', { type: 'checkbox', id: 'mt-notify' });
    const label = () => (on ? 'Turn OFF (reopen)' : 'Turn ON') + (notify.checked ? ' and notify users' : ' (no emails)');
    const switchBtn = h('button', { class: `btn ${on ? 'primary' : 'danger'}`, id: on ? 'mt-off' : 'mt-on', onclick: async () => {
      const what = on ? 'The app opens to everyone immediately.' : 'Users will see the maintenance page and the app API answers 503 (admins keep access).';
      let body = on ? { on: false, message: msg.value, updates: upd.value } : { on: true, message: msg.value, return_window: ret.value };
      if (notify.checked) {
        let rc; try { rc = await api('/api/admin/maintenance/recipients'); } catch (e) { toast(e.message); return; }
        const n = rc.eligible;
        const ok = await confirmDialog(`${on ? 'Turn OFF' : 'Turn ON'} and email ${n} user${n === 1 ? '' : 's'}?`,
          `${what} ${n} user${n === 1 ? '' : 's'} will each be emailed once ${on ? 'that Approx AI is live again' : 'about the maintenance'}. ${rc.skipped} account${rc.skipped === 1 ? ' is' : 's are'} skipped (unverified, suspended or pending).${rc.mail_configured ? '' : ' No email provider is configured, so the notices will be recorded as blocked.'}`,
          `${on ? 'Turn OFF' : 'Turn ON'} and email ${n} user${n === 1 ? '' : 's'}`, !on);
        if (!ok) return;
        body = { ...body, notify: true, confirm_recipients: n };
      } else {
        const ok = await confirmDialog(on ? 'Turn Maintenance Mode OFF?' : 'Turn Maintenance Mode ON?', `${what} No emails will be sent or queued.`, label(), !on);
        if (!ok) return;
        body = { ...body, notify: false };
      }
      switchBtn.disabled = true;
      try { st = await api('/api/admin/maintenance', { method: 'PUT', body }); toast(st.maintenance.on ? 'Maintenance Mode is ON' : 'Maintenance Mode is OFF'); }
      catch (e) { toast(e.message); st = await api('/api/admin/maintenance').catch(() => st); }   // refused (count changed / another request won): show the real state
      draw(); keepDelivering();
    } }, icon('tool'), h('span', { id: 'mt-switch-label' }, label()));
    notify.onchange = () => { switchBtn.querySelector('#mt-switch-label').textContent = label(); };
    const notifyRow = h('label', { class: 'field mt-notify-row' }, notify,
      h('span', {}, 'Notify users by email'), h('span', { class: 'small muted' }, '(off: no emails are sent or queued)'));
    main.replaceChildren(
      head('Maintenance', h('span', { class: `pill ${on ? 'suspended' : 'approved'}`, id: 'mt-state' }, on ? 'ON' : 'OFF')),
      card(['Maintenance Mode'],
        h('p', {}, on ? `ON since ${when(m.since)}. Everyone using the app sees the maintenance page and the client API answers 503 (your own app session too). This dashboard and health checks keep working.` : 'OFF. The app is open to users.'),
        h('p', { class: 'small muted', id: 'mt-mail' }, `Email: ${st.mail.transport}${st.mail.from_domain ? ` · sender domain ${st.mail.from_domain}` : ''} · ${st.mail.configured ? 'configured' : 'NOT configured'} · email verification ${st.mail.supabase_sync ? 'refreshed from Supabase at each notice' : 'from sign-ins only (SUPABASE_SECRET_KEY not set)'}`),
        st.mail.configured ? null : h('div', { class: 'alert warn', id: 'mt-no-mail' }, `No email provider is configured on the server (MAIL_TRANSPORT is "${st.mail.transport}"), so notices cannot be delivered. They are recorded as blocked and can be sent later with “Retry”.`),
        on ? null : h('label', { class: 'field' }, h('span', {}, 'Expected return (optional)'), ret),
        h('label', { class: 'field' }, h('span', {}, 'Note for users (optional)'), msg),
        on ? h('label', { class: 'field' }, h('span', {}, 'What is new (for the “live again” email, optional)'), upd) : null,
        notifyRow,
        switchBtn),
      card(['Notification reports'], h('p', { class: 'small muted' }, '“Accepted” means the mail provider accepted the message and returned a message id. It is not proof of inbox delivery — SMTP gives no delivery confirmation, so “Delivered” is not tracked.'),
        st.events.length ? h('div', { class: 'mt-events' }, st.events.map(eventCard)) : empty('No maintenance notices yet.')),
      testCard());
  };
  const eventCard = (e) => h('div', { class: 'mt-event', 'data-event': e.id, 'data-kind': e.kind },
    h('div', {}, h('b', {}, e.kind === 'start' ? 'Maintenance notice' : '“Live again” notice'), h('span', { class: 'meta' }, ` · ${when(e.created_at)}${e.finished_at ? ' · finished' : ' · in progress'}`)),
    h('div', { class: 'adm-grid' }, stat('Registered users', e.registered_users), stat('Eligible', e.eligible, true), stat('Queued', e.queued), stat('Accepted by provider', e.accepted),
      h('div', { class: 'adm-stat' }, h('div', { class: 'k' }, 'Delivered'), h('div', { class: 'v' }, e.delivered == null ? 'not tracked' : num(e.delivered))),
      stat('Retrying', e.retrying), stat('Failed', e.failed), stat('Blocked or held', e.blocked), stat('Skipped', e.skipped)),
    e.verification_synced != null ? h('p', { class: 'small muted' }, `Email verification refreshed from Supabase: ${e.verification_synced} account(s) updated.`) : null,
    e.reasons.length ? h('p', { class: 'small muted' }, 'Reasons: ', e.reasons.map((r) => `${r.status} · ${r.reason}: ${r.n}`).join(' · ')) : null,
    e.recent_failures.length ? h('ul', { class: 'feed small' }, e.recent_failures.map((f) => h('li', {}, `${f.to} — ${f.error} (${f.attempts} attempt${f.attempts === 1 ? '' : 's'})`))) : null,
    e.reasons.some((r) => r.reason === 'held_until_admin_sends') ? h('p', { class: 'alert warn small', 'data-held': '' }, 'This notice was created by the emergency switch and has not been emailed to users. Press “Retry failed / blocked” only when you want users to receive it.') : null,
    e.failed || e.blocked ? h('button', { class: 'btn small', onclick: async () => { try { st = await api(`/api/admin/maintenance/events/${e.id}/retry`, { method: 'POST' }); toast('Retrying'); draw(); keepDelivering(); } catch (err) { toast(err.message); } } }, icon('refresh'), 'Retry failed / blocked') : null);
  const testCard = () => {
    const to = h('input', { class: 'input', id: 'mt-test-to', type: 'email', placeholder: me?.email || 'you@example.com', value: me?.email || '' });
    const out = h('div', { id: 'mt-test-result' });
    return card(['Send a test email'], h('p', { class: 'small muted' }, 'Sends one test message through the configured provider and shows its exact answer.'),
      h('div', { class: 'row-gap' }, to, h('button', { class: 'btn', id: 'mt-test-send', onclick: async (ev) => {
        ev.target.disabled = true;
        try { const r = await api('/api/admin/maintenance/test-email', { method: 'POST', body: { to: to.value } });
          out.replaceChildren(h('div', { class: `alert ${r.accepted ? 'info' : 'warn'}` }, `${r.accepted ? 'Accepted' : 'Not accepted'} · ${r.status}${r.message_id ? ` · message id ${r.message_id}` : ''} · ${r.explanation}${r.provider_response && !r.accepted ? '' : r.provider_response ? ` · ${r.provider_response}` : ''}`)); }
        catch (e) { out.replaceChildren(h('div', { class: 'alert warn' }, e.message)); }
        ev.target.disabled = false;
      } }, icon('mail'), 'Send test')), out);
  };
  // The server also delivers in the background; this page additionally moves the queue while it is open.
  const keepDelivering = () => {
    clearTimeout(maintTimer);
    if (!st.events.some((e) => e.queued > 0) || !document.body.contains(main)) return;
    maintTimer = setTimeout(async () => { try { st = await api('/api/admin/maintenance/deliver', { method: 'POST' }); draw(); } catch { /* next tick */ } keepDelivering(); }, 3000);
  };
  draw(); keepDelivering();
}

// ---------------- clients ----------------
const STATUSES = ['pending', 'approved', 'suspended', 'rejected', 'disabled'];
async function clientsPage(main) {
  const sp = new URLSearchParams(location.search);
  const q = h('input', { class: 'input search', type: 'search', placeholder: 'Search name, email or ID', value: sp.get('q') || '', 'aria-label': 'Search clients' });
  const sel = (name, labelText, opts) => h('select', { class: 'input', 'aria-label': labelText, 'data-k': name }, h('option', { value: '' }, labelText), opts.map(([v, t]) => h('option', { value: v, selected: sp.get(name) === v }, t)));
  const models = (await api('/api/admin/models-overview')).models;
  const fStatus = sel('status', 'All statuses', STATUSES.map((x) => [x, x[0].toUpperCase() + x.slice(1)]));
  const fVer = sel('verified', 'Verified: any', [['yes', 'Verified'], ['no', 'Unverified']]);
  const fPlan = sel('plan', 'All plans', [['free', 'Free'], ['pro', 'Pro'], ['enterprise', 'Enterprise']]);
  const fModel = sel('model', 'Model access: any', models.map((m) => [m.id, `Enabled: ${m.name}`]));
  const fCountry = h('select', { class: 'input', 'aria-label': 'Country', 'data-k': 'country' }, h('option', { value: '' }, 'All countries'));
  const fSort = sel('sort', 'Sort: newest', [['oldest', 'Oldest'], ['last_login', 'Last login'], ['usage', 'Highest usage']]);
  const table = h('div', {}, h('div', { class: 'skeleton' }));
  let offset = 0;
  const load = async () => {
    const p = new URLSearchParams();
    if (q.value.trim()) p.set('q', q.value.trim());
    for (const el of [fStatus, fVer, fPlan, fModel, fCountry, fSort]) if (el.value) p.set(el.dataset.k, el.value);
    history.replaceState(null, '', `/admin/clients${p.toString() ? '?' + p : ''}`);
    p.set('offset', offset); p.set('limit', 25);
    const r = await api(`/api/admin/clients?${p}`);
    if (fCountry.options.length === 1) for (const c of r.countries) fCountry.append(h('option', { value: c.country, selected: sp.get('country') === c.country }, `${countryName(c.country)} · ${c.users}`));
    table.replaceChildren(r.clients.length ? h('div', { class: 'adm-table-wrap' }, h('table', { class: 'adm-table' },
      h('thead', {}, h('tr', {}, ['Client', 'ID', 'Status', 'Approval', 'Verified', 'Registered', 'Last login', 'Country', 'Requests', 'Plan'].map((x) => h('th', {}, x)))),
      h('tbody', {}, r.clients.map((c) => h('tr', { tabindex: 0, onclick: () => navigate(`/admin/clients/${c.id}`), onkeydown: (e) => { if (e.key === 'Enter') navigate(`/admin/clients/${c.id}`); } },
        h('td', { class: 'who', 'data-label': 'Client' }, h('b', {}, c.name || '—'), h('span', {}, c.email)),
        h('td', { class: 'id', 'data-label': 'ID' }, c.id),
        h('td', { 'data-label': 'Account' }, pill(c.account_status, c.account_status === 'active' ? 'approved' : 'disabled')),
        h('td', { 'data-label': 'Approval' }, pill(c.approval_status)),
        h('td', { 'data-label': 'Verified' }, pill(c.email_verified ? 'yes' : 'no')),
        h('td', { 'data-label': 'Registered' }, day(c.created_at)),
        h('td', { 'data-label': 'Last login' }, when(c.last_login_at)),
        h('td', { 'data-label': 'Country' }, countryName(c.country)),
        h('td', { 'data-label': 'Requests' }, num(c.requests)),
        h('td', { 'data-label': 'Plan' }, c.plan)))))) : empty('No clients match these filters.'),
    h('div', { class: 'pager' }, h('span', {}, `${num(r.total)} client${r.total === 1 ? '' : 's'}${r.total ? ` · showing ${offset + 1}–${offset + r.clients.length}` : ''}`),
      h('div', { class: 'actions' }, h('button', { class: 'btn', disabled: offset === 0, onclick: () => { offset = Math.max(0, offset - 25); load(); } }, 'Previous'),
        h('button', { class: 'btn', disabled: !r.has_more, onclick: () => { offset += 25; load(); } }, 'Next'))));
  };
  let t;
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { offset = 0; load(); }, 250); });
  for (const el of [fStatus, fVer, fPlan, fModel, fCountry, fSort]) el.addEventListener('change', () => { offset = 0; load(); });
  main.replaceChildren(head('Clients'), h('div', { class: 'adm-filters' }, q, fStatus, fVer, fPlan, fModel, fCountry, fSort), table);
  await load();
}

const ACTIONS = {
  pending: [['approved', 'Approve', 'primary'], ['rejected', 'Reject', 'danger']],
  approved: [['suspended', 'Suspend', 'danger'], ['disabled', 'Disable', 'danger']],
  suspended: [['approved', 'Reactivate', 'primary'], ['disabled', 'Disable', 'danger']],
  rejected: [['approved', 'Approve', 'primary'], ['pending', 'Back to pending', '']],
  disabled: [['approved', 'Restore', 'primary']],
};
async function clientPage(main, id) {
  const d = await api(`/api/admin/clients/${encodeURIComponent(id)}`);
  const c = d.client; const u = d.usage; const q = u.quota;
  const reload = () => clientPage(main, id);
  const setStatus = async (st, text, danger) => {
    const blocking = ['suspended', 'rejected', 'disabled'].includes(st);
    let reason = null;
    if (blocking) { reason = await promptDialog(`${text} ${c.email}?`, 'Reason (required · recorded in the audit log)', ''); if (reason === null) return; }
    else if (!(await confirmDialog(`${text} ${c.email}?`, 'This takes effect immediately.', text, danger))) return;
    try { await api(`/api/admin/clients/${c.id}/status`, { method: 'POST', body: { status: st, reason: reason || undefined } }); toast(`${text}: done`); reload(); } catch (e) { toast(e.message); }
  };
  const isAdminTarget = c.role !== 'user';
  const canAct = c.id !== me.id && (!isAdminTarget || me.role === 'superadmin');
  const plan = h('select', { class: 'input auto', 'aria-label': 'Plan', disabled: !canAct, onchange: async (e) => {
    try { await api(`/api/admin/clients/${c.id}`, { method: 'PATCH', body: { plan: e.target.value } }); toast('Plan updated'); reload(); } catch (err) { toast(err.message); reload(); }
  } }, ['free', 'pro', 'enterprise'].map((p) => h('option', { value: p, selected: c.plan === p }, p)));
  const modelRows = d.access.models.map((m) => h('div', { class: 'model-row' },
    h('div', { class: 'grow' }, h('b', {}, m.name), h('div', { class: 'small muted' }, `${m.id} · tier ${m.tier}`)),
    pill(m.available ? 'enabled' : 'restricted'),
    h('select', { class: 'input', 'aria-label': `Access to ${m.name}`, disabled: !canAct, onchange: async (e) => {
      try { const r = await api(`/api/admin/clients/${c.id}/models/${m.id}`, { method: 'PUT', body: { access: e.target.value } }); toast(`${m.name}: ${r.access} (${r.available ? 'available' : 'not available'})`); reload(); }
      catch (err) { toast(err.message); reload(); }
    } }, [['default', 'Plan default'], ['enabled', 'Enabled'], ['restricted', 'Restricted']].map(([v, t]) => h('option', { value: v, selected: m.override === v }, t)))));
  const lim = d.limits || {};
  const field = (name, text, value, ph) => { const i = h('input', { class: 'input', type: 'number', min: 0, step: 1, name, value: value ?? '', placeholder: ph, disabled: !canAct }); return [i, h('label', {}, text, i)]; };
  const [win, fWin] = field('window_limit', `Requests per ${d.defaults.window_minutes} min`, lim.window_limit, `default ${d.defaults.window_limit}`);
  const [cyc, fCyc] = field('cycle_limit', `Requests per ${d.defaults.cycle_days} days`, lim.cycle_limit, d.defaults.cycle_limit ? `default ${d.defaults.cycle_limit}` : 'default: unlimited');
  const perModel = d.access.models.map((m) => field(`m_${m.id}`, `${m.name} per ${d.defaults.cycle_days} days`, lim.model_limits?.[m.id], 'no model limit'));
  const saveLimits = h('button', { class: 'btn primary', disabled: !canAct, onclick: async () => {
    const model_limits = {}; d.access.models.forEach((m, i) => { if (perModel[i][0].value !== '') model_limits[m.id] = perModel[i][0].value; });
    try { await api(`/api/admin/clients/${c.id}/limits`, { method: 'PUT', body: { window_limit: win.value, cycle_limit: cyc.value, model_limits } }); toast('Quota saved'); reload(); } catch (e) { toast(e.message); }
  } }, 'Save limits');
  const tokens = (u.tokens.tokens_in || 0) + (u.tokens.tokens_out || 0);
  main.replaceChildren(
    h('p', {}, h('a', { href: '/admin/clients', 'data-nav': '' }, '← All clients')),
    head(c.name || c.email, pill(c.approval_status)),
    !canAct ? h('div', { class: 'alert warn small adm-section' }, c.id === me.id ? 'This is your own account; it cannot be changed here.' : 'Only a superadmin can change another administrator.') : null,
    h('div', { class: 'adm-cols adm-section' },
      card(['Account'], h('dl', { class: 'kv' },
        h('dt', {}, 'ID'), h('dd', { class: 'id' }, c.id), h('dt', {}, 'Name'), h('dd', {}, c.name || '—'), h('dt', {}, 'Email'), h('dd', {}, c.email),
        h('dt', {}, 'Role'), h('dd', {}, c.role), h('dt', {}, 'Verification'), h('dd', {}, pill(c.email_verified ? 'yes' : 'no'), ' ', c.email_verified ? 'verified' : 'not verified'),
        h('dt', {}, 'Account status'), h('dd', {}, c.account_status), h('dt', {}, 'Approval'), h('dd', {}, c.approval_status, c.approval_reason ? ` — ${c.approval_reason}` : ''),
        h('dt', {}, 'Registered'), h('dd', {}, when(c.created_at)), h('dt', {}, 'Last login'), h('dd', {}, when(c.last_login_at)),
        h('dt', {}, 'Last activity'), h('dd', {}, when(c.last_activity_at)), h('dt', {}, 'Active sessions'), h('dd', {}, num(c.active_sessions)),
        h('dt', {}, 'Country'), h('dd', {}, countryName(c.country)), h('dt', {}, 'Plan'), h('dd', {}, plan))),
      card(['Actions'], h('div', { class: 'actions' }, canAct ? (ACTIONS[c.approval_status] || []).map(([st, text, cls]) => h('button', { class: `btn ${cls}`, onclick: () => setStatus(st, text, cls === 'danger') }, text)) : h('span', { class: 'muted small' }, 'No actions available.')),
        h('p', { class: 'small muted' }, 'Status changes are enforced by the server on the client’s next request. Suspending, rejecting or disabling also signs the client out everywhere.'))),
    h('div', { class: 'adm-cols adm-section' },
      card(['Usage'], h('div', { class: 'adm-grid' }, stat('Requests total', u.requests.total, true), stat('Today', u.requests.today), stat('This month', u.requests.month), stat('Tokens', tokens)),
        h('dl', { class: 'kv' }, h('dt', {}, `Window (${q.window.minutes} min)`), h('dd', {}, `${num(q.window.used)} / ${num(q.window.limit)} · ${num(q.window.remaining)} remaining`),
          h('dt', {}, `Cycle (${q.cycle.days} days)`), h('dd', {}, q.cycle.limit ? `${num(q.cycle.used)} / ${num(q.cycle.limit)} · ${num(Math.max(0, q.cycle.limit - q.cycle.used))} remaining` : `${num(q.cycle.used)} used · no cycle limit`),
          h('dt', {}, 'Custom limits'), h('dd', {}, q.custom_limits ? 'yes' : 'no (platform defaults)')),
        h('h2', { class: 'sub-h' }, 'By model'), hbars(u.by_model, { labelOf: (x) => x.model_id, valueOf: (x) => x.requests })),
      card(['Access'], h('dl', { class: 'kv' }, h('dt', {}, 'API access'), h('dd', {}, `${d.access.api_access} (${num(d.access.api_keys_active)} active keys)`),
        h('dt', {}, 'Tool permissions'), h('dd', {}, d.access.permissions_mode)), h('h2', { class: 'sub-h' }, 'Model permissions'), ...modelRows)),
    card(['Quota limits', h('span', { class: 'muted' }, 'empty = platform default')], h('div', { class: 'limits' }, fWin, fCyc, ...perModel.map((x) => x[1])), h('div', { class: 'actions spaced' }, saveLimits)),
    card(['Recent activity'], d.activity.length ? h('ul', { class: 'feed' }, d.activity.map((a) => h('li', {}, h('time', {}, when(a.created_at)), h('div', {}, h('span', { class: 'ev' }, label(a.action)), a.by_admin ? h('span', { class: 'meta' }, ' · by an administrator') : null)))) : empty('No activity recorded.')));
}

// ---------------- usage ----------------
async function usagePage(main) {
  const u = await api('/api/admin/usage');
  main.replaceChildren(head('Usage', h('span', { class: 'hint' }, 'This month')),
    h('div', { class: 'adm-grid' }, stat('Input tokens', u.tokens_month.tokens_in, true), stat('Output tokens', u.tokens_month.tokens_out), stat('Clients with custom limits', u.custom_limits)),
    h('div', { class: 'adm-cols adm-section' },
      card(['Requests by model'], hbars(u.by_model_month, { labelOf: (x) => x.model_id, valueOf: (x) => x.requests, extra: (x) => `${num(x.requests)} · ${num(x.clients)} clients` })),
      card(['Requests by mode'], hbars(u.by_mode_month, { labelOf: (x) => x.mode, valueOf: (x) => x.requests }))),
    card(['Top clients'], u.top_clients_month.length ? h('ul', { class: 'feed' }, u.top_clients_month.map((x) => h('li', {}, h('span', {}, `${num(x.requests)} requests`), h('a', { href: `/admin/clients/${x.user_id}`, 'data-nav': '' }, x.email)))) : empty('No requests this month.')),
    card(['Platform defaults'], h('dl', { class: 'kv' }, h('dt', {}, 'Window'), h('dd', {}, `${num(u.defaults.window_limit)} requests / ${u.defaults.window_minutes} min`),
      h('dt', {}, 'Cycle'), h('dd', {}, u.defaults.cycle_limit ? `${num(u.defaults.cycle_limit)} / ${u.defaults.cycle_days} days` : `no limit (${u.defaults.cycle_days}-day cycle)`))));
}

// ---------------- connectors: turn each on/off for everyone; see what the server still needs (names only) ----------------
const CHECK_TXT = { ok: 'verified with the provider (pre-sign-in)', error: 'REJECTED by the provider — fix the OAuth app', setup_required: 'credentials missing', needs_sign_in: 'provider only confirms at first sign-in', token: 'per-person token', unreachable: 'provider unreachable', unknown: 'unclear answer' };
async function connectorsPage(main) {
  const r = await api('/api/admin/connectors');
  const verify = h('button', { class: 'btn small', onclick: async () => {
    verify.disabled = true; verify.textContent = 'Checking with providers…';
    try { const x = await api('/api/admin/connectors/verify-setup', { method: 'POST' }); for (const c of r.connectors) c.setup_check = x.checks[c.id] || null; draw();
      const v = Object.values(x.checks); toast(`${v.filter((k) => k.result === 'ok').length} verified · ${v.filter((k) => k.result === 'error').length} rejected · ${v.filter((k) => k.result === 'setup_required').length} need credentials`, 5000); }
    catch (e) { toast(e.message); }
    verify.disabled = false; verify.textContent = 'Verify server setup';
  } }, 'Verify server setup');
  const q = h('input', { type: 'search', class: 'input search', placeholder: 'Search connectors', 'aria-label': 'Search connectors' });
  const body = h('tbody');
  const draw = () => {
    const t = q.value.trim().toLowerCase();
    body.replaceChildren(...r.connectors.filter((c) => !t || `${c.name} ${c.category} ${c.provider || ''}`.toLowerCase().includes(t)).map((c) => h('tr', { class: 'static' },
      h('td', { class: 'who', 'data-label': 'Connector' }, h('b', {}, c.name), h('span', {}, `${c.category} · ${c.tools} tool${c.tools === 1 ? '' : 's'} · ${c.auth === 'token' ? 'user token' : 'OAuth'}`)),
      h('td', { 'data-label': 'Enabled' }, h('input', { type: 'checkbox', checked: c.enabled, 'aria-label': `${c.name} enabled`, onchange: async (e) => {
        const on = e.target.checked;
        if (!on && c.accounts && !(await confirmDialog(`Turn off ${c.name}?`, `${c.accounts} account${c.accounts === 1 ? '' : 's'} stay connected but Approx stops using ${c.name} in every conversation until you turn it back on.`, 'Turn off', true))) { e.target.checked = true; return; }
        try { await api(`/api/admin/connectors/${c.id}`, { method: 'PUT', body: { enabled: on } }); c.enabled = on; toast(`${c.name} ${on ? 'turned on' : 'turned off'}`); }
        catch (err) { e.target.checked = !on; toast(err.message); }
      } })),
      h('td', { 'data-label': 'Server setup' }, c.configured ? pill('ready', 'approved') : pill('needs setup', 'pending'),
        c.missing.length ? h('div', { class: 'small muted' }, `Missing: ${c.missing.join(', ')}`) : null,
        c.redirect_uri && !c.configured ? h('details', { class: 'small muted' }, h('summary', {}, 'Redirect URI'), h('code', { class: 'wrap' }, c.redirect_uri)) : null,
        c.console && !c.configured ? h('div', { class: 'small' }, h('a', { href: c.console, target: '_blank', rel: 'noopener' }, `${c.provider} console`)) : null,
        c.setup_check ? h('div', { class: 'small muted', title: c.setup_check.detail || '' }, `Check: ${CHECK_TXT[c.setup_check.result] || c.setup_check.result}`) : null),
      h('td', { 'data-label': 'Accounts' }, `${num(c.accounts_connected)} connected${c.accounts > c.accounts_connected ? ` · ${num(c.accounts - c.accounts_connected)} need reconnect` : ''}`),
)));
  };
  q.addEventListener('input', draw); draw();
  const ready = r.connectors.filter((c) => c.configured).length;
  main.replaceChildren(...[head('Connectors'),
    !r.encryption_ready ? h('div', { class: 'alert error small' }, 'APPROX_CONNECTOR_KEY is not set: nobody can connect anything until it is added.') : null,
    card([`${r.connectors.length} connectors`, h('span', { class: 'muted' }, `${ready} ready on this server · ${r.connectors.filter((c) => !c.enabled).length} turned off`)], verify, q,
      h('div', { class: 'adm-table-wrap' }, h('table', { class: 'adm-table' }, h('thead', {}, h('tr', {}, ['Connector', 'Enabled', 'Server setup', 'Accounts'].map((x) => h('th', {}, x)))), body)),
      h('p', { class: 'small muted' }, 'A connector needing setup cannot be connected until its OAuth app credentials are added to the server environment (variable names shown; values are never displayed). Turning one off hides it from people who have not connected it and stops its use everywhere immediately.')),
    mcpPolicyCard()].filter(Boolean));
}
// MCP servers (MCP Universe + custom): open to everyone, only approved ones, or off; plus a block list. Enforced on the
// server at connect time, at every tool refresh and before every chat use. Entries: registry names (com.example/mcp) or hosts.
function mcpPolicyCard() {
  const box = h('div', {}, h('div', { class: 'skeleton' }));
  api('/api/admin/mcp-policy').then((r) => {
    const p = r.policy;
    const mode = h('select', { class: 'input', 'aria-label': 'MCP policy' }, [['open', 'Open — people can connect any MCP server'], ['approved_only', 'Approved only — just the servers listed below'], ['off', 'Off — no MCP servers']].map(([v, l]) => h('option', { value: v, selected: p.mode === v || undefined }, l)));
    const ta = (v, label) => h('textarea', { class: 'input', rows: '4', 'aria-label': label, placeholder: 'com.notion/mcp\nmcp.example.com' }, v.join('\n'));
    const approved = ta(p.approved, 'Approved servers'); const blocked = ta(p.blocked, 'Blocked servers');
    const lines = (t) => t.value.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
    const save = h('button', { class: 'btn primary', onclick: async () => {
      save.disabled = true;
      try { const x = await api('/api/admin/mcp-policy', { method: 'PUT', body: { mode: mode.value, approved: lines(approved), blocked: lines(blocked) } }); approved.value = x.policy.approved.join('\n'); blocked.value = x.policy.blocked.join('\n'); toast('MCP policy saved'); }
      catch (e) { toast(e.message); }
      save.disabled = false;
    } }, 'Save MCP policy');
    box.replaceChildren(h('label', { class: 'small' }, 'Who can connect MCP servers', mode),
      h('label', { class: 'small' }, 'Approved (used when the policy is Approved only) — registry names or hosts, one per line', approved),
      h('label', { class: 'small' }, 'Blocked (always refused, also for servers already connected)', blocked),
      h('div', { class: 'row' }, save),
      h('p', { class: 'small muted' }, `${num(r.connected_servers)} MCP servers connected across all accounts. Every MCP tool asks the person before it runs unless they chose Always allow; blocking a server stops its use immediately.`));
  }).catch((e) => box.replaceChildren(h('div', { class: 'alert error small' }, e.message)));
  return card(['MCP servers', h('span', { class: 'muted' }, 'MCP Universe and custom servers')], box);
}

// ---------------- models (access overview + lifecycle / registry / compute) ----------------
async function modelsPage(main) {
  const o = await api('/api/admin/models-overview');
  const isSuper = me.role === 'superadmin';
  const lifeBox = h('div', {}, h('div', { class: 'skeleton' }));
  const healthBox = h('div', {});
  const routerBox = h('div', {}, h('div', { class: 'skeleton' }));
  const registryBox = h('div', {}, h('div', { class: 'skeleton' }));
  const statusCls = (st) => (st === 'online' ? 'approved' : st === 'failed' ? 'restricted' : st === 'offline' ? 'disabled' : 'pending');
  const rows = o.models.map((m) => h('tr', { class: 'static' },
    h('td', { class: 'who', 'data-label': 'Model' }, h('b', {}, m.name), h('span', {}, `${m.id} · ${m.role || ''}`)),
    h('td', { 'data-label': 'Status' }, pill(m.status, statusCls(m.status)), m.simulator ? h('div', { class: 'small muted' }, 'simulator') : null),
    h('td', { 'data-label': 'Version' }, m.version ? `v${m.version}` : '—'),
    h('td', { 'data-label': 'Access' }, m.access || m.tier, m.private ? h('div', { class: 'small muted' }, 'private · admin-granted') : null),
    h('td', { 'data-label': 'Available' }, isSuper ? h('input', { type: 'checkbox', checked: m.available, 'aria-label': `${m.name} available`, onchange: async (e) => {
      try { await api(`/api/admin/models/${m.id}/availability`, { method: 'PUT', body: { available: e.target.checked } }); toast(`${m.name} ${e.target.checked ? 'enabled' : 'disabled'}`); }
      catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
    } }) : (m.available ? 'yes' : 'no')),
    h('td', { 'data-label': 'Requests (month)' }, num(m.requests_month)),
    h('td', { 'data-label': 'Failed (24h / month)' }, `${num(m.failed_24h)} / ${num(m.failed_month)}`),
    h('td', { 'data-label': 'Health' }, h('button', { class: 'btn', onclick: async () => {
      healthBox.replaceChildren(h('div', { class: 'skeleton' }));
      try {
        const hh = await api(`/api/admin/models/${m.id}/health`);
        const f = await api(`/api/admin/models/${m.id}/failures`);
        healthBox.replaceChildren(card([`${m.name} health`], h('dl', { class: 'kv' },
          h('dt', {}, 'Status'), h('dd', {}, pill(hh.status, statusCls(hh.status)), ' ', hh.reason || ''),
          h('dt', {}, 'Inference server'), h('dd', {}, hh.upstream.configured === false ? 'not configured' : `${hh.upstream.reachable ? 'reachable' : 'unreachable'}${hh.upstream.serving ? ` · serving ${JSON.stringify(hh.upstream.serving)}` : ''}${hh.upstream.error ? ` · ${hh.upstream.error}` : ''}`),
          h('dt', {}, 'Lifecycle'), h('dd', {}, hh.lifecycle ? `${hh.lifecycle.state}${hh.lifecycle.version ? ' v' + hh.lifecycle.version : ''}` : '—'),
          h('dt', {}, 'Smoke test'), h('dd', {}, hh.smoke_test)),
        h('h2', { class: 'sub-h' }, 'Recent failed requests'),
        f.failures.length ? h('ul', { class: 'feed' }, f.failures.slice(0, 20).map((x) => h('li', {}, h('time', {}, when(x.created_at)), h('div', {}, h('span', { class: 'ev' }, x.code), ` · ${x.email || 'unknown'} · ${x.source || ''}`)))) : empty('No failed requests.')));
      } catch (e) { healthBox.replaceChildren(h('div', { class: 'alert error small' }, e.message)); }
    } }, 'Check'))));
  const grants = await api('/api/admin/models/fab-500x/grants').catch(() => ({ grants: [] }));
  main.replaceChildren(head('Models'),
    card(['Models', h('span', { class: 'muted' }, 'status comes from live serving evidence')], h('div', { class: 'adm-table-wrap' }, h('table', { class: 'adm-table' },
      h('thead', {}, h('tr', {}, ['Model', 'Status', 'Version', 'Access', 'Available', 'Requests (month)', 'Failed (24h / month)', 'Health'].map((x) => h('th', {}, x)))), h('tbody', {}, rows))),
      h('p', { class: 'small muted' }, 'Only "online" models can be selected by clients. Disabling a model refuses it for everyone immediately. Per-client access is set on each client’s page.')),
    healthBox,
    card(['FAB 500X private access', h('span', { class: 'muted' }, 'explicit grants only — no role bypass')],
      grants.grants.filter((g) => g.access === 'grant').length ? h('ul', { class: 'feed' }, grants.grants.filter((g) => g.access === 'grant').map((g) => h('li', {}, h('time', {}, when(g.created_at)),
        h('div', {}, h('a', { href: `/admin/clients/${g.user_id}`, 'data-nav': '' }, g.email), h('span', { class: 'meta' }, ` · granted by ${g.granted_by || 'unknown'}${g.reason ? ' · ' + g.reason : ''}`),
          isSuper ? h('div', {}, h('button', { class: 'btn danger', onclick: async () => {
            if (!(await confirmDialog(`Revoke FAB 500X for ${g.email}?`, 'Takes effect on their next request.', 'Revoke', true))) return;
            try { await api(`/api/admin/clients/${g.user_id}/models/fab-500x`, { method: 'PUT', body: { access: 'default' } }); toast('Revoked'); modelsPage(main); } catch (e) { toast(e.message); }
          } }, 'Revoke')) : null)))) : empty('Nobody has FAB 500X access.'),
      h('p', { class: 'small muted' }, 'Grant access from a client’s page → Model permissions → FAB 500X → Enabled (superadmin).')),
    card(['Model registry', h('span', { class: 'muted' }, 'one source for Web, Android and the router — no app update needed')], registryBox),
    card(['Model router', h('span', { class: 'muted' }, 'Lala 3.5 → Nick 4.8')], routerBox),
    card(['Deployment lifecycle', h('span', { class: 'muted' }, isSuper ? '' : 'read-only (superadmin can deploy)')], lifeBox),
    card(['GPU training'], await computeBox(isSuper)));
  renderLifecycle(lifeBox, isSuper);
  renderRouter(routerBox, isSuper);
  renderRegistry(registryBox, isSuper);
}

// Registry management: add / edit / enable / hide / test / remove. Web and Android render whatever /api/models returns.
async function renderRegistry(box, isSuper) {
  let r;
  try { r = await api('/api/admin/model-registry'); } catch (e) { box.replaceChildren(h('div', { class: 'alert error small' }, e.message)); return; }
  const out = h('div', {});
  const form = (m) => {
    const f = (label, el) => h('label', { class: 'reg-field' }, h('span', {}, label), el);
    const id = h('input', { class: 'input', value: m?.id || '', disabled: !!m, placeholder: 'nova-2.0', 'aria-label': 'Model id' });
    const name = h('input', { class: 'input', value: m?.display_name || '', disabled: m && m.source !== 'admin', 'aria-label': 'Display name' });
    const desc = h('input', { class: 'input', value: m?.description || '', 'aria-label': 'Description' });
    const sel = (opts, cur, label) => h('select', { class: 'input', 'aria-label': label }, opts.map((o) => h('option', { value: o, selected: o === cur }, o)));
    const train = sel(r.training_statuses, m?.training_status || 'not_trained', 'Training status');
    const runtime = sel(r.runtime_types, m?.runtime_type || 'openai-compatible', 'Runtime');
    const tier = sel(['default', 'advanced', 'premium', 'restricted'], m?.tier || 'default', 'Tier');
    const access = sel(['standard', 'advanced', 'restricted'], m?.access || 'standard', 'Access level');
    const prio = h('input', { class: 'input', type: 'number', min: '1', max: '999', value: m?.fallback_priority ?? '', placeholder: 'none', 'aria-label': 'Fallback priority' });
    const vis = h('input', { type: 'checkbox', checked: m ? m.selector_visibility : true, 'aria-label': 'Show in model selector' });
    const router = h('input', { type: 'checkbox', checked: m ? m.router_enabled : true, 'aria-label': 'Router enabled' });
    const caps = h('input', { class: 'input', value: (m?.capabilities || []).join(', '), placeholder: 'general, coding', 'aria-label': 'Capabilities' });
    const msg = h('div', {});
    return h('div', { class: 'reg-form' }, h('b', {}, m ? `Edit ${m.display_name}` : 'Add model'),
      h('div', { class: 'reg-grid' }, f('Id', id), f('Display name', name), f('Description', desc), f('Training', train), f('Runtime', runtime), f('Tier', tier), f('Access', access),
        f('Fallback priority', prio), f('Capabilities', caps), h('label', { class: 'row' }, vis, 'In model selector'), h('label', { class: 'row' }, router, 'Router enabled')),
      m?.inference_env || !m ? h('p', { class: 'small muted' }, `Inference endpoint and key are server environment variables (${m?.inference_env || 'APPROX_MODEL_<ID>_URL, _KEY, _NAME'}) — never stored here.`) : null,
      msg, h('div', { class: 'row-wrap' }, h('button', { class: 'btn primary', onclick: async () => {
        const body = { display_name: name.value.trim(), description: desc.value.trim(), training_status: train.value, runtime_type: runtime.value, tier: tier.value, access: access.value,
          fallback_priority: prio.value === '' ? null : Number(prio.value), selector_visibility: vis.checked, router_enabled: router.checked, capabilities: caps.value };
        try {
          if (m) await api(`/api/admin/model-registry/${m.id}`, { method: 'PATCH', body }); else await api('/api/admin/model-registry', { method: 'POST', body: { id: id.value.trim(), ...body } });
          toast(m ? 'Saved' : 'Model added'); renderRegistry(box, isSuper);
        } catch (e) { msg.replaceChildren(h('div', { class: 'alert error small' }, e.message)); }
      } }, m ? 'Save' : 'Add model'), h('button', { class: 'btn', onclick: () => out.replaceChildren() }, 'Cancel')));
  };
  const rows = r.models.map((m) => h('tr', { class: 'static' },
    h('td', { class: 'who', 'data-label': 'Model' }, h('b', {}, m.display_name), h('span', {}, `${m.id}${m.source === 'admin' ? ' · added by admin' : ''}`)),
    h('td', { 'data-label': 'Training' }, m.training_status || 'from lifecycle'),
    h('td', { 'data-label': 'Runtime' }, `${m.runtime_type || 'inference-server'} · ${m.status}`),
    h('td', { 'data-label': 'Selector' }, m.selector_visibility ? 'shown' : 'hidden'),
    h('td', { 'data-label': 'Router' }, `${m.router_enabled ? 'on' : 'off'}${m.fallback_priority ? ` · fallback ${m.fallback_priority}` : ''}`),
    h('td', { 'data-label': 'Enabled' }, m.available ? 'yes' : 'no'),
    h('td', { 'data-label': 'Actions' }, isSuper ? h('div', { class: 'row-wrap' },
      h('button', { class: 'btn small', onclick: () => out.replaceChildren(form(m)) }, 'Edit'),
      h('button', { class: 'btn small', onclick: async () => { try { await api(`/api/admin/model-registry/${m.id}`, { method: 'PATCH', body: { available: !m.available } }); renderRegistry(box, isSuper); } catch (e) { toast(e.message); } } }, m.available ? 'Disable' : 'Enable'),
      h('button', { class: 'btn small', onclick: async () => { const x = await api(`/api/admin/model-registry/${m.id}/test`, { method: 'POST', body: {} }).catch((e) => ({ ok: false, error: { message: e.message } })); toast(x.ok ? `OK in ${x.ms} ms: ${x.text.slice(0, 80)}` : `Failed: ${x.error.message}`); } }, 'Test'),
      m.source === 'admin' ? h('button', { class: 'btn small danger', onclick: async () => {
        if (!(await confirmDialog(`Remove ${m.display_name}?`, 'It disappears from Web and Android. Chats that used it keep their history.', 'Remove', true))) return;
        try { await api(`/api/admin/model-registry/${m.id}`, { method: 'DELETE' }); toast('Removed'); renderRegistry(box, isSuper); } catch (e) { toast(e.message); }
      } }, 'Remove') : null) : '—')));
  box.replaceChildren(h('div', { class: 'adm-table-wrap' }, h('table', { class: 'adm-table' },
    h('thead', {}, h('tr', {}, ['Model', 'Training', 'Runtime', 'Selector', 'Router', 'Enabled', ''].map((x) => h('th', {}, x)))), h('tbody', {}, rows))),
    h('p', { class: 'small muted' }, `Fallback chain: ${r.fallback_chain.join(' → ') || '—'}`),
    isSuper ? h('button', { class: 'btn', onclick: () => out.replaceChildren(form(null)) }, 'Add model') : h('p', { class: 'small muted' }, 'Superadmins can add and edit models.'), out);
}

// Lala 3.5 (temporary default, Ollama on the owner's computer via the device agent) and the Nick 4.8 transformation.
async function renderRouter(box, isSuper) {
  let r;
  try { r = await api('/api/admin/model-router'); } catch (e) { box.replaceChildren(h('div', { class: 'alert error small' }, e.message)); return; }
  const out = h('div', {});
  const test = (op) => h('button', { class: 'btn', onclick: async (e) => {
    const b = e.currentTarget; b.disabled = true; out.replaceChildren(h('div', { class: 'small muted' }, `Running ${op}…`));
    try {
      const x = await api('/api/admin/model-router/lala/test', { method: 'POST', body: { op } });
      out.replaceChildren(h('div', { class: `alert ${x.ok ? 'ok' : 'error'} small` }, x.ok ? `${op}: OK in ${x.ms} ms${x.deltas !== undefined ? ` · ${x.deltas} streamed chunks` : ''}${x.text ? ` · “${x.text.slice(0, 160)}”` : ''}` : `${op} failed (${x.error.code}): ${x.error.message}`));
    } catch (err) { out.replaceChildren(h('div', { class: 'alert error small' }, err.message)); }
    b.disabled = false; renderRouter(box, isSuper);
  } }, op === 'gaga' ? 'Test Gaga 1.5 (internal)' : op === 'verify' ? 'Run real Lala test' : op === 'chat' ? 'Test inference' : op === 'stream' ? 'Test streaming' : op === 'load' ? 'Load model' : 'Unload model');
  const tagSel = h('select', { class: 'input', 'aria-label': 'Ollama model tag' });
  const devSel = h('select', { class: 'input', 'aria-label': 'Gateway device', onchange: () => fillTags() },
    r.gateways.map((g) => h('option', { value: g.id, selected: g.id === r.lala.gateway_device_id }, `${g.name}${g.hostname ? ` (${g.hostname})` : ''} — ${g.online ? 'online' : 'offline'}`)));
  const fillTags = () => {
    const g = r.gateways.find((x) => x.id === devSel.value);
    const tags = g?.ollama?.tags || [];
    tagSel.replaceChildren(...(tags.length ? tags.map((t) => h('option', { value: t.name, selected: t.name === r.lala.model_tag }, t.name)) : [h('option', { value: '' }, g?.ollama?.reachable === false ? 'Ollama not running on this device' : 'no models reported')]));
  };
  fillTags();
  const st = r.states.indexOf(r.state);
  box.replaceChildren(
    h('dl', { class: 'kv' },
      h('dt', {}, 'Default for ordinary traffic'), h('dd', {}, h('b', {}, r.effective_default === 'lala-3.5' ? 'Lala 3.5' : 'Nick 4.8'), r.nick.fallback_active ? ' (emergency fallback — Nick 4.8 degraded)' : ''),
      h('dt', {}, 'Transformation'), h('dd', {}, h('div', { class: 'steps' }, r.states.map((s, i) => h('span', { class: `pill ${i < st ? 'approved' : i === st ? 'pending' : 'disabled'}` }, s.replace(/_/g, ' ').toLowerCase()))),
        r.gate_error ? h('div', { class: 'small muted' }, `Waiting: ${r.gate_error}`) : null),
      h('dt', {}, 'Lala 3.5'), h('dd', {},
        h('div', {}, h('b', {}, 'Status: '), pill(r.lala.availability || r.lala.state, r.lala.state === 'LALA_READY' ? 'approved' : ['LALA_DEGRADED', 'LALA_REACHABLE_NOT_TESTED'].includes(r.lala.state) ? 'pending' : 'restricted'), ' ', r.lala.detail),
        h('div', { class: 'small' }, `Runtime: Ollama (${r.lala.runtime || 'local'}) · Training: Not trained (served as-is; training does not affect availability)`),
        h('div', { class: 'small muted' }, r.lala.verified_at ? `Real test passed ${when(r.lala.verified_at)} — ${(() => { try { const d = JSON.parse(r.lala.verified_detail); return `${d.model_tag} on ${d.device}, Ollama ${d.ollama_version || '?'}, ${d.ms} ms, reply “${d.reply}”`; } catch { return ''; } })()}` : 'No real test passed yet — use “Run real Lala test”.'),
        r.lala.ollama_version ? h('div', { class: 'small muted' }, `Ollama ${r.lala.ollama_version} · loaded: ${(r.lala.loaded || []).join(', ') || 'none'}`) : null),
      h('dt', {}, 'Gaga 1.5 (internal)'), h('dd', {}, r.gaga ? [pill(r.gaga.state, r.gaga.state === 'ACTIVE_FALLBACK' ? 'pending' : r.gaga.state === 'DISQUALIFIED' ? 'approved' : 'disabled'), ' ', r.gaga.detail || '',
        h('div', { class: 'small muted' }, 'Admin-only emergency fallback, used only while Lala 3.5 is unavailable. Never shown to users.')] : '—'),
      h('dt', {}, 'Fallback order'), h('dd', { class: 'small' }, (r.fallback_order || []).join(' → ')),
      h('dt', {}, 'Nick 4.8'), h('dd', {}, `${r.nick.health}${r.nick.version ? ` · v${r.nick.version}` : ''}${r.nick.consecutive_failures ? ` · ${r.nick.consecutive_failures} consecutive failures` : ''}`),
      h('dt', {}, 'Recovery policy'), h('dd', { class: 'small' }, `degrade after ${r.policy.failure_threshold} errors · ${r.policy.recovery_successes} good checks after ${Math.round(r.policy.recovery_cooldown_ms / 60000)} min cooldown · ${Math.round(r.policy.min_dwell_ms / 60000)} min between switches`)),
    h('h2', { class: 'sub-h' }, 'Lala 3.5 engine (Ollama)'),
    r.gateways.length ? h('div', { class: 'row-wrap' }, devSel, tagSel,
      isSuper || me.role === 'admin' ? h('button', { class: 'btn primary', onclick: async () => {
        try { const x = await api('/api/admin/model-router/lala', { method: 'POST', body: { device_id: devSel.value, model_tag: tagSel.value } }); toast(x.health.ok ? 'Lala 3.5 mapped and healthy' : `Mapped — ${x.health.detail}`); } catch (e) { toast(e.message); }
        renderRouter(box, isSuper);
      } }, 'Use for Lala 3.5') : null)
      : h('p', { class: 'small muted' }, 'No gateway yet. On the computer that runs Ollama, sign in to Approx as an administrator → Code → Add device, run the shown command, then come back here.'),
    h('div', { class: 'row-wrap' }, test('verify'), test('gaga'), test('chat'), test('stream'), test('load'), test('unload'),
      h('button', { class: 'btn', onclick: async () => { try { const x = await api('/api/admin/model-router/advance', { method: 'POST', body: {} }); toast(x.gate_error ? `Waiting: ${x.gate_error}` : x.state); } catch (e) { toast(e.message); } renderRouter(box, isSuper); } }, 'Check transformation gates'),
      h('button', { class: 'btn', onclick: async () => { try { await api('/api/admin/model-router/health', { method: 'POST', body: {} }); } catch (e) { toast(e.message); } renderRouter(box, isSuper); } }, 'Run health check')),
    out,
    h('h2', { class: 'sub-h' }, 'Incidents'),
    r.incidents.length ? h('ul', { class: 'feed' }, r.incidents.map((x) => h('li', {}, h('time', {}, when(x.created_at)), h('div', {}, h('span', { class: 'ev' }, x.kind.replace(/_/g, ' ')), ` · ${x.action.replace(/_/g, ' ')} · ${x.reason}`)))) : empty('No incidents.'),
    h('h2', { class: 'sub-h' }, 'Recent Lala requests'),
    r.recent_jobs.length ? h('ul', { class: 'feed' }, r.recent_jobs.map((j) => h('li', {}, h('time', {}, when(j.created_at)), h('div', {}, h('span', { class: 'ev' }, `${j.op} ${j.model_tag}`), ' ', pill(j.status, j.status === 'completed' ? 'approved' : j.status === 'failed' ? 'restricted' : 'pending'), j.error ? ` · ${j.error}` : ` · ${j.chars} chars`)))) : empty('No requests yet.'));
}
async function renderLifecycle(box, isSuper) {
  let r;
  try { r = await api('/api/admin/models/lifecycle'); } catch (e) { box.replaceChildren(h('div', { class: 'alert error small' }, e.message)); return; }
  box.replaceChildren(...r.models.map((m) => h('div', { class: 'model-row' },
    h('div', { class: 'grow' }, h('b', {}, m.model_id), h('div', { class: 'small muted' }, [m.label, m.version ? `v${m.version}` : null, m.adapter_sha256 ? `sha256 ${m.adapter_sha256.slice(0, 12)}…` : (m.pinned_sha256 ? `pinned ${m.pinned_sha256.slice(0, 12)}…` : null)].filter(Boolean).join(' · ')),
      m.failed_stage ? h('div', { class: 'small danger-text' }, `Failed at ${m.failed_stage}: ${m.detail}`) : null),
    pill(m.state, m.state === 'ACTIVE' ? 'approved' : m.state === 'FAILED' ? 'restricted' : 'pending'),
    isSuper && ['DEPLOYING', 'ACTIVE'].includes(m.state) ? h('button', { class: 'btn', onclick: async (e) => {
      e.currentTarget.disabled = true;
      try { await api(`/api/admin/models/${m.model_id}/verify-deployment`, { method: 'POST', body: {} }); toast('Deployment verified'); } catch (err) { toast(err.message); }
      renderLifecycle(box, isSuper);
    } }, 'Re-verify') : null)));
}
async function computeBox(isSuper) {
  let r;
  try { r = await api('/api/admin/compute'); } catch (e) { return h('div', { class: 'alert error small' }, e.message); }
  const online = (r.workers || []).filter((w) => w.online);
  return h('div', {}, h('p', { class: 'small muted' }, `${online.length} GPU worker${online.length === 1 ? '' : 's'} online. Training is started from the training pipeline; this view is for monitoring.`),
    (r.jobs || []).length ? h('ul', { class: 'feed' }, r.jobs.slice(0, 10).map((j) => h('li', {}, h('time', {}, when(j.created_at)), h('div', {}, h('span', { class: 'ev' }, j.models.join(', ')), ' ', pill(j.status, j.status === 'succeeded' ? 'approved' : j.status === 'failed' ? 'restricted' : 'pending'),
      h('div', { class: 'meta' }, j.phase || ''),
      isSuper && ['queued', 'running', 'stop_requested'].includes(j.status) ? h('button', { class: 'btn', onclick: async () => { try { await api(`/api/admin/compute/jobs/${j.id}/stop`, { method: 'POST', body: {} }); toast('Stop requested'); } catch (e) { toast(e.message); } } }, 'Stop') : null)))) : empty('No training jobs.'));
}

// ---------------- activity & audit ----------------
async function activityPage(main) {
  const list = h('ul', { class: 'feed' });
  const more = h('button', { class: 'btn' }, 'Load more');
  let before = '';
  const load = async () => {
    const r = await api(`/api/admin/activity?limit=80${before ? `&before=${before}` : ''}`);
    list.append(...r.events.map((e) => h('li', {}, h('time', {}, when(e.at)), h('div', {}, h('span', { class: 'ev' }, label(e.event)),
      e.user ? h('span', {}, ' · ', e.user_id ? h('a', { href: `/admin/clients/${e.user_id}`, 'data-nav': '' }, e.user) : e.user) : null,
      e.detail ? h('div', { class: 'meta' }, e.detail) : null, e.by_admin ? h('div', { class: 'meta' }, 'by an administrator') : null))));
    if (!list.children.length) list.replaceWith(empty('No activity yet.'));
    before = r.next_before || ''; more.hidden = !r.next_before || r.events.length < 80;
  };
  more.onclick = load;
  main.replaceChildren(head('Activity', h('span', { class: 'hint' }, 'Sign-ups, verification, sign-ins, model requests and admin actions')), card(['Live feed'], list, more));
  await load();
}
async function auditPage(main) {
  const list = h('ul', { class: 'feed' });
  const more = h('button', { class: 'btn' }, 'Load more');
  let before = '';
  const load = async () => {
    const r = await api(`/api/admin/audit-log${before ? `?before=${before}` : ''}`);
    list.append(...r.entries.map((e) => h('li', {}, h('time', {}, when(e.at)), h('div', {},
      h('span', { class: 'ev' }, label(e.action)), h('span', { class: 'meta' }, ` · by ${e.admin}`),
      h('div', { class: 'meta' }, [e.target_user ? `client ${e.target_user}` : null, e.target && !String(e.target).startsWith('usr_') ? e.target : null,
        e.detail && Object.keys(e.detail).length ? Object.entries(e.detail).map(([k, v]) => `${k}: ${v}`).join(' · ') : null].filter(Boolean).join(' · '))))));
    if (!list.children.length) list.replaceWith(empty('No admin actions recorded yet.'));
    before = r.next_before || ''; more.hidden = !r.next_before || r.entries.length < 100;
  };
  more.onclick = load;
  main.replaceChildren(head('Audit log', h('span', { class: 'hint' }, 'Append-only. Entries cannot be edited or deleted.')), card(['Administrator actions'], list, more));
  await load();
}

render();
