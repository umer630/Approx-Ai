// Settings, rebuilt from the reference screens 9–33 (Approx green / white / black). Every control is wired to the
// server (settings, prefs, profile, connectors, usage, notifications) or to a real device capability (speech, share).
// Interaction rule: the control changes at once (optimistic), the server call follows; a failure reverts it and says so.
import { api, cached, invalidate, upload } from './api.js';
import { h, icon, toast, sheet, confirmDialog, fmtTime, connectorErrorText, BRAND_LOGOS, brandLogo } from './ui.js';
import { characterSettings } from './charactersettings.js';
import { helpersSettings } from './helperssettings.js';
import { state, go, setMain, setHeaderTitle, setHeaderActions, setHeaderBack, applyTheme, applyPrefs, refreshAvatar, avatarContent, signOutLocal, speak, rebuildDrawer } from './app.js';
import { usageHeadline, resetText } from './usagehead.js';

// ------------------------------------------------------------------ building blocks
const label = (t) => h('div', { class: 'st-label' }, t);
const group = (...rows) => h('div', { class: 'st-group' }, ...rows.flat().filter(Boolean));
function row({ ic, logo, title, sub, right, href, onclick, danger, cls = '' }) {
  const body = [logo ? h('span', { class: 'st-ic st-logo', 'aria-hidden': 'true' }, logo) : ic ? h('span', { class: 'st-ic', 'aria-hidden': 'true' }, icon(ic)) : null,
    h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, title), sub ? h('span', { class: 'st-sub' }, sub) : null), right || null];
  const c = `st-row ${danger ? 'danger' : ''} ${cls}`;
  if (href) return h('a', { class: c, href }, ...body);
  if (onclick) return h('button', { class: c, type: 'button', onclick }, ...body);
  return h('div', { class: c }, ...body);
}
/** A switch that flips at once; `save(v)` runs after; on failure it flips back with the reason. */
function toggle(on, save, aria, disabled = false) {
  const inp = h('input', { type: 'checkbox', role: 'switch', class: 'st-switch', checked: !!on, 'aria-label': aria, disabled });
  inp.addEventListener('change', async () => { try { await save(inp.checked); } catch (e) { inp.checked = !inp.checked; toast(e.message); } });
  return inp;
}
/** A small menu anchored to a control (reference screens 23, 31, 32, 33). */
export function popover(anchor, items, { align = 'right', overlap = false } = {}) {
  document.querySelector('.st-pop')?.remove();
  const r = anchor.getBoundingClientRect();
  const pop = h('div', { class: 'st-pop', role: 'menu' }, items.map((it) => it === '-' ? h('hr') : it.static
    ? h('div', { class: 'st-pop-static' }, it.label)
    : h(it.href ? 'a' : 'button', { class: 'st-pop-item', role: 'menuitemradio', 'aria-checked': String(!!it.checked), href: it.href, target: it.external ? '_blank' : undefined, rel: it.external ? 'noopener' : undefined,
      onclick: (e) => { pop.remove(); it.onclick?.(e); } }, it.ic ? icon(it.ic) : null, h('span', { class: 'grow' }, it.label), it.checked ? icon('check') : null)));
  document.body.append(pop);
  const w = pop.offsetWidth; const left = align === 'right' ? Math.max(8, r.right - w) : Math.min(window.innerWidth - w - 8, r.left);
  const top = Math.min(overlap ? r.top + r.height * 0.6 : r.bottom + 6, window.innerHeight - pop.offsetHeight - 8);
  pop.style.left = `${left}px`; pop.style.top = `${Math.max(8, top)}px`;
  const off = (e) => { if (!pop.contains(e.target) && e.target !== anchor) { pop.remove(); document.removeEventListener('pointerdown', off, true); } };
  setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
  const esc = (e) => { if (e.key === 'Escape') { pop.remove(); document.removeEventListener('keydown', esc); } };
  document.addEventListener('keydown', esc);
  pop.querySelector('.st-pop-item')?.focus();
  return pop;
}
/** Row with a value and ⌃⌄ that opens a picker (reference screens 18, 26). */
function selectRow({ ic, title, badge, value, options, onPick, chevron = 'updown' }) {
  const val = h('span', { class: 'st-value' }, (options.find((o) => o[0] === value) || options[0])[1], icon(chevron));
  const el = row({ ic, title: badge ? [title, h('span', { class: 'st-badge' }, badge)] : title, right: val, onclick: (e) => popover(val.offsetParent ? val : (e.currentTarget.querySelector('.st-text') || e.currentTarget),
    options.map(([v, l]) => ({ label: l, checked: v === value, onclick: async () => {
      const prev = value; value = v; val.firstChild.textContent = l;
      try { await onPick(v); } catch (err) { value = prev; val.firstChild.textContent = (options.find((o) => o[0] === prev) || options[0])[1]; toast(err.message); }
    } })), { align: val.offsetParent ? 'right' : 'left', overlap: !val.offsetParent }) });
  return el;
}
const prefs = () => state.settings?.prefs || {};
/** Save one or more interface preferences: applied locally at once, then saved. */
async function savePrefs(patch) {
  const before = { ...prefs() };
  state.settings = { ...state.settings, prefs: { ...before, ...patch } }; applyPrefs(state.settings.prefs);
  try { const r = await api('/api/settings', { method: 'PATCH', body: { prefs: patch } }); state.settings = { ...state.settings, ...r.settings }; invalidate('/api/settings'); }
  catch (e) { state.settings = { ...state.settings, prefs: before }; applyPrefs(before); throw e; }
}
async function saveSettings(body) {
  const r = await api('/api/settings', { method: 'PATCH', body });
  state.settings = { ...state.settings, ...r.settings }; if (r.user) state.user = { ...state.user, ...r.user }; invalidate('/api/settings');
  return r;
}
const page = (cls, ...kids) => h('div', { class: `page st-page ${cls}` }, ...kids);
function sub(title, back = '#/settings') { setHeaderTitle(title); setHeaderBack(back); }
const skel = (n = 3) => h('div', { class: 'st-group' }, Array.from({ length: n }, () => h('div', { class: 'st-row' }, h('div', { class: 'skeleton line' }))));
const errLine = (e) => h('div', { class: 'alert error' }, e.message);

// ------------------------------------------------------------------ Settings home (screens 9, 10, 11, 31, 32, 33)
export function settingsHome() {
  setHeaderTitle('Settings');
  setHeaderActions(h('button', { class: 'icon-btn', 'aria-label': 'About Approx', title: 'About Approx', onclick: (e) => infoMenu(e.currentTarget) }, icon('info')));
  const u = state.user; const p = prefs();
  const planName = (u.plan || 'free').replace(/^\w/, (c) => c.toUpperCase());
  const tabRow = selectRow({ ic: 'tab', title: 'Default tab', value: p.default_tab || 'chat', chevron: 'chevron',
    options: [['chat', 'Chat'], ['projects', 'Projects'], ['code', 'Code'], ['artifacts', 'Artifacts']], onPick: (v) => savePrefs({ default_tab: v }) });
  stackValue(tabRow);
  // Sidebar layout: the new one (sections, Library, Explore) or the classic one. Applied at once, no reload.
  const layoutRow = selectRow({ ic: 'menu', title: 'Layout', value: p.ui_layout || 'new', chevron: 'chevron', options: [['new', 'New sidebar'], ['classic', 'Classic sidebar']],
    onPick: async (v) => { await savePrefs({ ui_layout: v, layout_tour_seen: true }); rebuildDrawer(); } });
  stackValue(layoutRow);
  const fontRow = selectRow({ ic: 'typeT', title: 'Font style', value: p.font_style || 'default', chevron: 'chevron', options: [['default', 'Default'], ['system', 'System']], onPick: (v) => savePrefs({ font_style: v }) });
  stackValue(fontRow);
  const theme = state.settings?.theme || 'light';
  const tiles = h('div', { class: 'theme-tiles', role: 'radiogroup', 'aria-label': 'Color mode' }, [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']].map(([v, l]) =>
    h('button', { class: `theme-tile ${v}`, role: 'radio', 'aria-checked': String(theme === v), onclick: async (e) => {
      const prev = state.settings.theme;
      e.currentTarget.parentElement.querySelectorAll('.theme-tile').forEach((b) => b.setAttribute('aria-checked', String(b === e.currentTarget)));
      applyTheme(v); state.settings.theme = v;
      try { await saveSettings({ theme: v }); } catch (err) { applyTheme(prev); state.settings.theme = prev; toast(err.message); settingsHome(); }
    } }, h('span', { class: 'tile-art', 'aria-hidden': 'true' }, h('i'), h('i'), h('b')), h('span', { class: 'tile-label' }, l))));
  // Usage ring: the real limit closest to running out (usagehead.js), filled in once /api/usage answers.
  const ring = h('span', { class: 'usage-ring', role: 'img', 'aria-label': 'Usage loading', style: '--p:0' }, h('span', { class: 'usage-ring-val' }, '…'));
  const usageSub = h('span', { class: 'st-sub' }, 'Requests and limits');
  const usageRow = h('a', { class: 'st-row', href: '#/settings/usage' }, h('span', { class: 'st-ic' }, icon('gauge')),
    h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, 'Usage'), usageSub), ring, icon('chevron'));
  api('/api/usage').then((uu) => {
    const top = usageHeadline(uu); if (!top) { ring.remove(); return; }
    ring.style.setProperty('--p', String(top.pct)); ring.firstChild.textContent = `${top.pct}%`;
    ring.setAttribute('aria-label', `${top.pct}% of your ${top.name} used`);
    ring.classList.toggle('warn', top.pct >= 75); ring.classList.toggle('full', top.pct >= 100);
    usageSub.textContent = `${top.used} of ${top.limit} requests · ${top.name}${top.resets_at ? ` · ${resetText(top.resets_at)}` : ''}`;
  }).catch(() => { ring.remove(); });
  setMain(page('st-home',
    // Profile card (reference Settings top): photo, name, email and plan; opens the same account menu as before.
    h('button', { class: 'st-account st-profile-card', onclick: (e) => popover(e.currentTarget, [{ static: true, label: u.email }, '-', { ic: 'user', label: 'Profile', href: '#/settings/profile' }, { ic: 'logout', label: 'Sign out', onclick: signOut }], { align: 'right' }) },
      h('span', { class: 'st-card-avatar', 'aria-hidden': 'true' }, avatarContent()),
      h('span', { class: 'grow st-card-text' }, h('span', { class: 'st-card-name' }, u.full_name || u.display_name || u.email.split('@')[0]), h('span', { class: 'st-email' }, u.email)),
      h('span', { class: 'plan-pill' }, planName), icon('chevron')),
    group(row({ ic: 'user', title: 'Account', sub: 'Email, data, sign-in and deleting your account', href: '#/settings/account' }), usageRow,
      row({ ic: 'moon', title: 'Appearance', sub: 'Color mode and font', onclick: () => document.querySelector('.theme-tiles')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) })),
    // Grouped like the reference (design system §4.5): every earlier setting kept, secondary ones inside their group.
    // No Upgrade card or billing row until a payment provider is configured (owner, 19 Dec 2026).
    label('Your Approx'),
    group(row({ ic: 'user', title: 'Profile', href: '#/settings/profile' }), row({ ic: 'spark', title: 'Instructions and memory', href: '#/settings/personalization' }),
      row({ ic: 'bot', title: 'Character', sub: 'Your assistant’s look, name, voice and personality', href: '#/settings/character' })),
    label('Capabilities'),
    group(row({ ic: 'sliders', title: 'Capabilities', href: '#/settings/capabilities' }), row({ ic: 'bell', title: 'Notifications', href: '#/settings/notifications' }),
      row({ ic: 'shield', title: 'Privacy', href: '#/settings/privacy' }), row({ ic: 'upload', title: 'Sharing', href: '#/settings/sharing' })),
    label('Connectors and code'),
    group(row({ ic: 'blocks', title: 'Connectors', href: '#/settings/connectors' }), row({ ic: 'codebr', title: 'Approx Code', href: '#/settings/code' }),
      row({ ic: 'layers', title: 'Plugins', href: '#/settings/plugins' }), row({ ic: 'bot', title: 'Agents', sub: 'Create and manage your agents', href: '#/settings/agents' }),
      row({ ic: 'bot', title: 'Helpers', sub: 'Approx Bot tasks waiting for your approval', href: '#/settings/helpers' }), row({ ic: 'meet', title: 'Google Meet', sub: 'Meeting details, participants and transcripts', href: '#/settings/meet' })),
    label('Wellbeing'),
    group(row({ ic: 'sunrise', title: 'Reflect', href: '#/settings/reflect' }), row({ ic: 'moonclock', title: 'Time and focus', href: '#/settings/time' })),
    label('App'),
    group(tabRow, layoutRow, row({ ic: 'tab', title: 'Always full screen in chats', sub: 'Hides the tab bar in chats. The menu still opens every section.', right: toggle(!!p.full_screen_chats, (v) => savePrefs({ full_screen_chats: v }), 'Always full screen in chats') }),
      row({ ic: 'vibrate', title: 'Haptic feedback', right: toggle(p.haptic !== false, (v) => savePrefs({ haptic: v }), 'Haptic feedback') }),
      row({ ic: 'waveform', title: 'Voice and dictation', href: '#/settings/voice' }),
      row({ ic: 'layers', title: 'Widgets', sub: 'Live widgets here and on your Android home screen (Beta)', href: '#/widgets' })),
    label('Appearance'),
    group(h('div', { class: 'st-row st-row-col' }, h('span', { class: 'st-ic' }, icon('moon')), h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, 'Color mode'))), tiles, fontRow),
    group(row({ ic: 'logout', title: 'Sign out', danger: true, onclick: signOut }))));
}
/** Reference rows show the current value under the title (Default tab · Chat). */
function stackValue(el) {
  const v = el.querySelector('.st-value'); const t = el.querySelector('.st-text');
  if (!v || !t) return;
  const subEl = h('span', { class: 'st-sub' }, v.firstChild.textContent);
  t.append(subEl); v.classList.add('st-value-hidden');
  new MutationObserver(() => { subEl.textContent = v.firstChild.textContent; }).observe(v, { childList: true, characterData: true, subtree: true });
}
async function signOut() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* signed out locally anyway */ }
  signOutLocal(); go('#/login');
}
function infoMenu(anchor) {
  const pop = popover(anchor, [{ static: true, label: 'Version …' }, '-', { ic: 'info', label: 'About & updates', href: '#/settings/about' },
    { ic: 'file', label: 'Licenses', onclick: licenses }, '-', { ic: 'help', label: 'Help and support', href: '#/settings/help' }]);
  cached('/api/version', 300_000).then((v) => { const el = pop.querySelector('.st-pop-static'); if (el) el.textContent = `Version ${v.versions.product} (${v.versions.version_code})`; }).catch(() => {});
}
function licenses() {
  sheet('Licenses', (s) => s.append(h('p', { class: 'muted' }, 'Approx AI is built with these open-source components:'),
    h('div', { class: 'list' }, [['@libsql/client', 'MIT'], ['nodemailer', 'MIT-0'], ['unpdf', 'MIT'], ['@tavily/core', 'MIT'], ['axios', 'MIT']].map(([n, l]) => h('div', { class: 'list-item static' }, h('span', { class: 'grow' }, n), h('span', { class: 'badge' }, l))))));
}

