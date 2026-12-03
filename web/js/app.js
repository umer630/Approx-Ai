import { api, stream, upload, setCsrf, ApiError, cached, invalidate, clearCache } from './api.js';
import { h, icon, toast, sheet, fmtTime, fmtBytes, confirmDialog, promptDialog } from './ui.js';
import { markdown } from './md.js';
import { firstName } from './greeting.js';
import * as views from './views.js';
import * as pages from './pages.js';
import * as fab from './fab500x.js';
import * as wsp from './workspaces.js';

export const state = {
  user: null, models: [], modes: ['low', 'medium', 'high'], modeDetails: [], defaultMode: 'medium', usage: null, settings: null,
  chat: null, messages: [], model: 'auto', mode: 'medium', attachments: [], streaming: null, projectId: null,
};
const app = document.getElementById('app');

// ---------------- routing ----------------
const routes = [
  [/^#\/login$/, () => authView('login')],
  [/^#\/signup$/, () => authView('signup')],
  [/^#\/forgot$/, () => authView('forgot')],
  [/^#\/verify/, () => tokenView('verify')],
  [/^#\/reset/, () => tokenView('reset')],
  [/^#\/confirm-email/, () => tokenView('confirm')],
  [/^#\/google-mobile/, () => googleMobileView()],
  [/^#\/c\/([\w]+)$/, (m) => shell(() => chatView(m[1]))],
  [/^#\/projects$/, () => shell(() => views.projectsView(), { composer: false })],
  [/^#\/projects\/([\w]+)$/, (m) => shell(() => views.projectView(m[1]), { composer: false })],
  [/^#\/workspace$/, () => shell(() => views.workspaceView(), { composer: false })],
  [/^#\/workspace\/([\w]+)$/, (m) => shell(() => views.artifactView(m[1]), { composer: false })],
  [/^#\/code$/, () => shell(() => views.codeProjectsView(), { composer: false })],
  [/^#\/code\/([\w]+)$/, (m) => shell(() => views.codeView(m[1]), { composer: false })],
  [/^#\/research$/, () => shell(() => views.researchView(), { composer: false })],
  [/^#\/fab500x$/, () => shell(() => fab.projectsPage(), { composer: false })],
  [/^#\/fab500x\/(prj_\w+)$/, (m) => { shellEl = null; return fab.ideView(app, m[1]); }],
  [/^#\/history(\?search)?$/, (m) => shell(() => pages.historyPage({ focusSearch: !!m[1] }), { composer: false })],
  [/^#\/work$/, () => shell(() => wsp.workspaceHome('work', { extra: pages.workExtras() }), { composer: false })],
  [/^#\/files$/, () => shell(() => wsp.filesPage(), { composer: false })],
  [/^#\/w\/code$/, () => shell(() => wsp.codePage(), { composer: false })],
  [/^#\/w\/(work|education)$/, (m) => shell(() => wsp.workspaceHome(m[1]), { composer: false })],
  [/^#\/scheduled$/, () => shell(() => wsp.scheduledPage(), { composer: false })],
  [/^#\/artifacts$/, () => shell(() => wsp.artifactsPage(), { composer: false })],
  [/^#\/s\/(ses_\w+)(?:\/(\w+))?$/, (m) => shell(() => wsp.sessionPage(m[1], m[2]), { composer: false })],
  [/^#\/sessions\/(work|code|education)\/(active|archived)\/(prj_\w+)$/, (m) => shell(() => wsp.sessionsPage(m[1], m[2], m[3]), { composer: false })],
  [/^#\/sessions(?:\/(work|code|education))?$/, (m) => shell(() => wsp.historyPage(m[1] || null), { composer: false })],
  [/^#\/schedule$/, () => go('#/scheduled')],
  [/^#\/settings$/, () => shell(() => pages.settingsHome(), { composer: false })],
  [/^#\/settings\/([\w-]+)(?:\?.*)?$/, (m) => shell(() => pages.settingsSection(m[1]), { composer: false })],
  [/^#?\/?$/, () => shell(() => chatView(null))],
];
const PUBLIC = /^#\/(login|signup|forgot|verify|reset|confirm-email|google-mobile)/;

// ---------------- Supabase Auth email links ----------------
// Confirmation / reset / email-change links go to Supabase, which redirects to `/?auth=callback` with the result in
// the URL fragment (#access_token=…&type=signup, or #error=…&error_code=otp_expired) or, with custom email templates,
// in the query (?token_hash=…&type=…). Read it once at startup, then remove it from the address bar and history so a
// token is never kept in the URL or resubmitted on reload.
let authCallback = null;
(function captureAuthCallback() {
  const q = new URLSearchParams(location.search);
  if (q.get('auth') !== 'callback') return;
  const f = new URLSearchParams(location.hash.replace(/^#\/?/, ''));
  const get = (k) => f.get(k) || q.get(k) || '';
  authCallback = { access_token: get('access_token'), token_hash: get('token_hash'), type: get('type'),
    error: get('error_code') || get('error'), error_description: get('error_description').replace(/\+/g, ' ') };
  const route = authCallback.error ? '#/verify' : authCallback.type === 'recovery' ? '#/reset'
    : authCallback.type === 'email_change' ? '#/confirm-email' : '#/verify';
  history.replaceState(null, '', `${location.pathname}${route}`);
})();
const takeCallback = () => { const c = authCallback; authCallback = null; return c; };
const callbackBody = (c) => (c.access_token ? { access_token: c.access_token } : { token_hash: c.token_hash, type: c.type || undefined });

export function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
let navSeq = 0, mainSeq = 0; // navigation and draw counters (instant-feedback skeleton)
window.addEventListener('hashchange', render);

async function render() {
  const hash = location.hash || '#/';
  closeDrawer();
  if (!state.user && !PUBLIC.test(hash)) {
    // One session check per page load: a returning user goes straight to the workspace (no login screen).
    try { const me = await api('/api/auth/me'); state.user = me.user; setCsrf(me.csrf_token); await bootstrap(); } catch { hideSplash(); return go('#/login'); }
    const TAB = { projects: '#/projects', code: '#/w/code', artifacts: '#/artifacts' }[state.settings?.prefs?.default_tab];
    const startTo = TAB || START[state.settings?.default_workspace];
    if (!startApplied && (hash === '#/' || !location.hash) && startTo) { startApplied = true; return go(startTo); }
  }
  startApplied = true;
  if (notApproved() && !PUBLIC.test(hash)) { hideSplash(); return accountStatusView(); }
  for (const [re, fn] of routes) {
    const m = re.exec(hash);
    if (m) {
      // Instant feedback: if the screen has not drawn within 60 ms (it is waiting on the network), show a skeleton
      // right away instead of leaving the previous screen up. Never shown when the route draws in time.
      const seq = ++navSeq, drawn = mainSeq;
      const t = setTimeout(() => { if (seq === navSeq && drawn === mainSeq && mainEl?.isConnected) { mainEl.replaceChildren(pageSkeleton()); mainEl.setAttribute('aria-busy', 'true'); } }, 60);
      try { await fn(m); } finally { clearTimeout(t); mainEl?.removeAttribute('aria-busy'); hideSplash(); } return;
    }
  }
  go('#/');
}

// ---------------- account approval status (server-enforced; this screen only explains it) ----------------
function accountStatusView() {
  shellEl = null;
  const st = state.user.approval_status;
  const title = { pending: 'Waiting for approval', suspended: 'Account suspended', rejected: 'Application not approved', disabled: 'Account disabled' }[st] || 'Account unavailable';
  const msg = h('div');
  app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'auth-card status-card' },
    h('img', { src: '/assets/logo-mark-192.png', alt: '', width: 64, height: 64 }),
    h('h1', {}, title), h('p', { class: 'muted' }, state.user.status_message || ''),
    h('p', { class: 'small muted' }, `Signed in as ${state.user.email}`),
    st === 'pending' ? h('button', { class: 'btn primary', onclick: async () => {
      try { const me = await api('/api/auth/me'); state.user = me.user; if (!notApproved()) { await bootstrap(); go('#/'); } else msg.replaceChildren(h('div', { class: 'alert warn small' }, 'Still waiting for approval.')); }
      catch (e) { msg.replaceChildren(h('div', { class: 'alert error small' }, e.message)); }
    } }, 'Check again') : null,
    h('button', { class: 'btn', onclick: async () => { try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ } signOutLocal(); go('#/login'); } }, 'Sign out'), msg)));
}

// ---------------- splash ----------------
const BOOT = performance.now();
let splashGone = false;
function hideSplash() {
  if (splashGone) return; splashGone = true;
  const el = document.getElementById('splash'); if (!el) return;
  // Long enough to read "by Approx Technology", never a blocking wait: at most ~600 ms after start.
  const wait = Math.max(0, 600 - (performance.now() - BOOT));
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, wait);
}

const notApproved = () => state.user && (state.user.approval_status || 'approved') !== 'approved';
async function bootstrap() {
  if (notApproved()) return;   // pending / blocked accounts: the server refuses workspace APIs; show the status screen
  const [m, s, u] = await Promise.all([api('/api/models'), api('/api/settings'), api('/api/usage')]);
  state.models = m.models; state.modes = m.modes; state.modeDetails = m.mode_details || []; state.defaultMode = m.default_mode || 'medium'; state.settings = s.settings; state.usage = u;
  state.mode = s.settings.default_mode;
  state.model = 'auto';
  applyTheme(s.settings.theme);
  applyTextSize(s.settings.text_size);
  applyPrefs(s.settings.prefs);
}
/** Interface preferences (Settings): font style, Approx Code display, haptic feedback. Applied at once, locally. */
export function applyPrefs(p = {}) {
  const d = document.documentElement.dataset;
  d.fontStyle = p.font_style === 'system' ? 'system' : 'default';
  d.codeSize = p.code_text_size || 'medium'; d.codeFont = p.code_font || 'system'; d.transcriptFont = p.transcript_font || 'default';
  d.codeWrap = p.code_wrap ? '1' : '0'; d.diffSigns = p.diff_signs ? '1' : '0';
}
// Haptic feedback (Settings → App): a short vibration on every tap of a control, where the device supports it.
document.addEventListener('pointerdown', (e) => {
  if (state.settings?.prefs?.haptic === false || e.pointerType !== 'touch' || !navigator.vibrate) return;
  if (e.target.closest('button, a, [role="switch"], [role="tab"], input[type="checkbox"]')) { try { navigator.vibrate(8); } catch { /* not allowed */ } }
}, { passive: true });
/** Settings → Appearance → Text size: small | medium | large (whole interface). */
export function applyTextSize(t) { document.documentElement.dataset.textSize = ['small', 'large'].includes(t) ? t : 'medium'; }
/** Settings → Appearance → Start screen: where Approx opens when no page is requested. */
const START = { work: '#/work', code: '#/w/code', education: '#/w/education' };
let startApplied = false;
/** light (default) | dark | system (follows the device). */
export function applyTheme(t) {
  const dark = t === 'dark' || (t === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
export async function refreshUsage() { try { state.usage = await api('/api/usage'); } catch { /* ignore */ } }

// ---------------- auth views ----------------
// Cloud-console style auth: an animated brand panel (desktop) / brand band (mobile) next to the form card.
// Pure SVG + CSS animation (CSP-safe, GPU-cheap, disabled under prefers-reduced-motion).
function authVisual() {
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const svg = el('svg', { class: 'auth-net', viewBox: '0 0 600 600', 'aria-hidden': 'true', focusable: 'false' });
  const pts = [[90, 120], [240, 70], [420, 140], [520, 280], [380, 300], [200, 250], [110, 380], [270, 430], [460, 470], [330, 540]];
  const links = [[0, 1], [1, 2], [2, 3], [2, 4], [1, 5], [0, 5], [5, 4], [4, 3], [5, 6], [6, 7], [7, 4], [7, 8], [8, 3], [7, 9], [9, 8]];
  links.forEach(([a, b], i) => svg.append(el('line', { x1: pts[a][0], y1: pts[a][1], x2: pts[b][0], y2: pts[b][1], class: `ln ln${i % 3}` })));
  pts.forEach(([x, y], i) => svg.append(el('circle', { cx: x, cy: y, r: i % 3 === 0 ? 7 : 5, class: `nd nd${i % 4}` })));
  return h('aside', { class: 'auth-visual', 'aria-hidden': 'true' },
    h('div', { class: 'orb o1' }), h('div', { class: 'orb o2' }), h('div', { class: 'orb o3' }), svg,
    h('div', { class: 'auth-brand' }, h('img', { src: '/assets/logo-mark-192.png', alt: '' }),
      h('div', { class: 'auth-brand-name' }, 'Approx ', h('span', {}, 'AI')), h('div', { class: 'auth-brand-by' }, 'by Approx Technology'),
      h('p', { class: 'auth-brand-tag' }, 'Chat, code and research in one secure AI workspace.')));
}
function authFrame(title, subtitle, ...content) {
  app.replaceChildren(h('div', { class: 'auth auth-split' }, authVisual(), h('div', { class: 'auth-pane' }, h('div', { class: 'auth-card' },
    h('div', { class: 'logo' }, h('img', { src: '/assets/logo-mark-192.png', alt: 'Approx AI logo' }), h('h1', {}, title), subtitle ? h('div', { class: 'muted' }, subtitle) : null),
    ...content,
    h('p', { class: 'muted small', }, '© Approx Technology')))));
}
function formMsg() { return h('div', { class: 'hidden', role: 'alert' }); }
function showMsg(el, text, kind = 'error') { el.className = `alert ${kind}`; el.textContent = text; }

// ---- account helpers (this device only: email + name, never tokens or passwords) ----
const RECENT_KEY = 'approx.recentAccounts';
function recentAccounts() { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').filter((a) => a && typeof a.email === 'string').slice(0, 4); } catch { return []; } }
function rememberAccount(user) {
  try {
    const list = [{ email: user.email, name: user.display_name || '' }, ...recentAccounts().filter((a) => a.email !== user.email)].slice(0, 4);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch { /* storage unavailable */ }
}
function forgetAccount(email) { try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentAccounts().filter((a) => a.email !== email))); } catch { /* ignore */ } }
async function signedIn(r) { state.user = r.user; setCsrf(r.csrf_token); rememberAccount(r.user); await bootstrap(); go('#/'); }

/** Password input with a Show/Hide toggle. */
function passwordField(id, labelText, autocomplete, hint) {
  const input = h('input', { class: 'input', type: 'password', autocomplete, required: true, id, minlength: '10' });
  const toggle = h('button', { class: 'pw-toggle', type: 'button', 'aria-label': 'Show password', 'aria-controls': id, onclick: () => {
    const show = input.type === 'password'; input.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Hide' : 'Show'; toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  } }, 'Show');
  return { input, el: h('div', { class: 'field' }, h('label', { for: id }, labelText), h('div', { class: 'pw-wrap' }, input, toggle), hint ? h('span', { class: 'small muted' }, hint) : null) };
}

/** Google's official button + account chooser (Google Identity Services). Only rendered when a client ID is configured. */
let gisLoad;
function loadGis() {
  gisLoad ||= new Promise((resolve, reject) => {
    const sc = document.createElement('script'); sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true;
    sc.onload = () => resolve(window.google); sc.onerror = () => { gisLoad = null; reject(new Error("Couldn't load Google sign-in. Check your connection.")); };
    document.head.append(sc);
  });
  return gisLoad;
}
function googleSection(msg, onCredential) {
  const slot = h('div', { class: 'google-slot' });
  const wrap = h('div', { class: 'google-wrap' }, slot, h('div', { class: 'or' }, h('span', {}, 'or')));
  (async () => {
    let cfg; try { cfg = await api('/api/auth/config'); } catch { cfg = null; }
    if (!cfg?.google?.enabled) {
      wrap.remove();   // not configured on this server: no dead button on the sign-in screen
      return;
    }
    try {
      const google = await loadGis();
      google.accounts.id.initialize({ client_id: cfg.google.client_id, ux_mode: 'popup', auto_select: false, cancel_on_tap_outside: true,
        callback: async (resp) => { try { await onCredential(resp.credential); } catch (e) { showMsg(msg, e.message); } } });
      google.accounts.id.renderButton(slot, { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', shape: 'pill', width: Math.min(360, slot.clientWidth || 360) });
    } catch (e) { slot.replaceChildren(h('div', { class: 'small muted center' }, e.message)); }
  })();
  return wrap;
}

function authView(kind) {
  const msg = formMsg();
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'email', required: true, id: 'email', placeholder: 'you@example.com' });
  const pwf = kind !== 'forgot' ? passwordField('password', 'Password', kind === 'signup' ? 'new-password' : 'current-password', kind === 'signup' ? 'At least 10 characters with letters and numbers.' : null) : null;
  const pw2 = kind === 'signup' ? passwordField('password2', 'Confirm password', 'new-password') : null;
  const name = h('input', { class: 'input', autocomplete: 'name', id: 'name', maxlength: '80' });
  const mfa = h('input', { class: 'input', id: 'mfa', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '8', placeholder: '6-digit code' });
  const mfaField = h('div', { class: 'field hidden' }, h('label', { for: 'mfa' }, 'Authenticator code'), mfa);
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, kind === 'login' ? 'Sign in' : kind === 'signup' ? 'Create account' : 'Send reset link');
  const label = btn.textContent;
  const busyLabel = kind === 'login' ? 'Signing in…' : kind === 'signup' ? 'Creating account…' : 'Sending…';
  const form = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (btn.disabled) return; // no duplicate submissions
    // Clear validation messages before any network call.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { showMsg(msg, 'Enter a valid email address.'); email.focus(); return; }
    if (pwf && !pwf.input.value) { showMsg(msg, 'Enter your password.'); pwf.input.focus(); return; }
    if (kind === 'signup' && !name.value.trim()) { showMsg(msg, 'Enter your name.'); name.focus(); return; }
    if (kind === 'signup') {
      if (pwf.input.value.length < 10 || !/[a-z]/i.test(pwf.input.value) || !/\d/.test(pwf.input.value)) { showMsg(msg, 'Use at least 10 characters with letters and numbers.'); pwf.input.focus(); return; }
      if (pwf.input.value !== pw2.input.value) { showMsg(msg, 'The passwords don’t match.'); pw2.input.focus(); return; }
    }
    btn.disabled = true; btn.classList.add('loading'); btn.setAttribute('aria-busy', 'true'); btn.textContent = busyLabel;
    msg.className = 'hidden';
    try {
      if (kind === 'login') {
        const body = { email: email.value.trim(), password: pwf.input.value };
        if (!mfaField.classList.contains('hidden')) body.mfa_code = mfa.value.trim();
        await signedIn(await api('/api/auth/login', { method: 'POST', body }));
      } else if (kind === 'signup') {
        await api('/api/auth/signup', { method: 'POST', body: { email: email.value.trim(), password: pwf.input.value, display_name: name.value.trim() } });
        return checkEmailView(email.value.trim());
      } else {
        const r = await api('/api/auth/forgot-password', { method: 'POST', body: { email: email.value.trim() } });
        showMsg(msg, r.message, 'ok');
      }
    } catch (err) {
      if (err.code === 'mfa_required' || err.code === 'mfa_invalid') {
        // Two-step verification: the password was right; the authenticator code is needed (or was wrong).
        mfaField.classList.remove('hidden'); showMsg(msg, err.message, err.code === 'mfa_required' ? 'ok' : undefined); mfa.value = ''; mfa.focus();
      } else if (err.code === 'account_migration_required') showMsg(msg, err.message, 'ok');
      else if (err.code === 'email_not_verified') {
        showMsg(msg, err.message);
        const rb = h('button', { class: 'btn small', type: 'button', onclick: () => resendVerification(rb, email.value.trim(), msg, 'Resend link') }, 'Resend link');
        msg.append(' ', rb);
      } else showMsg(msg, err.message);
    } finally { btn.disabled = false; btn.classList.remove('loading'); btn.removeAttribute('aria-busy'); btn.textContent = label; }
  } },
  kind === 'signup' ? h('div', { class: 'field' }, h('label', { for: 'name' }, 'Name'), name) : null,
  h('div', { class: 'field' }, h('label', { for: 'email' }, 'Email'), email),
  pwf?.el, pw2?.el, kind === 'login' ? mfaField : null, msg, btn);

  // Accounts used on this device before: tap to continue (fills the email; the password is still required).
  const recent = kind === 'login' ? recentAccounts() : [];
  const chooser = recent.length ? h('div', { class: 'account-chooser' }, h('div', { class: 'small muted' }, 'Choose an account'),
    ...recent.map((a) => h('div', { class: 'account-row' },
      h('button', { class: 'account', type: 'button', onclick: () => { email.value = a.email; pwf.input.focus(); } },
        h('span', { class: 'account-avatar', 'aria-hidden': 'true' }, (a.name || a.email)[0].toUpperCase()),
        h('span', { class: 'grow' }, h('b', {}, a.name || a.email.split('@')[0]), h('span', { class: 'small muted' }, a.email))),
      h('button', { class: 'icon-btn small', type: 'button', 'aria-label': `Remove ${a.email} from this device`, title: 'Remove from this device', onclick: (e) => { forgetAccount(a.email); e.currentTarget.closest('.account-row').remove(); } }, '×')))) : null;

  const google = kind !== 'forgot' ? googleSection(msg, async (credential) => signedIn(await api('/api/auth/google', { method: 'POST', body: { credential } }))) : null;
  const links = h('div', { class: 'auth-links' },
    kind === 'login' ? h('a', { href: '#/signup' }, 'Create account') : kind === 'signup' ? h('span', {}, 'Already have an account? ', h('a', { href: '#/login' }, 'Sign in')) : h('a', { href: '#/login' }, 'Sign in'),
    kind === 'login' ? h('a', { href: '#/forgot' }, 'Forgot password?') : null);
  if (kind === 'login') links.append(h('a', { href: '#/verify' }, 'Have a code?'));
  authFrame(kind === 'login' ? 'Welcome to Approx AI' : kind === 'signup' ? 'Create your Approx account' : 'Reset password',
    kind === 'login' ? 'Sign in to continue' : kind === 'signup' ? null : 'We’ll email you a link to choose a new password.', chooser, google, form, links);
}

/** After sign-up: one clear next step — open the email Supabase sent — with a resend button. No questionnaire. */
// Resend with a visible cooldown: 60 s after a send, or exactly what the server says on 429 (Supabase cooldown).
// The button stays disabled while counting down, so the app never spams Supabase into "too many attempts".
function startCooldown(btn, seconds, label) {
  clearInterval(btn._cd);
  let left = Math.max(1, Math.round(seconds));
  btn.disabled = true;
  const tick = () => { btn.textContent = `${label} (${left}s)`; if (left-- <= 0) { clearInterval(btn._cd); btn.disabled = false; btn.textContent = label; } };
  tick(); btn._cd = setInterval(tick, 1000);
}
async function resendVerification(btn, address, msg, label) {
  if (btn.disabled) return;
  btn.disabled = true; btn.classList.add('loading');
  try {
    const r = await api('/api/auth/resend-verification', { method: 'POST', body: { email: address } });
    showMsg(msg, r.message, 'ok'); btn.classList.remove('loading'); startCooldown(btn, r.resend_after_s || 60, label);
  } catch (e) {
    btn.classList.remove('loading');
    showMsg(msg, e.message);
    if (e.status === 429) startCooldown(btn, e.body?.error?.retry_after_s || 60, label); else btn.disabled = false;
  }
}

function checkEmailView(address) {
  const msg = formMsg();
  const resend = h('button', { class: 'btn block', type: 'button', onclick: () => resendVerification(resend, address, msg, 'Resend verification email') }, 'Resend verification email');
  authFrame('Check your email', null,
    h('p', { class: 'center' }, 'If ', h('b', {}, address), ' is new to Approx, a verification link is on its way. Open it to activate your account.'),
    h('p', { class: 'center small muted' }, 'Can’t find it? Check Spam and Promotions. Already have an account with this email? No new link is sent — sign in or use Forgot password.'), msg, resend,
    h('div', { class: 'auth-links' }, h('a', { href: '#/login' }, 'Back to sign in'), h('a', { href: `#/verify?email=${encodeURIComponent(address)}` }, 'Have a code?')));
}

/** Android "Continue with Google": runs Google sign-in in the browser, then returns to the app with a one-time code. */
function googleMobileView() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const challenge = params.get('challenge') || ''; const st = params.get('state') || '';
  const msg = formMsg();
  if (!/^[A-Za-z0-9_-]{43,64}$/.test(challenge) || !/^[A-Za-z0-9_-]{8,64}$/.test(st)) {
    return authFrame('Continue with Google', null, h('div', { class: 'alert error' }, 'This sign-in link is incomplete. Start again from the Approx AI app.'));
  }
  authFrame('Continue with Google', 'Choose the Google account to use with the Approx AI app.', googleSection(msg, async (credential) => {
    const r = await api('/api/auth/google/handoff', { method: 'POST', body: { credential, challenge } });
    showMsg(msg, 'Signed in. Returning to the Approx AI app…', 'ok');
    location.href = `approxai://auth?code=${encodeURIComponent(r.code)}&state=${encodeURIComponent(st)}`;
  }), msg);
}

function tokenView(kind) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const cb = takeCallback(); // set when the person arrived from a Supabase email link
  const msg = formMsg();
  const tok = h('input', { class: 'input', value: params.get('token') || '', id: 'token', autocomplete: 'one-time-code', inputmode: 'numeric' });
  // A typed code is verified together with the email address it was sent to (Supabase email OTP).
  const codeEmail = h('input', { class: 'input', type: 'email', id: 'code-email', autocomplete: 'email', value: params.get('email') || state.user?.email || recentAccounts()[0]?.email || '' });
  const pw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', id: 'newpw' });
  const resendEmail = h('input', { class: 'input', type: 'email', placeholder: 'you@example.com' });
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, kind === 'reset' ? 'Set new password' : kind === 'verify' ? 'Verify and continue' : 'Confirm');
  // Verification: no password needed. Optional, explicit "choose a new password" (never a silent overwrite).
  const choose = h('input', { type: 'checkbox', id: 'choose-pw', 'aria-label': 'Choose a new password' });
  const pwBox = h('div', { class: 'field hidden' }, h('label', { for: 'newpw' }, 'New password'), pw);
  choose.addEventListener('change', () => { pwBox.classList.toggle('hidden', !choose.checked); if (choose.checked) pw.focus(); });
  const linkProof = cb && !cb.error && (cb.access_token || cb.token_hash) ? callbackBody(cb) : null;
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true; btn.classList.add('loading'); btn.setAttribute('aria-busy', 'true'); btn.textContent = 'Please wait…';
    try {
      const proof = linkProof || { token: tok.value.trim(), email: codeEmail.value.trim() };
      if (kind === 'verify') {
        // Verifying signs the person in (the link/code proves the mailbox). The existing password is NEVER changed here
        // unless they explicitly chose a new one (API 1.12, set_password) — e.g. after signing up twice.
        const setPw = choose.checked;
        if (setPw && (pw.value.length < 10 || !/[a-z]/i.test(pw.value) || !/\d/.test(pw.value))) { showMsg(msg, 'New password: at least 10 characters with letters and numbers.'); return; }
        const r = await api('/api/auth/verify-email', { method: 'POST', body: { ...proof, sign_in: true, ...(setPw ? { password: pw.value, set_password: true } : {}) } });
        if (r.user) { state.user = r.user; setCsrf(r.csrf_token); rememberAccount(r.user); await bootstrap(); }
        if (state.user) state.user.email_verified = true;
        return done('Email verified', 'Your email address is confirmed. You can now use Approx AI.');
      } else if (kind === 'reset') {
        if (pw.value.length < 10 || !/[a-z]/i.test(pw.value) || !/\d/.test(pw.value)) { showMsg(msg, 'Use at least 10 characters with letters and numbers.'); return; }
        await api('/api/auth/reset-password', { method: 'POST', body: { ...proof, password: pw.value } });
        state.user = null;
        return done('Password updated', 'Your password has been changed. Sign in with your new password.');
      } else {
        const r = await api('/api/auth/confirm-email-change', { method: 'POST', body: proof });
        if (r.status === 'confirmation_pending') return done('Almost done', r.message);
        state.user = null;
        return done('Email changed', 'Your new email address is confirmed. Please sign in again.');
      }
    } catch (err) { showMsg(msg, err.message); } finally { btn.disabled = false; btn.classList.remove('loading'); btn.removeAttribute('aria-busy'); btn.textContent = label; }
  } },
  linkProof ? null : h('div', { class: 'field' }, h('label', { for: 'code-email' }, kind === 'confirm' ? 'New email address' : 'Email'), codeEmail),
  linkProof ? null : h('div', { class: 'field' }, h('label', { for: 'token' }, 'Code from your email'), tok),
  kind === 'reset' ? h('div', { class: 'field' }, h('label', { for: 'newpw' }, 'New password'), pw) : null,
  kind === 'verify' ? h('label', { class: 'row small' }, choose, 'Also choose a new password now (only if you signed up more than once or forgot it)') : null,
  kind === 'verify' ? pwBox : null, msg, btn);
  const extra = kind === 'verify' ? h('details', { class: 'small' }, h('summary', { class: 'muted' }, 'Resend verification email'),
    h('div', { class: 'row' }, resendEmail, (() => { const sb2 = h('button', { class: 'btn', type: 'button', onclick: () => resendVerification(sb2, resendEmail.value.trim(), msg, 'Send') }, 'Send'); return sb2; })())) : null;
  // Success: one clear next step. The token is removed from the address bar first, so reloading this page can never
  // resubmit a used token or bounce between routes.
  function done(title, text) {
    history.replaceState(null, '', `#/${kind === 'confirm' ? 'confirm-email' : kind}`);
    const next = state.user ? ['#/', 'Continue to Approx AI'] : ['#/login', 'Continue to sign in'];
    // On Android the email link opens in the browser: offer to go back to the Approx app (no token in this link —
    // the app just shows "Email verified, sign in").
    const android = /Android/i.test(navigator.userAgent) && kind === 'verify';
    authFrame(title, null, h('div', { class: 'alert ok', role: 'status' }, text),
      android ? h('a', { class: 'btn primary block', href: 'approxai://auth?verified=1' }, 'Open the Approx app') : null,
      h('button', { class: `btn ${android ? '' : 'primary '}block`, type: 'button', onclick: () => go(next[0]) }, android ? 'Continue in the browser' : next[1]),
      kind === 'reset' ? h('a', { class: 'small center', href: '/admin/login', id: 'admin-signin-link' }, 'Administrator? Sign in to the admin panel') : null);
  }
  authFrame(kind === 'verify' ? 'Verify your email' : kind === 'reset' ? 'Choose a new password' : 'Confirm email change', null, form, extra,
    h('div', { class: 'auth-links' }, h('a', { href: state.user ? '#/' : '#/login' }, state.user ? 'Back to chat' : 'Sign in')));
  if (cb?.error) {
    showMsg(msg, cb.error === 'otp_expired' || /expired|invalid/i.test(cb.error_description)
      ? 'This email link is invalid or has expired. Request a new one below (or reset your password again).'
      : `This email link could not be used: ${cb.error_description || cb.error}.`);
    if (extra) extra.open = true;
  }
  // Opened from the email link: verification and email-change links confirm straight away (verification signs the
  // person in — no second login). Reset still needs the new password.
  if ((linkProof || params.get('token')) && (kind === 'confirm' || kind === 'verify')) form.requestSubmit();
  else if (kind === 'verify') setTimeout(() => tok.focus(), 50);
}

// ---------------- shell: top bar + main + composer + three-button nav ----------------
// ---------------- persistent app shell: drawer + header + main + composer + bottom nav ----------------
// Built once per sign-in and kept: navigating only swaps the main area (no full re-render, no reload).
let mainEl; let composerEl; let shellEl; let headModel = null; let headActions = null; let avatarEl = null; let navBtn = null; let titleEl; let moreBtn; let drawerEl; let recentEl;
// Mobile-first primary navigation: Home · Work · Code · Education · Profile (Projects, Sessions, Files, History in the menu).
const fabWorkspace = () => state.models.some((m) => m.workspace === 'fab500x-code' && m.available);
// The menu is the central navigation (no bottom bar): every major area is one click away; Recents below.
// Workspaces first (each its own page and its own sessions), then the rest, then settings.
// Sidebar (reference screen 3): brand + search · Projects, Code, Artifacts, Scheduled (+ Approx Work, Education,
// Research) · Recents · avatar (Settings) and New chat at the bottom.
const DRAWER_LINKS = [
  ['#/projects', 'projects', 'Projects'], ['#/w/code', 'code', 'Code'], ['#/artifacts', 'layers', 'Artifacts'], ['#/scheduled', 'clock', 'Scheduled'],
  ['#/work', 'work', 'Approx Work'], ['#/w/education', 'doc', 'Education'], ['#/research', 'globe', 'Research']];

function buildShell() {
  titleEl = h('div', { class: 'head-title', id: 'chat-title' }, 'New chat');
  moreBtn = h('button', { class: 'icon-btn', 'aria-label': 'Session options', title: 'Session options', onclick: openChatMenu }, icon('more'));
  // Header (reference screens 1, 4, 6): menu on the left, the page title — or, in chat, the compact model selector —
  // centred, and the page's own actions on the right (set per page with setHeaderActions).
  headActions = h('div', { class: 'head-actions' });
  const top = h('header', { class: 'topbar' },
    navBtn = h('button', { class: 'icon-btn drawer-toggle', 'aria-label': 'Open menu', 'aria-controls': 'drawer', onclick: openDrawer }, icon('menu')),
    h('div', { class: 'head-center' }, titleEl),
    headActions);
  recentEl = h('div', { class: 'drawer-recent', id: 'drawer-recent' });
  avatarEl = h('a', { class: 'drawer-avatar', href: '#/settings', 'aria-label': 'Settings', title: 'Settings' }, avatarContent());
  drawerEl = h('aside', { class: 'drawer', id: 'drawer', 'aria-label': 'Approx navigation' },
    h('div', { class: 'drawer-head' }, h('a', { class: 'drawer-brand', href: '#/', onclick: () => newChat() }, h('img', { src: '/assets/logo-mark-64.png', alt: '' }), h('span', {}, 'Approx')),
      h('a', { class: 'icon-btn', href: '#/history?search', 'aria-label': 'Search', title: 'Search conversations' }, icon('search')),
      h('button', { class: 'icon-btn drawer-close', 'aria-label': 'Close menu', onclick: closeDrawer }, icon('close'))),
    h('nav', { class: 'drawer-nav' }, DRAWER_LINKS.map((x) => h('a', { href: x[0], 'data-route': x[0], class: 'drawer-link' }, icon(x[1]), h('span', {}, x[2]))),
      // FAB 500X Code appears only for accounts holding the (server-checked) private grant.
      fabWorkspace() ? h('a', { href: '#/fab500x', 'data-route': '#/fab500x', class: 'drawer-fab' }, icon('shield'), h('span', {}, 'FAB 500X Code')) : null),
    h('hr', { class: 'drawer-sep' }),
    h('div', { class: 'drawer-label' }, h('span', {}, 'Recents'), h('a', { href: '#/history', class: 'drawer-all' }, 'All')), recentEl,
    h('div', { class: 'drawer-foot' }, avatarEl,
      h('button', { class: 'pill-fab drawer-new', onclick: () => { closeDrawer(); newChat(); } }, icon('plus'), 'New session')));
  // Full-width sidebar on phones (reference screen 3): swipe left to close.
  let sx = null; let sy = null;
  drawerEl.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  drawerEl.addEventListener('touchend', (e) => { if (sx === null) return; const dx = e.changedTouches[0].clientX - sx; const dy = Math.abs(e.changedTouches[0].clientY - sy); if (dx < -60 && dy < 60) closeDrawer(); sx = null; }, { passive: true });
  const scrim = h('div', { class: 'drawer-scrim', onclick: closeDrawer });
  mainEl = h('main', { class: 'main', id: 'main' });
  composerEl = h('div', { class: 'composer-wrap' });
  shellEl = h('div', { class: 'shell' }, drawerEl, scrim, h('div', { class: 'workspace' }, top, mainEl, composerEl));
  app.replaceChildren(shellEl);
  refreshRecent();
  refreshUnread();
}

function shell(renderMain, { composer = true } = {}) {
  if (!shellEl || !app.contains(shellEl)) buildShell();
  composerEl.classList.toggle('hidden', !composer);
  const route = location.hash.startsWith('#/c/') || !location.hash || location.hash === '#/' ? '#/' : location.hash;
  for (const a of shellEl.querySelectorAll('[data-route]')) {
    const r = a.getAttribute('data-route');
    a.classList.toggle('active', r === '#/' ? route === '#/' : route.startsWith(r));
  }
  shellEl.classList.toggle('is-chat', composer);
  headActions.replaceChildren();
  setHeaderBack(null);
  setHeaderTitle(composer ? (state.chat?.title || 'New chat') : pageTitle(route));
  refreshUnread(false);   // menu badge stays current on desktop, where the menu is always visible
  mainEl.scrollTop = 0;
  return renderMain();
}
function pageTitle(route) {
  return { '#/history': 'History', '#/work': 'Approx Work', '#/w/code': 'Approx Code', '#/w/education': 'Education', '#/w/work': 'Approx Work', '#/scheduled': 'Scheduled', '#/artifacts': 'Artifacts', '#/sessions': 'Sessions', '#/files': 'Files', '#/schedule': 'Schedule', '#/projects': 'Projects', '#/code': 'Approx Code',
    '#/workspace': 'Artifacts', '#/research': 'Research' }[route] || (route.startsWith('#/settings') ? 'Settings' : '');
}
export function setHeaderTitle(t) {
  if (titleEl) titleEl.textContent = t;
  document.title = t && t !== 'New chat' ? `${t} · Approx AI` : 'Approx AI';
  if (moreBtn) moreBtn.classList.toggle('hidden', !state.chat?.id || !location.hash.startsWith('#/c/'));
}
/** Sub-pages (reference screens 12–30): a back arrow replaces the menu button; null restores the menu. */
export function setHeaderBack(href) {
  if (!navBtn) return;
  navBtn.classList.toggle('back-btn', !!href);
  navBtn.setAttribute('aria-label', href ? 'Back' : 'Open menu');
  navBtn.replaceChildren(icon(href ? 'arrowleft' : 'menu'));
  navBtn.onclick = href ? () => go(href) : openDrawer;
}
/** The person's avatar: their photo, or their initial on Approx green. */
export function avatarContent() {
  const u = state.user;
  if (u?.avatar_file_id) return h('img', { src: `/api/files/${encodeURIComponent(u.avatar_file_id)}/download`, alt: '' });
  return h('span', {}, ((u?.full_name || u?.display_name || u?.email || '?').trim()[0] || '?').toUpperCase());
}
export function refreshAvatar() { avatarEl?.replaceChildren(avatarContent()); }
/** Right side of the header for the current page (cleared on every navigation). */
export function setHeaderActions(...nodes) { headActions?.replaceChildren(...nodes.filter(Boolean)); }
/** Chat header actions: an empty chat offers the temporary-chat switch; an open chat offers New chat + its menu. */
function chatHeaderActions() {
  if (!headActions) return;
  if (state.chat?.id) {
    setHeaderActions(state.chat.temporary ? h('span', { class: 'temp-badge', title: 'Not saved to history' }, icon('ghost'), 'Incognito') : null,
      h('button', { class: 'icon-btn', 'aria-label': 'New chat', title: 'New chat (Ctrl+K)', onclick: newChat }, icon('edit')), moreBtn);
    moreBtn.classList.remove('hidden');
  } else if (state.temporary) {
    setHeaderActions(h('button', { class: 'icon-btn', 'aria-label': 'Close incognito chat', title: 'Close incognito chat', onclick: () => { state.temporary = false; chatHeaderActions(); renderMessages(); renderComposer(); } }, icon('close')));
  } else {
    setHeaderActions(h('button', { class: 'icon-btn ghost-btn', 'aria-label': 'Incognito chat', title: 'Incognito chat — not saved to history or memory',
      onclick: () => { state.temporary = true; chatHeaderActions(); renderMessages(); renderComposer(); } }, icon('ghost')));
  }
  shellEl?.classList.toggle('incognito', !!(state.temporary || state.chat?.temporary));
  shellEl?.classList.toggle('has-chat', !!state.chat?.id);
}

/** Unread notifications next to "Notifications" in the menu (from the server). */
let unreadAt = 0;
export async function refreshUnread(force = true) {
  const link = avatarEl;
  if (!link || (!force && Date.now() - unreadAt < 2_000)) return;
  unreadAt = Date.now();
  try {
    const { unread, notifications } = await api('/api/notifications');
    showSystemNotification(notifications);
    link.querySelector('.count')?.remove();
    if (unread) link.append(h('span', { class: 'count', 'aria-label': `${unread} unread` }, String(unread)));
  } catch { /* ignore */ }
}
// Browser notifications (opt-in in Settings → Notifications): each new unread notification once, as a system notification.
let lastNotifSeen = null;
function showSystemNotification(list) {
  let on = false; try { on = localStorage.getItem('approx.browserNotify') === '1'; } catch { /* storage blocked */ }
  const newest = (list || []).find((n) => !n.read_at);
  if (lastNotifSeen === null) { lastNotifSeen = newest?.id || ''; return; }   // first load: nothing is "new"
  if (!newest || newest.id === lastNotifSeen) return;
  lastNotifSeen = newest.id;
  if (on && 'Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
    const n = new Notification(newest.title, { body: newest.body, tag: newest.id });
    n.onclick = () => { window.focus(); if (newest.link) location.hash = newest.link; n.close(); };
  } else if (document.visibilityState === 'visible') toast(newest.title);
}
export function openDrawer() { shellEl?.classList.add('drawer-open'); refreshRecent(); refreshUnread(); drawerEl?.querySelector('a, button')?.focus({ preventScroll: true }); }
export function closeDrawer() { shellEl?.classList.remove('drawer-open'); }

/** Recent sessions in the drawer: real chats from the backend, cached (instant) and refreshed in the background. */
export function refreshRecent(force = false) {
  if (!recentEl) return;
  if (force) invalidate('/api/recents');
  const LINK = { chat: (x) => `#/c/${x.id}`, artifact: (x) => `#/workspace/${x.id}`, scheduled: () => '#/scheduled' };
  const TAG = { chat: 'Chat', co_approx: 'Approx Work', code: 'Code', education: 'Education', artifact: 'Artifact', scheduled: 'Scheduled' };
  const ICONS = { chat: 'chat', co_approx: 'work', code: 'codebr', education: 'doc', artifact: 'layers', scheduled: 'clock' };
  const draw = (r) => recentEl.replaceChildren(...(r.recents.length ? r.recents.map((x) => h('a', { href: (LINK[x.type] || ((y) => `#/s/${y.id}`))(x),
    class: `recent-item${state.chat?.id === x.id ? ' active' : ''}`, title: `${x.title} · ${TAG[x.type] || ''}` }, h('span', { class: 'recent-icon', 'aria-hidden': 'true' }, icon(ICONS[x.type] || 'chat')),
    h('span', { class: 'recent-title' }, x.title), x.status === 'running' ? h('span', { class: 'recent-dot', 'aria-label': 'Running' }) : null))
    : [h('div', { class: 'small muted pad' }, 'Nothing yet.')]));
  if (!recentEl.childElementCount) recentEl.replaceChildren(...[1, 2, 3, 4].map(() => h('div', { class: 'skeleton line' })));
  cached('/api/recents', 15_000, draw).then(draw).catch(() => recentEl.replaceChildren(h('div', { class: 'small muted pad' }, 'Could not load recents.')));
}
export function setMain(...nodes) { mainSeq++; mainEl.replaceChildren(...nodes); }

function pageSkeleton() {
  return h('div', { class: 'page page-skeleton', role: 'status', 'aria-label': 'Loading' }, ...[0, 1, 2, 3, 4].map(() => h('div', { class: 'skeleton card-sk' })));
}
export function hideComposer() { composerEl.classList.add('hidden'); }

export function modeLabel(mode = state.mode) {
  const d = state.modeDetails.find((x) => x.id === mode);
  return d ? d.label : (mode ? mode[0].toUpperCase() + mode.slice(1) : 'Medium');
}
export function modelLabel() {
  const m = state.models.find((x) => x.id === state.model);
  return m ? m.name : 'Auto';
}
function updateIndicator() {
  const el = document.getElementById('model-indicator'); if (el) el.textContent = modelLabel();
  const c = document.querySelector('#model-chip .sub'); if (c) c.textContent = `${modelLabel()} · ${modeLabel()}`;
  // Keep every mode toggle on screen (composer + model sheet) showing the same selected mode.
  for (const b of document.querySelectorAll('.mode-toggle button[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode));
}

export async function openModelPicker() {
  // Fresh list every time: the server decides which models are in the picker (e.g. Nick 4.8 once it is verified and live).
  try { const m = await api('/api/models'); state.models = m.models; } catch { /* keep the last known list */ }
  sheet('Model', (s, close) => {
    const opt = (id, name, desc, usable, badge) => h('button', { class: 'option', role: 'radio', 'aria-checked': String(state.model === id), disabled: !usable,
      onclick: () => { state.model = id; updateIndicator(); close(); } },
    h('div', { class: 'grow' }, h('div', { class: 'row' }, h('span', { class: 'name' }, name), badge), h('div', { class: 'small muted' }, desc)));
    s.append(opt('auto', 'Auto', 'Approx routes each message to the best model you have access to.', true, h('span', { class: 'badge green' }, 'Recommended')));
    // Only models this account is allowed to use are listed; a permitted model that is not being served right now is
    // shown as unavailable rather than hidden or faked.
    for (const m of state.models.filter((x) => x.available && x.in_selector !== false)) {
      // Training and availability are separate facts from the server (API 1.13) — never "Not trained" as an availability.
      const sub = [m.active_version ? `v${m.active_version}` : null, m.training_label ? `Training: ${m.training_label}` : (m.lifecycle && m.lifecycle.state !== 'ACTIVE' ? m.lifecycle.label : null)].filter(Boolean).join(' · ');
      // Only models the server reports "online" are selectable (status comes from live serving evidence, never the catalog).
      const usable = m.selectable !== undefined ? m.selectable : (m.backend !== 'unavailable' && m.backend !== 'no_active_version');
      s.append(opt(m.id, m.name, m.description + (sub ? `  (${sub})` : '') + (!usable && m.status_reason ? ` — ${m.status_reason}` : ''), usable, modelBadge(m)));
    }
    const locked = state.models.filter((x) => !x.available).length;
    if (locked) s.append(h('p', { class: 'small muted' }, `${locked} more model${locked > 1 ? 's' : ''} need a different plan or access grant — see Settings → Capabilities.`));
    s.append(h('h3', {}, 'Response mode'), h('p', { class: 'small muted' }, 'How much effort the model spends on each reply. Separate from the model.'), modeToggle(close));
  });
}
export function modeToggle(after) {
  const wrap = h('div', { class: 'mode-toggle', role: 'group', 'aria-label': 'Efficiency mode' });
  const modes = state.modeDetails.length ? state.modeDetails : state.modes.map((id) => ({ id, label: id }));
  for (const d of modes) {
    wrap.append(h('button', { type: 'button', 'data-mode': d.id, 'aria-pressed': String(state.mode === d.id), title: d.description || '', onclick: () => {
      state.mode = d.id; for (const b of wrap.children) b.setAttribute('aria-pressed', String(b.getAttribute('data-mode') === d.id)); updateIndicator(); after?.();
    } }, d.label));
  }
  return wrap;
}
const STATUS_LABEL = { configured: 'Not trained', training: 'Training', trained: 'Trained', packaged: 'Packaged', deploying: 'Deploying', offline: 'Offline', failed: 'Failed' };
function modelBadge(m) {
  if (!m.available) return h('span', { class: 'badge' }, m.tier === 'restricted' ? 'Restricted' : 'Premium');
  // Server-made availability label (Ready / Active / Offline / Unavailable / Not configured / Training), same as Android.
  if (m.status_label) {
    if (m.simulator && ['ready', 'active'].includes(m.runtime_status)) return h('span', { class: 'badge warn' }, 'Simulator');
    if (['ready', 'active'].includes(m.runtime_status)) return h('span', { class: 'badge green' }, m.production_ready ? 'Live' : m.status_label);
    return h('span', { class: `badge ${m.runtime_status === 'not_configured' ? '' : 'warn'}` }, m.status_label);
  }
  if (m.private) { /* FAB 500X: only visible because this account holds a grant */ }
  if (m.status && m.status !== 'online') return h('span', { class: `badge ${m.status === 'failed' ? 'error' : 'warn'}` }, STATUS_LABEL[m.status] || m.status);
  if (m.backend === 'unavailable') return h('span', { class: 'badge warn' }, 'Offline');
  if (m.backend === 'no_active_version') return h('span', { class: 'badge warn' }, 'No active version');
  if (m.backend === 'dev-simulator') return h('span', { class: 'badge warn' }, 'Simulator');
  if (m.production_ready) return h('span', { class: 'badge green' }, 'Live');
  if (m.backend === 'active' || m.backend === 'configured') return h('span', { class: 'badge' }, 'Preview');
  return null;
}

// ---------------- chat ----------------
export function newChat() {
  leaveTemporary();
  state.chat = null; state.messages = []; state.attachments = []; state.projectId = null; state.temporary = false; go('#/');
}
/** A temporary chat is deleted as soon as the person leaves it (the server also purges any left over after 24 h). */
function leaveTemporary(nextId = null) {
  const c = state.chat;
  if (c?.temporary && c.id && c.id !== nextId) api(`/api/chats/${c.id}?purge=1`, { method: 'DELETE' }).catch(() => {});
}

async function chatView(id) {
  composerEl.classList.remove('hidden');
  if (id) {
    leaveTemporary(id);
    try {
      const r = await api(`/api/chats/${id}`);
      state.chat = r.chat; state.messages = r.messages; state.mode = r.chat.mode; state.projectId = r.chat.project_id;
    } catch (e) { toast(e.message); return go('#/'); }
  } else if (!state.chat || state.chat.id) { state.chat = null; state.messages = []; }
  setHeaderTitle(state.chat?.title || 'New chat');
  chatHeaderActions();
  for (const a of document.querySelectorAll('.recent-item')) a.classList.toggle('active', a.getAttribute('href') === `#/c/${state.chat?.id}`);
  renderMessages();
  renderComposer();
}

// ---- conversation menu (⋯): rename, share, export, archive, delete ----
function conversationMarkdown() {
  return [`# ${state.chat?.title || 'Conversation'}`, ''].concat(state.messages.filter((m) => m.role !== 'system')
    .flatMap((m) => [`## ${m.role === 'user' ? 'You' : 'Approx AI'}`, '', m.content, ''])).join('\n');
}
function openChatMenu() {
  const c = state.chat; if (!c?.id) return;
  sheet('Session', (s, close) => {
    const item = (ic, label, fn, danger) => h('button', { class: `list-item${danger ? ' danger' : ''}`, onclick: async () => { close(); try { await fn(); } catch (e) { toast(e.message); } } }, icon(ic), h('span', { class: 'grow' }, label));
    s.append(h('div', { class: 'list' },
      item('plus', 'New chat', () => newChat()),
      item('search', 'Search conversations', () => go('#/history?search')),
      item('folder', c.project_id ? 'Move to another project' : 'Add to project', async () => {
        const r = await api('/api/projects');
        const projects = (r.projects || []).filter((p) => p.id !== c.project_id);
        sheet('Move to project', (s2, close2) => {
          s2.append(h('div', { class: 'list' },
            ...projects.map((p) => h('button', { class: 'list-item', onclick: async () => { close2(); await api(`/api/chats/${c.id}`, { method: 'PATCH', body: { project_id: p.id } }); c.project_id = p.id; refreshRecent(true); toast(`Moved to ${p.name}`); } }, icon('folder'), h('span', { class: 'grow' }, p.name))),
            c.project_id ? h('button', { class: 'list-item', onclick: async () => { close2(); await api(`/api/chats/${c.id}`, { method: 'PATCH', body: { project_id: null } }); c.project_id = null; toast('Removed from project'); } }, icon('close'), h('span', { class: 'grow' }, 'Remove from project')) : null),
            projects.length ? null : h('p', { class: 'muted small' }, 'No other projects yet — create one in Projects.'));
        });
      }),
      item('link', 'Connectors for this chat', () => chatConnectorsSheet(c)),
      item('branch', 'Copy branch', async () => {
        const r = await api(`/api/chats/${c.id}/branch`, { method: 'POST', body: {} });
        refreshRecent(true); toast(`Branch created (${r.copied_messages} messages)`); go(`#/c/${r.chat.id}`);
      }),
      item('tasks', 'Background tasks', () => pages.openTasksSheet()),
      item('share', 'Share', async () => {
        const text = conversationMarkdown();
        if (navigator.share) { try { await navigator.share({ title: c.title || 'Approx AI conversation', text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
        await navigator.clipboard.writeText(text); toast('Conversation copied — paste it anywhere to share');
      }),
      item('edit', 'Rename', async () => {
        const t = await promptDialog('Rename session', 'Title', c.title); if (!t) return;
        await api(`/api/chats/${c.id}`, { method: 'PATCH', body: { title: t } }); c.title = t; setHeaderTitle(t); refreshRecent(true); toast('Renamed');
      }),
      item('archive', 'Archive', async () => { await api(`/api/chats/${c.id}`, { method: 'PATCH', body: { archived: true } }); refreshRecent(true); toast('Archived'); newChat(); }),
      item('flag', 'Send feedback', () => pages.openFeedbackSheet({ chatId: c.id })),
      item('download', 'Export as Markdown', async () => {
        const r = await fetch(`/api/chats/${c.id}/export?format=md`, { credentials: 'same-origin' });
        if (!r.ok) throw new Error('Export failed. Please try again.');
        const blob = await r.blob(); const a = h('a', { href: URL.createObjectURL(blob), download: `${(c.title || 'conversation').replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'conversation'}.md` });
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); toast('Exported');
      }),
      item('trash', 'Delete', async () => {
        if (!(await confirmDialog('Delete session?', 'It moves to Trash in History, where you can restore it.', 'Delete', true))) return;
        await api(`/api/chats/${c.id}`, { method: 'DELETE' }); refreshRecent(true); toast('Moved to trash'); newChat();
      }, true)));
  });
}

function renderMessages() {
  const list = h('div', { class: 'messages', id: 'messages' });
  if (!state.messages.length) {
    const n = firstName({ displayName: state.user.display_name, email: state.user.email });
    list.classList.add('empty');
    if (state.temporary) {
      // Incognito chat (reference screen 2): label under the header, ghost mark, what it means, Learn more.
      list.append(h('div', { class: 'incognito-label' }, 'Incognito chat'), h('div', { class: 'welcome incognito' }, h('span', { class: 'incognito-mark', 'aria-hidden': 'true' }, icon('ghostfill')),
        h('p', { class: 'incognito-text' }, 'Incognito chats stay out of your history, memory, and search, and aren’t used to train Approx.'),
        h('a', { class: 'incognito-more', href: '#/settings/privacy' }, 'Learn more')));
    } else {
      // Welcome (reference screen 1): the Approx mark and one greeting line, centred.
      list.append(h('div', { class: 'welcome' }, h('img', { class: 'welcome-mark', src: '/assets/logo-mark-192.png', alt: '' }),
        h('h1', { class: 'greet' }, `Peace be upon you${n ? `, ${n}` : ''}`),
        !state.user.email_verified ? h('div', { class: 'alert warn' }, 'Verify your email to start chatting. ', h('a', { href: '#/verify' }, 'Enter code')) : null));
    }
  }
  for (const m of state.messages) list.append(messageEl(m));
  // A thread of a Work / Code / Education session: one tap back to its session (threads, tasks, files, tools).
  if (state.chat?.session_id) list.prepend(h('a', { class: 'session-crumb', href: `#/s/${state.chat.session_id}` }, icon('back'), 'Session · threads, tasks & files'));
  setMain(list);
  scrollDown(true);
}
// Follow new output only while the reader is at (or near) the bottom; `force` for the reader's own actions.
function scrollDown(force = false) {
  const near = mainEl.scrollHeight - mainEl.scrollTop - mainEl.clientHeight < 140;
  if (force || near) requestAnimationFrame(() => { mainEl.scrollTop = mainEl.scrollHeight; });
}

/**
 * Live activity of a reply, driven ONLY by the server's progress events (status / source / tool / image): what Approx
 * is really doing right now — browsing, which pages it opened or could not open, connector tools running, an image
 * being generated. Nothing here is simulated.
 */
const STAGE_ICON = { browsing: 'globe', searching: 'globe', found: 'globe', reading: 'globe', writing: 'edit', complete: 'check', image: 'wand', saving: 'wand', tools: 'tool' };
function activityPanel(initial) {
  const ic = h('span', { class: 'act-icon' });
  const label = h('span', { class: 'act-label' });
  const head = h('div', { class: 'act-head' }, ic, label);
  const list = h('ul', { class: 'act-list' });
  const el = h('div', { class: 'activity running', role: 'status', 'aria-live': 'polite' }, head, list);
  const items = new Map();
  const set = (stage, text) => { ic.replaceChildren(icon(STAGE_ICON[stage] || 'spark')); label.textContent = text; el.dataset.stage = stage; };
  const row = (key, cls, content) => {
    let li = items.get(key);
    if (!li) { li = h('li'); items.set(key, li); list.append(li); }
    li.className = cls; li.replaceChildren(...content);
  };
  if (initial) set(initial.stage, initial.label);
  let pages = 0; let failed = 0;
  return {
    el,
    status(d) { set(d.stage, d.label + (d.stage === 'complete' ? '' : '…')); if (d.stage === 'complete') { el.classList.remove('running'); el.classList.add('done'); } },
    source(d) {
      const key = d.request_url || d.url;
      if (d.state === 'read') pages++; if (d.state === 'failed') failed++;
      row(key, `src ${d.state}`, [h('span', { class: 'src-state', 'aria-hidden': 'true' }, d.state === 'read' ? icon('check') : d.state === 'failed' ? icon('close') : h('i', { class: 'mini-spin' })),
        h('span', { class: 'src-site' }, d.site || ''),
        d.state === 'failed' ? h('span', { class: 'src-title' }, `${d.title} — could not be opened (${d.error})`) : h('a', { class: 'src-title', href: d.url, target: '_blank', rel: 'noopener noreferrer' }, d.title)]);
    },
    tool(d) {
      row(d.id || `${d.connector}:${d.label}`, `src ${d.state === 'running' ? 'opening' : d.state === 'completed' ? 'read' : 'failed'}`,
        [h('span', { class: 'src-state', 'aria-hidden': 'true' }, d.state === 'completed' ? icon('check') : d.state === 'failed' ? icon('close') : h('i', { class: 'mini-spin' })),
          h('span', { class: 'src-site' }, d.connector || 'Tool'), h('span', { class: 'src-title' }, d.label)]);
      if (d.state === 'running') set('tools', `${d.label}…`);
    },
    summary() { return { label: label.textContent.replace(/…$/, ''), stage: el.dataset.stage, pages, failed, html: list.innerHTML }; },
    finish() { el.classList.remove('running'); if (!el.classList.contains('done')) el.classList.add('done'); },
  };
}
/** A finished reply's activity, collapsed (open to see the pages / tools it used). */
function activitySummary(a) {
  if (!a || !a.html) return null;
  const label = a.stage === 'complete' ? `Research complete · ${a.pages} source${a.pages === 1 ? '' : 's'} read${a.failed ? ` · ${a.failed} could not be opened` : ''}` : (a.label || 'Activity');
  const d = h('details', { class: 'activity done' }, h('summary', { class: 'act-head' }, h('span', { class: 'act-icon' }, icon(a.stage === 'complete' ? 'check' : 'tool')), h('span', { class: 'act-label' }, label)));
  const ul = h('ul', { class: 'act-list' }); ul.innerHTML = a.html; d.append(ul);   // html built by activityPanel from escaped nodes
  return d;
}
/** Images in a message: the person's own uploads and generated images, from the authenticated download route. */
function imageFigures(m) {
  const imgs = (m.attachments || []).filter((a) => a.kind === 'image' && a.id);
  if (!imgs.length) return null;
  return h('div', { class: `msg-images ${m.role}` }, imgs.map((a) => {
    const src = `/api/files/${encodeURIComponent(a.id)}/download`;
    return h('figure', { class: 'msg-image' }, h('img', { src, alt: a.generated ? `Generated image: ${m.content.slice(0, 120)}` : a.filename, loading: 'lazy', decoding: 'async' }),
      a.generated ? h('figcaption', {}, h('a', { class: 'btn small', href: src, download: a.filename }, icon('download'), 'Download'),
        navigator.share ? h('button', { class: 'btn small', type: 'button', onclick: async () => {
          try { const b = await (await fetch(src, { credentials: 'same-origin' })).blob(); await navigator.share({ files: [new File([b], a.filename, { type: b.type })] }); } catch (e) { if (e.name !== 'AbortError') toast('Sharing is not available here — use Download.'); }
        } }, icon('share'), 'Share') : null) : null);
  }));
}

function messageEl(m) {
  const isUser = m.role === 'user';
  const bubble = h('div', { class: `bubble ${isUser ? '' : 'md'}` });
  if (isUser) { bubble.textContent = m.content; if (/[؀-ۿ]/.test(m.content)) bubble.setAttribute('dir', 'rtl'); }
  else bubble.innerHTML = markdown(m.content);
  bubble.addEventListener('click', (e) => { const b = e.target.closest('[data-copy-code]'); if (b) { navigator.clipboard.writeText(b.closest('pre').querySelector('code').textContent); toast('Code copied'); } });
  const nonImg = (m.attachments || []).filter((a) => !(a.kind === 'image' && a.id));
  const atts = nonImg.length ? h('div', { class: 'att-chips' }, nonImg.map((a) => h('span', { class: 'chip' }, icon('file'), a.filename))) : null;
  const figs = imageFigures(m);
  const actions = h('div', { class: 'actions' },
    h('button', { 'aria-label': 'Copy', title: 'Copy', onclick: () => { navigator.clipboard.writeText(m.content); toast('Copied'); } }, icon('copy')),
    !isUser && 'speechSynthesis' in window ? h('button', { 'aria-label': 'Read aloud', title: 'Read aloud', onclick: (e) => {
      const b = e.currentTarget;
      if (b.getAttribute('aria-pressed') === 'true') { speechSynthesis.cancel(); b.setAttribute('aria-pressed', 'false'); return; }
      b.setAttribute('aria-pressed', 'true'); speak(m.content, { onEnd: () => b.setAttribute('aria-pressed', 'false') });
    } }, icon('play2')) : null,
    !isUser ? h('button', { 'aria-label': (m.attachments || []).some((a) => a.generated) ? 'Generate again' : 'Regenerate', title: (m.attachments || []).some((a) => a.generated) ? 'Generate again' : 'Regenerate', onclick: () => regenerate((m.attachments || []).some((a) => a.generated) ? 'image' : null) }, icon('refresh')) : null,
    !isUser ? h('button', { 'aria-label': 'Save to Workspace', title: 'Save to Approx Workspace', onclick: () => saveToWorkspace(m) }, icon('save')) : null,
    ...(!isUser && m.id && state.chat?.id ? feedbackButtons(m) : []),
    isUser ? h('button', { 'aria-label': 'Edit', title: 'Edit and resend', onclick: () => {
      const ta = document.getElementById('prompt'); if (!ta) return;
      ta.value = m.content; ta.dispatchEvent(new Event('input')); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    } }, icon('edit')) : null);
  const meta = h('div', { class: 'meta' }, actions,
    !isUser && m.model_id ? h('span', { class: 'tag', title: m.route_reason || '' }, `${state.models.find((x) => x.id === m.model_id)?.name || m.model_id} · ${modeLabel(m.mode)}`) : null,
    m.created_at ? h('span', {}, fmtTime(m.created_at)) : null);
  return h('article', { class: `msg ${m.role} ${m.status === 'error' ? 'error' : ''}`, 'data-id': m.id || '' }, isUser ? figs : activitySummary(m.activity), atts, bubble, isUser ? null : figs, meta);
}

// 👍 / 👎 / Report on an assistant reply (stored per message; tapping the active rating clears it).
function feedbackButtons(m) {
  const fb = m.feedback || { rating: null, reported: false };
  const send = async (body) => {
    const r = await api(`/api/chats/${state.chat.id}/messages/${m.id}/feedback`, { method: 'POST', body });
    m.feedback = r.feedback; up.setAttribute('aria-pressed', String(r.feedback.rating === 'up')); down.setAttribute('aria-pressed', String(r.feedback.rating === 'down'));
    flag.classList.toggle('reported', r.feedback.reported);
  };
  const up = h('button', { 'aria-label': 'Good response', title: 'Good response', 'aria-pressed': String(fb.rating === 'up'),
    onclick: () => send({ rating: m.feedback?.rating === 'up' ? null : 'up' }).then(() => toast('Thanks for the feedback')).catch((e) => toast(e.message)) }, icon('up'));
  const down = h('button', { 'aria-label': 'Bad response', title: 'Bad response', 'aria-pressed': String(fb.rating === 'down'),
    onclick: () => send({ rating: m.feedback?.rating === 'down' ? null : 'down' }).then(() => toast('Thanks — this helps improve Approx')).catch((e) => toast(e.message)) }, icon('down'));
  const flag = h('button', { class: fb.reported ? 'reported' : '', 'aria-label': 'Report response', title: 'Report this response', onclick: () => {
    sheet('Report this response', (s, close) => {
      const note = h('textarea', { class: 'input', rows: '3', maxlength: '1000', placeholder: 'What went wrong? (optional)' });
      const reasons = [['incorrect', 'Incorrect or misleading'], ['harmful', 'Harmful or unsafe'], ['unhelpful', 'Not helpful'], ['other', 'Something else']];
      s.append(h('div', { class: 'list' }, reasons.map(([k, label]) => h('button', { class: 'list-item', onclick: async () => {
        try { await send({ rating: m.feedback?.rating || 'down', report: true, reason: k, comment: note.value.trim() || undefined }); close(); toast('Report sent. Thank you.'); } catch (e) { toast(e.message); }
      } }, h('span', { class: 'grow' }, label)))), h('div', { class: 'field' }, note));
    });
  } }, icon('flag'));
  return [up, down, flag];
}

async function saveToWorkspace(m) {
  const code = /```(\w*)\n([\s\S]*?)```/.exec(m.content);
  const body = code ? { title: `Code from ${state.chat?.title || 'chat'}`, kind: 'code', language: code[1] || '', content: code[2], chat_id: state.chat?.id }
    : { title: state.chat?.title || 'Document', kind: 'document', content: m.content, chat_id: state.chat?.id };
  try { const r = await api('/api/workspace/artifacts', { method: 'POST', body }); toast('Saved to Approx Workspace'); go(`#/workspace/${r.artifact.id}`); } catch (e) { toast(e.message); }
}

function renderComposer() {
  // Composer (reference screen 1): one rounded row — + · message · mic · send. The active tool (Research / Image) sits
  // above the text as a removable chip; tools are chosen from +. The model selector lives in the header.
  const ta = h('textarea', { id: 'prompt', rows: '1', placeholder: 'Type a message', 'aria-label': 'Message', dir: 'auto', maxlength: '100000', enterkeyhint: 'send' });
  const send = h('button', { class: 'round send', 'aria-label': 'Send', disabled: true }, icon('send'));
  const chips = h('div', { class: 'att-chips', id: 'att-chips' });
  const toolChip = h('div', { class: 'tool-chips' });
  // Empty composer: the black button is Voice (dictate one turn, send it, read the reply aloud); with text it sends.
  const voiceOK = !!(window.SpeechRecognition || window.webkitSpeechRecognition) && 'speechSynthesis' in window;
  const sync = () => {
    ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.4) + 'px';
    const empty = !ta.value.trim();
    const voice = voiceOK && empty && !state.streaming;
    send.classList.toggle('voice', voice);
    if (!state.streaming) { send.replaceChildren(icon(voice ? 'waveform' : 'send')); send.setAttribute('aria-label', voice ? 'Voice' : 'Send'); }
    send.disabled = !state.streaming && empty && !voiceOK;
  };
  ta.addEventListener('input', sync);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); if (!send.disabled) send.click(); } });
  send.addEventListener('click', () => {
    if (state.streaming) { state.streaming.abort(); return; }
    const text = ta.value.trim();
    if (!text) {   // Voice: dictate now; when dictation ends with words, send and read the answer aloud
      if (!send.classList.contains('voice')) return;
      state.voiceTurn = true; toast('Listening… tap the mic or pause to finish', 2000);
      document.querySelector('.composer .mic')?.startDictation?.();
      return;
    }
    ta.value = ''; sync(); sendMessage(text, send);
  });
  const renderChips = () => chips.replaceChildren(...state.attachments.map((a) => h('span', { class: 'chip' }, icon(a.kind === 'image' ? 'image' : 'file'), `${a.filename} · ${fmtBytes(a.size)}`,
    h('button', { 'aria-label': `Remove ${a.filename}`, onclick: () => { state.attachments = state.attachments.filter((x) => x.id !== a.id); renderChips(); } }, '×'))));
  renderChips();
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const PLACE = { research: 'What should Approx research on the web?', image: 'Describe the image you want', null: SR ? 'Type or hold to talk' : 'Type a message' };
  const TOOL = { research: ['globe', 'Research'], image: ['wand', 'Image'] };
  function setTool(t) {
    state.tool = t;
    toolChip.replaceChildren(...(t ? [h('span', { class: 'tool-chip', 'data-tool': t }, icon(TOOL[t][0]), TOOL[t][1],
      h('button', { 'aria-label': `Turn off ${TOOL[t][1]}`, onclick: () => setTool(null) }, '×'))] : []));
    ta.placeholder = PLACE[t] || PLACE.null; ta.focus();
  }
  setTool(state.tool || null);
  const plus = h('button', { class: 'round plus', 'aria-label': 'Add files and tools', onclick: () => openPlusMenu(renderChips, ta, setTool) }, icon('plus'));
  const mic = micButton(ta, sync);
  composerEl.replaceChildren(h('div', { class: 'composer' }, chips, toolChip,
    h('div', { class: 'composer-row' }, plus, ta, mic, send)),
  h('div', { class: 'composer-note' }, usageNote()));
  updateIndicator();
  sync();
}
/** Read text aloud with the device voice, using Settings → Voice and dictation (style, language, speed). */
const VOICE_STYLE = { buttery: 1.0, airy: 1.18, mellow: 0.86, glassy: 1.08, rounded: 0.94 };
export function speak(text, { onEnd } = {}) {
  if (!('speechSynthesis' in window)) { toast('Reading aloud is not supported in this browser.'); return null; }
  const p = state.settings?.prefs || {};
  const plain = String(text).replace(/```[\s\S]*?```/g, ' code block. ').replace(/[#*_`>|]/g, ' ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 6000);
  const u = new SpeechSynthesisUtterance(plain);
  const lang = p.voice_language === 'ur' || (p.voice_language === 'auto' && /[\u0600-\u06FF]/.test(plain)) ? 'ur-PK' : 'en-US';
  u.lang = lang; u.rate = { slow: 0.85, normal: 1, fast: 1.2 }[p.voice_speed || 'normal']; u.pitch = VOICE_STYLE[p.voice_style || 'buttery'] || 1;
  const v = speechSynthesis.getVoices().find((x) => x.lang?.startsWith(lang.slice(0, 2))); if (v) u.voice = v;
  u.onend = () => onEnd?.(); u.onerror = () => onEnd?.();
  speechSynthesis.cancel(); speechSynthesis.speak(u);
  return u;
}

/**
 * Voice input with the browser's own speech recognition (not rendered where the browser has none — no fake mic).
 * Stable dictation: continuous mode; if the browser ends a session the person did not stop (silence / time limit),
 * it restarts and keeps the text so far. Recording bar: timer, Pause/Resume, Stop, Cancel (restores the text).
 */
function micButton(ta, sync) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  let rec = null; let wanted = false; let paused = false; let before = ''; let base = ''; let startedAt = 0; let timer = null; let total = 0;
  const btn = h('button', { class: 'round mic', type: 'button', 'aria-label': 'Voice input', title: 'Voice input', 'aria-pressed': 'false' }, icon('mic'));
  const clock = h('span', { class: 'rec-clock', 'aria-live': 'off' }, '0:00');
  const pauseBtn = h('button', { class: 'btn small', type: 'button' }, 'Pause');
  const bar = h('div', { class: 'rec-bar hidden', role: 'status' }, h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), clock, pauseBtn,
    h('button', { class: 'btn small primary', type: 'button', onclick: () => finish(true) }, 'Stop'),
    h('button', { class: 'btn small', type: 'button', onclick: () => finish(false) }, 'Cancel'));
  const tick = () => { const s = Math.floor((total + (paused ? 0 : Date.now() - startedAt)) / 1000); clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const setListening = (on) => { btn.classList.toggle('listening', on); btn.setAttribute('aria-pressed', String(on)); btn.setAttribute('aria-label', on ? 'Stop listening' : 'Voice input'); bar.classList.toggle('hidden', !on); };
  const session = () => {
    rec = new SR(); rec.interimResults = true; rec.continuous = !state.voiceTurn;   // a voice turn ends at the first pause
    const dl = state.settings?.prefs?.dictation_language;
    rec.lang = dl && dl !== 'auto' ? dl : state.user?.language === 'ur' ? 'ur-PK' : (navigator.language || 'en-US');
    base = ta.value ? ta.value.replace(/\s*$/, ' ') : '';
    const began = Date.now();
    rec.onresult = (e) => { let t2 = ''; for (const r of e.results) t2 += r[0].transcript; ta.value = base + t2; sync(); };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { wanted = false; toast('Microphone access was blocked. Allow it in your browser settings to use voice input.'); }
      else if (e.error === 'audio-capture') { wanted = false; toast('No microphone was found.'); }
    };
    rec.onend = () => {
      rec = null;
      // The browser ended it (pause in speech, time limit) but the person is still dictating: continue seamlessly.
      if (wanted && !paused && !state.voiceTurn && Date.now() - began > 2000) { try { session(); return; } catch { /* fall through */ } }
      if (!paused) { wanted = false; clearInterval(timer); setListening(false); ta.focus(); voiceTurnDone(); }
    };
    rec.start();
  };
  function finish(keep) {
    wanted = false; paused = false; clearInterval(timer);
    if (rec) rec.stop();
    if (!keep) { ta.value = before; sync(); state.voiceTurn = false; }
    setListening(false); ta.focus();
    if (keep && !rec) voiceTurnDone();
  }
  // Voice (empty-composer button): the dictated words are sent and the reply is read aloud.
  function voiceTurnDone() {
    if (!state.voiceTurn) return;
    state.voiceTurn = false;
    if (ta.value.trim()) { state.speakNext = true; document.querySelector('.composer .send')?.click(); }
  }
  pauseBtn.addEventListener('click', () => {
    if (!paused) { paused = true; total += Date.now() - startedAt; pauseBtn.textContent = 'Resume'; if (rec) rec.stop(); }
    else { paused = false; startedAt = Date.now(); pauseBtn.textContent = 'Pause'; try { session(); } catch { finish(true); } }
    tick();
  });
  // Hold to talk (reference composer "Type or hold to talk"): pressing and holding records until release.
  let holdTimer = null; let held = false;
  btn.addEventListener('pointerdown', () => { held = false; holdTimer = setTimeout(() => { if (wanted) return; held = true; btn.click(); }, 380); });
  const release = () => { clearTimeout(holdTimer); if (held) { held = false; setTimeout(() => finish(true), 250); } };
  btn.addEventListener('pointerup', release); btn.addEventListener('pointerleave', release);
  btn.addEventListener('click', (e) => {
    if (held && e.isTrusted) return;   // the press already started recording
    if (wanted || paused) return finish(true);
    before = ta.value; wanted = true; paused = false; total = 0; startedAt = Date.now(); pauseBtn.textContent = 'Pause';
    try { session(); setListening(true); timer = setInterval(tick, 500); tick(); } catch { wanted = false; setListening(false); }
  });
  btn.startDictation = () => { if (!wanted) btn.click(); };
  return h('span', { class: 'mic-wrap' }, bar, btn);
}

function usageNote() {
  const u = state.usage?.window;
  void u;   // usage is shown in Settings → Usage, not under the composer
  return 'Approx AI is not a human. Please double-check important answers.';
}

async function sendMessage(text, sendBtn) {
  // The message and the "responding" indicator appear at once; a new chat is created while they are on screen
  // (before: the message only appeared after the chat-creation round trip — seconds on a cold start).
  const creating = state.chat ? null : api('/api/chats', { method: 'POST', body: { model: state.model, mode: state.mode, project_id: state.projectId || undefined, ...(state.temporary ? { temporary: true } : {}) } });
  const attachments = state.attachments; state.attachments = [];
  document.getElementById('att-chips')?.replaceChildren();
  const userMsg = { role: 'user', content: text, attachments, created_at: Date.now() };
  state.messages.push(userMsg);
  const list = document.getElementById('messages');
  list.querySelector('.welcome')?.remove();
  list.append(messageEl(userMsg));
  const tool = state.tool || null;
  if (tool === 'image') { state.tool = null; document.querySelector('.tool-chips')?.replaceChildren(); const p = document.getElementById('prompt'); if (p) p.placeholder = 'Type a message'; }
  // Immediate feedback: the request is on its way. The activity line then follows the server's real progress events.
  const act = activityPanel(tool === 'research' ? { stage: 'browsing', label: 'Starting research…' } : tool === 'image' ? { stage: 'image', label: 'Preparing image…' } : null);
  const body = h('div', { class: 'md' }, h('span', { class: 'typing', 'aria-label': 'Approx AI is responding' }, h('i'), h('i'), h('i')));
  const live = h('article', { class: 'msg assistant' }, tool ? act.el : null, h('div', { class: 'bubble' }, body));
  list.append(live); scrollDown(true);
  const showAct = () => { if (!act.el.isConnected) live.prepend(act.el); };
  // Busy from the first moment: a second tap stops instead of sending a duplicate.
  const ctrl = new AbortController();
  state.streaming = ctrl; sendBtn.replaceChildren(icon('stop')); sendBtn.disabled = false; sendBtn.setAttribute('aria-label', 'Stop');
  if (creating) {
    try {
      const r = await creating;
      state.chat = r.chat; history.replaceState(null, '', `#/c/${r.chat.id}`);
      setHeaderTitle(r.chat.title); chatHeaderActions();
    } catch (e) {
      live.replaceWith(h('article', { class: 'msg assistant error' }, h('div', { class: 'bubble' }, h('p', {}, e.message))));
      state.streaming = null; sendBtn.replaceChildren(icon('send')); sendBtn.setAttribute('aria-label', 'Send');
      return;
    }
  }
  let acc = ''; let routeInfo = null; let pending = false; let finished = false; let stalled = false;
  // Watchdog: if nothing arrives for 75 s the request is stopped with a clear message (the server's own limits end
  // earlier; this only guards against a dead connection — never an endless "typing" indicator).
  let idle;
  const touch = () => { clearTimeout(idle); idle = setTimeout(() => { stalled = true; ctrl.abort(); }, 75_000); };
  touch();
  const paint = () => { pending = false; body.innerHTML = markdown(acc); scrollDown(); };
  let imgFig = null;
  try {
    await stream(`/api/chats/${state.chat.id}/messages`, { content: text, model: state.model, mode: state.mode, attachments: attachments.map((a) => a.id), ...(tool ? { tool } : {}) }, {
      route: (r) => { touch(); routeInfo = r; },
      status: (d) => { touch(); showAct(); act.status(d); scrollDown(); },
      source: (d) => { touch(); showAct(); act.source(d); scrollDown(); },
      tool: (d) => { touch(); showAct(); act.tool(d); scrollDown(); },
      image: (d) => { touch(); imgFig = imageFigures({ role: 'assistant', content: text, attachments: [d.file] }); live.querySelector('.bubble').after(imgFig); body.replaceChildren(); scrollDown(true); },
      delta: (d) => { touch(); acc += d.text; if (!pending) { pending = true; requestAnimationFrame(paint); } },
      done: (d) => {
        finished = true;
        state.usage = d.usage;
        if (d.memory_saved) toast(`Saved to memory: “${d.memory_saved.content.slice(0, 40)}”`);
        state.chat.title = d.title; setHeaderTitle(d.title); refreshRecent(true);
        act.finish();
        const msg = { id: d.message_id, role: 'assistant', content: d.content ?? acc, attachments: d.attachments || [], model_id: routeInfo?.model_id, mode: routeInfo?.mode, route_reason: routeInfo?.reason, created_at: Date.now(),
          activity: act.el.isConnected ? act.summary() : null };
        state.messages.push(msg); live.replaceWith(messageEl(msg));
        if (state.speakNext) { state.speakNext = false; speak(msg.content); }
      },
      error: (e) => { throw new ApiError(500, { error: e }); },
    }, ctrl.signal);
    if (!finished) throw new Error('The connection closed before the answer finished. Your question is saved — tap Retry.');
  } catch (e) {
    const aborted = e.name === 'AbortError';
    const msg = stalled ? 'No response for 75 seconds — the request was stopped. Tap Retry.' : aborted ? 'Stopped.' : e.message;
    if (act.el.isConnected) { act.finish(); act.el.classList.add('failed'); }
    live.replaceWith(h('article', { class: 'msg assistant error' }, act.el.isConnected ? act.el : null, h('div', { class: 'bubble' }, acc ? h('div', { class: 'md', html: markdown(acc) }) : null, h('p', {}, msg)),
      h('div', { class: 'meta' }, h('div', { class: 'actions' }, h('button', { 'aria-label': 'Retry', title: 'Retry', onclick: () => { state.messages.pop(); renderMessages(); if (tool) state.tool = tool; sendMessage(text, document.querySelector('.round.send')); } }, icon('refresh'))),
        e.code === 'email_not_verified' ? h('a', { href: '#/verify' }, 'Verify email') : null, e.code === 'quota_exceeded' ? h('span', {}, 'Quota resets automatically.') : null)));
  } finally {
    clearTimeout(idle);
    state.streaming = null;
    const b = document.querySelector('.round.send');
    if (b) { b.replaceChildren(icon('send')); b.setAttribute('aria-label', 'Send'); b.disabled = !document.getElementById('prompt')?.value.trim(); document.getElementById('prompt')?.dispatchEvent(new Event('input')); }
    const note = document.querySelector('.composer-note'); if (note) note.textContent = usageNote();
  }
}

async function regenerate(tool = null) {
  if (!state.chat || state.streaming) return;
  const lastUserIdx = state.messages.map((m) => m.role).lastIndexOf('user');
  if (lastUserIdx < 0) return;
  const text = state.messages[lastUserIdx].content;
  // Server deletes the last turn and re-runs it.
  state.messages = state.messages.slice(0, lastUserIdx + 1);
  renderMessages();
  const list = document.getElementById('messages');
  const live = h('article', { class: 'msg assistant' }, h('div', { class: 'bubble md' }, h('span', { class: 'typing' }, h('i'), h('i'), h('i'))));
  list.append(live);
  let acc = ''; let routeInfo = null;
  try {
    await stream(`/api/chats/${state.chat.id}/regenerate`, { model: state.model, mode: state.mode, ...(tool ? { tool } : {}) }, {
      route: (r) => { routeInfo = r; },
      status: (d) => { live.querySelector('.bubble').replaceChildren(h('p', { class: 'muted' }, `${d.label}…`)); },
      delta: (d) => { acc += d.text; live.querySelector('.bubble').innerHTML = markdown(acc); },
      done: (d) => { state.usage = d.usage; const msg = { id: d.message_id, role: 'assistant', content: d.content ?? acc, attachments: d.attachments || [], model_id: routeInfo?.model_id, mode: routeInfo?.mode, created_at: Date.now() }; state.messages.push(msg); live.replaceWith(messageEl(msg)); },
      error: (e) => { throw new ApiError(500, { error: e }); },
    });
  } catch (e) { live.replaceWith(h('article', { class: 'msg assistant error' }, h('div', { class: 'bubble' }, e.message))); }
  void text;
}

// ---------------- Plus (+) menu ----------------
const ACCEPT = {
  file: '.txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.log,.py,.js,.ts,.tsx,.jsx,.java,.kt,.c,.cpp,.h,.cs,.go,.rs,.rb,.php,.swift,.sql,.html,.css,.sh,.toml,.ini,.pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.webp,.gif',
  image: '.png,.jpg,.jpeg,.webp,.gif', pdf: '.pdf', document: '.docx,.xlsx,.pptx,.txt,.md', data: '.csv,.tsv,.json,.xlsx',
};
function pickFiles(accept, renderChips, { capture, after } = {}) {
  const inp = h('input', { type: 'file', accept, multiple: !capture, capture: capture || undefined, class: 'hidden' });
  inp.addEventListener('change', async () => {
    for (const f of inp.files) {
      if (f.size > 10 * 1024 * 1024) { toast(`${f.name} is larger than 10 MB`); continue; }
      toast(`Uploading ${f.name}…`, 1200);
      try {
        const r = await upload(f, state.projectId);
        state.attachments.push(r.file); renderChips();
        if (!r.file.has_text && r.file.kind !== 'image') toast(`${r.file.filename}: no readable text was found in this file, so Approx can only see its name.`, 4500);
      } catch (e) { toast(`${f.name}: ${e.message}`, 4000); }
    }
    inp.remove(); after?.();
  });
  document.body.append(inp); inp.click();
}

function openPlusMenu(renderChips, ta, setTool) {
  sheet('Add', (s, close) => {
    const item = (ic, label, sub, fn) => h('button', { class: 'list-item', onclick: () => { close(); fn(); } }, h('span', { class: 'li-icon' }, icon(ic)),
      h('span', { class: 'grow' }, h('span', { class: 'title' }, label), sub ? h('span', { class: 'sub' }, sub) : null), icon('chevron'));
    const perm = state.settings?.permissions_mode === 'automatic' ? 'Automatic' : 'Manual';
    s.append(h('div', { class: 'list' },
      h('button', { class: 'list-item', id: 'model-chip', 'aria-label': 'Select model and mode', onclick: () => { close(); openModelPicker(); } }, h('span', { class: 'li-icon' }, icon('spark')),
        h('span', { class: 'grow' }, h('span', { class: 'title' }, 'Model'), h('span', { class: 'sub' }, `${modelLabel()} · ${modeLabel()}`)), icon('chevron')),
      setTool && state.settings?.prefs?.cap_research !== false ? item('globe', 'Research the web', 'Search, open and read pages; answer with sources', () => setTool('research')) : null,
      setTool && state.settings?.prefs?.cap_image !== false ? item('wand', 'Create an image', 'Generate an image from a description', () => setTool('image')) : null,
      item('image', 'Photo', 'Choose images from your gallery', () => pickFiles('image/*', renderChips)),
      item('file', 'Files', 'Documents, code, data, PDFs', () => pickFiles(ACCEPT.file, renderChips)),
      item('camera', 'Camera', 'Take a photo', () => pickFiles('image/*', renderChips, { capture: 'environment' })),
      item('layers', 'Add to session', 'Attach files you uploaded before', () => addFromLibrary(renderChips)),
      item('folder', 'Add to project', state.projectId ? 'This session is in a project' : 'Keep this session in a project', () => addToProject()),
      item('shield', 'Permissions', `${perm} — how Approx applies changes`, () => openPermissions())));
    void ta;
  });
}
/** Re-use files already in the person's library (no re-upload). */
async function addFromLibrary(renderChips) {
  sheet('Add to session', async (s, close) => {
    const list = h('div', { class: 'list' }, h('div', { class: 'skeleton line' }), h('div', { class: 'skeleton line' }));
    s.append(list);
    try {
      const r = await api('/api/files');
      const files = (r.files || []).filter((f) => !state.attachments.some((a) => a.id === f.id));
      list.replaceChildren(...(files.length ? files.slice(0, 50).map((f) => h('button', { class: 'list-item', onclick: () => { state.attachments.push(f); renderChips(); close(); toast(`${f.filename} added`); } },
        icon(f.kind === 'image' ? 'image' : 'file'), h('span', { class: 'grow' }, h('span', { class: 'title' }, f.filename), h('span', { class: 'sub' }, `${fmtBytes(f.size)} · ${fmtTime(f.created_at)}`))))
        : [h('p', { class: 'muted' }, 'No uploaded files yet. Use Photo, Files or Camera to add one.')]));
    } catch (e) { list.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
  });
}
/** Put this session (or the next new one) into a project; create a project inline if needed. */
async function addToProject() {
  sheet('Add to project', async (s, close) => {
    const list = h('div', { class: 'list' }, h('div', { class: 'skeleton line' }));
    const name = h('input', { class: 'input', placeholder: 'New project name', maxlength: '80', 'aria-label': 'New project name' });
    const apply = async (pid, pname) => {
      if (state.chat?.id) { await api(`/api/chats/${state.chat.id}`, { method: 'PATCH', body: { project_id: pid } }); state.chat.project_id = pid; }
      state.projectId = pid; invalidate('/api/projects'); close(); toast(`Added to ${pname}`);
    };
    s.append(list, h('div', { class: 'row' }, name, h('button', { class: 'btn', onclick: async () => {
      if (!name.value.trim()) return name.focus();
      try { const r = await api('/api/projects', { method: 'POST', body: { name: name.value.trim() } }); await apply(r.project.id, r.project.name); } catch (e) { toast(e.message); }
    } }, 'Create')));
    try {
      const r = await api('/api/projects');
      list.replaceChildren(...(r.projects.length ? r.projects.map((p) => h('button', { class: 'list-item', 'aria-checked': String(state.projectId === p.id), onclick: () => apply(p.id, p.name).catch((e) => toast(e.message)) },
        icon('folder'), h('span', { class: 'grow' }, h('span', { class: 'title' }, p.name), h('span', { class: 'sub' }, p.kind)), state.projectId === p.id ? icon('check') : null))
        : [h('p', { class: 'muted small' }, 'No projects yet — create one below.')]));
      if (state.projectId) list.append(h('button', { class: 'list-item', onclick: () => apply(null, 'no project').catch((e) => toast(e.message)) }, icon('close'), h('span', { class: 'grow' }, 'Remove from project')));
    } catch (e) { list.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
  });
}
/** Manual: Approx Code agent changes wait for your review. Automatic: they are applied as soon as they are proposed. */
export function openPermissions() {
  sheet('Permissions', (s, close) => {
    const cur = state.settings?.permissions_mode || 'manual';
    const opt = (v, title, desc) => h('button', { class: 'option', role: 'radio', 'aria-checked': String(cur === v), onclick: async () => {
      try { await api('/api/settings', { method: 'PATCH', body: { permissions_mode: v } }); state.settings.permissions_mode = v; invalidate('/api/settings'); toast(`Permissions: ${title}`); close(); }
      catch (e) { toast(e.message); }
    } }, h('div', { class: 'grow' }, h('div', { class: 'name' }, title), h('div', { class: 'small muted' }, desc)));
    s.append(opt('manual', 'Manual', 'Approx asks before applying changes: Approx Code proposals wait for your review.'),
      opt('automatic', 'Automatic', 'Approx applies Approx Code changes as soon as they are proposed. You can still review the history.'));
  });
}

// Desktop shortcuts: Ctrl/⌘+K new chat · "/" focuses the composer · Esc closes the drawer.
document.addEventListener('keydown', (e) => {
  if (!state.user) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); newChat(); setTimeout(() => document.getElementById('prompt')?.focus(), 50); }
  else if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && !document.querySelector('.scrim')) { const ta = document.getElementById('prompt'); if (ta) { e.preventDefault(); ta.focus(); } }
  else if (e.key === 'Escape') closeDrawer();
});
// Keyboard-aware layout: keep the composer above the on-screen keyboard where the browser doesn't resize the page.
if (window.visualViewport) {
  const fit = () => document.documentElement.style.setProperty('--vvh', `${window.visualViewport.height}px`);
  window.visualViewport.addEventListener('resize', fit); fit();
}
export function signOutLocal() { state.user = null; state.chat = null; state.messages = []; setCsrf(''); clearCache(); shellEl = null; }

export { api, toast, render };
render();

/** Per conversation: which of your connections this chat may use (off by default). */
async function chatConnectorsSheet(c) {
  const [all, cur] = await Promise.all([api('/api/connectors'), api(`/api/chats/${c.id}/connectors`)]);
  const opts = [...all.directory.filter((x) => x.status === 'connected').map((x) => [x.id, x.name]), ...all.custom.map((x) => [`mcp:${x.id}`, x.name])];
  sheet('Connectors for this chat', (s, close) => {
    if (!opts.length) { s.append(h('p', { class: 'muted' }, 'No connections yet.'), h('a', { class: 'btn block', href: '#/settings/connectors', onclick: close }, 'Connect a service')); return; }
    const boxes = opts.map(([k, n]) => [k, h('input', { type: 'checkbox', checked: cur.enabled.includes(k), 'aria-label': n }), n]);
    s.append(h('div', { class: 'list' }, boxes.map(([, cb, n]) => h('label', { class: 'list-item' }, cb, h('span', { class: 'grow' }, n)))),
      h('button', { class: 'btn primary block', onclick: async () => { await api(`/api/chats/${c.id}/connectors`, { method: 'PUT', body: { enabled: boxes.filter(([, cb]) => cb.checked).map(([k]) => k) } }); close(); toast('Saved'); } }, 'Save'));
  });
}
