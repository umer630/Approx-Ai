// Settings, rebuilt from the reference screens 9–33 (Approx green / white / black). Every control is wired to the
// server (settings, prefs, profile, connectors, usage, notifications) or to a real device capability (speech, share).
// Interaction rule: the control changes at once (optimistic), the server call follows; a failure reverts it and says so.
import { api, cached, invalidate, upload } from './api.js';
import { h, icon, toast, sheet, confirmDialog, fmtTime } from './ui.js';
import { state, go, setMain, setHeaderTitle, setHeaderActions, setHeaderBack, applyTheme, applyPrefs, refreshAvatar, avatarContent, signOutLocal, speak } from './app.js';

// ------------------------------------------------------------------ building blocks
const label = (t) => h('div', { class: 'st-label' }, t);
const group = (...rows) => h('div', { class: 'st-group' }, ...rows.flat().filter(Boolean));
function row({ ic, title, sub, right, href, onclick, danger, cls = '' }) {
  const body = [ic ? h('span', { class: 'st-ic', 'aria-hidden': 'true' }, icon(ic)) : null,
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
const PLAN_TOP = ['max', 'team', 'enterprise', 'unlimited'];
export function settingsHome() {
  setHeaderTitle('Settings');
  setHeaderActions(h('button', { class: 'icon-btn', 'aria-label': 'About Approx', title: 'About Approx', onclick: (e) => infoMenu(e.currentTarget) }, icon('info')));
  const u = state.user; const p = prefs();
  const planName = (u.plan || 'free').replace(/^\w/, (c) => c.toUpperCase());
  const tabRow = selectRow({ ic: 'tab', title: 'Default tab', value: p.default_tab || 'chat', chevron: 'chevron',
    options: [['chat', 'Chat'], ['projects', 'Projects'], ['code', 'Code'], ['artifacts', 'Artifacts']], onPick: (v) => savePrefs({ default_tab: v }) });
  stackValue(tabRow);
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
  setMain(page('st-home',
    h('button', { class: 'st-account', onclick: (e) => popover(e.currentTarget, [{ static: true, label: u.email }, '-', { ic: 'user', label: 'Profile', href: '#/settings/profile' }, { ic: 'logout', label: 'Sign out', onclick: signOut }], { align: 'right' }) },
      h('span', { class: 'grow st-email' }, u.email), h('span', { class: 'plan-pill' }, planName), icon('chevron')),
    PLAN_TOP.includes(u.plan) ? null : h('div', { class: 'st-upgrade' }, h('b', {}, 'Want more Approx?'), h('p', {}, 'Upgrade for more usage and capabilities.'),
      h('a', { class: 'pill-dark', href: '#/settings/billing' }, 'Upgrade')),
    label('Account'),
    group(row({ ic: 'user', title: 'Profile', href: '#/settings/profile' }), row({ ic: 'card', title: 'Billing', right: h('span', { class: 'st-value' }, planName), href: '#/settings/billing' }),
      row({ ic: 'gauge', title: 'Usage', href: '#/settings/usage' }), row({ ic: 'bell', title: 'Notifications', href: '#/settings/notifications' }),
      row({ ic: 'sunrise', title: 'Reflect', href: '#/settings/reflect' }), row({ ic: 'moonclock', title: 'Time and focus', href: '#/settings/time' }),
      row({ ic: 'shield', title: 'Privacy', href: '#/settings/privacy' }), row({ ic: 'upload', title: 'Sharing', href: '#/settings/sharing' })),
    label('App'),
    group(row({ ic: 'sliders', title: 'Capabilities', href: '#/settings/capabilities' }), row({ ic: 'codebr', title: 'Approx Code', href: '#/settings/code' }),
      row({ ic: 'blocks', title: 'Connectors', href: '#/settings/connectors' }), row({ ic: 'waveform', title: 'Voice and dictation', href: '#/settings/voice' }),
      tabRow, row({ ic: 'vibrate', title: 'Haptic feedback', right: toggle(p.haptic !== false, (v) => savePrefs({ haptic: v }), 'Haptic feedback') })),
    label('Agents'),
    group(row({ ic: 'bot', title: 'Agents', sub: 'Create and manage your agents', href: '#/settings/agents' })),
    label('Integrations'),
    group(row({ ic: 'meet', title: 'Google Meet', sub: 'Meeting details, participants and transcripts', href: '#/settings/meet' })),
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

// ------------------------------------------------------------------ Reflect (screen 16)
function reflect(range = 'month', refresh = false) {
  sub('Reflect');
  const RANGES = [['week', 'Past week'], ['month', 'Past month'], ['year', 'Past year']];
  setHeaderActions(h('button', { class: 'st-range', onclick: (e) => popover(e.currentTarget, RANGES.map(([v, l]) => ({ label: l, checked: v === range, onclick: () => reflect(v) }))) },
    RANGES.find((x) => x[0] === range)[1], icon('chevron')),
  h('button', { class: 'icon-btn', 'aria-label': 'Refresh', onclick: () => reflect(range, true) }, icon('refresh')));
  const body = h('div', { class: 'st-reflect-wait' }, reflectArt(), h('p', { class: 'st-reflect-title' }, 'Surfacing themes and patterns…'), h('p', { class: 'st-help' }, 'This should only take a minute or so.'));
  setMain(page('st-reflect', body));
  api(`/api/reflect?range=${range}${refresh ? '&refresh=1' : ''}`).then((r) => {
    if (!r.themes.length) { body.replaceChildren(reflectArt(), h('p', { class: 'st-reflect-title' }, r.note || 'No themes yet.'), h('p', { class: 'st-help' }, `${r.chats_considered} conversation${r.chats_considered === 1 ? '' : 's'} in this period.`)); return; }
    body.className = 'st-reflect-done';
    body.replaceChildren(h('p', { class: 'st-help' }, `From ${r.chats_considered} conversations · ${RANGES.find((x) => x[0] === range)[1].toLowerCase()}`),
      ...r.themes.map((t) => h('div', { class: 'st-group st-theme' }, h('b', {}, t.title), h('p', {}, t.summary))));
  }).catch((e) => body.replaceChildren(errLine(e)));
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
  const status = (k) => { const [t, c] = STATUS[st[k]?.status] || STATUS.not_verified; return h('span', { class: `st-status ${c}` }, t); };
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
    params.get('connector_error') ? h('div', { class: 'alert error' }, `The connection did not complete (${params.get('connector_error')}). Please try again.`) : null,
    group(row({ ic: 'blocks', title: 'Connector discovery', sub: 'Approx will help you find available connectors in your directory.', right: toggle(p.connector_discovery !== false, (v) => savePrefs({ connector_discovery: v }), 'Connector discovery') })),
    notif !== 'unsupported' ? label('On this device') : null,
    notif !== 'unsupported' ? group(row({ ic: 'bell', title: 'Notifications', sub: notif === 'denied' ? 'Blocked in your browser settings. Allow notifications for this site there.' : 'Show Approx notifications on this device.', right: notifRight })) : null,
    list));
  try {
    const r = await api('/api/connectors');
    const connected = r.directory.filter((c) => c.status === 'connected');
    const rows = [...connected.map((c) => row({ title: c.name, ic: c.icon || 'link', right: h('span', { class: 'count-pill' }, '✓'), onclick: () => connectorSheet(c, connectors) })),
      ...r.custom.map((c) => row({ title: c.name, ic: 'blocks', sub: c.host, right: h('span', { class: 'count-pill' }, c.tools.length > 99 ? '99+' : String(c.tools.length)), onclick: () => customSheet(c, connectors) }))];
    list.replaceChildren(rows.length ? group(...rows) : h('p', { class: 'st-help' }, 'No connectors yet. Use + to browse connectors or add your own MCP server.'),
      h('p', { class: 'st-help' }, 'Connectors are used only in conversations where you turn them on (chat menu → Connectors). Sign-in tokens stay on the server, encrypted.'));
  } catch (e) { list.replaceChildren(errLine(e)); }
}
// Per-tool permission levels: Always allow / Needs approval / Blocked (enforced on the server for every chat).
const LEVELS = [['always', 'Always allow'], ['ask', 'Needs approval'], ['blocked', 'Blocked']];
function toolLevels(key, tools) {
  const box = h('div', { class: 'list tool-levels' }, h('p', { class: 'muted small' }, 'Loading tool permissions…'));
  api('/api/tool-permissions').then((r) => {
    const cur = new Map(r.levels.filter((x) => x.connector_key === key).map((x) => [x.tool, x.level]));
    box.replaceChildren(...tools.map((t) => {
      const sel = h('select', { class: 'st-input tool-level', 'aria-label': `Permission for ${t.name}` }, LEVELS.map(([v, l]) => h('option', { value: v, selected: (cur.get(t.name) || 'always') === v || undefined }, l)));
      sel.addEventListener('change', async () => {
        const prev = cur.get(t.name) || 'always';
        try { await api('/api/tool-permissions', { method: 'PUT', body: { connector_key: key, tool: t.name, level: sel.value } }); cur.set(t.name, sel.value); toast(`${t.name}: ${LEVELS.find((x) => x[0] === sel.value)[1]}`); }
        catch (e) { sel.value = prev; toast(e.message); }
      });
      return h('div', { class: 'list-item static' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, t.name), h('div', { class: 'sub' }, t.description || '')), sel);
    }));
  }).catch((e) => box.replaceChildren(errLine(e)));
  return [h('h3', { class: 'tool-levels-h' }, 'Tool permissions'), h('p', { class: 'muted small' }, 'Always allow: runs when needed. Needs approval: Approx asks you first, every time. Blocked: never used.'), box];
}
function connectorSheet(c, reload) {
  sheet(c.name, (s, close) => s.append(h('p', {}, c.description), h('p', { class: 'muted' }, `Connected${c.account_label ? ` as ${c.account_label}` : ''}.`),
    ...(c.tools?.length ? toolLevels(c.id, c.tools) : []),
    h('button', { class: 'btn danger block', onclick: async () => { if (await confirmDialog(`Disconnect ${c.name}?`, 'Approx will no longer have access. You can connect again any time.', 'Disconnect', true)) { await api(`/api/connectors/${c.id}`, { method: 'DELETE' }); close(); reload(); } } }, 'Disconnect')));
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
      const r = await api('/api/connectors/custom', { method: 'POST', body: { name: name.value.trim(), url: url.value.trim(), auth_mode: mode.value, token: token.value, headers: hs } });
      toast(`${r.connector.name} connected — ${r.connector.tools.length} tools`); go('#/settings/connectors');
    } catch (e) { msg.replaceChildren(errLine(e)); go2.disabled = false; go2.textContent = 'Continue'; }
  } }, 'Continue');
  const sync = () => { go2.disabled = !(name.value.trim() && url.value.trim()); };
  name.addEventListener('input', sync); url.addEventListener('input', sync);
  setMain(page('st-add',
    h('p', { class: 'st-signed' }, `Signed in as ${state.user.email}`),
    name, h('p', { class: 'st-help' }, 'Shown in the connectors list.'),
    url, h('p', { class: 'st-help' }, 'The HTTPS address where the server accepts MCP requests, for example https://mcp.example.com/mcp.'),
    h('details', { class: 'st-adv' }, h('summary', {}, 'Authentication (optional)'), mode, token, headers),
    h('p', { class: 'st-warn' }, 'Only use connectors from developers you trust. Approx Technology does not control which tools developers make available and cannot verify that they will work as intended or that they won’t change.'),
    msg, go2));
  name.focus();
}

