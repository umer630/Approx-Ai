import { api, stream, upload, setCsrf, ApiError, cached, invalidate, clearCache, onSessionEnded, onMaintenance } from './api.js';
import { maintenancePage } from './maintenance.js';
import { h, icon, toast, sheet, fmtTime, fmtBytes, confirmDialog, promptDialog } from './ui.js';
import { markdown, renderMath } from './md.js';
import { bannerText } from './usagehead.js';
import { greeting, firstName, briefingItems, briefingTitle, dateLine } from './greeting.js';
import * as views from './views.js';
import * as pages from './pages.js';
import * as fab from './fab500x.js';
import * as wsp from './workspaces.js';
import * as newsession from './newsession.js';
import { openAddToSession, openCodeContext, applyPendingChatConfig } from './session.js';
import { sleepingCat } from './cat.js';
import { characterAvatar, characterEvent, startCharacterEngine, currentCharacter, characterVoice, resetCharacter } from './character.js';
import * as agents from './agents.js';
import * as docs from './docs.js';
import * as chattasks from './chattasks.js';
import { newDrawer, libraryPage, explorePage, layoutTour, openMoveToSection } from './sidebar.js';
import { approxBotPage, maybeShowBotLaunch, botNavLink } from './approxbot.js';
import { socialPage } from './social.js';
import { openVoiceMode } from './voicemode.js';
import { applyWinter } from './winter.js';
import { questionCard, handBadge, handRaisePanel, answerLabel, HAND_PREFIX } from './questions.js';

export const state = {
  user: null, models: [], modes: ['low', 'medium', 'high'], modeDetails: [], defaultMode: 'medium', usage: null, settings: null,
  chat: null, messages: [], model: 'auto', mode: 'medium', attachments: [], streaming: null, projectId: null,
};
const app = document.getElementById('app');