// ------------------------------------------------------------------ Profile (screen 12)
async function profile() {
  sub('Profile');
  const u = state.user;
  const full = h('input', { class: 'st-inline', value: u.full_name || '', 'aria-label': 'Full name', maxlength: '120', placeholder: 'Your full name' });
  const nick = h('input', { class: 'st-inline', value: u.display_name || '', 'aria-label': 'Nickname', maxlength: '80', placeholder: 'What Approx calls you' });
  const instr = h('textarea', { class: 'st-area', rows: '2', maxlength: '1500', 'aria-label': 'Instructions', placeholder: 'How you’d like Approx to respond' });
  instr.value = state.settings?.personalization || '';
  const avatar = h('div', { class: 'st-avatar' }, avatarContent());
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'hidden' });
  const editBtn = h('button', { class: 'pill-light', onclick: () => file.click() }, 'Edit photo');
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return;
    editBtn.textContent = 'Uploading…'; editBtn.disabled = true;
    try {
      const r = await upload(f); await saveSettings({ avatar_file_id: r.file.id });
      avatar.replaceChildren(avatarContent()); refreshAvatar(); toast('Photo updated');
    } catch (e) { toast(e.message); } finally { editBtn.textContent = 'Edit photo'; editBtn.disabled = false; file.value = ''; }
  });
  const save = h('button', { class: 'icon-btn', 'aria-label': 'Save profile', title: 'Save', onclick: async () => {
    save.classList.add('busy');
    try { await saveSettings({ full_name: full.value.trim(), display_name: nick.value.trim(), personalization: instr.value.trim() }); refreshAvatar(); toast('Profile saved'); go('#/settings'); }
    catch (e) { toast(e.message); } finally { save.classList.remove('busy'); }
  } }, icon('check'));
  setHeaderActions(save);
  setMain(page('st-profile', h('div', { class: 'st-avatar-wrap' }, avatar, editBtn, file),
    group(h('label', { class: 'st-row' }, h('span', { class: 'st-field-label' }, 'Full name'), full), h('label', { class: 'st-row' }, h('span', { class: 'st-field-label' }, 'Nickname'), nick)),
    h('p', { class: 'st-help' }, 'Approx calls you by your nickname.'),
    label('Instructions'), group(h('div', { class: 'st-row' }, instr)),
    h('p', { class: 'st-help' }, 'Your preferences will apply to all conversations.'),
    group(row({ ic: 'trash', title: 'Delete account', danger: true, href: '#/settings/delete' }))));
}

// ------------------------------------------------------------------ Billing (screen 13)
async function billing() {
  sub('Billing');
  const plan = (state.user.plan || 'free').replace(/^\w/, (c) => c.toUpperCase());
  setMain(page('st-billing', group(row({ title: 'Account plan', right: h('span', { class: 'st-value' }, plan) })),
    row({ ic: 'card', title: 'Manage subscriptions', cls: 'bare', onclick: () => sheet('Manage subscriptions', (s) => s.append(
      h('p', {}, `Your plan: ${plan}.`), h('p', { class: 'muted' }, 'Paid plans and subscription changes are not available yet: no payment provider is connected to Approx. Your plan is managed by your administrator.'))) })));
}

// ------------------------------------------------------------------ Usage (screen 14)
async function usage() {
  sub('Usage');
  setHeaderActions(h('button', { class: 'icon-btn', 'aria-label': 'About usage limits', onclick: () => sheet('Usage limits', (s) => s.append(h('p', {}, 'The current session limit counts your requests in a short rolling window; the cycle limit counts all requests until your plan renews. Both reset automatically.'))) }, icon('info')));
  const body = h('div', {}, skel(2));
  setMain(page('st-usage', body));
  try {
    const u = await api('/api/usage');
    const bar = (used, limit) => { const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0; const i = h('i'); i.style.width = `${Math.max(pct, used ? 2 : 0)}%`; return [pct, h('div', { class: 'st-bar' }, i)]; };
    const when = (t) => (t ? new Date(t).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : null);
    const [wp, wb] = bar(u.window.used, u.window.limit);
    const [cp, cb] = bar(u.cycle.used, u.cycle.limit || 0);
    body.replaceChildren(
      group(h('div', { class: 'st-meter' }, h('div', { class: 'st-meter-top' }, h('span', {}, 'Current session'), h('span', { class: 'muted' }, `${wp}% used`)), wb,
        h('div', { class: 'st-help' }, u.window.resets_at ? `Resets ${when(u.window.resets_at)}` : `${u.window.limit} requests per ${u.window.minutes} minutes`))),
      label(u.cycle.days === 7 ? 'Weekly limits' : 'Plan limits'),
      group(h('div', { class: 'st-meter' }, h('div', { class: 'st-meter-top' }, h('span', {}, 'All models'), h('span', { class: 'muted' }, u.cycle.limit ? `${cp}% used` : `${u.cycle.used} requests`)), cb,
        h('div', { class: 'st-help' }, `Resets ${when(u.cycle.renews_at) || fmtTime(u.cycle.renews_at)}`))),
      label('Limit resets'),
      group(row({ title: 'No resets right now', sub: 'When you get one, it shows up here with its expiry date.' })));
  } catch (e) { body.replaceChildren(errLine(e)); }
}

// ------------------------------------------------------------------ Notifications (screen 15)
function notifications() {
  sub('Notifications');
  const p = prefs();
  const inbox = h('div', {}, skel(1)); const unread = h('span', { class: 'st-sub' });
  const t = (k, ic, title, desc) => row({ ic, title, sub: desc, right: toggle(p[k] !== false, (v) => savePrefs({ [k]: v }), title) });
  const s = state.settings || {};
  setMain(page('st-notif',
    group(t('notify_replies', 'chat', 'Replies', 'Get notified when replies finish, or when Approx needs your input.'),
      t('notify_scheduled', 'clock', 'Scheduled tasks', 'Get notified when scheduled tasks finish, can’t run, or need your input'),
      t('notify_research', 'search', 'Research complete', 'Get notified when research completes')),
    group(t('notify_code_updates', 'codebr', 'Code updates', 'Get notified when Code sessions have updates'),
      t('notify_code_permissions', 'codebr', 'Code permission requests', 'Get notified when Code sessions need your approval to use a tool')),
    group(t('notify_product', 'bell', 'Product updates', 'Get notified about new features, tips, and occasional promotions')),
    group(row({ ic: 'mail', title: 'Email copies', sub: 'Also send these notifications to your email', right: toggle(s.notifications_email, (v) => saveSettings({ notifications_email: v }), 'Email copies') })),
    h('div', { class: 'st-label st-inbox-head' }, h('span', { class: 'grow' }, 'Inbox'), unread,
      h('button', { class: 'st-link', onclick: async () => { await api('/api/notifications/read-all', { method: 'POST' }); load(); } }, 'Mark all read'),
      h('button', { class: 'st-link', onclick: async () => { if (await confirmDialog('Clear all notifications?', 'Your inbox will be emptied.', 'Clear', true)) { await api('/api/notifications', { method: 'DELETE' }); load(); } } }, 'Clear all')),
    inbox));
  async function load() {
    const r = await api('/api/notifications');
    unread.textContent = r.unread ? `${r.unread} unread · ` : '';
    inbox.replaceChildren(r.notifications.length ? group(...r.notifications.map((n) => h('div', { class: `st-row notif${n.read_at ? '' : ' unread'}` },
      h('a', { class: 'st-text', href: n.link || '#/settings/notifications', onclick: () => api(`/api/notifications/${n.id}/read`, { method: 'POST' }).catch(() => {}) },
        h('span', { class: 'st-title' }, n.title), h('span', { class: 'st-sub' }, `${n.body} · ${fmtTime(n.created_at)}`)),
      h('button', { class: 'icon-btn', 'aria-label': `Delete notification: ${n.title}`, onclick: async () => { await api(`/api/notifications/${n.id}`, { method: 'DELETE' }); load(); } }, icon('trash')))))
      : h('p', { class: 'st-help' }, 'No notifications.'));
  }
  load().catch((e) => inbox.replaceChildren(errLine(e)));
}

