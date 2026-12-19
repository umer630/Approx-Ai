// Approx Bot launch: the one-time announcement, the Approx Bot buttons and the in-app landing page with downloads.
// Approx Bot is a separate product; this file only links to it. Every link comes from /api/approx-bot, which reports
// a download as available only when the owner has configured a real https URL for it.
import { api } from './api.js';
import { h, icon, toast } from './ui.js';
import { state, setHeaderTitle, setHeaderActions, setMain } from './app.js';

let infoCache = null;
export async function botInfo() {
  if (infoCache && Date.now() - infoCache.at < 5 * 60_000) return infoCache.value;
  const value = await api('/api/approx-bot');
  infoCache = { at: Date.now(), value };
  return value;
}

/** Count an impression or click. Never blocks or bothers the person if it fails. */
export function track(event, platform = '') {
  api('/api/approx-bot/events', { method: 'POST', body: { event, platform } }).catch(() => {});
}

/** Open the Approx Bot landing page: the owner's external page when configured, otherwise the in-app page. */
export async function openBotLanding(source) {
  if (source) track(source);
  let info = null; try { info = await botInfo(); } catch { info = null; }
  if (info?.landing_url) window.open(info.landing_url, '_blank', 'noopener,noreferrer');
  else location.hash = '#/approx-bot';
}

// ---------------- illustration (drawn here, Approx green; no external asset) ----------------
const SVGNS = 'http://www.w3.org/2000/svg';
function s(tag, attrs, ...kids) { const el = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); el.append(...kids); return el; }
export function botArt(cls = 'bot-art') {
  return s('svg', { viewBox: '0 0 160 120', class: cls, 'aria-hidden': 'true', focusable: 'false' },
    s('circle', { cx: '80', cy: '60', r: '54', class: 'ba-halo' }),
    // laptop (Windows)
    s('rect', { x: '18', y: '50', width: '58', height: '38', rx: '5', class: 'ba-dev' }),
    s('rect', { x: '23', y: '55', width: '48', height: '28', rx: '2', class: 'ba-screen' }),
    s('path', { d: 'M12 92h70l-4 6H16z', class: 'ba-dev' }),
    // phone (Android)
    s('rect', { x: '104', y: '40', width: '36', height: '62', rx: '7', class: 'ba-dev' }),
    s('rect', { x: '108', y: '47', width: '28', height: '46', rx: '3', class: 'ba-screen' }),
    // the bot between them
    s('rect', { x: '58', y: '22', width: '44', height: '36', rx: '12', class: 'ba-bot' }),
    s('circle', { cx: '72', cy: '40', r: '4', class: 'ba-eye' }), s('circle', { cx: '88', cy: '40', r: '4', class: 'ba-eye' }),
    s('path', { d: 'M74 49q6 4 12 0', class: 'ba-smile' }),
    s('path', { d: 'M80 22v-8', class: 'ba-stem' }), s('circle', { cx: '80', cy: '11', r: '4', class: 'ba-bot' }),
    s('path', { d: 'M66 66l-12 4M94 66l14-4', class: 'ba-link' }));
}

// ---------------- launch popup ----------------
let shownThisLoad = false;
/** Show the launch announcement once per account (per announcement id). Called after the app shell is ready. */
export async function maybeShowBotLaunch() {
  if (shownThisLoad || !state.user || !state.settings?.prefs) return;
  // Never on top of the welcome tour or while an answer is streaming; it will show on a later visit instead.
  if ((state.settings.prefs.ui_layout || 'new') !== 'classic' && !state.settings.prefs.layout_tour_seen) return;
  if (state.streaming || document.querySelector('dialog[open], .sheet')) return;
  let info; try { info = await botInfo(); } catch { return; }
  const id = info?.announcement?.id;
  if (!id || state.settings.prefs.approx_bot_seen === id) return;
  shownThisLoad = true;
  showBotLaunch(id);
}

function remember(id) {
  if (state.settings?.prefs) state.settings.prefs.approx_bot_seen = id;
  api('/api/settings', { method: 'PATCH', body: { prefs: { approx_bot_seen: id } } })
    .then((r) => { if (state.settings && r?.settings?.prefs) state.settings.prefs = r.settings.prefs; }).catch(() => {});
}