// ------------------------------------------------------------------ Browse connectors (screen 25)
const CATS = { 'google-drive': 'Productivity', gmail: 'Communication', 'google-calendar': 'Productivity', github: 'Development', slack: 'Communication' };
async function browseConnectors(cat = 'All') {
  sub('Browse connectors', '#/settings/connectors');
  const q = h('input', { class: 'st-search', type: 'search', placeholder: 'Search connectors', 'aria-label': 'Search connectors' });
  const chips = h('div', { class: 'st-chips', role: 'tablist' }, ['All', 'Productivity', 'Development', 'Communication'].map((c) => h('button', { role: 'tab', 'aria-selected': String(c === cat), class: 'st-chip', onclick: () => browseConnectors(c) }, c)));
  const list = h('div', {}, skel(4));
  setMain(page('st-browse', h('div', { class: 'st-search-wrap' }, icon('search'), q), chips, list));
  let all = [];
  const draw = () => {
    const t = q.value.trim().toLowerCase();
    const items = all.filter((c) => (cat === 'All' || CATS[c.id] === cat) && (!t || `${c.name} ${c.description}`.toLowerCase().includes(t)));
    list.replaceChildren(items.length ? group(...items.map((c) => row({ ic: c.icon || 'link', title: [c.name, h('span', { class: 'st-verified', title: 'Approx directory' }, icon('checkbadge'))],
      sub: [c.description, h('br'), h('span', { class: c.status === 'connected' ? 'st-status ok' : 'st-status off' }, c.status === 'connected' ? 'Connected' : c.status === 'available' ? 'Available' : 'Needs server setup')],
      right: icon('chevr'), onclick: (e) => connectFlow(c, e.currentTarget) }))) : h('p', { class: 'st-help' }, 'No connector matches.'));
  };
  q.addEventListener('input', draw);
  try { all = (await api('/api/connectors')).directory; draw(); } catch (e) { list.replaceChildren(errLine(e)); }
}
async function connectFlow(c, el) {
  if (c.status === 'connected') return connectorSheet(c, () => browseConnectors());
  if (c.status !== 'available') return sheet(c.name, (s) => s.append(h('p', {}, c.description), h('p', { class: 'muted' }, 'This connector needs server setup: an administrator must add its sign-in app to the Approx server before it can be connected.')));
  const st = el.querySelector('.st-status'); if (st) st.textContent = 'Connecting…';
  try { const x = await api(`/api/connectors/${c.id}/connect`, { method: 'POST' }); if (st) st.textContent = 'Opening sign-in…'; location.href = x.authorize_url; }
  catch (e) { toast(e.message); if (st) st.textContent = 'Available'; }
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

// ------------------------------------------------------------------ router
export const SETTINGS_X = {
  profile, billing, usage, notifications, reflect: () => reflect(), time: timeFocus, privacy, sharing, capabilities, code: codeSettings,
  connectors, 'connectors-add': addConnector, 'connectors-browse': () => browseConnectors(), voice,
};