// ------------------------------------------------------------------ Reflect (screen 16 + reference "Reflect")
// A written reflection on the person's own chats: period label, serif headline, paragraphs, "Based on your chats…".
// Saved on the server (reopen, delete); a vertical dock reads it aloud (device voice), shows reading progress, opens the
// menu, and switches captions (the paragraph being read is highlighted and followed).
const RF_RANGES = [['week', 'Past week'], ['month', 'Past month'], ['year', 'Past year']];
let rfStop = null;   // stops the current read-aloud when the page changes
function rfPeriod(x) {
  const end = new Date(x.period_end);
  if (x.range === 'month') return end.toLocaleDateString(undefined, { month: 'long' });
  if (x.range === 'year') return String(end.getFullYear());
  const start = new Date(x.period_start);
  return `${start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}
async function reflect(id = null) {
  sub('Reflect');
  rfStop?.();
  const main = document.getElementById('main');
  const body = h('div', { class: 'rf-body' });
  const menuBtn = h('button', { class: 'icon-btn', 'aria-label': 'Reflect options', title: 'Options' }, icon('morev'));
  setHeaderActions(menuBtn);
  setMain(page('st-reflect rf-page', body));
  let cur = null;
  const menuItems = () => [
    { static: true, label: 'Write a new reflection' },
    ...RF_RANGES.map(([v, l]) => ({ label: l, ic: 'spark', onclick: () => create(v) })), '-',
    { label: 'Saved reflections', ic: 'layers', onclick: savedSheet },
    ...(cur ? [{ label: 'Copy text', ic: 'copy', onclick: async () => { try { await navigator.clipboard.writeText(`${rfPeriod(cur)}\n\n${cur.headline}\n\n${cur.paragraphs.join('\n\n')}`); toast('Copied'); } catch { toast('Could not copy'); } } },
      { label: 'Delete this reflection', ic: 'trash', onclick: del }] : [])];
  menuBtn.onclick = (e) => popover(e.currentTarget, menuItems());

  function waiting(text, help) { stopReading(); body.replaceChildren(h('div', { class: 'st-reflect-wait' }, reflectArt(), h('p', { class: 'st-reflect-title' }, text), help ? h('p', { class: 'st-help' }, help) : null)); }
  function emptyState(note) {
    stopReading(); cur = null;
    body.replaceChildren(h('div', { class: 'st-reflect-wait' }, reflectArt(), h('p', { class: 'st-reflect-title' }, note || 'No reflections yet'),
      h('p', { class: 'st-help' }, 'Approx reads the titles and opening questions of your own chats in a period and writes a short reflection. Incognito chats are never used.'),
      h('div', { class: 'rf-start' }, RF_RANGES.map(([v, l]) => h('button', { class: `btn ${v === 'month' ? 'primary' : ''}`, onclick: () => create(v) }, l)))));
  }
  async function create(range) {
    waiting('Surfacing themes and patterns…', 'This should only take a minute or so.');
    try {
      const r = await api('/api/reflections', { method: 'POST', body: { range } });
      if (!r.reflection) return emptyState(r.note);
      show(r.reflection); toast('Reflection saved');
    } catch (e) { body.replaceChildren(h('div', { class: 'st-reflect-wait' }, reflectArt(), h('p', { class: 'st-reflect-title' }, 'Could not write a reflection'), errLine(e),
      h('button', { class: 'btn primary', onclick: () => create(range) }, 'Try again'))); }
  }
  async function open(rid) {
    waiting('Opening…');
    try { show((await api(`/api/reflections/${encodeURIComponent(rid)}`)).reflection); } catch (e) { body.replaceChildren(errLine(e)); }
  }
  async function del() {
    if (!cur || !(await confirmDialog('Delete this reflection?', 'It is removed from your saved reflections. Your chats are not changed.', 'Delete', true))) return;
    try { await api(`/api/reflections/${cur.id}`, { method: 'DELETE' }); toast('Deleted'); start(); } catch (e) { toast(e.message); }
  }
  function savedSheet() {
    sheet('Saved reflections', async (s, close) => {
      const list = h('div', { class: 'list' }, h('div', { class: 'skeleton line' }));
      s.append(list);
      try {
        const r = await api('/api/reflections');
        list.replaceChildren(...(r.reflections.length ? r.reflections.map((x) => h('button', { class: `list-item ${cur?.id === x.id ? 'active' : ''}`, onclick: () => { close(); open(x.id); } },
          icon('sunrise'), h('span', { class: 'grow' }, h('span', { class: 'title' }, x.headline), h('span', { class: 'sub' }, `${rfPeriod(x)} · ${x.chats_considered} chats · ${fmtTime(x.created_at)}`))))
          : [h('p', { class: 'muted' }, 'No saved reflections yet.')]));
      } catch (e) { list.replaceChildren(errLine(e)); }
    });
  }

  // ---- reading aloud, captions and progress (the dock)
  let reading = false; let captions = true; let paras = [];
  const speakBtn = h('button', { class: 'rf-dock-btn', 'aria-label': 'Read aloud', title: 'Read aloud' }, icon('speaker'));
  const track = h('div', { class: 'rf-track', role: 'progressbar', 'aria-label': 'Reading position', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i'));
  const moreBtn = h('button', { class: 'rf-dock-btn', 'aria-label': 'More options', title: 'More' }, icon('more'));
  const ccBtn = h('button', { class: 'rf-dock-btn', 'aria-pressed': 'true', 'aria-label': 'Captions', title: 'Captions: highlight what is being read' }, icon('cc'));
  const dock = h('div', { class: 'rf-dock' }, speakBtn, track, moreBtn, ccBtn);
  moreBtn.onclick = (e) => popover(e.currentTarget, menuItems());
  const mark = (i) => { for (const [k, p] of paras.entries()) p.classList.toggle('reading', captions && k === i); if (captions && paras[i]) paras[i].scrollIntoView({ block: 'center', behavior: 'smooth' }); };
  function stopReading() { reading = false; try { speechSynthesis.cancel(); } catch { /* none */ } speakBtn.replaceChildren(icon('speaker')); speakBtn.setAttribute('aria-label', 'Read aloud'); speakBtn.classList.remove('on'); mark(-1); }
  rfStop = stopReading;
  function readFrom(i) {
    if (!reading || i >= paras.length) { stopReading(); return; }
    mark(i);
    if (!speak(paras[i].textContent, { onEnd: () => { if (reading) readFrom(i + 1); } })) stopReading();
  }
  speakBtn.onclick = () => {
    if (reading) return stopReading();
    if (!('speechSynthesis' in window)) return toast('Reading aloud is not supported in this browser.');
    reading = true; speakBtn.replaceChildren(icon('stop')); speakBtn.setAttribute('aria-label', 'Stop reading'); speakBtn.classList.add('on');
    readFrom(0);
  };
  ccBtn.onclick = () => {
    captions = !captions; ccBtn.setAttribute('aria-pressed', String(captions)); ccBtn.replaceChildren(icon(captions ? 'cc' : 'ccoff'));
    const at = paras.findIndex((p) => p.classList.contains('reading')); mark(captions ? at : -1);
    toast(captions ? 'Captions on' : 'Captions off', 1200);
  };
  const progress = () => { const max = main.scrollHeight - main.clientHeight; const v = max > 0 ? Math.round((main.scrollTop / max) * 100) : 100; track.firstChild.style.setProperty('--p', `${v}%`); track.setAttribute('aria-valuenow', String(v)); };
  track.addEventListener('click', (e) => { const r = track.getBoundingClientRect(); main.scrollTo({ top: ((e.clientY - r.top) / r.height) * (main.scrollHeight - main.clientHeight), behavior: 'smooth' }); });
  main.addEventListener('scroll', progress, { passive: true });
  window.addEventListener('hashchange', stopReading, { once: true });

  function show(x) {
    stopReading(); cur = x;
    paras = x.paragraphs.map((t) => h('p', { class: 'rf-p', dir: 'auto' }, t));
    const span = RF_RANGES.find((r) => r[0] === x.range)?.[1].toLowerCase() || 'this period';
    body.replaceChildren(h('article', { class: 'rf-article' },
      h('div', { class: 'rf-period' }, rfPeriod(x)),
      h('h1', { class: 'rf-headline', dir: 'auto' }, x.headline),
      ...paras,
      x.themes?.length ? h('div', { class: 'rf-themes' }, h('div', { class: 'rf-themes-label' }, 'Themes'), x.themes.map((t) => h('div', { class: 'rf-theme' }, h('b', {}, t.title), h('span', {}, t.summary)))) : null,
      h('p', { class: 'rf-foot' }, `Based on your chats from the ${span} · ${x.chats_considered} conversations · written ${fmtTime(x.created_at)}`)), dock);
    main.scrollTop = 0; progress();
  }
  async function start() {
    if (id) return open(id);
    waiting('Opening…');
    try {
      const r = await api('/api/reflections');
      if (r.reflections.length) return open(r.reflections[0].id);
      emptyState();
    } catch (e) { body.replaceChildren(errLine(e)); }
  }
  start();
}
function reflectArt() {
  const s = h('span', { class: 'st-reflect-art', 'aria-hidden': 'true' });
  s.innerHTML = '<svg viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M30 32h44v64H30z"/><path d="M70 36c6-14 22-22 28-18 4 6-6 20-22 26l-8 2"/><path d="M76 44l-8 14"/></svg>';
  return s;
}

// ------------------------------------------------------------------ Time and focus (screen 17)
async function timeFocus() {
  sub('Time and focus');
  const body = h('div', { class: 'st-spin-wrap' }, h('span', { class: 'st-spinner', role: 'status', 'aria-label': 'Loading' }));
  setMain(page('st-time', body));
  try {
    const r = await api(`/api/me/activity?tz=${-new Date().getTimezoneOffset()}`);
    const max = Math.max(1, ...r.days.map((d) => d.messages));
    const hourMax = Math.max(1, ...r.hours);
    const fmtH = (x) => (x === null ? '—' : new Date(2000, 0, 1, x).toLocaleTimeString(undefined, { hour: 'numeric' }));
    body.className = '';
    body.replaceChildren(
      group(row({ title: 'Messages', right: h('span', { class: 'st-value' }, String(r.total)), sub: 'Past 30 days' }), row({ title: 'Active days', right: h('span', { class: 'st-value' }, `${r.active_days} of 30`) }),
        row({ title: 'Current streak', right: h('span', { class: 'st-value' }, `${r.streak} day${r.streak === 1 ? '' : 's'}`) }), row({ title: 'Busiest hour', right: h('span', { class: 'st-value' }, fmtH(r.busiest_hour)) })),
      label('Daily activity'),
      group(h('div', { class: 'st-chart', role: 'img', 'aria-label': 'Messages per day, past 30 days' }, r.days.map((d) => { const b = h('i', { title: `${d.date}: ${d.messages}` }); b.style.height = `${Math.round((d.messages / max) * 100)}%`; return b; }))),
      label('Time of day'),
      group(h('div', { class: 'st-hours', role: 'img', 'aria-label': 'Messages by hour of day' }, r.hours.map((n, i) => { const c = h('i', { title: `${fmtH(i)}: ${n}` }); c.style.opacity = String(0.12 + 0.88 * (n / hourMax)); return c; }))));
  } catch (e) { body.replaceChildren(errLine(e)); }
}

// ------------------------------------------------------------------ Privacy (screen 18)
function privacy() {
  sub('Privacy');
  const s = state.settings || {}; const p = prefs();
  const block = (title, desc, control) => h('div', { class: 'st-block' }, h('div', { class: 'st-block-head' }, h('b', {}, title), control || null), desc ? h('p', {}, desc) : null);
  setMain(page('st-privacy',
    h('div', { class: 'st-block' }, h('b', { class: 'st-h' }, 'Data privacy'), h('p', {}, 'Approx Technology believes in transparent data practices.'),
      h('p', {}, 'Keeping your data safe is a priority. Your chats are private to your account; you decide below whether they may help improve Approx models, and you can export or delete your data at any time.')),
    h('hr', { class: 'st-hr' }),
    block('Help improve our AI models', 'Allow the use of your chats and coding sessions to train and improve Approx AI models.', toggle(s.training_opt_in, (v) => saveSettings({ training_opt_in: v }), 'Help improve our AI models')),
    h('hr', { class: 'st-hr' }),
    block('Allow us to use your voice data', 'For approved sessions, allow the use of your audio recordings and voice chat data to improve Approx AI models.', toggle(p.voice_data, (v) => savePrefs({ voice_data: v }), 'Allow us to use your voice data')),
    selectRow({ title: 'Per-chat sharing', value: p.per_chat_sharing || 'ask', options: [['ask', 'Ask each time'], ['always', 'Always'], ['never', 'Never']], onPick: (v) => savePrefs({ per_chat_sharing: v }) }),
    h('p', { class: 'st-help' }, 'When on, you will sometimes be asked if you’d like to allow the use of your audio recordings and voice chat data to improve Approx AI models.'),
    label('Your data'),
    group(row({ ic: 'archive', title: 'Memory', sub: 'Things you ask Approx to remember', right: toggle(s.memory_enabled, (v) => saveSettings({ memory_enabled: v }), 'Memory') }),
      row({ ic: 'archive', title: 'Retention, archive and export', href: '#/settings/data' }), row({ ic: 'lock', title: 'Account security', sub: 'Password, two-step verification, sessions', href: '#/settings/security' }))));
}

// ------------------------------------------------------------------ Sharing (screen 19)
function sharing() {
  sub('Sharing');
  const p = prefs();
  setMain(page('st-sharing',
    group(row({ ic: 'link', title: 'Shared links', onclick: sharedLinks })),
    label('Share from other apps'),
    group(row({ ic: 'upload', title: 'Always share to a new session', right: toggle(p.share_new_session, (v) => savePrefs({ share_new_session: v }), 'Always share to a new session') }))));
}
async function sharedLinks() {
  sheet('Shared links', async (s) => {
    const box = h('div', { class: 'list' }, h('div', { class: 'skeleton line' })); s.append(box);
    try {
      const r = await api('/api/artifacts');
      const shared = r.artifacts.filter((a) => a.shared);
      box.replaceChildren(...(shared.length ? shared.map((a) => h('a', { class: 'list-item', href: `#/workspace/${a.id}` }, icon('layers'), h('span', { class: 'grow' }, a.title), h('span', { class: 'small muted' }, fmtTime(a.updated_at))))
        : [h('p', { class: 'muted' }, 'You haven’t shared anything yet. Share an artifact from its menu to get a link.')]));
    } catch (e) { box.replaceChildren(errLine(e)); }
  });
}