/**
 * "Approx Bot is Coming Soon!" — shown when someone taps an Approx Bot button, and once per account as the announcement.
 * No URL is invented: "Open Approx Bot" appears only when the owner has set APPROX_BOT_LANDING_URL.
 * @param {string|null} id  announcement id to remember when it was the automatic announcement (null when opened by a tap)
 */
export function showBotLaunch(id = null, source = 'popup') {
  let done = false;
  const finish = (event, after) => { if (done) return; done = true; track(event); if (id) remember(id); dlg.classList.add('closing'); setTimeout(() => { dlg.close(); dlg.remove(); after?.(); }, 160); };
  const ok = h('button', { class: 'btn primary botpop-cta', type: 'button', onclick: () => finish('popup_later') }, 'Got it');
  const open = h('button', { class: 'btn botpop-explore hidden', type: 'button', onclick: () => finish('popup_explore', () => openBotLanding()) }, 'Open Approx Bot', icon('arrowright'));
  botInfo().then((i) => { if (i?.landing_url) open.classList.remove('hidden'); }).catch(() => {});
  const dlg = h('dialog', { class: 'botpop botpop-soon', 'aria-labelledby': 'botpop-title', 'aria-describedby': 'botpop-desc' },
    h('button', { class: 'icon-btn botpop-x', type: 'button', 'aria-label': 'Close', onclick: () => finish('popup_close') }, icon('close')),
    h('div', { class: 'botpop-art soon-art' }, h('span', { class: 'soon-ring r1', 'aria-hidden': 'true' }), h('span', { class: 'soon-ring r2', 'aria-hidden': 'true' }), botArt()),
    h('span', { class: 'botpop-tag soon-tag' }, h('span', { class: 'soon-dot', 'aria-hidden': 'true' }), 'Coming Soon'),
    h('h2', { id: 'botpop-title' }, 'Approx Bot is Coming Soon!'),
    h('p', { id: 'botpop-desc' }, 'Something powerful is on its way. A smarter workspace, intelligent automation, and a whole new way to work. Stay tuned!'),
    h('div', { class: 'botpop-actions' }, ok, open));
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish('popup_close'); });
  document.body.append(dlg);
  dlg.showModal();
  ok.focus();
  track(source === 'popup' ? 'popup_impression' : source);
}

// ---------------- buttons ----------------
/** The Approx Bot link for the sidebar (both layouts). */
export function botNavLink(cls, onAfter) {
  return h('a', { class: `${cls} bot-nav`, href: '#/approx-bot', 'data-route': '#/approx-bot', onclick: (e) => { e.preventDefault(); onAfter?.(); showBotLaunch(null, 'nav_click'); } },
    icon('bot'), h('span', {}, 'Approx Bot'), h('span', { class: 'bot-new' }, 'Soon'));
}
/** The Approx Bot promotion card on the chat home screen, under the greeting. It sits above the composer and never covers it;
 *  "Hide" keeps it hidden for this account (Settings can show it again). */
export function botHomeChip() {
  if (state.settings?.prefs?.approx_bot_promo_hidden) return null;
  const card = h('section', { class: 'bot-promo', 'aria-label': 'Approx Bot' },
    botArt('bot-promo-art'),
    h('div', { class: 'bot-promo-body' },
      h('div', { class: 'bot-promo-head' }, h('b', {}, 'Approx Bot'), h('span', { class: 'bot-new' }, 'Coming Soon')),
      h('p', { class: 'small' }, 'A smarter workspace and intelligent automation, on your phone and computer.'),
      h('p', { class: 'small muted' }, 'Android · Windows')),
    h('div', { class: 'bot-promo-actions' },
      h('button', { class: 'btn primary sm', type: 'button', onclick: () => showBotLaunch(null, 'home_click') }, 'Learn more')),
    h('button', { class: 'icon-btn sm bot-promo-x', type: 'button', 'aria-label': 'Hide Approx Bot card', onclick: () => {
      track('promo_hide'); card.remove();
      if (state.settings?.prefs) state.settings.prefs.approx_bot_promo_hidden = true;
      api('/api/settings', { method: 'PATCH', body: { prefs: { approx_bot_promo_hidden: true } } }).catch(() => {});
    } }, icon('close')));
  return card;
}