// ---------------- routing ----------------
const routes = [
  [/^#\/approx-bot$/, () => approxBotPage()],
  [/^#\/login(\?.*)?$/, () => authView('login')],
  [/^#\/signup(\?.*)?$/, () => authView('signup')],
  [/^#\/forgot$/, () => authView('forgot')],
  [/^#\/verify/, () => tokenView('verify')],
  [/^#\/reset/, () => tokenView('reset')],
  [/^#\/confirm-email/, () => tokenView('confirm')],
  [/^#\/google-mobile/, () => googleMobileView()],
  [/^#\/c\/([\w]+)$/, (m) => shell(() => chatView(m[1]))],
  [/^#\/widgets$/, () => shell(() => import('./widgetsgallery.js').then((m) => m.widgetsPage()), { composer: false })],
  [/^#\/projects$/, () => shell(() => views.projectsView(), { composer: false })],
  [/^#\/projects\/([\w]+)$/, (m) => shell(() => views.projectView(m[1]), { composer: false })],
  [/^#\/workspace$/, () => shell(() => views.workspaceView(), { composer: false })],
  [/^#\/workspace\/([\w]+)$/, (m) => shell(() => views.artifactView(m[1]), { composer: false })],
  [/^#\/code\/new(?:\?.*)?$/, () => shell(() => newsession.newCodeSession(), { composer: false })],
  [/^#\/code$/, () => shell(() => views.codeProjectsView(), { composer: false })],
  [/^#\/code\/([\w]+)$/, (m) => shell(() => views.codeView(m[1]), { composer: false })],
  [/^#\/research$/, () => shell(() => views.researchView(), { composer: false })],
  [/^#\/fab500x$/, () => shell(() => fab.projectsPage(), { composer: false })],
  [/^#\/fab500x\/(prj_\w+)$/, (m) => { shellEl = null; return fab.ideView(app, m[1]); }],
  [/^#\/library(?:\/(artifacts))?$/, (m) => shell(() => libraryPage(m[1] || 'chats', pages, wsp), { composer: false })],
  [/^#\/explore$/, () => shell(() => explorePage(), { composer: false })],
  [/^#\/social$/, () => shell(() => socialPage(), { composer: false })],
  [/^#\/history(?:\?(search|filter=(pinned|working|needs_input|archived)))?$/, (m) => shell(() => pages.historyPage({ focusSearch: m[1] === 'search', filter: m[2] || null }), { composer: false })],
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
  [/^#\/agents$/, () => shell(() => agents.agentsPage(), { composer: false })],
  [/^#\/agents\/new$/, () => shell(() => agents.agentCreatePage(), { composer: false })],
  [/^#\/agents\/(agt_\w+)$/, (m) => shell(() => agents.agentPage(m[1]), { composer: false })],
  [/^#\/agents\/(agt_\w+)\/permissions$/, (m) => shell(() => agents.agentPermissionsPage(m[1]), { composer: false })],
  [/^#\/docs(?:\?s=(\w+))?$/, (m) => shell(() => docs.docsHome(m[1] || 'all'), { composer: false })],
  [/^#\/docs\/f\/(dfl_\w+)$/, (m) => shell(() => docs.docsHome('all', m[1]), { composer: false })],
  [/^#\/docs\/(doc_\w+)(\?edit)?$/, (m) => shell(() => docs.docPage(m[1], { edit: !!m[2] }), { composer: false })],
  [/^#\/docs-ai(?:\?(.*))?$/, (m) => shell(() => docs.docsAiPage(new URLSearchParams(m[1] || '')), { composer: false })],
  [/^#\/meetings$/, () => shell(() => agents.meetingsPage(), { composer: false })],
  [/^#\/meetings\/(mtg_\w+)$/, (m) => shell(() => agents.meetingPage(m[1]), { composer: false })],
  [/^#\/meetings\/(mtg_\w+)\/live$/, (m) => shell(() => agents.meetingPanelPage(m[1]), { composer: false })],
  [/^#\/messages$/, () => shell(() => import('./messages.js').then((v) => v.messagesPage()), { composer: false })],
  [/^#\/messages\/(dmc_\w+)$/, (m) => shell(() => import('./messages.js').then((v) => v.conversationPage(m[1])), { composer: false })],
  [/^#\/rooms$/, () => shell(() => import('./voicerooms.js').then((v) => v.roomsPage()), { composer: false })],
  [/^#\/rooms\/join\/([A-Za-z0-9]{6,40})$/, (m) => shell(() => import('./voicerooms.js').then((v) => v.roomJoinPage(m[1])), { composer: false })],
  [/^#\/rooms\/(mtg_\w+)$/, (m) => shell(() => import('./voicerooms.js').then((v) => v.roomPage(m[1])), { composer: false })],
  [/^#\/settings\/agents$/, () => shell(() => agents.agentsPage({ fromSettings: true }), { composer: false })],
  [/^#\/settings\/meet(?:\?.*)?$/, () => shell(() => agents.meetSettingsPage(), { composer: false })],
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
// Maths in any rendered Markdown (messages, streaming answers, previews) is typeset as soon as it appears.
let mathQueued = false;
new MutationObserver(() => {
  if (mathQueued || !document.querySelector('.math:not([data-done]):not(.math-error)')) return;
  mathQueued = true; requestAnimationFrame(() => { mathQueued = false; renderMath(document.body); });
}).observe(document.documentElement, { childList: true, subtree: true });
let navSeq = 0, mainSeq = 0; // navigation and draw counters (instant-feedback skeleton)
window.addEventListener('hashchange', render);
window.addEventListener('hashchange', () => syncTabbar());   // also when a new chat gets its #/c/ address

// Maintenance Mode (server-controlled): checked at page load, every minute and when the tab becomes visible, and
// whenever an API call answers 503 maintenance. The server blocks every client session (admins use /admin), so this
// page is only the presentation of a server-side block.
let inMaintenance = false; let maintenanceChecked = false;
function showMaintenance(m) {
  if (inMaintenance) return;
  inMaintenance = true; hideSplash(); document.title = 'Maintenance · Approx AI';
  app.replaceChildren(maintenancePage(m, { onBack: () => { inMaintenance = false; maintenanceChecked = false; location.reload(); } }));
}
onMaintenance(showMaintenance);
async function checkMaintenance() {
  if (inMaintenance) return;
  try { const m = await api('/api/maintenance'); if (m.on) showMaintenance(m); } catch { /* unknown: the API gate still applies */ }
}
setInterval(checkMaintenance, 60_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkMaintenance(); });

async function render() {
  const hash = location.hash || '#/';
  if (inMaintenance) return;
  if (!maintenanceChecked) {
    maintenanceChecked = true;
    try { const m = await api('/api/maintenance'); if (m.on) return showMaintenance(m); }
    catch { /* status unknown: carry on; any blocked call shows the page */ }
    if (inMaintenance) return;
  }
  closeDrawer();
  if (!state.user && !PUBLIC.test(hash)) {
    // One session check per page load: a returning user goes straight to the workspace (no login screen).
    // Only a 401 means "signed out". A network error or a server error must not send a signed-in person to the sign-in
    // screen (their cookie is still valid): show the connection problem with Retry instead.
    try { const me = await api('/api/auth/me'); state.user = me.user; setCsrf(me.csrf_token); await bootstrap(); }
    catch (e) { hideSplash(); if (e.status === 401 || e.status === 403) return go('#/login'); state.user = null; return connectionProblem(e); }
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
  startCharacterEngine();   // the selected character and its real-state animations (character.js)
}
/** Interface preferences (Settings): font style, Approx Code display, haptic feedback. Applied at once, locally. */
export function applyPrefs(p = {}) {
  const d = document.documentElement.dataset;
  d.fontStyle = p.font_style === 'system' ? 'system' : 'default';
  d.codeSize = p.code_text_size || 'medium'; d.codeFont = p.code_font || 'system'; d.transcriptFont = p.transcript_font || 'default';
  d.codeWrap = p.code_wrap ? '1' : '0'; d.diffSigns = p.diff_signs ? '1' : '0';
  applyWinter(p);   // December snowfall (Settings → Appearance → Winter snowfall)
}
// Haptic feedback (Settings → App): a short vibration on every tap of a control, where the device supports it.
document.addEventListener('pointerdown', (e) => {
  if (state.settings?.prefs?.haptic === false || e.pointerType !== 'touch' || !navigator.vibrate) return;
  if (e.target.closest('button, a, [role="switch"], [role="tab"], input[type="checkbox"]')) { try { navigator.vibrate(8); } catch { /* not allowed */ } }
}, { passive: true });
/** Settings → Appearance → Text size: small | medium | large (whole interface). */
export function applyTextSize(t) { document.documentElement.dataset.textSize = ['small', 'large'].includes(t) ? t : 'medium'; }
/** Settings → Appearance → Start screen: where Approx opens when no page is requested. */
const START = { work: '#/', code: '#/w/code', education: '#/w/education' };   // 'work' = Basic Chat now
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
/** Startup could not check the session (offline, timeout, server error): say so and retry — never a fake sign-out. */
function connectionProblem(e) {
  const retry = h('button', { class: 'btn primary block', onclick: () => { retry.disabled = true; retry.textContent = 'Connecting…'; render(); } }, 'Try again');
  authFrame('Can’t reach Approx AI', null, h('div', { class: 'alert error', role: 'alert' }, e?.status === 0 ? e.message : 'Approx AI is having trouble right now. Your session is kept — please try again in a moment.'), retry);
}
// The server ended the session (expired or signed out elsewhere) while the app was open.
onSessionEnded(() => {
  if (!state.user) return;
  signOutLocal(); toast('Your session ended. Please sign in again.');
  if (!PUBLIC.test(location.hash)) go('#/login');
});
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
const MAIL_ICON = () => { const ns = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'auth-mail-icon');
  svg.innerHTML = '<rect x="3" y="5" width="18" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m4 7 8 6 8-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
  return svg; };
/**
 * "Continue with Google": Google's own compact button (official logo, account chooser in a popup). After the person
 * picks an account, a small "Signing you in…" status replaces the buttons at once, duplicate callbacks are ignored,
 * and onCredential's success navigates straight into the app. onReady(enabled) reports whether Google is configured.
 */
function googleSection(msg, onCredential, { onReady = () => {}, divider = true } = {}) {
  const slot = h('div', { class: 'google-slot' });
  const busy = h('div', { class: 'auth-busy hidden', role: 'status', 'aria-live': 'polite' }, h('span', { class: 'auth-spinner', 'aria-hidden': 'true' }), h('span', {}, 'Signing you in…'));
  const wrap = h('div', { class: 'google-wrap' }, slot, busy, divider ? h('div', { class: 'or' }, h('span', {}, 'or')) : null);
  let inFlight = false;
  const setBusy = (on) => { busy.classList.toggle('hidden', !on); slot.classList.toggle('hidden', on); wrap.closest('.auth-card')?.classList.toggle('auth-signing-in', on); };
  (async () => {
    let cfg; try { cfg = await api('/api/auth/config'); } catch { cfg = null; }
    if (!cfg?.google?.enabled) {
      wrap.remove();   // not configured on this server: no dead button on the sign-in screen
      onReady(false); return;
    }
    onReady(true);
    try {
      const google = await loadGis();
      google.accounts.id.initialize({ client_id: cfg.google.client_id, ux_mode: 'popup', auto_select: false, cancel_on_tap_outside: true,
        callback: async (resp) => {
          if (inFlight) return;   // one sign-in request at a time
          inFlight = true; msg.className = 'hidden'; setBusy(true);
          try { await onCredential(resp.credential); }
          catch (e) { setBusy(false); showMsg(msg, e.message || 'Google sign-in failed. Please try again.'); }
          finally { inFlight = false; }
        } });
      const width = Math.round(Math.min(400, Math.max(200, slot.clientWidth || 320)));
      google.accounts.id.renderButton(slot, { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', logo_alignment: 'left', width });
      // When Google's button frame has its size, hide Google's placeholder (styled by us because the CSP blocks Google's inline styles).
      const watch = () => { const f = slot.querySelector('iframe'); if (f && f.getBoundingClientRect().height >= 30) { slot.classList.add('gis-ready'); return true; } return false; };
      if (!watch()) { const mo = new MutationObserver(() => { if (watch()) mo.disconnect(); }); mo.observe(slot, { subtree: true, attributes: true, childList: true }); }
    } catch (e) { slot.replaceChildren(h('div', { class: 'small muted center' }, e.message)); }
  })();
  return wrap;
}

const GITHUB_ERRORS = {
  denied: 'GitHub sign-in was cancelled.',
  expired: 'That GitHub sign-in link expired. Please try again.',
  no_verified_email: 'Your GitHub account needs a verified primary email address. Add one in GitHub settings, then try again.',
  github_mismatch: 'This email is already linked to a different GitHub account.',
  account_inactive: 'This account is not active.',
  not_configured: 'GitHub sign-in isn’t available on this server.',
};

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

  const links = h('div', { class: 'auth-links' },
    kind === 'login' ? h('a', { href: '#/signup' }, 'Create account') : kind === 'signup' ? h('span', {}, 'Already have an account? ', h('a', { href: '#/login' }, 'Sign in')) : h('a', { href: '#/login' }, 'Sign in'),
    kind === 'login' ? h('a', { href: '#/forgot' }, 'Forgot password?') : null);
  if (kind === 'login') links.append(h('a', { href: '#/verify' }, 'Have a code?'));
  const title = kind === 'login' ? 'Welcome to Approx AI' : kind === 'signup' ? 'Create your Approx account' : 'Reset password';
  const subtitle = kind === 'login' ? 'Sign in to continue' : kind === 'signup' ? 'Get started in seconds' : 'We’ll email you a link to choose a new password.';
  if (kind === 'forgot') return authFrame(title, subtitle, form, links);

  // Two clear options: Continue with Google · Continue with Email. The email form (sign in / create account /
  // forgot password / code) opens in place; it is shown straight away when Google isn't configured on this server
  // or the link asks for it (#/login?method=email).
  const emailPane = h('div', { class: 'auth-email hidden' }, chooser, form);
  const emailBtn = h('button', { class: 'btn block auth-method', type: 'button', id: 'continue-email' }, MAIL_ICON(), h('span', {}, 'Continue with Email'));
  const back = h('button', { class: 'auth-back', type: 'button' }, '← Other sign-in options');
  const choice = h('div', { class: 'auth-choice' });
  const openEmail = (focus = true) => {
    emailPane.classList.remove('hidden'); choice.classList.add('hidden'); back.classList.toggle('hidden', !hasGoogle);
    if (focus) (email.value ? pwf?.input || email : email).focus();
  };
  let hasGoogle = false;
  emailBtn.onclick = () => openEmail();
  back.onclick = () => { emailPane.classList.add('hidden'); choice.classList.remove('hidden'); back.classList.add('hidden'); msg.className = 'hidden'; gmsg.className = 'hidden'; };
  back.classList.add('hidden');
  const gmsg = formMsg();   // Google / GitHub errors show here, above the options (the email form has its own)
  // "Continue with GitHub": a plain link to the server, which sends the person to GitHub and back. It is account
  // sign-in only and never connects the GitHub connector. Shown only when this server has a GitHub sign-in app.
  const githubBtn = h('a', { class: 'btn block auth-method auth-github hidden', href: '/api/auth/github/start', id: 'continue-github' },
    h('img', { src: '/img/brands/github.svg', alt: '', class: 'auth-brand-icon', width: '18', height: '18' }), h('span', {}, 'Continue with GitHub'));
  const divider = h('div', { class: 'or hidden' }, h('span', {}, 'or'));
  const cfgP = api('/api/auth/config').catch(() => null);
  const google = googleSection(gmsg, async (credential) => signedIn(await api('/api/auth/google', { method: 'POST', body: { credential } })), {
    divider: false,
    onReady: async (enabled) => {
      const gh = !!(await cfgP)?.github?.enabled;
      hasGoogle = enabled || gh;   // any other sign-in option keeps the choice screen
      githubBtn.classList.toggle('hidden', !gh); divider.classList.toggle('hidden', !hasGoogle);
      if (!hasGoogle) { openEmail(false); choice.remove(); }   // email only: no leftover options
    },
  });
  const ghErr = /[?&]auth_error=github_([a-z0-9_]+)/.exec(location.hash)?.[1];
  if (ghErr) showMsg(gmsg, GITHUB_ERRORS[ghErr] || 'GitHub sign-in didn’t complete. Please try again.');
  choice.append(gmsg, google, githubBtn, divider, emailBtn);
  const wantsEmail = /[?&]method=email\b/.test(location.hash);
  authFrame(title, subtitle, choice, h('div', { class: 'auth-email-wrap' }, back, emailPane), links);
  if (wantsEmail) openEmail(false);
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
  }, { divider: false }), msg);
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
  ['#/projects', 'projects', 'Projects'], ['#/docs', 'doc', 'Approx Doc'], ['#/messages', 'mail', 'Messages'], ['#/w/code', 'code', 'Code'], ['#/artifacts', 'layers', 'Artifacts'], ['#/scheduled', 'clock', 'Scheduled'],
  ['#/w/education', 'doc', 'Education'], ['#/research', 'globe', 'Research']];
// Approx Work is no longer a separate destination: its tasks run in Basic Chat ("Assign a task", Add to session →
// "Background tasks & activity"); the #/work page stays reachable from there and from old links.

const TABS = [['#/', 'chat', 'Chat'], ['#/projects', 'projects', 'Projects'], ['#/w/code', 'code', 'Code'], ['#/artifacts', 'layers', 'Artifacts']];
let tabbarEl = null;
// Bottom tab bar on phones and tablets (owner, 19 Dec 2026: sidebar drawer AND bottom tabs). Desktop uses the sidebar.
const BOTTOM_TABS = true;
/** Which bottom tab a route belongs to (null: the tab bar is hidden there). */
function tabFor(route) {
  if (route === '#/' || route === '') return '#/';
  if (route.startsWith('#/code/new')) return '#/w/code';
  if (route === '#/projects' || route === '#/code' || route.startsWith('#/w/code') || route === '#/artifacts') return route === '#/code' ? '#/w/code' : route.replace(/^(#\/w\/code).*/, '$1');
  return null;
}
// Messages unread count in the menu: refreshed every 30 seconds while signed in (and on every page change).
let dmBadgeTimer = null;
export async function refreshDmBadge() {
  const b = document.getElementById('dm-unread-badge'); if (!b) return;
  try { const r = await api('/api/dm/unread'); b.textContent = r.unread > 99 ? '99+' : String(r.unread); b.classList.toggle('hidden', !r.unread); b.setAttribute('aria-label', `${r.unread} unread messages`); }
  catch { /* signed out or offline */ }
  clearTimeout(dmBadgeTimer); dmBadgeTimer = setTimeout(refreshDmBadge, 30000);
}
function syncTabbar() {
  if (!tabbarEl) return;
  const raw = location.hash || '#/';
  // In an open conversation the composer needs the room; the tabs return on the new-chat screen.
  // Settings → App → "Always full screen in chats": the tab bar also steps aside on the new-chat screen.
  const full = state.settings?.prefs?.full_screen_chats && (raw === '#/' || raw === '' || raw.startsWith('#/c'));
  const t = full || !BOTTOM_TABS ? null : tabFor(raw.startsWith('#/c/') ? '#/c' : raw);
  tabbarEl.classList.toggle('hidden', !t);
  shellEl?.classList.toggle('has-tabbar', !!t);
  for (const a of tabbarEl.querySelectorAll('[data-tab]')) {
    const on = a.dataset.tab === t;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

function buildShell() {
  titleEl = h('div', { class: 'head-title', id: 'chat-title' }, 'New chat');
  moreBtn = h('button', { class: 'icon-btn', 'aria-label': 'Session options', title: 'Session options', onclick: openChatMenu }, icon('more'));
  // Header (reference screens 1, 4, 6): menu on the left, the page title — or, in chat, the compact model selector —
  // centred, and the page's own actions on the right (set per page with setHeaderActions).
  headActions = h('div', { class: 'head-actions' });
  const top = h('header', { class: 'topbar' },
    navBtn = h('button', { class: 'icon-btn drawer-toggle', 'aria-label': 'Open menu', 'aria-controls': 'drawer', onclick: openDrawer }, icon('menu')),
    h('div', { class: 'head-center' }, titleEl),
    h('div', { class: 'head-right' }, headActions,
      // The assistant character, always in the same place, showing what the app is really doing (Settings → Character).
      h('a', { class: 'head-character', href: '#/settings/character', 'aria-label': 'Assistant character' }, characterAvatar({ size: 30 }))));
  recentEl = h('div', { class: 'drawer-recent', id: 'drawer-recent' });
  avatarEl = h('a', { class: 'drawer-avatar', href: '#/settings', 'aria-label': 'Settings', title: 'Settings' }, avatarContent());
  drawerEl = h('aside', { class: 'drawer', id: 'drawer', 'aria-label': 'Approx navigation' });
  fillDrawer();
  // Full-width sidebar on phones (reference screen 3): swipe left to close.
  let sx = null; let sy = null;
  drawerEl.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  drawerEl.addEventListener('touchend', (e) => { if (sx === null) return; const dx = e.changedTouches[0].clientX - sx; const dy = Math.abs(e.changedTouches[0].clientY - sy); if (dx < -60 && dy < 60) closeDrawer(); sx = null; }, { passive: true });
  const scrim = h('div', { class: 'drawer-scrim', onclick: closeDrawer });
  mainEl = h('main', { class: 'main', id: 'main' });
  composerEl = h('div', { class: 'composer-wrap' });
  // Bottom tabs (reference screen 1, phones and tablets): Chat · Projects · Code · Artifacts; the selected tab sits on a
  // grey pill. Shown only on these four destinations; on desktop the sidebar carries the same links.
  tabbarEl = h('nav', { class: 'tabbar', 'aria-label': 'Main' }, TABS.map(([href, ic, label]) =>
    h('a', { href, class: 'tab', 'data-tab': href, 'aria-label': label, title: label, onclick: href === '#/' ? () => { if (location.hash.startsWith('#/c/')) newChat(); } : undefined }, icon(ic), h('span', {}, label))));
  shellEl = h('div', { class: 'shell' }, drawerEl, scrim, h('div', { class: 'workspace' }, top, mainEl, composerEl, tabbarEl));
  requestAnimationFrame(() => applyWinter(state.settings?.prefs));
  app.replaceChildren(shellEl);
  refreshRecent();
  refreshUnread();
  // The new sidebar introduces itself once per account, with a way back to the classic one.
  if (useNewSidebar() && state.settings?.prefs && !state.settings.prefs.layout_tour_seen) setTimeout(() => layoutTour({ onClassic: rebuildDrawer }), 600);
  // The Approx Bot launch note shows once per account, never on top of the welcome tour.
  else setTimeout(() => maybeShowBotLaunch(), 1200);
}

const useNewSidebar = () => (state.settings?.prefs?.ui_layout || 'new') !== 'classic';
let sidebarRefresh = null;
/** Sidebar content: the new layout (sidebar.js) or the classic one, chosen in Settings → App → Layout. */
function fillDrawer() {
  sidebarRefresh = null;
  drawerEl.classList.toggle('drawer-new-layout', useNewSidebar());
  if (useNewSidebar()) {
    const sb = newDrawer();
    sidebarRefresh = sb.refresh;
    recentEl = null; avatarEl = sb.el.querySelector('.sb-settings');   // unread count shows on the Settings button
    drawerEl.replaceChildren(sb.el);
    return;
  }
  recentEl = h('div', { class: 'drawer-recent', id: 'drawer-recent' });
  avatarEl = h('a', { class: 'drawer-avatar', href: '#/settings', 'aria-label': 'Settings', title: 'Settings' }, avatarContent());
  drawerEl.replaceChildren(
    h('div', { class: 'drawer-head' }, h('a', { class: 'drawer-brand', href: '#/', onclick: () => newChat() }, h('img', { src: '/assets/logo-mark-64.png', alt: '' }), h('span', {}, 'Approx')),
      h('a', { class: 'icon-btn', href: '#/history?search', 'aria-label': 'Search', title: 'Search conversations' }, icon('search')),
      h('button', { class: 'icon-btn drawer-close', 'aria-label': 'Close menu', onclick: closeDrawer }, icon('close'))),
    h('nav', { class: 'drawer-nav' }, DRAWER_LINKS.map((x) => h('a', { href: x[0], 'data-route': x[0], class: 'drawer-link' }, icon(x[1]), h('span', {}, x[2]),
      x[0] === '#/messages' ? h('span', { class: 'dm-badge hidden', id: 'dm-unread-badge' }) : null)),
      // FAB 500X Code appears only for accounts holding the (server-checked) private grant.
      botNavLink('drawer-link', closeDrawer),
      fabWorkspace() ? h('a', { href: '#/fab500x', 'data-route': '#/fab500x', class: 'drawer-fab' }, icon('shield'), h('span', {}, 'FAB 500X Code')) : null),
    h('hr', { class: 'drawer-sep' }),
    h('div', { class: 'drawer-label' }, h('span', {}, 'Recents'), h('a', { href: '#/history', class: 'drawer-all' }, 'All')), recentEl,
    h('div', { class: 'drawer-foot' }, avatarEl,
      h('button', { class: 'pill-fab drawer-new', onclick: () => { closeDrawer(); newChat(); } }, icon('plus'), 'New session')));
}
/** Switch sidebar layout in place (Settings → App → Layout, or the welcome tour). */
export function rebuildDrawer() { if (!drawerEl) return; fillDrawer(); refreshRecent(true); syncDrawerActive(); }
function syncDrawerActive() {
  if (!shellEl) return;
  const route = location.hash.startsWith('#/c/') || !location.hash || location.hash === '#/' ? '#/' : location.hash;
  for (const a of shellEl.querySelectorAll('[data-route]')) {
    const r = a.getAttribute('data-route');
    a.classList.toggle('active', r === '#/' ? route === '#/' : route.startsWith(r.replace(/\?.*$/, '')));
  }
}

function shell(renderMain, { composer = true } = {}) {
  if (!shellEl || !app.contains(shellEl)) buildShell();
  composerEl.classList.toggle('hidden', !composer);
  const route = location.hash.startsWith('#/c/') || !location.hash || location.hash === '#/' ? '#/' : location.hash;
  syncDrawerActive();
  shellEl.classList.toggle('is-chat', composer);
  syncTabbar();
  headActions.replaceChildren();
  setHeaderBack(null);
  setHeaderTitle(composer ? (state.chat?.title || 'New chat') : pageTitle(route));
  refreshUnread(false);   // menu badge stays current on desktop, where the menu is always visible
  refreshDmBadge();
  mainEl.scrollTop = 0;
  return renderMain();
}
function pageTitle(route) {
  return { '#/history': 'History', '#/work': 'Tasks & activity', '#/w/code': 'Approx Code', '#/w/education': 'Education', '#/w/work': 'Approx Work', '#/scheduled': 'Scheduled', '#/artifacts': 'Artifacts', '#/sessions': 'Sessions', '#/files': 'Files', '#/schedule': 'Schedule', '#/projects': 'Projects', '#/widgets': 'Widgets', '#/code': 'Approx Code',
    '#/workspace': 'Artifacts', '#/research': 'Research', '#/agents': 'Agents', '#/meetings': 'Live Meetings', '#/rooms': 'Voice rooms', '#/docs': 'Approx Doc', '#/messages': 'Messages', '#/library': 'Library', '#/explore': 'Explore', '#/social': 'Social posts', '#/approx-bot': 'Approx Bot' }[route] || (route.startsWith('#/settings') ? 'Settings' : '');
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
    // Home (design system §4.1): Search and Incognito, nothing else.
    setHeaderActions(h('a', { class: 'icon-btn', href: '#/history?search', 'aria-label': 'Search chats', title: 'Search chats' }, icon('search')),
      h('button', { class: 'icon-btn ghost-btn', 'aria-label': 'Incognito chat', title: 'Incognito chat — not saved to history or memory',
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
  if (sidebarRefresh) { if (force) invalidate('/api/sidebar'); sidebarRefresh(); return; }
  if (!recentEl) return;
  if (force) invalidate('/api/recents');
  const LINK = { chat: (x) => `#/c/${x.id}`, artifact: (x) => `#/workspace/${x.id}`, scheduled: () => '#/scheduled' };
  const TAG = { chat: 'Chat', co_approx: 'Approx Work', code: 'Code', education: 'Education', artifact: 'Artifact', scheduled: 'Scheduled' };
  const ICONS = { chat: 'chat', co_approx: 'work', code: 'codebr', education: 'doc', artifact: 'layers', scheduled: 'clock' };
  const draw = (r) => recentEl.replaceChildren(...(r.recents.length ? r.recents.map((x) => h('a', { href: (LINK[x.type] || ((y) => `#/s/${y.id}`))(x),
    class: `recent-item${state.chat?.id === x.id ? ' active' : ''}`, title: `${x.title} · ${TAG[x.type] || ''}` }, h('span', { class: 'recent-icon', 'aria-hidden': 'true' }, icon(ICONS[x.type] || 'chat')),
    h('span', { class: 'recent-title' }, x.title), x.pinned ? h('span', { class: 'recent-pin', 'aria-label': 'Pinned', title: 'Pinned' }, icon('pin')) : null, x.status === 'running' ? h('span', { class: 'recent-dot', 'aria-label': 'Running' }) : null))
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
  const cm = document.querySelector('#composer-model .cm-label'); if (cm) cm.textContent = `${modelLabel()} ${modeLabel()}`;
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
  state.chat = null; state.messages = []; state.questions = []; state.attachments = []; state.projectId = null; state.temporary = false; state.pendingChat = null; go('#/');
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
      state.chat = r.chat; state.messages = r.messages; state.questions = r.questions || []; state.mode = r.chat.mode; state.projectId = r.chat.project_id; await loadChatSessionKind(r.chat);
    } catch (e) { toast(e.message); return go('#/'); }
  } else if (!state.chat || state.chat.id) { state.chat = null; state.messages = []; state.questions = []; }
  setHeaderTitle(state.chat?.title || 'New chat');
  chatHeaderActions();
  for (const a of document.querySelectorAll('.recent-item')) a.classList.toggle('active', a.getAttribute('href') === `#/c/${state.chat?.id}`);
  renderMessages();
  renderComposer();
  if (state.chat?.id) mountTasks(state.chat.id);
}
// Tasks assigned in this chat: live cards under the messages; when one finishes its result is already a message.
function mountTasks(chatId) {
  const list = document.getElementById('messages'); if (!list) return;
  chattasks.mountChatTasks(chatId, list, () => refreshAfterTask(chatId));
}
async function refreshAfterTask(chatId) {
  if (state.chat?.id !== chatId) return;
  try { const r = await api(`/api/chats/${chatId}`); state.messages = r.messages; state.questions = r.questions || []; renderMessages(); mountTasks(chatId); } catch { /* keep what is shown */ }
}
function startTask(c) {
  chattasks.assignTaskSheet(c, (task) => {
    const list = document.getElementById('messages'); if (!list) return;
    list.classList.remove('empty'); list.querySelector('.welcome')?.remove();
    list.append(chattasks.taskCard(task, { onFinished: () => refreshAfterTask(c.id) })); scrollDown(true);
  });
}

// ---- conversation menu (⋯): rename, share, export, archive, delete ----
function conversationMarkdown() {
  return [`# ${state.chat?.title || 'Conversation'}`, ''].concat(state.messages.filter((m) => m.role !== 'system')
    .flatMap((m) => [`## ${m.role === 'user' ? 'You' : 'Approx AI'}`, '', m.content, ''])).join('\n');
}
/** Pin / unpin a chat: pinned chats stay at the top of Recents (saved in the account's preferences, max 20). */
async function togglePin(c) {
  const pins = [...(state.settings?.prefs?.pinned_chats || [])];
  const on = !pins.includes(c.id);
  const next = on ? [c.id, ...pins].slice(0, 20) : pins.filter((x) => x !== c.id);
  const r = await api('/api/settings', { method: 'PATCH', body: { prefs: { pinned_chats: next } } });
  if (state.settings) state.settings.prefs = r.settings.prefs;
  refreshRecent(true); toast(on ? 'Pinned to the top of Recents' : 'Unpinned');
}
/** Session details: what this conversation is, from the server's own record. */
async function sessionDetailsSheet(c) {
  const r = await api(`/api/chats/${c.id}`);
  const ch = r.chat; const msgs = r.messages || [];
  const proj = ch.project_id ? (await api('/api/projects').catch(() => ({ projects: [] }))).projects?.find((p) => p.id === ch.project_id) : null;
  const line = (k, v) => h('div', { class: 'detail-row' }, h('span', { class: 'muted' }, k), h('span', { class: 'detail-val' }, v));
  sheet('Session details', (s) => s.append(h('div', { class: 'details' },
    line('Title', ch.title || 'New chat'),
    line('Created', fmtTime(ch.created_at)), line('Last activity', fmtTime(ch.updated_at)),
    line('Messages', String(msgs.filter((m) => m.role !== 'system').length)),
    line('Model', ch.model_id), line('Mode', ch.mode),
    line('Project', proj ? proj.name : 'None'),
    line('Saved to history', ch.temporary ? 'No (incognito)' : 'Yes'),
    h('div', { class: 'detail-row' }, h('span', { class: 'muted' }, 'Session ID'), h('button', { class: 'btn small', onclick: async () => { await navigator.clipboard.writeText(ch.id); toast('Session ID copied'); } }, icon('copy'), ch.id.slice(0, 12) + '…')))));
}
/** Context and usage: the size of this conversation, the provider-reported tokens of its replies, and the plan limits. */
async function contextUsageSheet(c) {
  const [r, u] = await Promise.all([api(`/api/chats/${c.id}`), api('/api/usage').catch(() => null)]);
  const msgs = (r.messages || []).filter((m) => m.role !== 'system');
  const chars = msgs.reduce((n, m) => n + (m.content || '').length, 0);
  const tok = msgs.reduce((a, m) => ({ p: a.p + (m.usage?.prompt_tokens || 0), c: a.c + (m.usage?.completion_tokens || 0) }), { p: 0, c: 0 });
  const meter = (title, pct, help) => { const i = h('i'); i.style.width = `${Math.max(pct, pct ? 2 : 0)}%`;
    return h('div', { class: 'st-meter' }, h('div', { class: 'st-meter-top' }, h('span', {}, title), h('span', { class: 'muted' }, `${pct}% used`)), h('div', { class: 'st-bar' }, i), help ? h('div', { class: 'st-help' }, help) : null); };
  const pct = (a, b) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);
  const when = (t) => (t ? new Date(t).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '');
  sheet('Context and usage', (s) => s.append(
    h('h3', { class: 'section' }, 'This conversation'),
    h('div', { class: 'details' },
      h('div', { class: 'detail-row' }, h('span', { class: 'muted' }, 'Messages'), h('span', {}, String(msgs.length))),
      h('div', { class: 'detail-row' }, h('span', { class: 'muted' }, 'Approximate size'), h('span', {}, `~${Math.ceil(chars / 4).toLocaleString()} tokens`)),
      h('div', { class: 'detail-row' }, h('span', { class: 'muted' }, 'Tokens reported by the model'), h('span', {}, tok.p || tok.c ? `${tok.p.toLocaleString()} in · ${tok.c.toLocaleString()} out` : 'Not reported yet'))),
    h('p', { class: 'muted small' }, 'Size is estimated from the text (about 4 characters per token). Very long conversations are trimmed to fit the model, so starting a new chat keeps answers focused.'),
    u ? h('h3', { class: 'section' }, 'Plan usage') : null,
    u ? meter('Current session', pct(u.window.used, u.window.limit), u.window.resets_at ? `Resets ${when(u.window.resets_at)}` : null) : null,
    u ? meter(u.cycle.days === 7 ? 'Weekly limit' : 'Plan limit', pct(u.cycle.used, u.cycle.limit || 0), u.cycle.renews_at ? `Resets ${when(u.cycle.renews_at)}` : null) : null,
    h('a', { class: 'btn', href: '#/settings/usage' }, 'Open Usage settings')));
}
/** Files in this chat: everything attached to its messages, each downloadable, plus "Download all". */
async function chatFilesSheet(c) {
  const r = await api(`/api/chats/${c.id}`);
  const files = []; const seen = new Set();
  for (const m of r.messages || []) for (const a of m.attachments || []) if (a?.id && !seen.has(a.id)) { seen.add(a.id); files.push(a); }
  const url = (a) => `/api/files/${encodeURIComponent(a.id)}/download`;
  const dl = (a) => { const el = h('a', { href: url(a), download: a.filename || 'file' }); document.body.append(el); el.click(); el.remove(); };
  sheet('Files', (s) => s.append(files.length
    ? h('div', { class: 'list' }, files.map((a) => h('div', { class: 'list-item' }, icon(a.kind === 'image' ? 'image' : 'file'),
        h('span', { class: 'grow' }, a.filename || 'File', a.size ? h('span', { class: 'muted small' }, ` · ${fmtBytes(a.size)}`) : null),
        h('a', { class: 'icon-btn', href: url(a), download: a.filename || 'file', 'aria-label': `Download ${a.filename || 'file'}`, title: 'Download' }, icon('download')))),
      files.length > 1 ? h('button', { class: 'btn primary block', onclick: () => files.forEach((a, i) => setTimeout(() => dl(a), i * 400)) }, `Download ${files.length} files`) : null)
    : h('p', { class: 'muted' }, 'No files in this chat yet. Files you attach with + appear here.')));
}
function openChatMenu() {
  const c = state.chat; if (!c?.id) return;
  sheet('Session', (s, close) => {
    const item = (ic, label, fn, danger) => h('button', { class: `list-item${danger ? ' danger' : ''}`, onclick: async () => { close(); try { await fn(); } catch (e) { toast(e.message); } } }, icon(ic), h('span', { class: 'grow' }, label));
    const pins = state.settings?.prefs?.pinned_chats || [];
    const isPinned = pins.includes(c.id);
    s.append(h('div', { class: 'list' },
      item('info', 'Session details', () => sessionDetailsSheet(c)),
      item('pin', isPinned ? 'Unpin' : 'Pin', () => togglePin(c)),
      item('folder', 'Move to section', () => openMoveToSection(c.id, () => refreshRecent(true))),
      item('gauge', 'Context and usage', () => contextUsageSheet(c)),
      item('file', 'Files in this chat', () => chatFilesSheet(c)),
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
      item('bot', 'Agents', () => go('#/agents')),
      item('tasks', 'Assign a task', () => startTask(c)),
      item('link', 'Connectors for this chat', () => chatConnectorsSheet(c)),
      item('branch', 'Copy branch', async () => {
        const r = await api(`/api/chats/${c.id}/branch`, { method: 'POST', body: {} });
        refreshRecent(true); toast(`Branch created (${r.copied_messages} messages)`); go(`#/c/${r.chat.id}`);
      }),
      item('doc', 'Save chat to Approx Doc', () => docs.saveChatToDoc(c.id)),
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
      ...[['md', 'Export as Markdown'], ['docx', 'Export as Word (.docx)'], ['pdf', 'Export as PDF']].map(([fmt, label]) => item(fmt === 'md' ? 'download' : 'file', label, () => exportChat(c, fmt))),
      item('download', 'More export formats', () => sheet('Export conversation', (s, close) => s.append(h('div', { class: 'list' },
        [['html', 'Web page (.html)'], ['txt', 'Plain text (.txt)'], ['json', 'Data (.json)'], ['xlsx', 'Excel — tables in the conversation (.xlsx)'], ['zip', 'All formats in one ZIP (.zip)']].map(([fmt, label]) =>
          h('button', { class: 'list-item', onclick: async () => { close(); try { await exportChat(c, fmt); } catch (e) { toast(e.message); } } }, icon(fmt === 'zip' ? 'download' : 'file'), h('span', { class: 'grow' }, label))))))),
      item('trash', 'Delete', async () => {
        if (!(await confirmDialog('Delete session?', 'It moves to Trash in History, where you can restore it.', 'Delete', true))) return;
        await api(`/api/chats/${c.id}`, { method: 'DELETE' }); refreshRecent(true); toast('Moved to trash'); newChat();
      }, true)));
  });
}

/** Download a conversation in one of the server's export formats (the server names the file). */
async function exportChat(c, fmt) {
  const r = await fetch(`/api/chats/${c.id}/export?format=${fmt}`, { credentials: 'same-origin' });
  if (!r.ok) { let msg = 'Export failed. Please try again.'; try { msg = (await r.json()).error?.message || msg; } catch { /* not JSON */ } throw new Error(msg); }
  const m = /filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') || '');
  const a = h('a', { href: URL.createObjectURL(await r.blob()), download: m ? decodeURIComponent(m[1]) : `${(c.title || 'conversation').replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'conversation'}.${fmt}` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); toast('Exported');
}

function renderMessages() {
  const list = h('div', { class: 'messages', id: 'messages' });
  if (!state.messages.length) {
    const g = greeting({ displayName: state.user.display_name, email: state.user.email });
    list.classList.add('empty');
    if (state.temporary) {
      // Incognito chat (reference screen 2): label under the header, ghost mark, what it means, Learn more.
      list.append(h('div', { class: 'incognito-label' }, 'Incognito chat'), h('div', { class: 'welcome incognito' }, h('span', { class: 'incognito-mark', 'aria-hidden': 'true' }, icon('ghostfill')),
        h('p', { class: 'incognito-text' }, 'Incognito chats stay out of your history, memory, and search, and aren’t used to train Approx.'),
        h('a', { class: 'incognito-more', href: '#/settings/privacy' }, 'Learn more')));
    } else {
      // Welcome (reference screen 1): the Approx mark and one greeting line, centred.
      // In an Approx Code thread the companion is the sleeping cat; everywhere else the Approx mark.
      // Usage banner (reference home): only when a real limit from /api/usage is 75 % used or more.
      if (!state.usageBannerHidden) api('/api/usage').then((u) => {
        const t = bannerText(u); if (!t || !list.isConnected || state.messages.length) return;
        const b = h('div', { class: 'usage-banner', role: 'status' }, h('a', { class: 'grow', href: '#/settings/usage' }, t),
          h('button', { class: 'icon-btn sm', 'aria-label': 'Hide usage notice', onclick: () => { state.usageBannerHidden = true; b.remove(); } }, icon('close')));
        list.querySelector('.welcome')?.append(b);
      }).catch(() => {});
      // Daily Briefing (owner, 26 Dec): only real items — scheduled tasks due today and conversations waiting for input.
      if (!isCodeChat()) Promise.all([api('/api/scheduled').catch(() => null), api('/api/chats?view=active&filter=needs_input&limit=9').catch(() => null)]).then(([s, n]) => {
        const items = briefingItems({ scheduled: s?.tasks || [], needsInput: n?.chats?.length || 0, needsInputMore: !!n?.has_more });
        if (!items.length || !list.isConnected || state.messages.length) return;
        list.querySelector('.welcome')?.append(h('section', { class: 'briefing', 'aria-label': 'Daily briefing' },
          h('h2', { class: 'briefing-title' }, icon('spark'), briefingTitle(g.name)),
          h('ul', { class: 'briefing-list' }, ...items.map((it) => h('li', {}, h('a', { href: it.href, class: `briefing-item k-${it.kind}` },
            icon(it.kind === 'scheduled' ? 'clock' : 'bell'), h('span', { class: 'grow' }, it.text), icon('chevronr')))))));
      });
      list.append(h('div', { class: `welcome greet-${g.part}` }, isCodeChat() ? sleepingCat() : h('img', { class: 'welcome-mark', src: '/assets/logo-mark-192.png', alt: '' }),
        h('p', { class: 'greet-date' }, dateLine()),
        h('h1', { class: 'greet' }, g.title),
        h('p', { class: 'greet-sub' }, g.subtitle),
        // No permanent promo card on the home screen (owner, 19 Dec): announcements are one-time popups instead.
        !state.user.email_verified ? h('div', { class: 'alert warn' }, 'Verify your email to start chatting. ', h('a', { href: '#/verify' }, 'Enter code')) : null));
    }
  }
  for (const m of state.messages) {
    list.append(messageEl(m));
    const q = m.id && (state.questions || []).find((x) => x.kind === 'ai' && x.message_id === m.id);
    if (q) list.append(questionArticle(q));
  }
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
const STAGE_ICON = { browsing: 'globe', searching: 'globe', found: 'globe', reading: 'globe', writing: 'edit', complete: 'check', image: 'wand', saving: 'wand', tools: 'tool', skills: 'skills' };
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
      if (d.state === 'approval_required') {
        // "Needs approval" tool: nothing ran. Approve (used once, for this chat) or reject, then send again.
        const btns = d.approval_id ? h('span', { class: 'tool-approve' },
          h('button', { class: 'btn small', onclick: (e) => decideTool(d.approval_id, 'reject', e.currentTarget.parentNode) }, 'Reject'),
          h('button', { class: 'btn small primary', onclick: (e) => decideTool(d.approval_id, 'approve', e.currentTarget.parentNode) }, 'Approve')) : null;
        row(d.id || `${d.connector}:${d.label}`, 'src approval', [h('span', { class: 'src-state', 'aria-hidden': 'true' }, icon('shield')),
          h('span', { class: 'src-site' }, d.connector || 'Tool'), h('span', { class: 'src-title' }, `${d.label}${d.args && Object.keys(d.args).length ? ` — ${JSON.stringify(d.args).slice(0, 120)}` : ''}`), btns]);
        return;
      }
      row(d.id || `${d.connector}:${d.label}`, `src ${d.state === 'running' ? 'opening' : d.state === 'completed' ? 'read' : 'failed'}`,
        [h('span', { class: 'src-state', 'aria-hidden': 'true' }, d.state === 'completed' ? icon('check') : d.state === 'failed' ? icon('close') : h('i', { class: 'mini-spin' })),
          h('span', { class: 'src-site' }, d.connector || 'Tool'), h('span', { class: 'src-title' }, d.label)]);
      if (d.state === 'running') set('tools', `${d.label}…`);
    },
    summary() { return { label: label.textContent.replace(/…$/, ''), stage: el.dataset.stage, pages, failed, html: list.innerHTML }; },
    finish() { el.classList.remove('running'); if (!el.classList.contains('done')) el.classList.add('done'); },
  };
}
function localTz() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } }
const WS_LABEL = { create_project: 'New project', create_thread: 'New thread', add_to_thread: 'Add to thread', create_schedule: 'New schedule', reschedule: 'Move schedule', pause_schedule: 'Pause schedule' };
const WS_ICON = { create_project: 'projects', create_thread: 'chat', add_to_thread: 'chat', create_schedule: 'clock', reschedule: 'clock', pause_schedule: 'clock' };
/** AI workspace action: nothing has happened yet. Confirm runs it once on the server; Cancel drops it. */
export function workspaceActionCard(a) {
  const note = h('p', { class: 'wsa-note', role: 'status' });
  const yes = h('button', { class: 'btn small primary', onclick: () => decide('confirm') }, 'Confirm');
  const no = h('button', { class: 'btn small', onclick: () => decide('cancel') }, 'Cancel');
  const btns = h('div', { class: 'wsa-btns' }, no, yes);
  const card = h('div', { class: 'wsa-card', role: 'group', 'aria-label': WS_LABEL[a.action] || 'Workspace action' },
    h('div', { class: 'wsa-head' }, h('span', { class: 'wsa-ic', 'aria-hidden': 'true' }, icon(WS_ICON[a.action] || 'spark')), h('b', {}, WS_LABEL[a.action] || 'Workspace action')),
    h('p', { class: 'wsa-sum' }, a.summary || ''), btns, note);
  async function decide(kind) {
    yes.disabled = true; no.disabled = true;
    try {
      const r = await api(`/api/workspace-actions/${encodeURIComponent(a.id)}/${kind}`, { method: 'POST', body: {} });
      btns.remove(); card.classList.add(kind === 'confirm' ? 'done' : 'cancelled');
      if (kind === 'cancel') { note.textContent = 'Cancelled. Nothing was changed.'; return; }
      note.textContent = typeof r.result === 'string' ? r.result : 'Done.';
      if (typeof r.link === 'string' && r.link.startsWith('#/')) note.append(' ', h('a', { href: r.link }, 'Open'));
      refreshRecent(true);
    } catch (e) { note.textContent = e.message || 'That did not work. Nothing was changed.'; yes.disabled = false; no.disabled = false; }
  }
  return card;
}
async function decideTool(id, decision, box) {
  try {
    await api(`/api/tool-approvals/${id}`, { method: 'POST', body: { decision } });
    characterEvent('approval:resolved');
    box.replaceChildren(h('span', { class: 'muted small' }, decision === 'approve' ? 'Approved — send your message again to run it' : 'Rejected'));
  } catch (e) { toast(e.message); }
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
    const alt = a.generated ? `Generated image: ${String(m.content || '').slice(0, 120)}` : a.filename;
    return h('figure', { class: 'msg-image' }, h('button', { class: 'img-open', type: 'button', 'aria-label': 'Open full-size preview', onclick: () => imagePreview(src, alt, a.filename) },
      h('img', { src, alt, loading: 'lazy', decoding: 'async' })),
      a.generated ? h('figcaption', {}, h('a', { class: 'btn small', href: src, download: a.filename }, icon('download'), 'Download'),
        navigator.share ? h('button', { class: 'btn small', type: 'button', onclick: async () => {
          try { const b = await (await fetch(src, { credentials: 'same-origin' })).blob(); await navigator.share({ files: [new File([b], a.filename, { type: b.type })] }); } catch (e) { if (e.name !== 'AbortError') toast('Sharing is not available here — use Download.'); }
        } }, icon('share'), 'Share') : null) : null);
  }));
}

/** Full-size preview of an image, with Download; Escape, the close button or a tap outside closes it. */
function imagePreview(src, alt, filename) {
  const close = () => { box.remove(); document.removeEventListener('keydown', key); prev?.focus?.(); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  const prev = document.activeElement;
  const shut = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close preview', onclick: close }, icon('close'));
  const box = h('div', { class: 'img-preview', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Image preview', onclick: (e) => { if (e.target === box) close(); } },
    h('div', { class: 'img-preview-bar' }, h('a', { class: 'btn small', href: src, download: filename }, icon('download'), 'Download'), shut),
    h('img', { src, alt }));
  document.body.append(box); document.addEventListener('keydown', key); shut.focus();
}

/** Downloads a chunked (Range-served) file in pieces and saves it — the server answers at most one chunk per request. */
async function downloadRanged(src, filename, btn) {
  const label = btn?.lastChild; const orig = label?.textContent;
  try {
    const parts = []; let start = 0; let total = Infinity;
    while (start < total) {
      const r = await fetch(src, { credentials: 'same-origin', headers: { Range: `bytes=${start}-` } });
      if (!r.ok) throw new Error(`Download failed (HTTP ${r.status})`);
      const b = await r.blob(); parts.push(b);
      const cr = /\/(\d+)$/.exec(r.headers.get('content-range') || '');
      total = cr ? Number(cr[1]) : b.size; start += b.size;
      if (!b.size) break;
      if (label) label.textContent = `${Math.min(100, Math.round((start / total) * 100))}%`;
    }
    const url = URL.createObjectURL(new Blob(parts, { type: parts[0]?.type || 'video/mp4' }));
    const a = h('a', { href: url, download: filename, class: 'hidden' }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (e) { toast(e.message); } finally { if (label) label.textContent = orig; }
}
function videoPlayer(a, m) {
  const src = `/api/files/${encodeURIComponent(a.id)}/download`;
  return h('figure', { class: 'msg-video' }, h('video', { src, controls: true, playsinline: true, preload: 'metadata', 'aria-label': a.generated ? `Generated video: ${String(m.content || '').slice(0, 100)}` : a.filename }),
    h('figcaption', {}, h('span', { class: 'small muted grow' }, a.filename),
      h('button', { class: 'btn small', type: 'button', onclick: (e) => downloadRanged(src, a.filename, e.currentTarget) }, icon('download'), h('span', {}, 'Download'))));
}
/** A running video job: follows the real provider job (each poll also advances it on the server) until it is stored. */
function videoJobCard(a, m) {
  const isImg = a.kind === 'image_job';
  const what = isImg ? 'image' : 'video';
  const card = h('figure', { class: `msg-video job ${isImg ? 'image-job' : ''}`, 'data-job': a.job_id });
  const started = a.started_at || m.created_at || Date.now();
  if (a.status === 'failed') {
    card.classList.add('failed');
    card.append(h('div', { class: 'vj-row' }, h('span', { class: 'vj-ic' }, icon('warn')), h('div', { class: 'grow' }, h('div', { class: 'vj-title' }, isImg ? 'Image generation failed' : 'Video generation failed'), h('div', { class: 'small muted' }, a.error || `The ${what} service did not return a ${what}.`))),
      h('button', { class: 'btn small', type: 'button', onclick: () => { const p = document.getElementById('prompt'); if (!p) return; state.tool = what; renderComposerTool?.(what); p.value = m.content && m.role === 'user' ? m.content : (state.messages.filter((x) => x.role === 'user').pop()?.content || ''); p.dispatchEvent(new Event('input')); p.focus(); } }, icon('refresh'), 'Try again'));
    return card;
  }
  const label = h('div', { class: 'small muted' }, 'Starting…');
  const fill = h('i');
  const bar = h('div', { class: 'vj-bar', role: 'progressbar', 'aria-label': `${isImg ? 'Image' : 'Video'} generation in progress` }, fill);
  const title = h('div', { class: 'vj-title' }, isImg ? 'Generating image' : 'Generating video');
  card.append(h('div', { class: 'vj-row' }, h('span', { class: 'vj-spin', 'aria-hidden': 'true' }), h('div', { class: 'grow' }, title, label)), bar);
  const fmt = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  // Only the progress the worker really reports is shown; provider jobs report none, so the bar stays indeterminate.
  let info = { provider: a.provider || null, progress: null, stage: null };
  const STAGE = { queued: 'Waiting for the media worker', claimed: 'Picked up by the media worker', loading: 'Loading the model', generating: 'Generating', encoding: 'Encoding', uploading: 'Uploading the result' };
  const paintInfo = () => {
    const el = fmt(Date.now() - started);
    if (info.provider === 'worker') {
      label.textContent = `${STAGE[info.stage] || 'Working'}${info.progress != null ? ` · ${info.progress}%` : ''} · ${el} elapsed`;
      if (info.progress != null) { bar.classList.add('determinate'); bar.setAttribute('aria-valuenow', String(info.progress)); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); fill.style.setProperty('--p', `${info.progress}%`); }
    } else label.textContent = `${el} elapsed · usually 1–3 minutes`;
  };
  const tick = setInterval(() => { if (!card.isConnected) { clearInterval(tick); return; } paintInfo(); }, 1000);
  let errors = 0;
  const poll = async () => {
    if (!card.isConnected) { clearInterval(tick); return; }
    try {
      const { job } = await api(`/api/video-jobs/${encodeURIComponent(a.job_id)}`);
      errors = 0; info = { provider: job.provider, progress: job.progress, stage: job.stage }; paintInfo();
      if (job.status === 'completed' && job.file && isImg) { clearInterval(tick); const f = { ...job.file, kind: 'image', generated: true }; Object.assign(a, f); card.replaceWith(imageFigures({ ...m, attachments: [f] })); return; }
      if (job.status === 'completed' && job.file) { clearInterval(tick); const f = { ...job.file, kind: 'video', generated: true }; Object.assign(a, f, { kind: 'video' }); card.replaceWith(videoPlayer(f, m)); return; }
      if (job.status === 'failed') { clearInterval(tick); Object.assign(a, { status: 'failed', error: job.error }); card.replaceWith(videoJobCard(a, m)); return; }
    } catch (e) { if (++errors >= 6) { clearInterval(tick); label.textContent = `Could not check the ${what}: ${e.message}`; return; } }
    setTimeout(poll, isImg ? 3000 : 5000);
  };
  setTimeout(poll, 1500);
  return card;
}
function videoFigures(m) {
  const vids = (m.attachments || []).filter((a) => (a.kind === 'video' && a.id) || a.kind === 'video_job' || a.kind === 'image_job');
  if (!vids.length) return null;
  return h('div', { class: `msg-videos ${m.role}` }, vids.map((a) => (a.kind === 'video_job' || a.kind === 'image_job' ? videoJobCard(a, m) : videoPlayer(a, m))));
}
let renderComposerTool = null;

function messageEl(m) {
  const isUser = m.role === 'user';
  const bubble = h('div', { class: `bubble ${isUser ? '' : 'md'}` });
  const hand = isUser && m.content.startsWith(HAND_PREFIX);
  if (isUser) { bubble.textContent = hand ? m.content.slice(HAND_PREFIX.length) : m.content; if (/[؀-ۿ]/.test(m.content)) bubble.setAttribute('dir', 'rtl'); }
  else bubble.innerHTML = markdown(m.content);
  bubble.addEventListener('click', (e) => { const b = e.target.closest('[data-copy-code]'); if (b) { navigator.clipboard.writeText(b.closest('pre').querySelector('code').textContent); toast('Code copied'); } });
  const nonImg = (m.attachments || []).filter((a) => !(a.kind === 'image' && a.id) && !(a.kind === 'video' && a.id) && a.kind !== 'video_job' && a.kind !== 'image_job');
  const atts = nonImg.length ? h('div', { class: 'att-chips' }, nonImg.map((a) => h('span', { class: 'chip' }, icon('file'), a.filename))) : null;
  const figs = [imageFigures(m), videoFigures(m)].filter(Boolean);
  const actions = h('div', { class: 'actions' },
    h('button', { 'aria-label': 'Copy', title: 'Copy', onclick: () => { navigator.clipboard.writeText(m.content); toast('Copied'); } }, icon('copy')),
    !isUser && 'speechSynthesis' in window ? h('button', { 'aria-label': 'Read aloud', title: 'Read aloud', onclick: (e) => {
      const b = e.currentTarget;
      if (b.getAttribute('aria-pressed') === 'true') { speechSynthesis.cancel(); b.setAttribute('aria-pressed', 'false'); return; }
      b.setAttribute('aria-pressed', 'true'); speak(m.content, { onEnd: () => b.setAttribute('aria-pressed', 'false') });
    } }, icon('play2')) : null,
    !isUser ? h('button', { 'aria-label': (m.attachments || []).some((a) => a.generated) ? 'Generate again' : 'Regenerate', title: (m.attachments || []).some((a) => a.generated) ? 'Generate again' : 'Regenerate', onclick: () => { const g = (m.attachments || []).find((a) => a.generated); regenerate(g ? (g.kind === 'image' || g.kind === 'image_job' ? 'image' : 'video') : null); } }, icon('refresh')) : null,
    !isUser && m.id && state.chat?.id ? h('button', { 'aria-label': 'Save to Approx Doc', title: 'Save to Approx Doc', onclick: () => docs.saveMessageToDoc(m.id).catch((e) => toast(e.message)) }, icon('doc')) : null,
    !isUser ? h('button', { 'aria-label': 'Save to Workspace', title: 'Save to Approx Workspace', onclick: () => saveToWorkspace(m) }, icon('save')) : null,
    ...(!isUser && m.id && state.chat?.id ? feedbackButtons(m) : []),
    isUser ? h('button', { 'aria-label': 'Edit', title: 'Edit and resend', onclick: (e) => {
      const bubble = e.currentTarget.closest('article')?.querySelector('.bubble');
      if (m.id && bubble && state.chat?.id && !state.streaming) { editInPlace(m, bubble); return; }
      const ta = document.getElementById('prompt'); if (!ta) return;
      ta.value = m.content; ta.dispatchEvent(new Event('input')); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    } }, icon('edit')) : null);
  const meta = h('div', { class: 'meta' }, actions,
    !isUser && m.model_id ? h('span', { class: 'tag', title: m.route_reason || '' }, `${state.models.find((x) => x.id === m.model_id)?.name || m.model_id} · ${modeLabel(m.mode)}`) : null,
    m.created_at ? h('span', {}, fmtTime(m.created_at)) : null);
  const handRow = hand ? (state.questions || []).find((x) => x.kind === 'hand' && x.message_id === m.id) : null;
  return h('article', { class: `msg ${m.role} ${m.status === 'error' ? 'error' : ''} ${hand ? 'hand-raised' : ''}`, 'data-id': m.id || '' }, hand ? handBadge(m.handStatus || handRow?.status || 'raised') : null, isUser ? figs : activitySummary(m.activity), atts, bubble, isUser ? null : figs, meta, isUser ? null : agents.savedActivity(m));
}

// 👍 / 👎 / Report on an assistant reply (stored per message; tapping the active rating clears it).
function feedbackButtons(m) {
  const fb = m.feedback || { rating: null, reported: false };
  const send = async (body) => {
    // Optimistic: the rating shows at once; the server's answer confirms it (or the previous state comes back).
    const prev = m.feedback?.rating ?? null;
    if ('rating' in body) { up.setAttribute('aria-pressed', String(body.rating === 'up')); down.setAttribute('aria-pressed', String(body.rating === 'down')); }
    let r;
    try { r = await api(`/api/chats/${state.chat.id}/messages/${m.id}/feedback`, { method: 'POST', body }); }
    catch (e) { up.setAttribute('aria-pressed', String(prev === 'up')); down.setAttribute('aria-pressed', String(prev === 'down')); throw e; }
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
  // Composer (reference screen 1): the message on top, then one row — + · model · (space) · mic · send. The active tool
  // (Research / Image / Video) sits above the text as a removable chip; tools are chosen from +.
  const ta = h('textarea', { id: 'prompt', rows: '1', placeholder: 'Type a message', 'aria-label': 'Message', dir: 'auto', maxlength: '100000', enterkeyhint: 'send' });
  // A suggested thread (project screen) opens a new thread with its prompt ready to edit or send.
  if (state.draftPrompt) { ta.value = state.draftPrompt; state.draftPrompt = null; }
  const send = h('button', { class: 'round send', 'aria-label': 'Send', disabled: true }, icon('send'));
  const chips = h('div', { class: 'att-chips', id: 'att-chips' });
  const toolChip = h('div', { class: 'tool-chips' });
  // Empty composer: the black button is Voice (dictate one turn, send it, read the reply aloud); with text it sends.
  const voiceOK = !!(window.SpeechRecognition || window.webkitSpeechRecognition || (window.MediaRecorder && navigator.mediaDevices?.getUserMedia)) && 'speechSynthesis' in window;
  const sync = () => {
    ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.4) + 'px';
    const empty = !ta.value.trim();
    const voice = voiceOK && empty && !state.streaming;
    send.classList.toggle('voice', voice);
    if (!state.streaming) { send.replaceChildren(icon(voice ? 'waveform' : 'send')); send.setAttribute('aria-label', voice ? 'Voice mode' : 'Send'); send.title = voice ? 'Voice mode' : 'Send'; }
    else { send.replaceChildren(icon(empty ? 'stop' : 'send')); send.setAttribute('aria-label', empty ? 'Stop' : 'Queue message'); }
    ta.placeholder = state.streaming ? 'Queue a message' : (ta.dataset.ph || ta.placeholder);
    send.disabled = !state.streaming && empty && !voiceOK;
  };
  ta.addEventListener('input', sync);
  ta.dataset.ph = ta.placeholder;
  // Phones: while typing, the bottom tabs step aside for the keyboard. They return only once focus has left the
  // composer and the tap has finished, so tapping + / model / mic / send never moves the button under the finger.
  ta.addEventListener('focus', () => { if (window.matchMedia('(pointer: coarse)').matches) shellEl?.classList.add('typing'); });
  if (!composerEl.dataset.typingWired) {
    composerEl.dataset.typingWired = '1';
    composerEl.addEventListener('focusout', () => setTimeout(() => { if (!composerEl.contains(document.activeElement)) shellEl?.classList.remove('typing'); }, 300));
  }
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); if (!send.disabled) send.click(); } });
  send.addEventListener('click', () => {
    if (state.streaming) {
      // While a reply is streaming: text in the box is queued and sent when the reply finishes; an empty box stops it.
      const q = ta.value.trim();
      if (!q) { state.streaming.abort(); return; }
      if (state.queueChat !== state.chat?.id) state.queue = []; state.queueChat = state.chat?.id; state.queue = [...(state.queue || []), q].slice(0, 5); ta.value = ''; sync(); renderQueue(); toast('Queued — sends when this reply finishes'); return;
    }
    const text = ta.value.trim();
    if (!text) {   // Voice mode: a hands-free conversation with the orb (listen, answer aloud, listen again)
      if (!send.classList.contains('voice')) return;
      openVoiceMode({ mic: document.querySelector('.composer .mic'), isStreaming: () => !!state.streaming, stopReply: () => state.streaming?.abort(),
        name: firstName({ displayName: state.user?.display_name, email: state.user?.email }),
        models: (state.models || []).filter((m) => m.available && m.in_selector !== false).map((m) => ({ id: m.id, name: m.name, usable: m.selectable !== undefined ? m.selectable : (m.backend !== 'unavailable' && m.backend !== 'no_active_version') })),
        model: state.model, onModel: (id) => { state.model = id; updateIndicator(); },
        speaker: !state.voiceSpeakerOff, onSpeaker: (on) => { state.voiceSpeakerOff = !on; } });
      return;
    }
    ta.value = ''; sync(); sendMessage(text, send);
  });
  const renderChips = () => chips.replaceChildren(...state.attachments.map((a) => h('span', { class: 'chip' }, icon(a.kind === 'image' ? 'image' : 'file'), `${a.filename} · ${fmtBytes(a.size)}`,
    h('button', { 'aria-label': `Remove ${a.filename}`, onclick: () => { state.attachments = state.attachments.filter((x) => x.id !== a.id); renderChips(); } }, '×'))));
  renderChips();
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const PLACE = { research: 'What should Approx research on the web?', image: 'Describe the image you want', video: 'Describe the video you want', null: SR ? 'Type or hold to talk' : 'Type a message' };
  const TOOL = { research: ['globe', 'Research'], image: ['wand', 'Image'], video: ['film', 'Video'] };
  function setTool(t) {
    state.tool = t;
    toolChip.replaceChildren(...(t ? [h('span', { class: 'tool-chip', 'data-tool': t }, icon(TOOL[t][0]), TOOL[t][1],
      h('button', { 'aria-label': `Turn off ${TOOL[t][1]}`, onclick: () => setTool(null) }, '×'))] : []));
    ta.placeholder = PLACE[t] || PLACE.null; ta.dataset.ph = ta.placeholder; ta.focus();
  }
  setTool(state.tool || null);
  renderComposerTool = setTool;
  const plus = h('button', { class: 'round plus', 'aria-label': 'Add files and tools', onclick: () => openPlusMenu(renderChips, ta, setTool) }, icon('plus'));
  const mic = micButton(ta, sync);
  const hand = h('button', { class: 'round hand-btn', type: 'button', 'aria-label': 'Raise hand', title: 'Raise hand — ask a question', onclick: () => {
    if (document.querySelector('.hand-panel')) { document.querySelector('.hand-panel').remove(); return; }
    handRaisePanel(composerEl, (q) => { if (state.streaming) { toast('Wait for this reply to finish, then raise your hand'); return; } raiseHand(q); });
  } }, icon('hand'));
  // Model selector inside the composer (reference screen 1): the current model and mode; opens the model sheet.
  const modelPill = h('button', { class: 'composer-model', id: 'composer-model', type: 'button', 'aria-label': 'Choose model and effort', onclick: () => openModelPicker() },
    h('span', { class: 'cm-label' }), icon('chevron'));
  composerEl.replaceChildren(h('div', { class: 'composer' }, chips, toolChip, ta,
    h('div', { class: 'composer-row' }, plus, modelPill, h('span', { class: 'composer-gap' }), hand, mic, send)),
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
  // A custom character speaks in its own voice (pitch and pace on top of the chosen speed); the main assistant keeps
  // Settings → Voice style.
  const ch = currentCharacter();
  if (ch && !ch.main) { const cv = characterVoice(ch); u.pitch = cv.pitch; u.rate *= cv.rate; }
  u.onstart = () => characterEvent('voice:speak-start');
  const v = speechSynthesis.getVoices().find((x) => x.lang?.startsWith(lang.slice(0, 2))); if (v) u.voice = v;
  u.onend = () => { characterEvent('voice:speak-end'); onEnd?.(); }; u.onerror = () => { characterEvent('voice:speak-end'); onEnd?.(); };
  speechSynthesis.cancel(); speechSynthesis.speak(u);
  return u;
}

/**
 * Voice input (reference: the composer becomes a recorder). Tapping the mic turns the composer into:
 *   ✕ cancel · live waveform · timer · pause/resume · ■ stop · ↑ send
 * - The waveform is the real microphone level (Web Audio AnalyserNode on the getUserMedia stream). Where the level
 *   cannot be read (no getUserMedia, or the microphone is held exclusively by speech recognition) a flat line is shown —
 *   never invented movement.
 * - Words are transcribed by the browser's speech recognition (the existing workflow) straight into the message box.
 * - Pause keeps everything so far; Resume continues; Stop ends and leaves the text to edit; ↑ ends and sends;
 *   ✕ / Escape discards this recording, restores the earlier text and the normal composer.
 * - The microphone is released on every exit (tracks stopped, audio context closed); leaving the app pauses.
 */
/** Server transcription available? Asked once per page; null while unknown. */
let sttStatus = null;
function sttAvailable() {
  if (!(window.MediaRecorder && navigator.mediaDevices?.getUserMedia)) return Promise.resolve(false);
  if (!sttStatus) sttStatus = api('/api/voice/status').then((d) => d.transcription === 'available').catch(() => { sttStatus = null; return false; });
  return sttStatus;
}
/** Recorded audio → 16 kHz mono 16-bit WAV (small, and readable by every speech model). Falls back to the original blob. */
async function toWav(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || !window.OfflineAudioContext) return { blob, silent: false };
  const ac = new AC(); let buf;
  try { buf = await ac.decodeAudioData(await blob.arrayBuffer()); } catch { return { blob, silent: false }; } finally { ac.close().catch(() => {}); }
  const rate = 16000; const len = Math.max(1, Math.ceil(buf.duration * rate));
  const off = new OfflineAudioContext(1, len, rate); const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  let peak = 0; for (let i = 0; i < pcm.length; i++) { const a = Math.abs(pcm[i]); if (a > peak) peak = a; }
  const dv = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const w = (o, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
  return { blob: new Blob([dv], { type: 'audio/wav' }), silent: peak < 0.003, seconds: buf.duration };
}
const STT_MAX_MS = 300_000;   // 5 minutes: the audio goes up in short pieces, each well under the upload limit
// Long recordings are cut into pieces at a short pause (after ~7 s, at the latest after 20 s) and each piece is
// transcribed while the person is still talking, so after Stop only the last few seconds are left to transcribe.
const SEG_MIN_MS = 7000; const SEG_MAX_MS = 20000; const SEG_QUIET_MS = 450;

function micButton(ta, sync) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const MR = !!(window.MediaRecorder && navigator.mediaDevices?.getUserMedia);
  const btn = h('button', { class: 'round mic', type: 'button', 'aria-label': 'Voice input', title: 'Voice input', 'aria-pressed': 'false' }, icon('mic'));
  sttAvailable();   // ask early so the first tap knows which way to transcribe
  if (!SR && !MR) {
    btn.classList.add('unsupported');
    btn.addEventListener('click', () => toast('Voice input isn’t available in this browser. Use Chrome, Edge or Samsung Internet — or type your message.', 4000));
    btn.startDictation = () => btn.click();
    return btn;
  }
  let phase = 'idle';            // idle | recording | paused
  let before = '';               // composer text before this recording (restored on cancel)
  let rec = null; let cur = 0;   // current recognition session and its id
  let total = 0; let startedAt = 0; let timer = null;
  let stream = null; let actx = null; let analyser = null; let raf = 0; let meterLive = false; let levels = []; let lastPush = 0;
  let afterEnd = null;           // what to do once recognition has delivered its final words (stop / send)
  let errored = false;
  // Server transcription (preferred): the real audio is recorded from the same stream as the waveform and sent to
  // /api/voice/transcribe. Browser speech recognition is used only when the server cannot transcribe.
  let mode = 'browser'; let mr = null; let busy = false;
  let segs = []; let segGen = 0; let segStartMs = 0; let lastLoud = 0; let rotating = false;
  let autoEnd = false; let heard = false;   // voice mode: end the turn by itself after the person stops talking
  const wave = h('canvas', { class: 'rec-wave', 'aria-hidden': 'true' });
  const clock = h('span', { class: 'rec-clock', role: 'timer', 'aria-label': 'Recording time' }, '0:00');
  const state1 = h('span', { class: 'rec-state', 'aria-live': 'polite' }, 'Recording');
  const cancelBtn = h('button', { class: 'round rec-cancel', type: 'button', 'aria-label': 'Cancel recording', title: 'Cancel', onclick: () => finish('cancel') }, icon('close'));
  const pauseBtn = h('button', { class: 'round rec-pause', type: 'button', 'aria-label': 'Pause recording', title: 'Pause', onclick: () => (phase === 'paused' ? resume() : pause()) }, icon('pause'));
  const stopBtn = h('button', { class: 'round rec-stop', type: 'button', 'aria-label': 'Stop recording', title: 'Stop', onclick: () => finish('stop') }, icon('stop'));
  const sendBtn = h('button', { class: 'round rec-send', type: 'button', 'aria-label': 'Send voice message', title: 'Send', onclick: () => finish('send') }, icon('send'));
  const retryBtn = h('button', { class: 'btn small rec-retry', type: 'button', hidden: true }, 'Retry');
  const againBtn = h('button', { class: 'btn small rec-again', type: 'button', hidden: true, onclick: () => { const keep = before; close(); ta.value = keep; begin(); } }, 'Record again');
  const recRow = h('div', { class: 'rec-row', role: 'group', 'aria-label': 'Voice recording' }, cancelBtn,
    h('div', { class: 'rec-mid' }, h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), wave, h('span', { class: 'rec-meta' }, state1, clock)), retryBtn, againBtn, pauseBtn, stopBtn, sendBtn);
  const composer = () => btn.closest('.composer');
  const elapsed = () => total + (phase === 'recording' ? Date.now() - startedAt : 0);
  const tick = () => {
    const sec = Math.floor(elapsed() / 1000); clock.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    if (mode === 'server' && phase === 'recording' && elapsed() >= STT_MAX_MS) { toast('Recordings are limited to 5 minutes; transcribing what you said.'); finish('stop'); return; }
    if (autoEnd && mode === 'server' && phase === 'recording' && meterLive) {
      const q = performance.now() - lastLoud;
      if (q < 250) heard = true;
      if (heard && q > 1300 && elapsed() > 900) { finish('send'); return; }
      if (!heard && elapsed() > 15000) { finish('cancel'); return; }   // nothing said: stop listening, nothing is sent
    }
    if (mode === 'server' && phase === 'recording' && mr && !rotating) {
      const segMs = elapsed() - segStartMs;
      const quiet = meterLive && performance.now() - lastLoud > SEG_QUIET_MS;
      if ((segMs >= SEG_MIN_MS && quiet) || segMs >= SEG_MAX_MS) rotate();
    }
  };
  const showUI = (on) => {
    const c = composer(); if (!c) return;
    c.classList.toggle('recording', on);
    if (on && !recRow.isConnected) c.append(recRow); else if (!on) recRow.remove();
    btn.classList.toggle('listening', on); btn.setAttribute('aria-pressed', String(on));
  };
  const setPaused = (p) => {
    recRow.classList.toggle('paused', p); state1.textContent = p ? 'Paused' : 'Recording';
    pauseBtn.replaceChildren(icon(p ? 'play2' : 'pause')); pauseBtn.setAttribute('aria-label', p ? 'Resume recording' : 'Pause recording'); pauseBtn.title = p ? 'Resume' : 'Pause';
  };

  // ---- live level meter (real input only) ----
  const draw = () => {
    raf = requestAnimationFrame(draw);
    const dpr = window.devicePixelRatio || 1;
    const w = wave.clientWidth; const hh = wave.clientHeight; if (!w || !hh) return;
    if (wave.width !== Math.round(w * dpr)) { wave.width = Math.round(w * dpr); wave.height = Math.round(hh * dpr); }
    const g = wave.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hh);
    const step = 5; const n = Math.max(8, Math.floor(w / step));
    if (meterLive && analyser && phase === 'recording' && performance.now() - lastPush > 60) {
      const buf = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      levels.push(Math.min(1, Math.pow(rms * 4, 0.7))); if (levels.length > 400) levels = levels.slice(-400);
      lastPush = performance.now(); wave.dataset.level = rms.toFixed(4); wave.dataset.samples = String(levels.length);
      if (rms > 0.015) lastLoud = lastPush;
    }
    g.fillStyle = getComputedStyle(wave).color;
    const shown = levels.slice(-n);
    for (let i = 0; i < n; i++) {
      const lv = shown[i - (n - shown.length)];
      const bh = lv == null ? 2 : Math.max(2, lv * (hh - 4));
      g.globalAlpha = lv == null ? 0.3 : 1;
      if (g.roundRect) { g.beginPath(); g.roundRect(i * step, (hh - bh) / 2, 3, bh, 1.5); g.fill(); } else g.fillRect(i * step, (hh - bh) / 2, 3, bh);
    }
    g.globalAlpha = 1;
  };
  async function startMeter() {
    meterLive = false; wave.dataset.live = '0';
    if (!navigator.mediaDevices?.getUserMedia) return;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) {
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') { fail('Microphone access was blocked. Allow the microphone for this site in your browser settings to use voice input.'); return; }
      if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') { fail('No microphone was found on this device.'); return; }
      if (e.name === 'NotSupportedError' || e.name === 'TypeError') { fail('This browser cannot record audio on this page. Open Approx AI in Chrome, Edge, Safari or the Approx app.'); return; }
      return;   // e.g. NotReadableError: the microphone is busy (recognition holds it) — transcription still works, no level shown
    }
    if (phase === 'idle') { stopMeter(); return; }   // cancelled while the permission prompt was open
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      actx = new AC(); analyser = actx.createAnalyser(); analyser.fftSize = 1024;
      actx.createMediaStreamSource(stream).connect(analyser);
      if (actx.state === 'suspended') await actx.resume().catch(() => {});
      meterLive = true; wave.dataset.live = '1';
      stream.getAudioTracks()[0]?.addEventListener('ended', () => { if (phase !== 'idle') { toast('The microphone was disconnected.'); finish('stop'); } });
    } catch { meterLive = false; }
  }
  function stopMeter() {
    meterLive = false; analyser = null;
    for (const t of stream?.getTracks() || []) t.stop();
    stream = null;
    if (actx) { actx.close().catch(() => {}); actx = null; }
  }

  // ---- speech recognition (transcription) ----
  function session() {
    const id = ++cur;
    const r = new SR(); r.interimResults = true; r.continuous = !state.voiceTurn;   // a voice turn ends at the first pause
    const dl = state.settings?.prefs?.dictation_language;
    r.lang = dl && dl !== 'auto' ? dl : state.user?.language === 'ur' ? 'ur-PK' : (navigator.language || 'en-US');
    const base = ta.value ? ta.value.replace(/\s*$/, ' ') : '';
    const began = Date.now();
    r.onresult = (e) => { if (id !== cur) return; let t2 = ''; for (const x of e.results) t2 += x[0].transcript; ta.value = base + t2; sync(); };
    r.onerror = (e) => {
      if (id !== cur) return;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') fail('Microphone access was blocked. Allow the microphone for this site in your browser settings to use voice input.');
      else if (e.error === 'audio-capture') fail('No microphone could be used. Check that no other app is using it.');
      else if (e.error === 'network') fail('Voice transcription needs an internet connection. Your text so far is kept.', true);
    };
    r.onend = () => {
      if (id !== cur) return;
      rec = null;
      if (afterEnd) { const f = afterEnd; afterEnd = null; f(); return; }
      if (phase !== 'recording' || errored) return;
      // The browser ended a session the person did not stop (silence / time limit): continue seamlessly.
      if (!state.voiceTurn && Date.now() - began > 2000) { try { rec = session(); return; } catch { /* fall through */ } }
      finish(state.voiceTurn ? 'send' : 'stop');
    };
    r.start();
    return r;
  }

  async function begin() {
    if (phase !== 'idle' || busy) return;
    const server = await sttAvailable();
    if (phase !== 'idle') return;
    if (!server && !SR) { toast('Voice transcription isn’t available right now. Please type your message.', 4000); return; }
    mode = server ? 'server' : 'browser';
    before = ta.value; total = 0; levels = []; errored = false; afterEnd = null; startedAt = Date.now();
    segGen++; segs = []; segStartMs = 0; lastLoud = performance.now(); rotating = false; heard = false;
    recRow.classList.remove('error', 'finishing');
    phase = 'recording'; setPaused(false); showUI(true); tick();   // the recorder is on screen at once
    characterEvent('voice:listen-start');
    timer = setInterval(tick, 250);
    cancelAnimationFrame(raf); raf = requestAnimationFrame(draw);
    if (mode === 'server') { startRecorder(); return; }
    try { rec = session(); } catch { fail('Voice input could not start. Try again.'); return; }
    startMeter();
  }
  async function startRecorder() {
    await startMeter();
    if (phase === 'idle' || errored) return;
    if (!stream) { fail('The microphone could not be opened. Check that no other app is using it.'); return; }
    try { mr = makeRecorder(); } catch { fail('Recording is not supported in this browser.'); return; }
    mr.start(1000);
    if (phase === 'paused') mr.pause();
  }
  function makeRecorder() {
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
    const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    r.parts = [];
    r.ondataavailable = (e) => { if (e.data?.size) r.parts.push(e.data); };
    return r;
  }
  const stopRecorder = (r) => new Promise((res) => {
    const done = () => res(new Blob(r?.parts || [], { type: r?.mimeType || 'audio/webm' }));
    if (!r || r.state === 'inactive') { done(); return; }
    r.onstop = done;
    try { r.stop(); } catch { done(); }
  });
  /** Start the next piece on the same microphone, then close the current one and transcribe it in the background. */
  function rotate() {
    rotating = true;
    const old = mr; let next;
    try { next = makeRecorder(); next.start(1000); } catch { rotating = false; segStartMs = elapsed(); return; }   // keep recording in one piece
    mr = next; segStartMs = elapsed();
    queueSeg(stopRecorder(old));
    rotating = false;
  }
  /** Transcribe one piece. A piece with no speech counts as empty, not as a failure; a failure keeps the audio for Retry. */
  function queueSeg(blobP) {
    const seg = { text: null, err: null, audio: null };
    seg.run = async () => {
      seg.err = null;
      try {
        if (!seg.audio) seg.audio = await toWav(await blobP);
        const { blob, silent } = seg.audio;
        if (silent || blob.size < 1000) { seg.text = ''; return; }
        try {
          const d = await api('/api/voice/transcribe', { method: 'POST', body: blob, raw: true, headers: { 'Content-Type': blob.type.split(';')[0] || 'audio/webm' } });
          seg.text = String(d.text || '').trim();
        } catch (e) { if (e.code === 'no_speech' || e.code === 'empty_audio') seg.text = ''; else throw e; }
      } catch (e) { seg.err = e; }
    };
    seg.p = seg.run();
    segs.push(seg);
  }
  /** Wait for every piece; the text goes into the composer after the earlier text. Failure keeps the audio for Retry. */
  async function transcribeNow(doSend) {
    busy = true; recRow.classList.remove('error'); recRow.classList.add('finishing'); state1.textContent = 'Transcribing…';
    retryBtn.hidden = true; againBtn.hidden = true;
    const gen = segGen;
    await Promise.all(segs.map((x) => x.p));
    if (gen !== segGen) return;   // cancelled meanwhile
    const failed = segs.filter((x) => x.err);
    const text = segs.map((x) => x.text).filter(Boolean).join(' ').trim();
    if (!failed.length && text) {
      busy = false; segs = [];
      ta.value = (before ? before.replace(/\s*$/, ' ') : '') + text;
      close();
      if (doSend) { if (state.voiceTurn) state.speakNext = true; state.voiceTurn = false; document.querySelector('.composer .send')?.click(); }
      else { state.voiceTurn = false; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
      return;
    }
    busy = false; state.voiceTurn = false;
    recRow.classList.remove('finishing'); recRow.classList.add('error');
    const allSilent = !failed.length && segs.every((x) => x.audio?.silent);
    state1.textContent = failed.length ? (failed[0].err.message || 'Transcription failed.') : allSilent ? 'No sound was recorded. Check the microphone and try again.' : 'No speech was detected in the recording.';
    againBtn.hidden = false; retryBtn.hidden = !failed.length;
    retryBtn.onclick = () => { for (const x of failed) x.p = x.run(); transcribeNow(doSend); };
  }
  function pause() {
    if (phase !== 'recording') return;
    total += Date.now() - startedAt; phase = 'paused'; setPaused(true); tick(); characterEvent('voice:listen-end');
    if (mr?.state === 'recording') { try { mr.pause(); } catch { /* ignore */ } }
    if (rec) { try { rec.stop(); } catch { /* already stopped */ } }
    if (actx?.state === 'running') actx.suspend().catch(() => {});
  }
  function resume() {
    if (phase !== 'paused') return;
    phase = 'recording'; startedAt = Date.now(); setPaused(false); characterEvent('voice:listen-start');
    if (actx?.state === 'suspended') actx.resume().catch(() => {});
    if (mode === 'server') { if (mr?.state === 'paused') { try { mr.resume(); } catch { /* ignore */ } } return; }
    try { rec = session(); } catch { fail('Voice input could not resume.', true); }
  }
  function close() {
    autoEnd = false; phase = 'idle'; clearInterval(timer); timer = null; cancelAnimationFrame(raf); characterEvent('voice:listen-end');
    if (mr && mr.state !== 'inactive') { try { mr.stop(); } catch { /* ignore */ } }
    mr = null; stopMeter();
    recRow.classList.remove('error', 'finishing'); retryBtn.hidden = true; againBtn.hidden = true;
    showUI(false); setPaused(false); sync();
  }
  function finish(how) {
    if (busy && how !== 'cancel') return;
    if (phase === 'idle' && !(recRow.classList.contains('error') && how === 'cancel')) return;
    const doSend = how === 'send';
    if (how === 'cancel') {
      busy = false; segGen++; segs = [];
      if (mode === 'server') { ta.value = before; state.voiceTurn = false; state.speakNext = false; close(); ta.focus(); return; }
    }
    if (mode === 'server') {
      // Stop recording, release the microphone at once, then transcribe on the server.
      clearInterval(timer); timer = null; total = elapsed(); phase = 'paused'; tick(); characterEvent('voice:listen-end');
      const last = mr; mr = null;
      queueSeg(stopRecorder(last).then((b) => { stopMeter(); return b; }));
      transcribeNow(doSend);
      recRow.classList.add('finishing'); state1.textContent = 'Transcribing…';
      return;
    }
    if (how === 'cancel') {
      cur++;   // late words from this recording are ignored
      if (rec) { try { (rec.abort || rec.stop).call(rec); } catch { /* ignore */ } rec = null; }
      ta.value = before; state.voiceTurn = false; state.speakNext = false;
      close(); ta.focus(); return;
    }
    const after = () => {
      close();
      if (doSend) {
        if (state.voiceTurn) state.speakNext = true;
        state.voiceTurn = false;
        if (ta.value.trim()) document.querySelector('.composer .send')?.click();
      } else { state.voiceTurn = false; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
    };
    if (rec) {
      // Let recognition deliver its final words first (the controls are already disabled), then finish.
      phase = 'paused'; recRow.classList.add('finishing'); characterEvent('voice:listen-end');
      afterEnd = () => { recRow.classList.remove('finishing'); after(); };
      try { rec.stop(); } catch { afterEnd = null; after(); }
      setTimeout(() => { if (afterEnd) { const f = afterEnd; afterEnd = null; rec = null; cur++; f(); } }, 1500);
    } else after();
  }
  function fail(msg, keepText = false) {
    errored = true; toast(msg, 4500);
    if (mode === 'server') { ta.value = before; state.voiceTurn = false; close(); return; }
    if (keepText) { finish('stop'); return; }
    cur++; if (rec) { try { rec.abort?.(); } catch { /* ignore */ } rec = null; }
    ta.value = before; state.voiceTurn = false; close();
  }

  // Leaving the app (switching apps, locking the phone) pauses instead of recording in the background.
  const onHide = () => { if (!btn.isConnected) { if (phase !== 'idle') finish('cancel'); document.removeEventListener('visibilitychange', onHide); return; } if (document.hidden) pause(); };
  document.addEventListener('visibilitychange', onHide);
  recRow.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); finish('cancel'); } });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Escape' && phase !== 'idle') { e.preventDefault(); finish('cancel'); } });

  // Tap: start the recorder. Hold (reference "hold to talk"): record while pressed, stop on release.
  let holdTimer = null; let held = false;
  btn.addEventListener('pointerdown', () => { held = false; holdTimer = setTimeout(() => { if (phase !== 'idle') return; held = true; begin(); }, 380); });
  const release = () => { clearTimeout(holdTimer); if (held) { held = false; setTimeout(() => finish('stop'), 250); } };
  btn.addEventListener('pointerup', release); btn.addEventListener('pointerleave', release);
  btn.addEventListener('click', (e) => {
    if (held && e.isTrusted) return;   // the press already started recording
    if (phase !== 'idle') return finish('stop');
    begin();
  });
  btn.startDictation = () => begin();
  // Voice mode drives the same recorder: one spoken turn that ends by itself and is sent, then the answer is read aloud.
  btn.startVoiceTurn = () => { if (phase !== 'idle' || busy) return; if (recRow.classList.contains('error')) finish('cancel'); autoEnd = true; state.voiceTurn = true; begin(); };
  btn.finishTurn = () => finish('send');
  btn.cancelTurn = () => { if (phase !== 'idle' || busy || recRow.classList.contains('error')) finish('cancel'); state.voiceTurn = false; state.speakNext = false; };
  btn.voicePhase = () => (busy || recRow.classList.contains('finishing') ? 'transcribing' : recRow.classList.contains('error') ? 'error' : phase === 'idle' ? 'idle' : 'recording');
  return btn;
}

function usageNote() {
  const u = state.usage?.window;
  void u;   // usage is shown in Settings → Usage, not under the composer
  return 'Approx AI is not a human. Please double-check important answers.';
}

/** An AI question card in the conversation; Continue / Skip sends the answer through sendMessage. */
function questionArticle(q) {
  const card = questionCard(q, { busy: () => !!state.streaming, onSubmit: (a) => {
    const live = (state.questions || []).find((x) => x.id === q.id); if (live) { live.status = a.skip ? 'skipped' : 'answered'; live.answer = a; }
    sendMessage(answerLabel(q, a), document.querySelector('.round.send'), { endpoint: `/api/chats/${q.chat_id}/questions/${q.id}/answer`, body: a, question: q });
  } });
  const el = h('article', { class: 'msg assistant q-msg' }, card);
  return el;
}
function redrawQuestion(q) { document.querySelector(`.q-card[data-qid="${q.id}"]`)?.closest('article')?.replaceWith(questionArticle(q)); }
/** Raise a question from the composer: shown at once with its status, answered by the model. */
function raiseHand(question) {
  sendMessage(HAND_PREFIX + question, document.querySelector('.round.send'), { endpoint: '/hand-raise', body: { question, ask_cards: true }, hand: true });
}

async function sendMessage(text, sendBtn, opts = {}) {
  const { approvalId } = opts;
  // The message and the "responding" indicator appear at once; a new chat is created while they are on screen
  // (before: the message only appeared after the chat-creation round trip — seconds on a cold start).
  const creating = state.chat ? null : api('/api/chats', { method: 'POST', body: { model: state.model, mode: state.mode, project_id: state.projectId || undefined, ...(state.temporary ? { temporary: true } : {}) } });
  const attachments = state.attachments; state.attachments = [];
  document.getElementById('att-chips')?.replaceChildren();
  const userMsg = { role: 'user', content: text, attachments, created_at: Date.now(), ...(opts.hand ? { handStatus: 'raised' } : {}) };
  state.messages.push(userMsg);
  const list = document.getElementById('messages');
  // The empty-chat layout centres its content (welcome greeting). Leave it before the first message is added, or the
  // whole conversation — user bubble, actions and the answer — stays centred in the middle of the screen.
  list.querySelector('.welcome')?.remove();
  list.classList.remove('empty');
  const userEl = messageEl(userMsg);
  list.append(userEl);
  const tool = state.tool || null;
  if (tool === 'image' || tool === 'video') { state.tool = null; document.querySelector('.tool-chips')?.replaceChildren(); const p = document.getElementById('prompt'); if (p) { p.placeholder = 'Type a message'; p.dataset.ph = p.placeholder; } }
  // Immediate feedback: the request is on its way. The activity line then follows the server's real progress events.
  const act = activityPanel(tool === 'research' ? { stage: 'browsing', label: 'Starting research…' } : tool === 'image' ? { stage: 'image', label: 'Preparing image…' } : tool === 'video' ? { stage: 'image', label: 'Starting video generation…' } : null);
  const body = h('div', { class: 'md' }, h('span', { class: 'typing', 'aria-label': 'Approx AI is responding' }, h('i'), h('i'), h('i')));
  // Live Activity monitor: only the server's real activity events (and provider-reported token usage) fill it.
  const mon = agents.activityMonitor();
  const live = h('article', { class: 'msg assistant' }, mon.el, tool ? act.el : null, h('div', { class: 'bubble' }, body));
  list.append(live); scrollDown(true);
  const showAct = () => { if (!act.el.isConnected) live.prepend(act.el); };
  // Busy from the first moment: a second tap stops instead of sending a duplicate.
  const ctrl = new AbortController();
  state.streaming = ctrl; sendBtn.replaceChildren(icon('stop')); sendBtn.disabled = false; sendBtn.setAttribute('aria-label', 'Stop');
  document.getElementById('prompt')?.dispatchEvent(new Event('input'));
  if (creating) {
    try {
      const r = await creating;
      state.chat = r.chat; history.replaceState(null, '', `#/c/${r.chat.id}`); syncTabbar();
      setHeaderTitle(r.chat.title); chatHeaderActions();
      await applyPendingChatConfig(r.chat.id);
    } catch (e) {
      live.replaceWith(h('article', { class: 'msg assistant error' }, h('div', { class: 'bubble' }, h('p', {}, e.message))));
      state.streaming = null; sendBtn.replaceChildren(icon('send')); sendBtn.setAttribute('aria-label', 'Send');
      return;
    }
  }
  let acc = ''; let routeInfo = null; let pending = false; let finished = false; let stalled = false; let approval = null; let wsAction = null;
  // Watchdog: if nothing arrives for 75 s the request is stopped with a clear message (the server's own limits end
  // earlier; this only guards against a dead connection — never an endless "typing" indicator).
  let idle;
  const touch = () => { clearTimeout(idle); idle = setTimeout(() => { stalled = true; ctrl.abort(); }, 75_000); };
  touch();
  // A question block at the end of a reply becomes a card: never shown as raw text while it streams.
  const paint = () => { pending = false; body.innerHTML = markdown(acc.replace(/<approx-question>[\s\S]*$/, '').replace(/<approx-q[\w-]*$/, '')); scrollDown(); };
  let imgFig = null;
  try {
    const url = !opts.endpoint ? `/api/chats/${state.chat.id}/messages` : opts.endpoint.startsWith('/api/') ? opts.endpoint : `/api/chats/${state.chat.id}${opts.endpoint}`;
    const payload = opts.endpoint ? { ...opts.body, model: state.model, mode: state.mode, timezone: localTz() }
      : { content: text, model: state.model, mode: state.mode, attachments: attachments.map((a) => a.id), ...(tool ? { tool } : {}), ...(approvalId ? { approval_id: approvalId } : {}), ws_cards: true, ask_cards: true, timezone: localTz() };
    await stream(url, payload, {
      question: (q) => { touch(); state.questions = [...(state.questions || []).filter((x) => x.id !== q.id), q]; },
      route: (r) => { touch(); routeInfo = r; },
      activity: (e) => { touch(); mon.event(e); },
      approval: (d) => { touch(); approval = d; },
      workspace_action: (d) => { touch(); wsAction = d; },
      status: (d) => { touch(); showAct(); act.status(d); scrollDown(); },
      source: (d) => { touch(); showAct(); act.source(d); scrollDown(); },
      tool: (d) => { touch(); showAct(); act.tool(d); scrollDown(); },
      image: (d) => { touch(); imgFig = imageFigures({ role: 'assistant', content: text, attachments: [d.file] }); live.querySelector('.bubble').after(imgFig); body.replaceChildren(); scrollDown(true); },
      video: (d) => { touch(); const vf = videoFigures({ role: 'assistant', content: text, attachments: [d.job] }); if (vf) live.querySelector('.bubble').after(vf); scrollDown(true); },
      image_job: (d) => { touch(); const vf = videoFigures({ role: 'assistant', content: text, attachments: [d.job] }); if (vf) live.querySelector('.bubble').after(vf); scrollDown(true); },
      delta: (d) => { touch(); acc += d.text; if (!pending) { pending = true; requestAnimationFrame(paint); } },
      done: (d) => {
        finished = true;
        if (d.user_message_id) userMsg.id = d.user_message_id;   // lets the message be edited in place later
        state.usage = d.usage;
        if (d.memory_saved) toast(`Saved to memory: “${d.memory_saved.content.slice(0, 40)}”`);
        state.chat.title = d.title; setHeaderTitle(d.title); refreshRecent(true);
        act.finish();
        mon.finish('completed', d.token_usage, d.token_usage_status);
        const msg = { id: d.message_id, role: 'assistant', content: d.content ?? acc, attachments: d.attachments || [], model_id: routeInfo?.model_id, mode: routeInfo?.mode, route_reason: routeInfo?.reason, created_at: Date.now(),
          activity: act.el.isConnected ? act.summary() : null, usage: d.token_usage || { unavailable: true, model: routeInfo?.model_name || null } };
        state.messages.push(msg); const done_el = messageEl(msg); live.replaceWith(done_el);
        if (wsAction?.id) { done_el.after(workspaceActionCard(wsAction)); scrollDown(true); }
        // A raised question is answered; an AI question card slides up under the reply that asks it.
        if (opts.hand) { userMsg.handStatus = 'answered'; state.questions = [...(state.questions || []).filter((x) => x.message_id !== d.user_message_id), { kind: 'hand', message_id: d.user_message_id, status: 'answered' }]; userEl.querySelector('.hand-badge')?.replaceWith(handBadge('answered')); }
        if (opts.question) { const q = state.questions?.find((x) => x.id === opts.question.id); if (q) { q.answer_message_id = d.user_message_id; redrawQuestion(q); } }
        if (d.question) { const qa = questionArticle(d.question); done_el.after(qa); requestAnimationFrame(() => qa.scrollIntoView({ block: 'nearest', behavior: 'smooth' })); }
        // Voice screen speaker off: the answer is shown, not read aloud, and listening resumes at once.
        if (state.speakNext) { state.speakNext = false; if (state.voiceSpeakerOff) window.dispatchEvent(new CustomEvent('approx:spoken')); else speak(msg.content, { onEnd: () => window.dispatchEvent(new CustomEvent('approx:spoken')) }); }
      },
      error: (e) => { throw new ApiError(500, { error: e }); },
    }, ctrl.signal);
    if (!finished) throw new Error('The connection closed before the answer finished. Your question is saved — tap Retry.');
  } catch (e) {
    const aborted = e.name === 'AbortError';
    const msg = stalled ? 'No response for 75 seconds — the request was stopped. Tap Retry.' : aborted ? 'Stopped.' : e.message;
    if (act.el.isConnected) { act.finish(); act.el.classList.add('failed'); }
    mon.finish(aborted ? 'cancelled' : 'failed');
    // An agent asked for approval: Approve sends the same request again, carrying the approval.
    // An answer that got no reply: the server opened the question again, so the card comes back (Retry resends it).
    if (opts.question && !acc) { const q = state.questions?.find((x) => x.id === opts.question.id); if (q) { q.status = 'pending'; q.answer = null; redrawQuestion(q); } }
    if (opts.hand) { userMsg.handStatus = 'pending'; userEl.querySelector('.hand-badge')?.replaceWith(handBadge('pending')); }
    if (approval || e.code === 'approval_required') {
      const d = approval || { approval_id: e.body?.error?.approval_id, label: e.message };
      state.messages.pop();
      const card = h('article', { class: 'msg assistant' }, agents.approvalCard(d, (aid) => {
        card.remove(); const u = document.querySelectorAll('#messages .msg.user'); u[u.length - 1]?.remove();
        sendMessage(text, document.querySelector('.round.send'), { approvalId: aid });
      }));
      live.replaceWith(card);
      return;
    }
    live.replaceWith(h('article', { class: 'msg assistant error' }, mon.has() ? mon.el : null, act.el.isConnected ? act.el : null, h('div', { class: 'bubble' }, acc ? h('div', { class: 'md', html: markdown(acc) }) : null, h('p', {}, msg)),
      h('div', { class: 'meta' }, h('div', { class: 'actions' }, h('button', { 'aria-label': 'Retry', title: 'Retry', onclick: () => { state.messages.pop(); renderMessages(); if (tool) state.tool = tool; sendMessage(text, document.querySelector('.round.send'), opts.endpoint ? opts : {}); } }, icon('refresh'))),
        e.code === 'email_not_verified' ? h('a', { href: '#/verify' }, 'Verify email') : null, e.code === 'quota_exceeded' ? h('span', {}, 'Quota resets automatically.') : null)));
  } finally {
    clearTimeout(idle);
    state.streaming = null;
    const b = document.querySelector('.round.send');
    if (b) { b.replaceChildren(icon('send')); b.setAttribute('aria-label', 'Send'); b.disabled = !document.getElementById('prompt')?.value.trim(); document.getElementById('prompt')?.dispatchEvent(new Event('input')); }
    const note = document.querySelector('.composer-note'); if (note) note.textContent = usageNote();
    if (state.queue?.length) {
      if (ctrl.signal.aborted) {   // Stop also cancels the queue: the queued text goes back into the box, nothing is sent
        const p = document.getElementById('prompt'); if (p) { p.value = [p.value, ...state.queue].filter(Boolean).join('\n\n'); p.dispatchEvent(new Event('input')); }
        state.queue = []; renderQueue();
      } else if (state.queueChat && state.queueChat !== state.chat?.id) { state.queue = []; renderQueue();   // you moved to another chat: never send there
      } else if (b) { const next = state.queue.shift(); renderQueue(); setTimeout(() => sendMessage(next, b), 50); }
    }
  }
}
/** Queued messages (typed while a reply was streaming), shown above the composer; each can be removed before it sends. */
function renderQueue() {
  let el = document.getElementById('queue-chips');
  const q = state.queue || [];
  if (!el) { const ta = document.getElementById('prompt'); if (!ta) return; el = h('div', { class: 'queue-chips', id: 'queue-chips' }); ta.parentElement.insertBefore(el, ta); }
  el.replaceChildren(...q.map((t, i) => h('span', { class: 'chip queued' }, icon('clock'), h('span', { class: 'q-text' }, t.length > 60 ? t.slice(0, 60) + '…' : t),
    h('button', { 'aria-label': 'Remove queued message', onclick: () => { state.queue.splice(i, 1); renderQueue(); } }, '×'))));
}

// Edit one of your own messages in place, then re-run the conversation from it (the replies after it are replaced).
function editInPlace(m, bubble) {
  const ta = h('textarea', { class: 'edit-box', 'aria-label': 'Edit message', rows: Math.min(12, m.content.split('\n').length + 1) });
  ta.value = m.content;
  const save = () => { const t = ta.value.trim(); if (!t || t === m.content) { renderMessages(); return; } regenerate(null, { id: m.id, content: t }); };
  ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') renderMessages(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
  bubble.replaceChildren(ta, h('div', { class: 'edit-row' },
    h('button', { class: 'btn small', onclick: () => renderMessages() }, 'Cancel'),
    h('button', { class: 'btn primary small', onclick: save }, 'Save and send')));
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
}

async function regenerate(tool = null, edit = null) {
  if (!state.chat || state.streaming) return;
  const lastUserIdx = edit ? state.messages.findIndex((m) => m.id === edit.id) : state.messages.map((m) => m.role).lastIndexOf('user');
  if (lastUserIdx < 0) return;
  if (edit) state.messages[lastUserIdx] = { ...state.messages[lastUserIdx], content: edit.content };
  const text = state.messages[lastUserIdx].content;
  // Server deletes the last turn (or everything from the edited message) and re-runs it.
  state.messages = state.messages.slice(0, lastUserIdx + 1);
  renderMessages();
  const list = document.getElementById('messages');
  const live = h('article', { class: 'msg assistant' }, h('div', { class: 'bubble md' }, h('span', { class: 'typing' }, h('i'), h('i'), h('i'))));
  list.append(live);
  let acc = ''; let routeInfo = null;
  try {
    await stream(edit ? `/api/chats/${state.chat.id}/messages/${edit.id}/edit` : `/api/chats/${state.chat.id}/regenerate`,
      { model: state.model, mode: state.mode, ...(tool ? { tool } : {}), ...(edit ? { content: edit.content } : {}) }, {
      route: (r) => { routeInfo = r; },
      status: (d) => { live.querySelector('.bubble').replaceChildren(h('p', { class: 'muted' }, `${d.label}…`)); },
      delta: (d) => { acc += d.text; live.querySelector('.bubble').innerHTML = markdown(acc); },
      done: (d) => { if (d.user_message_id && state.messages[lastUserIdx]) state.messages[lastUserIdx].id = d.user_message_id; state.usage = d.usage; const msg = { id: d.message_id, role: 'assistant', content: d.content ?? acc, attachments: d.attachments || [], model_id: routeInfo?.model_id, mode: routeInfo?.mode, created_at: Date.now() }; state.messages.push(msg); live.replaceWith(messageEl(msg)); },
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

async function openPlusMenu(renderChips, ta, setTool) {
  if (state.chat?.session_id) await loadChatSessionKind(state.chat);
  // Approx Code threads get the compact "Add context" sheet; every other chat keeps "Add to session".
  if (isCodeChat()) openCodeContext({ renderChips, pickFiles, ACCEPT });
  else openAddToSession({ renderChips, setTool, pickFiles, ACCEPT, openModelPicker, modelLabel, modeLabel, addToProject, addFromLibrary: () => addFromLibrary(renderChips), ta });
}
/** True when the open chat is a thread of an Approx Code session (the session kind is looked up when the chat opens). */
function isCodeChat() { return !!state.chat?.session_id && state.chatSessionKind?.id === state.chat.session_id && state.chatSessionKind.kind === 'code'; }
async function loadChatSessionKind(chat) {
  if (!chat?.session_id || state.chatSessionKind?.id === chat.session_id) return;
  try { const r = await cached(`/api/work-sessions/${encodeURIComponent(chat.session_id)}`, 60_000); state.chatSessionKind = { id: chat.session_id, kind: r.session?.kind || null }; }
  catch { /* unknown: the full menu stays */ }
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
export function signOutLocal() { resetCharacter(); state.user = null; state.chat = null; state.messages = []; setCsrf(''); clearCache(); shellEl = null; }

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