// ------------------------------------------------------------------ Capabilities (screen 20) — switches + real status
async function capabilities() {
  sub('Capabilities');
  const body = h('div', {}, skel(4));
  setMain(page('st-caps', body));
  const p = prefs();
  let st = {}; try { st = (await cached('/api/status', 30_000)).features?.status || {}; } catch { st = {}; }
  const STATUS = { available: ['Working · tested on this server', 'ok'], error: ['Not working right now', 'err'], not_available: ['Not set up on this server', 'off'], not_verified: ['Not verified yet', 'off'] };
  const status = (k) => { const [t, c] = STATUS[st[k]?.status] || STATUS.not_verified; return h('span', { class: `st-status ${c}` }, st[k]?.provider_label ? `${t} · ${st[k].provider_label}` : t); };
  const capRow = (ic, title, desc, k, pref, opts = {}) => row({ ic, title: opts.beta ? [title, h('span', { class: 'st-badge' }, 'Beta')] : title, sub: [desc, k ? h('br') : null, k ? status(k) : null],
    right: toggle(pref ? p[pref] !== false : (k ? st[k]?.status === 'available' : true), pref ? (v) => savePrefs({ [pref]: v }) : async () => {}, title, !pref), cls: pref ? '' : 'locked' });
  body.replaceChildren(group(
    capRow('file', 'File attachments', 'Required to read the files you attach (PDF, Word, Excel, PowerPoint, text, code, data).', null, null),
    capRow('globe', 'Research', 'Allow Approx to search the web, open and read pages, and answer with sources.', 'research', 'cap_research'),
    capRow('wand', 'Image generation', 'Allow Approx to create images from your descriptions.', 'image_generation', 'cap_image'),
    capRow('blocks', 'Connector tools', 'Allow Approx to call tools from the connectors you turn on in a chat.', 'connectors', 'cap_connector_tools'),
    capRow('image', 'Image understanding', 'Approx can see the images you attach when an image-capable model is available.', 'image_understanding', null),
    capRow('film', 'Video generation', 'Allow Approx to create short videos from your descriptions (takes a few minutes).', 'video_generation', 'cap_video')),
  h('p', { class: 'st-help' }, '“Working” means Approx ran a real end-to-end test of the feature on this server.'));
}

// ------------------------------------------------------------------ Approx Code (screen 21)
function codeSettings() {
  sub('Approx Code');
  const p = prefs(); const s = state.settings || {};
  const pick = (title, k, options) => { const r = selectRow({ title, value: p[k], options, chevron: 'chevron', onPick: (v) => savePrefs({ [k]: v }) }); stackValue(r); return r; };
  setMain(page('st-code',
    label('Appearance'),
    group(pick('Transcript text size', 'code_text_size', [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']]),
      pick('Transcript font', 'transcript_font', [['default', 'Approx Sans'], ['system', 'System'], ['serif', 'Serif']])),
    label('Code appearance'),
    group(pick('Code font', 'code_font', [['system', 'System'], ['mono', 'Approx Mono']]),
      row({ title: 'Wrap long lines', right: toggle(p.code_wrap, (v) => savePrefs({ code_wrap: v }), 'Wrap long lines') }),
      row({ title: 'Show + and − signs in the Diff', right: toggle(p.diff_signs, (v) => savePrefs({ diff_signs: v }), 'Show + and − signs in the Diff') })),
    label('Permissions'),
    group(selectRow({ title: 'When Approx proposes code changes', value: s.permissions_mode || 'manual', chevron: 'chevron', options: [['manual', 'Ask me first'], ['automatic', 'Apply automatically']],
      onPick: (v) => saveSettings({ permissions_mode: v }) })),
    label('Cloud environments'),
    group(row({ title: 'Manage environments', right: icon('chevr'), href: '#/code' }), row({ title: 'Devices', sub: 'Computers that run your Code commands', right: icon('chevr'), href: '#/w/code' }))));
}

// ------------------------------------------------------------------ Connectors (screens 22, 23)
async function connectors() {
  sub('Connectors');
  setHeaderActions(h('button', { class: 'icon-btn', 'aria-label': 'Add connector', onclick: (e) => popover(e.currentTarget, [
    { ic: 'layers', label: 'Browse connectors', href: '#/settings/connectors-browse' }, { ic: 'blocks', label: 'Add custom connector', href: '#/settings/connectors-add' }]) }, icon('plus')));
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const p = prefs();
  const list = h('div', {}, skel(3));
  let notif = 'default'; try { notif = 'Notification' in window ? Notification.permission : 'unsupported'; } catch { /* ignore */ }
  const notifRight = notif === 'granted' ? h('span', { class: 'st-value' }, 'Allowed') : notif === 'denied' ? h('span', { class: 'st-value' }, 'Blocked') : notif === 'unsupported' ? null
    : h('button', { class: 'st-link', onclick: async (e) => { e.currentTarget.textContent = 'Asking…'; const r = await Notification.requestPermission(); try { if (r === 'granted') localStorage.setItem('approx.browserNotify', '1'); } catch { /* storage blocked */ } connectors(); } }, 'Allow', icon('ext'));
  setMain(page('st-conn',
    params.get('connected') ? h('div', { class: 'alert ok' }, 'Connected.') : null,
    params.get('connector_error') ? h('div', { class: 'alert error' }, connectorErrorText(params)) : null,
    params.get('mcp_connected') ? h('div', { class: 'alert ok' }, 'MCP server connected and verified. Its tools ask for your approval before they run.') : null,
    params.get('mcp_error') ? h('div', { class: 'alert error' }, mcpErrorText(params.get('mcp_error'))) : null,
    group(row({ ic: 'blocks', title: 'Connector discovery', sub: 'Approx will help you find available connectors in your directory.', right: toggle(p.connector_discovery !== false, (v) => savePrefs({ connector_discovery: v }), 'Connector discovery') })),
    notif !== 'unsupported' ? label('On this device') : null,
    notif !== 'unsupported' ? group(row({ ic: 'bell', title: 'Notifications', sub: notif === 'denied' ? 'Blocked in your browser settings. Allow notifications for this site there.' : 'Show Approx notifications on this device.', right: notifRight })) : null,
    list));
  try {
    const r = await api('/api/connectors');
    const connected = r.directory.filter((c) => LINKED.includes(c.status));
    const rows = [...connected.map((c) => row({ title: c.name, ic: c.icon || 'link', logo: brandLogo(c.id, { size: 22 }), sub: c.status === 'connected' ? c.account_label || 'Connected' : c.status === 'disabled' ? 'Turned off by an administrator' : 'Needs reconnect', right: statusPill(c.status), href: `#/settings/connector?id=${encodeURIComponent(c.id)}` })),
      ...r.custom.map((c) => row({ title: c.name, ic: 'blocks', sub: c.host, right: h('span', { class: 'count-pill' }, c.tools.length > 99 ? '99+' : String(c.tools.length)), onclick: () => customSheet(c, connectors) }))];
    list.replaceChildren(group(row({ ic: 'layers', title: 'Connectors directory', sub: `${r.directory.length + r.custom.length} connectors · search, connect and manage`, href: '#/settings/connectors-browse' }),
      row({ ic: 'search', title: 'MCP Universe', sub: 'Search the official MCP Registry and connect a server', href: '#/settings/mcp-universe' })),
      rows.length ? group(...rows) : h('p', { class: 'st-help' }, 'No connectors yet. Open the directory to connect a service or add your own MCP server.'),
      h('p', { class: 'st-help' }, 'Connectors are used only in conversations where you turn them on (chat menu → Connectors). Sign-in tokens stay on the server, encrypted.'));
  } catch (e) { list.replaceChildren(errLine(e)); }
}
const MCP_ERR = { expired: 'The sign-in took too long or was already used. Start again from MCP Universe.', access_denied: 'You declined the sign-in, so nothing was connected.',
  mcp_blocked: 'An administrator has blocked this MCP server.', mcp_disabled: 'An administrator has turned off MCP servers.', mcp_not_approved: 'Only MCP servers approved by an administrator can be connected.',
  mcp_token_failed: 'The server’s sign-in could not be reached to finish connecting.', connector_error: 'The server did not accept the sign-in or did not answer as an MCP server.' };
const mcpErrorText = (code) => MCP_ERR[code] || `The MCP sign-in did not complete (${String(code).slice(0, 40)}). Nothing was connected.`;
// Per-tool permission levels: Always allow / Needs approval / Blocked (enforced on the server for every chat).
// Server setup for an administrator: which variables are missing (names only), the exact redirect URI and the steps.
function setupCheckLine(c) {
  const k = c.setup_check; if (!k) return null;
  const [cls, txt] = SETUP_CHECK[k.result] || ['off', k.result];
  return h('p', { class: 'small cx-setupcheck' }, 'Server check: ', h('span', { class: `cx-pill ${cls}` }, txt), ` ${k.detail || ''} `, h('span', { class: 'muted' }, `(${ago(k.at)})`));
}
function setupBox(c) {
  const st = c.setup;
  return h('div', { class: 'cx-setup' }, h('h3', {}, `Set up on the server (${st.provider})`),
    st.missing.length ? h('p', {}, h('b', {}, 'Missing: '), st.missing.join(', ')) : null,
    h('p', { class: 'small' }, 'Redirect URI: ', h('code', {}, st.redirect_uri)),
    setupCheckLine(c),
    c.scopes_requested.length ? h('p', { class: 'small' }, 'Permissions (scopes): ', h('code', {}, c.scopes_requested.join(' '))) : null,
    h('ol', { class: 'small' }, st.steps.map((x) => h('li', {}, x))),
    h('a', { class: 'small', href: st.console, target: '_blank', rel: 'noopener' }, `Open ${st.provider} developer console`));
}
const LEVELS = [['always', 'Always allow'], ['ask', 'Needs approval'], ['blocked', 'Blocked']];
function toolLevels(key, tools) {
  const box = h('div', { class: 'list tool-levels' }, h('p', { class: 'muted small' }, 'Loading tool permissions…'));
  api('/api/tool-permissions').then((r) => {
    const cur = new Map(r.levels.filter((x) => x.connector_key === key).map((x) => [x.tool, x.level]));
    box.replaceChildren(...tools.map((t) => {
      const sel = h('select', { class: 'st-input tool-level', 'aria-label': `Permission for ${t.name}` }, LEVELS.map(([v, l]) => h('option', { value: v, selected: (cur.get(t.name) || t.default_level || 'always') === v || undefined }, l)));
      sel.addEventListener('change', async () => {
        const prev = cur.get(t.name) || t.default_level || 'always';
        try { await api('/api/tool-permissions', { method: 'PUT', body: { connector_key: key, tool: t.name, level: sel.value } }); cur.set(t.name, sel.value); toast(`${t.name}: ${LEVELS.find((x) => x[0] === sel.value)[1]}`); }
        catch (e) { sel.value = prev; toast(e.message); }
      });
      return h('div', { class: 'list-item static' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, t.name), h('div', { class: 'sub' }, `${t.write ? 'Changes something on the service. ' : 'Read only. '}${t.description || ''}`)), sel);
    }));
  }).catch((e) => box.replaceChildren(errLine(e)));
  return [h('h3', { class: 'tool-levels-h' }, 'Tool permissions'), h('p', { class: 'muted small' }, 'Always allow: runs when needed. Needs approval: Approx asks you first, every time. Blocked: never used.'), box];
}
function customSheet(c, reload) {
  sheet(c.name, (s, close) => {
    s.append(h('p', { class: 'muted' }, `${c.host} · ${c.tools.length} tool${c.tools.length === 1 ? '' : 's'}`), ...toolLevels(`mcp:${c.id}`, c.tools),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = 'Refreshing…'; try { const r = await api(`/api/connectors/custom/${c.id}/refresh`, { method: 'POST' }); c.tools = r.tools; toast(`${r.tools.length} tools`); close(); reload(); } catch (err) { toast(err.message); b.disabled = false; b.textContent = 'Refresh tools'; } } }, 'Refresh tools'),
        h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog(`Remove ${c.name}?`, 'Its saved credentials are deleted.', 'Remove', true)) { await api(`/api/connectors/custom/${c.id}`, { method: 'DELETE' }); close(); reload(); } } }, 'Remove')));
  });
}