// ---------------- landing page ----------------
function sizeLabel(b) {
  if (!b) return null;
  return b >= 1024 * 1024 * 1024 ? `${(b / 1024 ** 3).toFixed(1)} GB` : b >= 1024 * 1024 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;
}
const PLATFORM = {
  android: { name: 'Android', file: 'APK', button: 'Download Approx Bot APK', steps: [
    'Tap Download and open the APK when it has finished.',
    'If Android asks, allow your browser to install apps from this source, just for this install.',
    'Open Approx Bot and sign in with your Approx Bot account.'] },
  windows: { name: 'Windows', file: 'installer', button: 'Download Approx Bot for Windows', steps: [
    'Click Download and run the installer when it has finished.',
    'If Windows SmartScreen shows a warning, check the publisher and the SHA-256 below before you continue.',
    'Open Approx Bot from the Start menu and sign in.'] },
};
function downloadCard(d) {
  const p = PLATFORM[d.platform];
  const meta = [d.version ? `Version ${d.version}` : null, sizeLabel(d.size_bytes)].filter(Boolean).join(' · ');
  const body = d.available
    ? [h('a', { class: 'btn primary bot-dl', href: d.url, target: '_blank', rel: 'noopener noreferrer', onclick: () => track('download_click', d.platform) }, icon('download'), p.button),
      meta ? h('div', { class: 'small muted' }, meta) : null,
      h('ol', { class: 'bot-steps small' }, p.steps.map((x) => h('li', {}, x))),
      d.sha256 ? h('div', { class: 'small bot-sha' }, h('span', { class: 'muted' }, 'SHA-256: '), h('code', {}, d.sha256)) : null]
    : [h('button', { class: 'btn bot-dl', type: 'button', disabled: true, 'aria-disabled': 'true' }, icon('download'), p.button),
      h('span', { class: 'bot-soon-badge' }, 'Coming Soon · Jald Aa Raha Hai'),
      h('p', { class: 'small muted bot-soon' }, `The ${p.name} ${p.file} is not available yet. It will appear here as soon as it is published.`)];
  if (!d.available) track('download_missing', d.platform);
  return h('section', { class: `bot-card bot-${d.platform}`, 'aria-labelledby': `bot-${d.platform}-h` },
    h('h2', { id: `bot-${d.platform}-h` }, icon(d.platform === 'android' ? 'phone' : 'code'), p.name), ...body);
}
export async function approxBotPage() {
  setHeaderTitle('Approx Bot');
  setHeaderActions();
  let info;
  try { info = await botInfo(); } catch (e) { setMain(h('div', { class: 'page' }, h('div', { class: 'alert error' }, e.message))); return; }
  track('landing_view');
  setMain(h('div', { class: 'page bot-landing' },
    h('header', { class: 'bot-hero' }, botArt('bot-art big'),
      h('div', {}, h('span', { class: 'botpop-tag soon-tag' }, h('span', { class: 'soon-dot', 'aria-hidden': 'true' }), 'Coming Soon'), h('h1', {}, 'Approx Bot'),
        h('p', { class: 'lead' }, 'Something powerful is on its way. A smarter workspace, intelligent automation, and a whole new way to work.'),
        h('p', { class: 'muted' }, 'One Assistant. Multiple Devices. More Possibilities.'))),
    h('div', { class: 'bot-grid' }, downloadCard(info.downloads.android), downloadCard(info.downloads.windows)),
    h('p', { class: 'small muted bot-note' }, 'Approx Bot is a separate app with its own account. Your Approx AI chats, files and settings stay in Approx AI and are not shared with it. Download only from the buttons on this page.'),
    info.landing_url ? h('p', { class: 'small' }, h('a', { href: info.landing_url, target: '_blank', rel: 'noopener noreferrer' }, 'More about Approx Bot')) : null));
}