// ------------------------------------------------------------------ Add custom connector (screen 24)
function addConnector() {
  sub('Add custom connector', '#/settings/connectors');
  const name = h('input', { class: 'st-input', placeholder: 'Name', 'aria-label': 'Name', maxlength: '60' });
  const url = h('input', { class: 'st-input', placeholder: 'MCP server URL', 'aria-label': 'MCP server URL', type: 'url', inputmode: 'url' });
  const mode = h('select', { class: 'st-input', 'aria-label': 'Authentication' }, [['none', 'No sign-in'], ['bearer', 'Bearer token'], ['headers', 'Request headers']].map(([v, l]) => h('option', { value: v }, l)));
  const token = h('input', { class: 'st-input hidden', type: 'password', placeholder: 'Token', 'aria-label': 'Token', autocomplete: 'off' });
  const headers = h('textarea', { class: 'st-input hidden', rows: '3', placeholder: 'X-Api-Key: …', 'aria-label': 'Request headers' });
  mode.addEventListener('change', () => { token.classList.toggle('hidden', mode.value !== 'bearer'); headers.classList.toggle('hidden', mode.value !== 'headers'); });
  const msg = h('div', {});
  const go2 = h('button', { class: 'st-continue', disabled: true, onclick: async () => {
    go2.disabled = true; go2.textContent = 'Connecting…'; msg.replaceChildren();
    const hs = Object.fromEntries(headers.value.split('\n').map((l) => l.split(/:(.*)/s).map((x) => x.trim())).filter(([k, v]) => k && v));
    try {
      const r = await api('/api/connectors/custom', { method: 'POST', body: { name: name.value.trim(), url: url.value.trim(), auth_mode: mode.value, token: token.value, headers: hs, registry_name: registryName } });
      toast(`${r.connector.name} connected — ${r.connector.tools.length} tools`); go('#/settings/connectors');
    } catch (e) { msg.replaceChildren(errLine(e)); go2.disabled = false; go2.textContent = 'Continue'; }
  } }, 'Continue');
  const sync = () => { go2.disabled = !(name.value.trim() && url.value.trim()); };
  name.addEventListener('input', sync); url.addEventListener('input', sync);
  const pre = new URLSearchParams(location.hash.split('?')[1] || '');
  if (pre.get('url')) { url.value = pre.get('url'); name.value = pre.get('name') || ''; mode.value = 'bearer'; mode.dispatchEvent(new Event('change')); sync(); }
  const registryName = pre.get('registry') || undefined;
  // Ready-made public MCP servers: one tap fills the form; the server is still verified with a real handshake on Continue.
  const presets = h('div', { class: 'cx-presets' });
  api('/api/connectors').then((r) => presets.replaceChildren(...(r.custom_presets || []).map((x) => h('button', { class: 'cx-preset', type: 'button', onclick: () => {
    name.value = x.name; url.value = x.url; mode.value = 'none'; mode.dispatchEvent(new Event('change')); sync(); go2.focus();
  } }, h('b', {}, x.name), h('span', { class: 'muted small' }, x.description))))).catch(() => {});
  setMain(page('st-add',
    h('p', { class: 'st-signed' }, `Signed in as ${state.user.email}`),
    h('p', { class: 'st-help' }, 'Ready-made servers (no sign-in needed):'), presets,
    name, h('p', { class: 'st-help' }, 'Shown in the connectors list.'),
    url, h('p', { class: 'st-help' }, 'The HTTPS address where the server accepts MCP requests, for example https://mcp.example.com/mcp.'),
    h('details', { class: 'st-adv', open: pre.get('url') ? '' : undefined }, h('summary', {}, 'Authentication (optional)'), mode, token, headers),
    h('p', { class: 'st-warn' }, 'Only use connectors from developers you trust. Approx Technology does not control which tools developers make available and cannot verify that they will work as intended or that they won’t change.'),
    msg, go2));
  name.focus();
}

// ------------------------------------------------------------------ Connectors directory (screen 25) + details
// Everything shown comes from /api/connectors: a connector is "Connected" only after a real authenticated call
// succeeded (on connect, and again whenever "Check connection" runs); a refused token shows "Needs reconnect".
// Server readiness ("Available" / "Setup required") and the person's own account ("Connected" / "Not connected" / "Error")
// are separate facts; the card pill shows the one that matters most, the detail page shows both.
const STATUS = {
  connected: ['ok', 'Connected'], expired: ['err', 'Error — reconnect'], error: ['err', 'Error'],
  available: ['off', 'Available'], needs_setup: ['muted', 'Setup required'], disabled: ['muted', 'Turned off by an administrator'],
};
const SETUP_CHECK = { ok: ['ok', 'Verified'], error: ['err', 'Rejected by the provider'], setup_required: ['muted', 'Setup required'], needs_sign_in: ['off', 'Confirmed at first sign-in'], token: ['off', 'Per-person token'], unreachable: ['warn', 'Provider unreachable'], unknown: ['warn', 'Unclear'] };
const ERRORISH = ['expired', 'error'];
const LINKED = ['connected', 'expired', 'error', 'disabled'];
// A neutral monogram tile (no third-party logos): the first letter of the service, tinted by its category.
const CAT_CLASS = { 'Google Workspace': 'gw', 'Microsoft 365': 'ms', Communication: 'comm', Development: 'dev', Productivity: 'prod', 'Design & Content': 'design', 'CRM & Business': 'crm', 'Storage & Files': 'files', Custom: 'custom' };
const mono = (c, big = false) => (BRAND_LOGOS.has(c.id) ? h('span', { class: `cx-ic cx-logo${big ? ' big' : ''}`, 'aria-hidden': 'true' }, brandLogo(c.id, { size: big ? 34 : 26, fallback: () => letterTile(c, big) })) : letterTile(c, big));
const letterTile = (c, big = false) => h('span', { class: `cx-ic cx-mono cx-cat-${CAT_CLASS[c.category] || 'other'}${big ? ' big' : ''}`, 'aria-hidden': 'true' }, (() => { const n = c.name || '?'; const x = n.replace(/^Google |^Microsoft (365 )?/, ''); return (/^\d/.test(x) ? n : x).charAt(0).toUpperCase(); })());
const statusPill = (st) => { const [cls, txt] = STATUS[st] || ['off', st]; return h('span', { class: `cx-pill ${cls}` }, txt); };
const ago = (t) => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(); };
async function browseConnectors(cat = 'All', st = 'all') {
  sub('Connectors directory', '#/settings/connectors');
  setHeaderActions(h('a', { class: 'icon-btn', href: '#/settings/connectors-add', 'aria-label': 'Add custom connector', title: 'Add custom connector (MCP)' }, icon('plus')));
  const q = h('input', { class: 'st-search', type: 'search', placeholder: 'Search connectors', 'aria-label': 'Search connectors' });
  const states = h('div', { class: 'st-chips cx-states', role: 'tablist', 'aria-label': 'Connection status' });
  const chips = h('div', { class: 'st-chips', role: 'tablist', 'aria-label': 'Category' });
  const summary = h('p', { class: 'st-help cx-summary' });
  const legend = h('ul', { class: 'cx-legend small' },
    h('li', {}, statusPill('connected'), ' your account is signed in and a real call to the service just worked'),
    h('li', {}, statusPill('available'), ' the server is set up — not connected yet; connect your own account'),
    h('li', {}, statusPill('needs_setup'), ' the server is missing the provider’s app credentials — an administrator must add them'),
    h('li', {}, statusPill('error'), ' the last connection or health check failed — open it to retry'),
    h('li', {}, h('span', { class: 'cx-pill muted' }, 'Planned'), ' / ', h('span', { class: 'cx-pill muted' }, 'Not supported'), ' — not connectable yet; listed so coverage is clear'));
  const suites = h('div', { class: 'cx-suites' });
  const list = h('div', { class: 'cx-grid' }, skel(4));
  const planned = h('div', { class: 'cx-planned' });
  setMain(page('st-browse cx-dir', h('div', { class: 'st-search-wrap' }, icon('search'), q), states, chips, summary, legend, suites, list, planned));
  let dir = []; let custom = []; let catalog = [];
  const ST = [['all', 'All'], ['connected', 'Connected'], ['available', 'Available'], ['needs_setup', 'Setup required'], ['error', 'Error']];
  const inState = (c, v) => (v === 'all' ? true : v === 'connected' ? c.status === 'connected' : v === 'error' ? ERRORISH.includes(c.status) : c.status === v);
  const stOk = (c) => inState(c, st);
  const draw = () => {
    const t = q.value.trim().toLowerCase();
    const match = (x) => !t || `${x.name} ${x.description || ''} ${x.host || ''} ${x.category || ''}`.toLowerCase().includes(t);
    const cats = ['All', ...new Set([...dir.map((c) => c.category), ...catalog.map((c) => c.category)]), 'Custom'];
    chips.replaceChildren(...cats.map((c) => h('button', { role: 'tab', 'aria-selected': String(c === cat), class: 'st-chip', onclick: () => { cat = c; draw(); } }, c)));
    states.replaceChildren(...ST.map(([v, l]) => h('button', { role: 'tab', 'aria-selected': String(v === st), class: 'st-chip', onclick: () => { st = v; draw(); } },
      l, h('span', { class: 'cx-count' }, String(dir.filter((c) => inState(c, v)).length + (['all', 'connected'].includes(v) ? custom.length : 0))))));
    const builtins = dir.filter((c) => !c.suite && (cat === 'All' || c.category === cat) && stOk(c) && match(c));
    const suiteList = dir.filter((c) => c.suite && (cat === 'All' || c.category === cat) && stOk(c) && (match(c) || (c.includes || []).some((x) => x.toLowerCase().includes(t))));
    suites.replaceChildren(...(suiteList.length ? [h('h3', { class: 'cx-sec' }, 'Suites — one sign-in for every app'), h('div', { class: 'cx-grid' }, suiteList.map((c) =>
      h('button', { class: 'cx-card cx-suite', onclick: () => go(`#/settings/connector?id=${encodeURIComponent(c.id)}`) }, mono(c),
        h('span', { class: 'cx-main' }, h('span', { class: 'cx-name' }, c.name), h('span', { class: 'cx-desc' }, (c.includes || []).join(' · ')),
          h('span', { class: 'cx-meta' }, statusPill(c.status), c.account_label && c.status === 'connected' ? h('span', { class: 'muted small' }, c.account_label) : null,
            h('span', { class: 'muted small' }, `Read only · ${c.tools.length} tools`))))))] : []));
    const cat2 = catalog.filter((c) => (cat === 'All' || c.category === cat) && st === 'all' && (!t || `${c.name} ${c.reason} ${c.category}`.toLowerCase().includes(t)));
    planned.replaceChildren(...(cat2.length ? [h('h3', { class: 'cx-sec' }, 'More services — planned, not supported, or through MCP'), h('div', { class: 'cx-grid' }, cat2.map((c) =>
      h(c.mcp_query ? 'a' : 'div', { class: 'cx-card cx-plan', ...(c.mcp_query ? { href: `#/settings/mcp-universe?q=${encodeURIComponent(c.mcp_query)}` } : {}) }, mono(c),
        h('span', { class: 'cx-main' }, h('span', { class: 'cx-name' }, c.name), h('span', { class: 'cx-desc' }, c.reason),
          h('span', { class: 'cx-meta' }, h('span', { class: 'cx-pill muted' }, c.status === 'unsupported' ? 'Not supported' : c.status === 'planned' ? 'Planned' : 'Via MCP'),
            c.vendor ? h('span', { class: 'muted small' }, `Vendor server: ${c.vendor}`) : null, c.mcp_query ? h('span', { class: 'muted small' }, 'Search MCP Universe →') : null)))))] : []));
    const customs = ['All', 'Custom'].includes(cat) && ['all', 'connected'].includes(st) ? custom.filter(match) : [];
    const card = (c) => h('button', { class: 'cx-card', onclick: () => go(`#/settings/connector?id=${encodeURIComponent(c.id)}`) },
      mono(c), h('span', { class: 'cx-main' }, h('span', { class: 'cx-name' }, c.name),
        h('span', { class: 'cx-desc' }, c.description), h('span', { class: 'cx-meta' }, statusPill(c.status), c.account_label && c.status === 'connected' ? h('span', { class: 'muted small' }, c.account_label) : null,
          LINKED.includes(c.status) ? h('span', { class: 'muted small cx-lastok' }, `Last OK ${ago(c.last_ok_at)}`) : null,
          c.apis_disabled?.length ? h('span', { class: 'cx-pill warn' }, `${c.apis_disabled.length} API${c.apis_disabled.length === 1 ? '' : 's'} off`) : null,
          h('span', { class: 'muted small' }, `${c.category} · ${c.tools.length} tool${c.tools.length === 1 ? '' : 's'}${c.auth === 'token' ? ' · token' : ''}`))));
    const ccard = (c) => h('button', { class: 'cx-card', onclick: () => customSheet(c, () => browseConnectors(cat, st)) },
      mono({ name: c.name, category: 'Custom' }), h('span', { class: 'cx-main' }, h('span', { class: 'cx-name' }, c.name),
        h('span', { class: 'cx-desc' }, `Custom MCP server · ${c.host}`), h('span', { class: 'cx-meta' }, statusPill('connected'), h('span', { class: 'muted small' }, `${c.tools.length} tool${c.tools.length === 1 ? '' : 's'}`))));
    const cards = [...builtins.map(card), ...customs.map(ccard)];
    if ((cat === 'Custom' || cat === 'All') && ['all', 'available'].includes(st)) cards.push(h('a', { class: 'cx-card cx-add', href: `#/settings/mcp-universe${t ? `?q=${encodeURIComponent(t)}` : ''}` }, h('span', { class: 'cx-ic' }, icon('search')), h('span', { class: 'cx-main' }, h('span', { class: 'cx-name' }, 'MCP Universe'), h('span', { class: 'cx-desc' }, 'Search thousands of servers in the official MCP Registry. Each one is checked before you connect, and its tools ask before they run.'))));
    if ((cat === 'Custom' || cat === 'All') && ['all', 'available'].includes(st)) cards.push(h('a', { class: 'cx-card cx-add', href: '#/settings/connectors-add' }, h('span', { class: 'cx-ic' }, icon('plus')), h('span', { class: 'cx-main' }, h('span', { class: 'cx-name' }, 'Add a custom connector'), h('span', { class: 'cx-desc' }, 'Any remote MCP server (Streamable HTTP), or a ready-made one. It is checked with a real handshake before it is saved.'))));
    list.replaceChildren(...(cards.length ? cards : [h('p', { class: 'st-help' }, 'No connector matches.')]));
  };
  q.addEventListener('input', draw);
  try {
    const r = await api('/api/connectors'); dir = r.directory; custom = r.custom; catalog = r.catalog || [];
    const n = (f) => dir.filter(f).length;
    summary.textContent = `${n((c) => c.status === 'connected') + custom.length} connected · ${n((c) => c.status === 'available')} available to connect · ${n((c) => c.status === 'needs_setup')} need server setup${n((c) => ERRORISH.includes(c.status)) ? ` · ${n((c) => ERRORISH.includes(c.status))} with errors` : ''}`;
    draw();
  } catch (e) { list.replaceChildren(errLine(e)); }
}
// Token connectors (Telegram, Trello, Shopify): the person pastes a credential they created at the service. It is sent
// once, checked by the server with a real request, stored encrypted and never shown again.
function tokenSheet(c, done) {
  sheet(`Connect ${c.name}`, (s, close) => {
    const inputs = c.fields.map((f) => h('input', { class: 'st-input', type: f.secret ? 'password' : 'text', placeholder: f.label, 'aria-label': f.label, autocomplete: 'off', spellcheck: 'false' }));
    const msg = h('div', {});
    const btn = h('button', { class: 'btn primary', onclick: async () => {
      const fields = Object.fromEntries(c.fields.map((f, i) => [f.name, inputs[i].value.trim()]));
      const badField = c.fields.find((f, i) => !new RegExp(f.pattern).test(inputs[i].value.trim()));
      if (badField) { msg.replaceChildren(h('div', { class: 'alert error' }, `Check the ${badField.label.replace(/\s*\(.*\)$/, '').toLowerCase()}.`)); return; }
      btn.disabled = true; btn.textContent = 'Checking…'; msg.replaceChildren();
      try { const r = await api(`/api/connectors/${c.id}/token`, { method: 'POST', body: { fields } }); toast(`${c.name} connected${r.account_label ? ` — ${r.account_label}` : ''}`); close(); done(); }
      catch (e) { msg.replaceChildren(errLine(e)); btn.disabled = false; btn.textContent = 'Connect'; }
    } }, 'Connect');
    // A service with no sign-in app on this server connects with the person's own token: show how to make one.
    const st = c.setup?.personal || c.setup || {};
    s.append(h('ol', { class: 'small cx-steps' }, (st.steps || []).map((x) => h('li', {}, x))),
      st.console ? h('a', { class: 'small', href: st.console, target: '_blank', rel: 'noopener' }, `Open ${c.setup?.provider || c.name}`) : null,
      ...inputs, msg, h('div', { class: 'row' }, btn),
      h('p', { class: 'muted small' }, 'Checked with the service before it is saved. Stored encrypted on the server; never shown again.'));
    inputs[0]?.focus();
  });
}
async function startConnect(c, btn) {
  if (c.auth === 'token') { tokenSheet(c, connectorDetail); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Opening sign-in…'; }
  try { const x = await api(`/api/connectors/${c.id}/connect`, { method: 'POST' }); location.href = x.authorize_url; }
  catch (e) { toast(e.message); if (btn) { btn.disabled = false; btn.textContent = c.status === 'available' ? 'Connect' : 'Reconnect'; } }
}
async function connectorDetail() {
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('id') || '';
  sub('Connector', '#/settings/connectors-browse');
  const body = h('div', {}, skel(4));
  setMain(page('st-conn cx-detail', body));
  let c;
  try { c = (await api('/api/connectors')).directory.find((x) => x.id === id); } catch (e) { body.replaceChildren(errLine(e)); return; }
  if (!c) { body.replaceChildren(h('div', { class: 'alert error' }, 'This connector is not in the directory.')); return; }
  setHeaderTitle(c.name);
  const linked = LINKED.includes(c.status);
  const health = h('div', { class: 'cx-health' });
  const both = h('div', { class: 'cx-twostate small' });
  const drawBoth = () => both.replaceChildren(...[
    h('div', {}, h('span', { class: 'muted' }, 'Server: '), c.server_status === 'available' ? h('span', { class: 'cx-pill off' }, 'Available') : c.server_status === 'disabled' ? h('span', { class: 'cx-pill muted' }, 'Turned off') : h('span', { class: 'cx-pill muted' }, 'Setup required')),
    h('div', {}, h('span', { class: 'muted' }, 'Your account: '), h('span', { class: `cx-pill ${c.account_status === 'connected' ? 'ok' : c.account_status === 'error' ? 'err' : 'off'}` }, c.account_status === 'connected' ? 'Connected' : c.account_status === 'error' ? 'Error' : 'Not connected')),
    c.server_status === 'available' ? setupCheckLine(c) : null].filter(Boolean));
  const drawHealth = () => { drawBoth(); health.replaceChildren(...(linked ? [
    h('div', {}, h('span', { class: 'muted' }, 'Account: '), c.account_label || 'connected account'),
    h('div', {}, h('span', { class: 'muted' }, 'Connected: '), c.connected_at ? new Date(c.connected_at).toLocaleString() : '—'),
    h('div', {}, h('span', { class: 'muted' }, 'Last successful check: '), ago(c.last_ok_at || (c.status === 'connected' && !c.last_checked_at ? c.connected_at : null))),
    c.last_checked_at ? h('div', {}, h('span', { class: 'muted' }, 'Last checked: '), ago(c.last_checked_at)) : null,
    h('div', {}, h('span', { class: 'muted' }, 'Sign-in renewal: '), c.refreshable ? 'renews automatically' : c.token_expires_at ? `expires ${new Date(c.token_expires_at).toLocaleString()}` : 'does not expire'),
    c.apis_disabled?.length ? h('div', { class: `alert ${c.status === 'connected' ? 'warn' : 'error'}` }, `${c.apis_disabled.join(', ')} ${c.apis_disabled.length === 1 ? 'is' : 'are'} not enabled in the server’s Google Cloud project, so ${c.status === 'connected' ? 'those tools will fail' : 'this connector cannot work'}. An administrator must enable ${c.apis_disabled.length === 1 ? 'it' : 'them'} (APIs & Services → Library); then press Retry connection.`) : null,
    c.last_error && c.status !== 'connected' && !c.apis_disabled?.length ? h('div', { class: 'alert error' }, c.status === 'expired' ? `${c.name} no longer accepts the saved sign-in. Reconnect to keep using it.` : `The last check failed (${String(c.last_error).slice(0, 80)}). Press Retry connection, or reconnect.`) : null,
    c.status === 'disabled' ? h('div', { class: 'alert error' }, 'An administrator turned this connector off. It is not used in any conversation; you can still disconnect it.') : null,
  ] : [h('p', { class: 'muted' }, c.status === 'needs_setup' ? 'This connector cannot be connected yet: an administrator must add its sign-in app (OAuth client) to the Approx server. Nothing is shown as connected until that is done and you sign in.' : 'Not connected. Connecting opens the provider’s own sign-in and consent screen; Approx never sees your password.'),
    c.status === 'needs_setup' && c.setup ? setupBox(c) : null]).filter(Boolean)); };
  drawHealth();
  const actions = h('div', { class: 'row wrap cx-actions' });
  const drawActions = () => actions.replaceChildren(...[
    c.status === 'available' ? h('button', { class: 'btn primary', onclick: (e) => startConnect(c, e.currentTarget) }, icon('link'), c.auth === 'token' ? 'Connect account (token)' : 'Connect account') : null,
    linked && c.status !== 'disabled' ? h('button', { class: `btn${c.status === 'connected' ? '' : ' primary'}`, onclick: (e) => startConnect(c, e.currentTarget) }, icon('refresh'), 'Reconnect') : null,
    linked && c.status !== 'disabled' ? h('button', { class: 'btn', onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Checking…';
      try { const r = await api(`/api/connectors/${c.id}/check`, { method: 'POST' }); c.status = r.status; c.account_status = r.ok ? 'connected' : 'error'; c.last_checked_at = r.checked_at; c.apis_disabled = r.apis_disabled || (String(r.error || '').startsWith('api_disabled:') ? r.error.slice(13).split(',') : []);
        if (r.ok) { c.last_ok_at = r.checked_at; c.last_error = null; if (r.account_label) c.account_label = r.account_label; } else c.last_error = r.error; toast(r.ok ? (c.apis_disabled.length ? `Connected, but ${c.apis_disabled.join(', ')} not enabled` : 'Connection works') : r.message, 5000); }
      catch (err) { toast(err.message); }
      pill.replaceChildren(statusPill(c.status)); drawHealth(); drawActions();
    } }, icon(ERRORISH.includes(c.status) ? 'refresh' : 'check'), ERRORISH.includes(c.status) ? 'Retry connection' : 'Check connection') : null,
    linked ? h('button', { class: 'btn danger', onclick: async () => {
      if (!(await confirmDialog(`Disconnect ${c.name}?`, 'Approx revokes its access with the provider where possible and deletes the saved sign-in. Conversations stop using it.', 'Disconnect', true))) return;
      try { const r = await api(`/api/connectors/${c.id}`, { method: 'DELETE' }); toast(r.revoked ? 'Disconnected and access revoked' : 'Disconnected'); connectorDetail(); } catch (err) { toast(err.message); }
    } }, 'Disconnect') : null].filter(Boolean));
  drawActions();
  const pill = h('span', {}, statusPill(c.status));
  body.replaceChildren(
    h('div', { class: 'cx-head' }, mono(c, true), h('div', { class: 'grow' }, h('h2', {}, c.name), h('p', { class: 'muted' }, c.description), h('div', { class: 'cx-meta' }, pill, h('span', { class: 'muted small' }, c.category)))),
    both, actions, health,
    ...(c.includes ? [label('Included apps — one sign-in'), h('ul', { class: 'cx-access cx-includes' }, c.includes.map((a) => h('li', {}, a)))] : []),
    label('What Approx can access'),
    h('ul', { class: 'cx-access' }, (c.access.length ? c.access : ['See the permissions below']).map((a) => h('li', {}, a))),
    c.auth === 'token' ? h('p', { class: 'st-help' }, c.setup?.personal ? `Connects with your own ${c.setup.personal.label.toLowerCase()} from ${c.name}. Approx checks it with ${c.name} before saving it, and stores it encrypted.` : `Connects with a credential you create at ${c.name} (no sign-in page). Approx checks it with ${c.name} before saving it.`)
      : h('details', { class: 'cx-scopes' }, h('summary', {}, 'Exact permissions requested'), h('code', {}, c.scopes_granted && c.scopes_granted !== 'token' ? c.scopes_granted : c.scopes_requested.length ? c.scopes_requested.join(' ') : 'Chosen in the service’s app settings (see What Approx can access)')),
    label('In conversations'),
    h('p', { class: 'st-help' }, linked ? `Turned on in ${c.chats} conversation${c.chats === 1 ? '' : 's'}. Connectors are off by default: turn one on in a conversation from + → Connectors.` : 'Once connected, turn it on in a conversation from + → Connectors. It is never used in conversations where it is off.'),
    ...(linked && c.tools.length ? toolLevels(c.id, c.tools) : c.tools.length ? [label('Tools'), h('ul', { class: 'cx-access' }, c.tools.map((t) => h('li', {}, h('strong', {}, t.name), ` — ${t.description}`)))] : []),
    h('p', { class: 'st-help' }, 'Sign-in tokens are encrypted on the server and never sent to your browser.'));
}
// ------------------------------------------------------------------ MCP Universe: the official MCP Registry
// Search → check (identity, sign-in type, tools) → connect. Registry listing ≠ review: every server is third-party code,
// so its tools ask before they run until the person chooses otherwise, and administrators can allow or block servers.
const MCP_POLICY = { blocked: 'Blocked by your administrator', needs_approval: 'Needs administrator approval', off: 'MCP turned off by your administrator' };
function mcpUniverse() {
  sub('MCP Universe', '#/settings/connectors-browse');
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const q = h('input', { class: 'st-search', type: 'search', placeholder: 'Search MCP servers (e.g. notion, stripe, github)', 'aria-label': 'Search MCP servers', value: params.get('q') || '' });
  const byUrl = h('input', { class: 'st-input', type: 'url', inputmode: 'url', placeholder: 'https://… MCP server URL', 'aria-label': 'MCP server URL' });
  const list = h('div', { class: 'cx-grid mcp-results' });
  const more = h('button', { class: 'btn hidden', onclick: () => load(true) }, 'Show more');
  const note = h('p', { class: 'st-help' });
  let cursor = null; let seq = 0;
  const card = (x) => h('div', { class: 'cx-card mcp-card' }, mono({ name: x.title || x.name, category: 'Custom' }),
    h('span', { class: 'cx-main' }, h('span', { class: 'cx-name' }, x.title || x.name),
      h('span', { class: 'muted small mcp-id' }, `${x.name} · v${x.version || '?'} · ${x.publisher?.label || ''}`),
      h('span', { class: 'cx-desc' }, x.description || ''),
      h('span', { class: 'cx-meta' }, h('span', { class: 'cx-pill muted' }, 'Listed in the MCP Registry · not reviewed by Approx'),
        x.policy && x.policy !== 'allowed' ? h('span', { class: 'cx-pill warn' }, MCP_POLICY[x.policy] || x.policy) : null,
        !x.connectable ? h('span', { class: 'cx-pill muted' }, 'Can’t connect from the web') : null),
      !x.connectable && x.unsupported_reason ? h('span', { class: 'muted small' }, x.unsupported_reason) : null,
      h('span', { class: 'row wrap' }, x.connectable && (!x.policy || x.policy === 'allowed') ? h('button', { class: 'btn primary small', onclick: () => mcpInspect({ registry_name: x.name, title: x.title || x.name }) }, 'Check and connect') : null,
        x.website ? h('a', { class: 'small', href: x.website, target: '_blank', rel: 'noopener' }, 'Website') : null,
        x.repository ? h('a', { class: 'small', href: x.repository, target: '_blank', rel: 'noopener' }, 'Source') : null)));
  async function load(append = false) {
    const my = ++seq; more.classList.add('hidden');
    if (!append) { cursor = null; list.replaceChildren(skel(3)); }
    try {
      const r = await api(`/api/mcp/registry?q=${encodeURIComponent(q.value.trim())}${append && cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (my !== seq) return;
      cursor = r.next_cursor;
      const cards = r.servers.map(card);
      if (append) list.append(...cards); else list.replaceChildren(...(cards.length ? cards : [h('p', { class: 'st-help' }, 'No server in the registry matches.')]));
      more.classList.toggle('hidden', !cursor);
      note.textContent = r.policy?.mode === 'approved_only' ? 'Your administrator allows only approved servers.' : r.policy?.mode === 'off' ? 'Your administrator has turned off MCP servers.' : '';
    } catch (e) { if (my === seq) list.replaceChildren(errLine(e)); }
  }
  let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => load(), 350); });
  setMain(page('st-browse cx-dir mcp-universe',
    h('p', { class: 'st-help' }, 'Servers from the official MCP Registry (registry.modelcontextprotocol.io). A listing is not a review: check what a server can do before connecting. Its tools always ask before they run unless you change that.'),
    h('div', { class: 'st-search-wrap' }, icon('search'), q), note, list, more,
    label('Or check a server by its address'),
    h('div', { class: 'row' }, byUrl, h('button', { class: 'btn', onclick: () => { const u = byUrl.value.trim(); if (u) mcpInspect({ url: u, title: (() => { try { return new URL(u).host; } catch { return u; } })() }); } }, 'Check'))));
  load();
}
const AUTH_TEXT = { none: 'No sign-in needed', oauth: 'Signs in with the server’s own sign-in page (OAuth)', headers: 'Needs an API key or token', unknown: 'Sign-in method not detected' };
async function mcpInspect(target) {
  sheet(target.title, async (s, close) => {
    const box = h('div', { class: 'mcp-inspect' }, h('p', { class: 'muted' }, 'Checking the server…')); s.append(box);
    let r;
    try { r = await api('/api/mcp/inspect', { method: 'POST', body: target.registry_name ? { registry_name: target.registry_name } : { url: target.url } }); }
    catch (e) { box.replaceChildren(errLine(e)); return; }
    const msg = h('div', {});
    const busy = (b, txt) => { b.disabled = true; b.textContent = txt; msg.replaceChildren(); };
    const connectNone = h('button', { class: 'btn primary', onclick: async (e) => {
      const b = e.currentTarget; busy(b, 'Connecting…');
      try { const x = await api('/api/connectors/custom', { method: 'POST', body: { name: (target.title || r.host).slice(0, 60), url: r.url, auth_mode: 'none', registry_name: target.registry_name } }); toast(`${x.connector.name} connected — ${x.connector.tools.length} tools`); close(); go('#/settings/connectors'); }
      catch (err) { msg.replaceChildren(errLine(err)); b.disabled = false; b.textContent = 'Connect'; }
    } }, 'Connect');
    const signIn = h('button', { class: 'btn primary', onclick: async (e) => {
      const b = e.currentTarget; busy(b, 'Opening sign-in…');
      try { const x = await api('/api/mcp/oauth/start', { method: 'POST', body: { name: (target.title || r.host).slice(0, 60), ...(target.registry_name ? { registry_name: target.registry_name } : { url: r.url }) } }); location.assign(x.authorize_url); }
      catch (err) { msg.replaceChildren(errLine(err)); b.disabled = false; b.textContent = 'Sign in and connect'; }
    } }, 'Sign in and connect');
    const withToken = h('a', { class: 'btn primary', href: `#/settings/connectors-add?url=${encodeURIComponent(r.url)}&name=${encodeURIComponent((target.title || r.host).slice(0, 60))}${target.registry_name ? `&registry=${encodeURIComponent(target.registry_name)}` : ''}` }, 'Add with a token');
    box.replaceChildren(...[
      h('p', {}, h('b', {}, 'Address: '), h('code', {}, r.url)),
      r.listing ? h('p', { class: 'small' }, `Registry: ${r.listing.name} · published by ${r.listing.publisher?.label || 'unknown'} · not reviewed by Approx`) : h('p', { class: 'small' }, 'Not from the registry: you entered this address yourself.'),
      h('p', {}, h('b', {}, 'Sign-in: '), AUTH_TEXT[r.auth] || r.auth, r.auth === 'oauth' && r.issuer ? ` (${(() => { try { return new URL(r.issuer).host; } catch { return r.issuer; } })()})` : ''),
      r.tools ? label(`Tools (${r.tools.length})`) : h('p', { class: 'muted small' }, 'The tool list is shown after you sign in; you can set each tool’s permission then.'),
      r.tools ? h('ul', { class: 'cx-access mcp-tools' }, r.tools.slice(0, 40).map((x) => h('li', {}, h('strong', {}, x.name), x.destructive ? h('span', { class: 'cx-pill warn' }, 'can change or delete') : x.read_only ? h('span', { class: 'cx-pill ok' }, 'says read-only') : null, ` — ${x.description || ''}`))) : null,
      h('p', { class: 'st-warn' }, 'Every tool from this server asks for your approval before it runs. A server’s own “read-only” label is shown but not trusted.'),
      msg,
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: close }, 'Cancel'), r.auth === 'none' ? connectNone : r.auth === 'oauth' ? signIn : withToken),
    ].filter(Boolean));
  });
}

// ------------------------------------------------------------------ Voice and dictation (screens 26–30)
const VOICES = [['buttery', 'Buttery'], ['airy', 'Airy'], ['mellow', 'Mellow'], ['glassy', 'Glassy'], ['rounded', 'Rounded']];
function voice() {
  sub('Voice and dictation');
  const p = prefs();
  let cur = Math.max(0, VOICES.findIndex((v) => v[0] === (p.voice_style || 'buttery')));
  const dots = h('div', { class: 'vc-dots', 'aria-hidden': 'true' }, VOICES.map(() => h('i')));
  const track = h('div', { class: 'vc-track', role: 'listbox', 'aria-label': 'Voice' }, VOICES.map(([v, l], i) => h('button', { class: 'vc-card', role: 'option', 'data-i': String(i), 'aria-selected': String(i === cur),
    onclick: () => { if (i === cur) speak(`Hi, I’m Approx. This is the ${l} voice.`); else track.children[i].scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' }); } }, h('span', {}, l))));
  const mark = (i) => { [...track.children].forEach((c, k) => c.setAttribute('aria-selected', String(k === i))); [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i)); };
  let t;
  track.addEventListener('scroll', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const mid = track.scrollLeft + track.clientWidth / 2;
      let best = 0; let dist = Infinity;
      [...track.children].forEach((c, i) => { const d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid); if (d < dist) { dist = d; best = i; } });
      if (best !== cur) { cur = best; mark(cur); savePrefs({ voice_style: VOICES[cur][0] }).catch((e) => toast(e.message)); }
    }, 120);
  }, { passive: true });
  setMain(page('st-voice', label('Voice mode'), track, dots,
    group(selectRow({ title: 'Language', badge: 'Beta', value: p.voice_language || 'en', options: [['en', 'English'], ['ur', 'Urdu'], ['auto', 'Match the reply']], onPick: (v) => savePrefs({ voice_language: v }) })),
    group(selectRow({ title: 'Speed', value: p.voice_speed || 'normal', options: [['slow', 'Slow'], ['normal', 'Normal'], ['fast', 'Fast']], onPick: (v) => savePrefs({ voice_speed: v }) })),
    label('Dictation'),
    group(selectRow({ title: 'Language', value: p.dictation_language || 'auto', chevron: 'chevr', options: [['auto', 'Auto'], ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['ur-PK', 'Urdu']], onPick: (v) => savePrefs({ dictation_language: v }) })),
    group(row({ ic: 'shield', title: 'Privacy settings', href: '#/settings/privacy' }))));
  mark(cur);
  requestAnimationFrame(() => { const c = track.children[cur]; track.scrollLeft = c.offsetLeft - (track.clientWidth - c.offsetWidth) / 2; });
}


// ------------------------------------------------------------------ plugins (install from a file; no marketplace)
const PERM_TEXT = (q) => q === 'skills' ? 'Add skills that Approx can use in your chats' : q === 'commands' ? 'Add /commands you can run in chat'
  : q.startsWith('connector:') ? `Use your ${q.slice(10)} connector when you turn it on in a chat` : q;
const RISK = { high: ['High risk', 'warn'], medium: ['Review', 'warn'], low: ['Low risk', ''], none: ['Nothing flagged', 'ok'] };
const pickZip = () => new Promise((resolve) => {
  const inp = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });
  inp.addEventListener('change', () => { resolve(inp.files[0] || null); inp.remove(); }); document.body.append(inp); inp.click();
});
const sendZip = (path, file, method = 'POST') => api(path, { method, body: file, raw: true, headers: { 'Content-Type': 'application/zip' } });
function scriptList(scripts, full = false) {
  if (!scripts.length) return h('p', { class: 'muted' }, 'No scripts in this package.');
  return group(scripts.map((x) => h('div', { class: 'st-row pl-script' }, h('span', { class: 'st-text' },
    h('span', { class: 'st-title' }, x.path, ' ', h('span', { class: `cx-pill ${RISK[x.risk]?.[1] || ''}` }, RISK[x.risk]?.[0] || x.risk)),
    x.findings.length ? h('ul', { class: 'pl-findings' }, x.findings.map((f) => h('li', {}, `${f.line ? `Line ${f.line}: ` : ''}${f.label}`))) : null,
    full && x.source ? h('details', {}, h('summary', {}, 'View source'), h('pre', { class: 'pl-src' }, x.source)) : null))));
}
function pluginFailure(e) {
  const errs = e.body?.error?.errors || [];
  sheet('Package not accepted', (s) => s.append(...[h('p', {}, e.message), errs.length ? h('ul', { class: 'pl-findings' }, errs.map((x) => h('li', {}, x))) : null].filter(Boolean)));
}
async function installFlow(file) {
  let r; try { r = await sendZip('/api/plugins/inspect', file); } catch (e) { pluginFailure(e); return; }
  sheet(`Install ${r.manifest.name}?`, (s, close) => {
    s.append(...[h('p', { class: 'muted' }, `Version ${r.manifest.version}${r.manifest.author ? ` · by ${r.manifest.author}` : ''}. ${r.manifest.description}`),
      r.installed_version ? h('div', { class: 'alert' }, `Version ${r.installed_version} is already installed. Open it to update.`) : null,
      label('It asks to'), group(r.manifest.permissions.map((q) => row({ ic: 'shield', title: PERM_TEXT(q) }))),
      r.skills.length ? [label('Skills'), group(r.skills.map((x) => row({ ic: 'layers', title: x.name, sub: x.description })))] : null,
      r.commands.length ? [label('Commands'), group(r.commands.map((c) => row({ ic: 'codebr', title: `/${c.name}`, sub: c.description })))] : null,
      label('Scripts — inspected, never run'), scriptList(r.scripts),
      r.warnings.length ? h('div', { class: 'alert' }, h('strong', {}, 'Check before enabling: '), r.warnings.join(' ')) : null,
      h('p', { class: 'muted small' }, 'Installing stores the package switched off. Nothing in it is used until you review its permissions and enable it.'),
      h('div', { class: 'row' }, h('button', { class: 'btn grow', onclick: close }, 'Cancel'),
        r.installed_version ? null : h('button', { class: 'btn primary grow', onclick: async (ev) => {
          ev.currentTarget.disabled = true;
          try { const x = await sendZip('/api/plugins', file); close(); toast(`${x.plugin.name} installed (off)`); go(`#/settings/plugin?id=${x.plugin.id}`); } catch (e) { close(); pluginFailure(e); }
        } }, 'Install'))].flat().filter(Boolean));
  });
}
async function plugins() {
  sub('Plugins');
  const list = h('div', {}, skel(2));
  const install = async () => { const f = await pickZip(); if (f) installFlow(f); };
  setMain(page('pl-page',
    h('p', { class: 'muted' }, 'Plugins add skills and /commands to Approx. Install a package file (.zip with approx-plugin.json) that you trust. There is no public plugin marketplace.'),
    h('button', { class: 'btn primary', onclick: install }, icon('upload'), ' Install from file'), list));
  try {
    const r = await api('/api/plugins');
    list.replaceChildren(r.plugins.length ? group(r.plugins.map((x) => row({ ic: 'blocks', title: `${x.name} ${x.version}`, sub: x.description,
      right: h('span', { class: `cx-pill ${x.enabled ? 'ok' : ''}` }, x.enabled ? 'On' : 'Off'), href: `#/settings/plugin?id=${x.id}` })))
      : h('p', { class: 'muted' }, 'No plugins installed.'));
  } catch (e) { list.replaceChildren(h('div', { class: 'alert' }, e.message, ' ', h('button', { class: 'btn', onclick: plugins }, 'Retry'))); }
}
async function pluginDetail() {
  sub('Plugin', '#/settings/plugins');
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('id');
  setMain(page('pl-page', skel(3)));
  let x; try { x = (await api(`/api/plugins/${encodeURIComponent(id)}`)).plugin; } catch (e) { setMain(page('pl-page', h('div', { class: 'alert' }, e.message))); return; }
  setHeaderTitle(x.name);
  const refresh = () => pluginDetail();
  const enable = async () => {
    const ok = await confirmDialog(`Enable ${x.name}?`, `${x.name} will be allowed to: ${x.permissions.map(PERM_TEXT).join('; ')}.`, 'Enable');
    if (!ok) return;
    try { await api(`/api/plugins/${x.id}/enable`, { method: 'POST', body: { accept_permissions: x.permissions } }); toast(`${x.name} enabled`); refresh(); } catch (e) { toast(e.message); }
  };
  const disable = async () => { try { await api(`/api/plugins/${x.id}/disable`, { method: 'POST' }); toast(`${x.name} disabled`); refresh(); } catch (e) { toast(e.message); } };
  const update = async () => {
    const f = await pickZip(); if (!f) return;
    try { const r = await sendZip(`/api/plugins/${x.id}/package`, f, 'PUT'); toast(r.needs_approval ? `Updated to ${r.plugin.version}. It asks for new permissions, so it was switched off — review and enable it again.` : `Updated to ${r.plugin.version}`); refresh(); } catch (e) { pluginFailure(e); }
  };
  const remove = async () => {
    if (!await confirmDialog(`Remove ${x.name}?`, 'Its skills and commands are removed from your account.', 'Remove', true)) return;
    try { await api(`/api/plugins/${x.id}`, { method: 'DELETE' }); toast(`${x.name} removed`); go('#/settings/plugins'); } catch (e) { toast(e.message); }
  };
  setMain(page('pl-page pl-detail',
    h('div', { class: 'cx-head' }, h('div', { class: 'grow' }, h('h2', {}, x.name), h('p', { class: 'muted' }, `Version ${x.version}${x.author ? ` · by ${x.author}` : ''}`)),
      h('span', { class: `cx-pill ${x.enabled ? 'ok' : ''}` }, x.enabled ? 'On' : 'Off')),
    h('p', {}, x.description),
    h('div', { class: 'row wrap pl-actions' }, x.enabled ? h('button', { class: 'btn', onclick: disable }, 'Disable') : h('button', { class: 'btn primary', onclick: enable }, 'Review and enable'),
      h('button', { class: 'btn', onclick: update }, 'Update from file'), h('button', { class: 'btn danger', onclick: remove }, 'Remove')),
    label('Permissions'), group(x.permissions.map((q) => row({ ic: 'shield', title: PERM_TEXT(q) }))),
    x.skills.length ? [label('Skills'), group(x.skills.map((sk) => row({ ic: 'layers', title: sk.name, sub: sk.description })))] : null,
    x.commands.length ? [label('Commands'), group(x.commands.map((c) => row({ ic: 'codebr', title: `/${c.name}`, sub: c.description })))] : null,
    label('Scripts — inspected, never run'), scriptList(x.scripts, true),
    x.warnings.length ? h('div', { class: 'alert' }, x.warnings.join(' ')) : null));
}

// ------------------------------------------------------------------ router

// Same ids as backend/src/engine.js MEMORY_APPS.
const MEMORY_APPS = [['chat', 'Chat', 'chat', 'Your everyday chats'], ['projects', 'Projects', 'folder', 'Chats inside your projects'],
  ['code', 'Approx Code', 'codebr', 'Code sessions'], ['agents', 'Agents', 'bot', 'Agents you create'],
  ['voice_rooms', 'Voice rooms', 'waveform', 'The assistant in voice rooms'], ['meet', 'Meet agent', 'meet', 'The assistant in Google Meet calls']];
// ------------------------------------------------------------------ Personalization: instructions + memory
async function personalization() {
  sub('Personalization');
  const st = state.settings || {};
  const instr = h('textarea', { class: 'input st-instr', rows: '4', maxlength: '1500', placeholder: 'How you’d like Approx to respond — e.g. “Keep answers short and use bullet points.”', 'aria-label': 'How you’d like Approx to respond' });
  instr.value = st.personalization || '';
  const count = h('span', { class: 'muted small' }, `${instr.value.length}/1500`);
  instr.addEventListener('input', () => { count.textContent = `${instr.value.length}/1500`; });
  const saveBtn = h('button', { class: 'btn primary', onclick: async () => { saveBtn.disabled = true; try { await saveSettings({ personalization: instr.value.trim() }); toast('Instructions saved'); } catch (e) { toast(e.message); } finally { saveBtn.disabled = false; } } }, 'Save');
  const memList = h('div', { class: 'list' }, skel(2));
  const add = h('input', { class: 'input', maxlength: '500', placeholder: 'Add something for Approx to remember', 'aria-label': 'New memory' });
  const loadMem = async () => {
    try {
      const r = await api('/api/memory');
      memList.replaceChildren(...(r.memories.length ? r.memories.map((m) => h('div', { class: 'list-item' }, h('span', { class: 'grow' }, m.content),
        h('button', { class: 'icon-btn', 'aria-label': 'Forget this', title: 'Forget this', onclick: async () => { await api(`/api/memory/${m.id}`, { method: 'DELETE' }); toast('Forgotten'); loadMem(); } }, icon('trash'))))
        : [h('p', { class: 'muted small pad' }, 'Nothing saved yet. Ask Approx to remember something, or add it here.')]));
    } catch (e) { memList.replaceChildren(errLine(e)); }
  };
  setMain(page('st-personal',
    label('Instructions'),
    group(h('div', { class: 'st-row st-row-col' }, instr, h('div', { class: 'row st-instr-foot' }, count, saveBtn))),
    h('p', { class: 'st-help' }, 'Your instructions apply to every new reply, in all chats.'),
    label('Memory'),
    group(row({ ic: 'brain', title: 'Use memory', sub: 'Approx remembers details you ask it to and uses them in replies', right: toggle(!!st.memory_enabled, (v) => saveSettings({ memory_enabled: v }), 'Use memory') }),
      row({ ic: 'list', title: 'Summarise older messages', sub: 'In long chats, older messages that no longer fit are kept as a short summary written by the model. Each summary counts as one request in your usage.', right: toggle(prefs().summarize_old_turns !== false, (v) => savePrefs({ summarize_old_turns: v }), 'Summarise older messages') }),
      row({ ic: 'search', title: 'Search and reference chats', sub: 'Allow Approx to look in your own earlier chats for relevant details. Works while memory is on.', right: toggle(prefs().memory_search_chats !== false, (v) => savePrefs({ memory_search_chats: v }), 'Search and reference chats') }),
      row({ ic: 'lock', title: 'Include sensitive topics in memory', sub: 'Allow Approx to save details about sensitive topics, like health or religious beliefs, when you ask it to remember them.', right: toggle(prefs().memory_sensitive !== false, (v) => savePrefs({ memory_sensitive: v }), 'Include sensitive topics in memory') })),
    label('Apps with memory'),
    group(...MEMORY_APPS.map(([id, name, ic, sub]) => row({ ic, title: name, sub, right: toggle(!(prefs().memory_apps_off || []).includes(id), (v) => {
      const off = new Set(prefs().memory_apps_off || []); v ? off.delete(id) : off.add(id); return savePrefs({ memory_apps_off: [...off] });
    }, `${name} uses memory`) }))),
    h('p', { class: 'st-help' }, 'An app that is switched off does not see your saved memories and does not save new ones. Use memory must be on for any app to use it.'),
    label('Saved memories'),
    group(memList, h('div', { class: 'st-row' }, add, h('button', { class: 'btn', onclick: async () => { const t = add.value.trim(); if (!t) return; try { await api('/api/memory', { method: 'POST', body: { content: t } }); add.value = ''; toast('Saved'); loadMem(); } catch (e) { toast(e.message); } } }, 'Add')))));
  loadMem();
}

export const SETTINGS_X = {
  personalization, character: characterSettings, helpers: helpersSettings,
  profile, billing, usage, notifications, reflect: () => reflect(), time: timeFocus, privacy, sharing, capabilities, code: codeSettings,
  connectors, 'connectors-add': addConnector, 'connectors-browse': () => browseConnectors(), 'mcp-universe': mcpUniverse, connector: connectorDetail, voice, plugins, plugin: pluginDetail,
};
