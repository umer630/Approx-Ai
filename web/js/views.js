import { api, upload, setCsrf } from './api.js';
import { h, icon, toast, sheet, confirmDialog, promptDialog, fmtTime, fmtBytes } from './ui.js';
import { markdown } from './md.js';
import { state, go, setMain, hideComposer, refreshUsage, newChat } from './app.js';

const modelName = (id) => state.models.find((m) => m.id === id)?.name || id;
const back = (hash, label) => h('a', { href: hash, class: 'row small', }, icon('back'), label);

// ================= HISTORY =================
export function openHistory() {
  sheet('History', (s, close) => {
    let view = 'active';
    const q = h('input', { class: 'input', type: 'search', placeholder: 'Search conversations', 'aria-label': 'Search conversations' });
    const list = h('div', { class: 'list' });
    const tabs = h('div', { class: 'tabs', role: 'tablist' });
    const load = async () => {
      list.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
      try {
        const r = await api(`/api/chats?view=${view}&q=${encodeURIComponent(q.value)}`);
        if (!r.chats.length) return list.replaceChildren(h('p', { class: 'muted' }, view === 'trash' ? 'Trash is empty.' : 'No conversations yet.'));
        const groups = {};
        const day = 86400000; const now = Date.now();
        for (const c of r.chats) {
          const age = now - c.updated_at;
          const g = age < day ? 'Today' : age < 7 * day ? 'Previous 7 days' : age < 30 * day ? 'Previous 30 days' : 'Older';
          (groups[g] ||= []).push(c);
        }
        list.replaceChildren(...Object.entries(groups).flatMap(([g, chats]) => [h('h3', {}, g), ...chats.map((c) => chatRow(c))]));
      } catch (e) { list.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
    };
    const chatRow = (c) => h('div', { class: 'list-item' },
      h('button', { class: 'grow list-open', onclick: () => { if (view !== 'trash') { close(); go(`#/c/${c.id}`); } }, 'aria-label': `Open ${c.title}` },
        h('div', { class: 'title' }, c.title), h('div', { class: 'sub' }, `${modelName(c.model_id)} · ${c.mode === 'high' ? 'High' : 'Medium'} · ${fmtTime(c.updated_at)}${c.is_fab ? ' · FAB (never trained)' : ''}`)),
      view === 'trash'
        ? [h('button', { class: 'icon-btn', title: 'Restore', 'aria-label': 'Restore', onclick: async () => { await api(`/api/chats/${c.id}`, { method: 'PATCH', body: { restore: true } }); load(); } }, icon('restore')),
          h('button', { class: 'icon-btn', title: 'Delete forever', 'aria-label': 'Delete forever', onclick: async () => { if (await confirmDialog('Delete forever?', 'This permanently deletes the conversation.', 'Delete', true)) { await api(`/api/chats/${c.id}?purge=1`, { method: 'DELETE' }); load(); } } }, icon('trash'))]
        : [h('button', { class: 'icon-btn', title: 'Rename', 'aria-label': 'Rename', onclick: async () => { const t = await promptDialog('Rename chat', 'Title', c.title); if (t) { await api(`/api/chats/${c.id}`, { method: 'PATCH', body: { title: t } }); load(); } } }, icon('edit')),
          h('button', { class: 'icon-btn', title: view === 'archived' ? 'Unarchive' : 'Archive', 'aria-label': 'Archive', onclick: async () => { await api(`/api/chats/${c.id}`, { method: 'PATCH', body: { archived: view !== 'archived' } }); toast(view === 'archived' ? 'Unarchived' : 'Archived'); load(); } }, icon('archive')),
          h('button', { class: 'icon-btn', title: 'Move to trash', 'aria-label': 'Delete', onclick: async () => { await api(`/api/chats/${c.id}`, { method: 'DELETE' }); if (state.chat?.id === c.id) newChat(); toast('Moved to trash'); load(); } }, icon('trash'))]);
    for (const [k, label] of [['active', 'Recent'], ['archived', 'Archived'], ['trash', 'Trash']]) {
      tabs.append(h('button', { role: 'tab', 'aria-selected': String(k === view), onclick: (e) => { view = k; for (const b of tabs.children) b.setAttribute('aria-selected', String(b === e.currentTarget)); load(); } }, label));
    }
    let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 250); });
    s.append(q, tabs, list);
    load();
  });
}

// ================= SETTINGS =================
const SECTIONS = [
  ['account', 'Account & profile'], ['security', 'Security & password'], ['email', 'Email'], ['notifications', 'Notifications'],
  ['privacy', 'Privacy & data controls'], ['memory', 'Memory'], ['personalization', 'Personalization'], ['models', 'Model preferences'],
  ['usage', 'Usage & quota'], ['subscription', 'Subscription'], ['api', 'API'], ['tools', 'Connected tools'], ['delete', 'Delete account'],
];
export function openSettings(section) {
  sheet('Settings', (s, close) => {
    const body = h('div');
    const nav = h('div', { class: 'list' }, SECTIONS.map(([k, label]) => h('button', { class: 'list-item', onclick: () => show(k) }, h('span', { class: 'grow' }, label), icon('chevron'))),
      h('button', { class: 'list-item', onclick: async () => { await api('/api/auth/logout', { method: 'POST' }); state.user = null; setCsrf(''); close(); go('#/login'); } }, h('span', { class: 'grow' }, 'Log out')));
    const show = async (k) => {
      body.replaceChildren(h('button', { class: 'btn', onclick: () => body.replaceChildren(nav) }, icon('back'), 'All settings'), h('h3', {}, SECTIONS.find((x) => x[0] === k)[1]));
      try { await SETTINGS[k](body, close); } catch (e) { body.append(h('div', { class: 'alert error' }, e.message)); }
    };
    s.append(body);
    if (section) show(section); else body.replaceChildren(nav);
  });
}

async function saveSettings(patch) {
  const r = await api('/api/settings', { method: 'PATCH', body: patch });
  state.settings = { ...state.settings, ...patch };
  toast('Saved'); return r;
}
function toggle(label, desc, checked, onChange) {
  const inp = h('input', { type: 'checkbox', role: 'switch', checked, 'aria-label': label });
  inp.addEventListener('change', () => onChange(inp.checked).catch((e) => { toast(e.message); inp.checked = !inp.checked; }));
  return h('label', { class: 'switch' }, h('div', {}, h('div', {}, label), desc ? h('div', { class: 'small muted' }, desc) : null), inp);
}
function form(fields, submitLabel, onSubmit) {
  const msg = h('div', { class: 'hidden', role: 'alert' });
  const inputs = {};
  const f = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    try { const r = await onSubmit(Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]))); msg.className = 'alert ok'; msg.textContent = r || 'Saved'; f.reset(); }
    catch (err) { msg.className = 'alert error'; msg.textContent = err.message; }
  } }, fields.map(([k, label, type = 'text', extra = {}]) => { inputs[k] = h(type === 'textarea' ? 'textarea' : 'input', { class: 'input', type, id: `f-${k}`, ...extra }); return h('div', { class: 'field' }, h('label', { for: `f-${k}` }, label), inputs[k]); }),
  msg, h('button', { class: 'btn primary', type: 'submit' }, submitLabel));
  return f;
}

export const SETTINGS = {
  async account(b) {
    const r = await api('/api/settings');
    const name = h('input', { class: 'input', value: r.user.display_name, maxlength: '80', id: 'dn' });
    const lang = h('select', { class: 'input', id: 'lang' }, [['auto', 'Automatic'], ['en', 'English'], ['ur', 'اردو (Urdu)'], ['roman-ur', 'Roman Urdu']].map(([v, l]) => h('option', { value: v, selected: r.user.language === v }, l)));
    b.append(h('div', { class: 'card' }, h('div', {}, r.user.email), h('div', { class: 'small muted' }, `${r.user.email_verified ? 'Verified' : 'Not verified'} · Plan: ${r.user.plan} · Role: ${r.user.role} · Member since ${new Date(r.user.created_at).toLocaleDateString()}`),
      !r.user.email_verified ? h('a', { href: '#/verify' }, 'Verify email') : null),
    h('div', { class: 'field' }, h('label', { for: 'dn' }, 'Display name'), name), h('div', { class: 'field' }, h('label', { for: 'lang' }, 'Preferred language'), lang),
    h('div', { class: 'field' }, h('label', {}, 'Theme'), h('select', { class: 'input', onchange: (e) => { document.documentElement.dataset.theme = e.target.value === 'light' ? 'light' : 'dark'; saveSettings({ theme: e.target.value }); } },
      ['dark', 'light'].map((t) => h('option', { value: t, selected: state.settings.theme === t }, t[0].toUpperCase() + t.slice(1))))),
    h('button', { class: 'btn primary', onclick: async () => { await saveSettings({ display_name: name.value, language: lang.value }); state.user.display_name = name.value; } }, 'Save profile'));
  },
  async security(b) {
    b.append(form([['current_password', 'Current password', 'password', { autocomplete: 'current-password' }], ['new_password', 'New password', 'password', { autocomplete: 'new-password' }]], 'Change password',
      async (v) => { await api('/api/auth/change-password', { method: 'POST', body: v }); return 'Password changed. Other sessions were signed out.'; }));
    const r = await api('/api/auth/sessions');
    b.append(h('h3', {}, 'Active sessions'), h('div', { class: 'list' }, r.sessions.map((x) => h('div', { class: 'list-item' },
      h('div', { class: 'grow' }, h('div', { class: 'title' }, `${x.client === 'mobile' ? 'Android app' : 'Web'}${x.current ? ' (this device)' : ''}`), h('div', { class: 'sub' }, `${(x.user_agent || '').slice(0, 60)} · last active ${fmtTime(x.last_seen_at)}`)),
      !x.current ? h('button', { class: 'btn', onclick: async (e) => { await api(`/api/auth/sessions/${x.id}`, { method: 'DELETE' }); e.target.closest('.list-item').remove(); } }, 'Revoke') : null))),
    h('button', { class: 'btn', onclick: async () => { await api('/api/auth/sessions/revoke-others', { method: 'POST' }); toast('Signed out everywhere else'); } }, 'Sign out all other sessions'));
  },
  async email(b) {
    b.append(h('p', { class: 'muted small' }, `Current: ${state.user.email}. A confirmation link will be sent to the new address.`),
      form([['new_email', 'New email', 'email'], ['password', 'Current password', 'password', { autocomplete: 'current-password' }]], 'Change email',
        async (v) => { await api('/api/auth/change-email', { method: 'POST', body: v }); return 'Check the new inbox to confirm.'; }));
  },
  async notifications(b) {
    b.append(toggle('Security & account emails', 'Password changes, new access grants.', state.settings.notifications_email, (v) => saveSettings({ notifications_email: v })));
    const r = await api('/api/notifications');
    b.append(h('h3', {}, 'Inbox'), r.notifications.length ? h('div', { class: 'list' }, r.notifications.map((n) => h('div', { class: 'list-item' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, n.title), h('div', { class: 'sub' }, `${n.body} · ${fmtTime(n.created_at)}`))))) : h('p', { class: 'muted' }, 'No notifications.'));
  },
  async privacy(b) {
    b.append(
      toggle('Help improve Nick, Hike & Sona', 'Allow conversations you mark as eligible to be used for model adaptation after PII removal, quality and safety filtering. FAB conversations are never used. Off by default.',
        state.settings.training_opt_in, async (v) => { await saveSettings({ training_opt_in: v }); }),
      h('p', { class: 'small muted' }, 'Withdrawing consent immediately removes all your conversations from future training exports.'),
      h('button', { class: 'btn', onclick: () => { location.href = '/api/account/export'; } }, 'Export my data (JSON)'));
  },
  async memory(b) {
    const r = await api('/api/memory');
    const list = h('div', { class: 'list' });
    const draw = (mems) => list.replaceChildren(...(mems.length ? mems.map((m) => h('div', { class: 'list-item' }, h('div', { class: 'grow' }, h('div', {}, m.content), h('div', { class: 'sub' }, `${m.source} · ${fmtTime(m.updated_at)}`)),
      h('button', { class: 'icon-btn', 'aria-label': 'Edit memory', onclick: async () => { const t = await promptDialog('Edit memory', 'Memory', m.content); if (t) { await api(`/api/memory/${m.id}`, { method: 'PATCH', body: { content: t } }); reload(); } } }, icon('edit')),
      h('button', { class: 'icon-btn', 'aria-label': 'Delete memory', onclick: async () => { await api(`/api/memory/${m.id}`, { method: 'DELETE' }); reload(); } }, icon('trash')))) : [h('p', { class: 'muted' }, 'No memories saved. Say “remember that …” in a chat, or add one below.')]));
    const reload = async () => draw((await api('/api/memory')).memories);
    const add = h('input', { class: 'input', placeholder: 'e.g. I prefer answers in Roman Urdu', maxlength: '500' });
    b.append(toggle('Memory enabled', 'Approx AI uses saved memories in Nick, Hike and Sona chats. Never shared with other users; never used by FAB.', r.enabled, (v) => saveSettings({ memory_enabled: v })),
      h('div', { class: 'row' }, add, h('button', { class: 'btn', onclick: async () => { if (!add.value.trim()) return; await api('/api/memory', { method: 'POST', body: { content: add.value } }); add.value = ''; reload(); } }, 'Add')),
      list, h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog('Clear all memory?', 'This deletes every saved memory.', 'Clear', true)) { await api('/api/memory', { method: 'DELETE' }); reload(); } } }, 'Clear all memory'));
    draw(r.memories);
  },
  async personalization(b) {
    const ta = h('textarea', { class: 'input', rows: '5', maxlength: '1500', placeholder: 'How should Approx AI respond? e.g. “Keep answers short. Use metric units. I am a medical student.”' });
    ta.value = state.settings.personalization || '';
    b.append(ta, h('button', { class: 'btn primary', onclick: () => saveSettings({ personalization: ta.value }) }, 'Save'));
  },
  async models(b) {
    const sel = h('select', { class: 'input' }, state.models.filter((m) => m.available).map((m) => h('option', { value: m.id, selected: state.settings.default_model === m.id }, m.name)));
    const mode = h('select', { class: 'input' }, [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']].map(([v, l]) => h('option', { value: v, selected: state.settings.default_mode === v }, l)));
    b.append(h('div', { class: 'field' }, h('label', {}, 'Default model (used by the router as the baseline)'), sel), h('div', { class: 'field' }, h('label', {}, 'Default mode'), mode),
      h('button', { class: 'btn primary', onclick: () => saveSettings({ default_model: sel.value, default_mode: mode.value }) }, 'Save'),
      h('h3', {}, 'Your models'), h('div', { class: 'list' }, state.models.map((m) => h('div', { class: 'list-item' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, m.name), h('div', { class: 'sub' }, m.description)), h('span', { class: `badge ${m.available ? 'green' : ''}` }, m.available ? 'Available' : 'Locked')))));
  },
  async usage(b) {
    await refreshUsage();
    const u = state.usage;
    const pct = Math.round((u.window.used / u.window.limit) * 100);
    b.append(h('div', { class: 'card' }, h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Hourly requests'), `${u.window.used} / ${u.window.limit}`),
      h('div', { class: 'meter', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, meterFill(pct)),
      h('div', { class: 'small muted' }, u.window.resets_at ? `Next slot frees at ${new Date(u.window.resets_at).toLocaleTimeString()}` : 'Full quota available')),
    h('div', { class: 'card' }, h('div', { class: 'row' }, h('b', { class: 'grow' }, `Usage cycle (${u.cycle.days} days)`), `${u.cycle.used} requests${u.cycle.limit ? ` / ${u.cycle.limit}` : ''}`),
      h('div', { class: 'small muted' }, `Renews ${new Date(u.cycle.renews_at).toLocaleString()}`)),
    h('p', { class: 'small muted' }, 'Quota is enforced by the Approx server; this page only displays it.'));
  },
  async subscription(b) {
    b.append(h('div', { class: 'card' }, h('b', {}, `Current plan: ${state.user.plan}`), h('p', { class: 'small muted' }, 'Free: Nick 4.8 + Hike 6.5. Pro: adds Sona 9.0. FAB is granted individually by Approx Technology.')),
      h('div', { class: 'alert warn' }, 'Online payments are not enabled in Approx AI 1.0 (no payment provider is configured). Plan upgrades are applied by an administrator.'));
  },
  async api(b, close) {
    b.append(h('p', { class: 'muted' }, 'Create API keys, view requests and read the docs in the Approx AI developer console.'), h('a', { class: 'btn primary', href: '/developers/' }, 'Open developer console'));
    void close;
  },
  async tools(b) {
    b.append(h('div', { class: 'alert warn' }, 'No third-party connectors are available yet. Built-in tools: attachments, Research, Workspace, Fabbox Code, Coeprox, Projects.'));
  },
  async delete(b) {
    b.append(h('div', { class: 'alert error' }, 'Deleting your account permanently removes your chats, memory, projects, files, workspace artifacts and API keys. This cannot be undone.'),
      form([['password', 'Password', 'password', { autocomplete: 'current-password' }], ['confirm', 'Type DELETE to confirm']], 'Delete my account', async (v) => {
        await api('/api/account/delete', { method: 'POST', body: v }); state.user = null; setTimeout(() => { location.hash = '#/login'; location.reload(); }, 800); return 'Account deleted.';
      }));
  },
};
function meterFill(pct) { const i = h('i'); i.style.width = `${Math.min(100, pct)}%`; return i; }

// ================= PROJECTS =================
/** Projects (reference screen 4): search, list, sort, empty state, New project — drawn at once, filled when loaded. */
/** Pin or unpin an item; pins live in the person's preferences, so they follow them to every device. */
const PIN_MAX = { pinned_projects: 30, pinned_threads: 50, pinned_scheduled: 30 };
export async function togglePin(key, id) {
  const cur = state.settings?.prefs?.[key] || [];
  const on = !cur.includes(id);
  const next = on ? [id, ...cur].slice(0, PIN_MAX[key] || 30) : cur.filter((x) => x !== id);
  const r = await api('/api/settings', { method: 'PATCH', body: { prefs: { [key]: next } } });
  state.settings = { ...state.settings, ...(r.settings || {}), prefs: { ...(state.settings?.prefs || {}), ...(r.settings?.prefs || {}), [key]: next } };
  toast(on ? 'Pinned' : 'Unpinned');
  return on;
}
function pinButton(key, id, pinned, after) {
  return h('button', { class: `icon-btn pin-btn${pinned ? ' on' : ''}`, 'aria-pressed': String(!!pinned), 'aria-label': pinned ? 'Unpin' : 'Pin', title: pinned ? 'Unpin' : 'Pin',
    onclick: async (e) => { e.preventDefault(); e.stopPropagation(); try { await togglePin(key, id); after(); } catch (err) { toast(err.message); } } }, icon('pin'));
}

export async function projectsView(sort = 'recent') {
  hideComposer();
  const { setHeaderTitle, setHeaderActions } = await import('./app.js');
  setHeaderTitle('Projects');
  const SORTS = [['recent', 'Recently updated'], ['name', 'Name A–Z']];
  setHeaderActions(h('button', { class: 'icon-btn', 'aria-label': 'Sort projects', title: 'Sort', onclick: () => sheet('Sort by', (s2, close) => s2.append(h('div', { class: 'list' },
    SORTS.map(([k, l]) => h('button', { class: 'list-item', 'aria-checked': String(k === sort), onclick: () => { close(); projectsView(k); } }, h('span', { class: 'grow' }, l), k === sort ? icon('check') : null))))) }, icon('filter')));
  const q = h('input', { class: 'st-search', type: 'search', placeholder: 'Search projects', 'aria-label': 'Search projects' });
  const list = h('div', { class: 'proj-list' }, h('div', { class: 'skeleton line' }), h('div', { class: 'skeleton line' }));
  const create = () => newProjectSheet();
  setMain(h('div', { class: 'page proj-page' }, h('div', { class: 'st-search-wrap' }, icon('search'), q), list,
    h('div', { class: 'float-bar end' }, h('button', { class: 'pill-fab', onclick: create }, icon('plus'), 'New project'))));
  let all = [];
  const row = (p) => h('a', { class: 'proj-row', href: `#/projects/${p.id}` }, h('span', { class: 'proj-ic' }, icon('projects')),
    h('span', { class: 'grow' }, h('span', { class: 'proj-title' }, p.name), h('span', { class: 'proj-sub' }, `${p.chat_count} thread${p.chat_count === 1 ? '' : 's'} · ${p.file_count} file${p.file_count === 1 ? '' : 's'} · ${fmtTime(p.updated_at)}`)),
    pinButton('pinned_projects', p.id, p.pinned, () => { p.pinned = !p.pinned; draw(); }));
  const draw = () => {
    const t = q.value.trim().toLowerCase();
    const items = all.filter((p) => !t || `${p.name} ${p.description || ''}`.toLowerCase().includes(t))
      .sort(sort === 'name' ? (a2, b2) => a2.name.localeCompare(b2.name) : (a2, b2) => b2.updated_at - a2.updated_at);
    const pinned = items.filter((p) => p.pinned); const rest = items.filter((p) => !p.pinned);
    list.replaceChildren(...(items.length ? [
      ...(pinned.length ? [h('h3', { class: 'proj-group' }, 'Pinned'), ...pinned.map(row)] : []),
      ...(rest.length ? [pinned.length ? h('h3', { class: 'proj-group' }, 'All projects') : null, ...rest.map(row)] : []),
    ].filter(Boolean)
      : [h('div', { class: 'proj-empty' }, h('span', { class: 'proj-empty-ic', 'aria-hidden': 'true' }, icon('projects')),
        h('p', {}, t ? `No project matches “${q.value.trim()}”.` : 'Create a project to organize sessions with Approx around a topic or set of documents.'))]));
  };
  q.addEventListener('input', draw);
  try { all = (await api('/api/projects?kind=knowledge')).projects; draw(); } catch (e) { list.replaceChildren(h('div', { class: 'alert error' }, e.message)); }
  if (state.settings && !state.settings.prefs?.projects_intro_seen) projectsIntro();
}

/** What a project is in Approx (shown once; "Continue" is remembered on the server). Describes only what projects really do. */
export function projectsIntro() {
  let saved = false;
  const remember = async () => { if (saved) return; saved = true; try { const r = await api('/api/settings', { method: 'PATCH', body: { prefs: { projects_intro_seen: true } } }); state.settings = { ...state.settings, ...r.settings }; } catch { saved = false; } };
  // Leaving Projects closes the intro without marking it seen (it shows again on the next visit).
  let off = null;
  sheet('About projects', (s, close) => {
    const away = () => { if (location.hash !== '#/projects') { saved = true; close(); saved = false; } };
    window.addEventListener('hashchange', away); off = () => window.removeEventListener('hashchange', away);
    const done = () => close();
    const pt = (ic, t) => h('li', {}, icon(ic), h('span', {}, t));
    s.closest('.sheet')?.classList.add('proj-intro-sheet');
    s.append(h('div', { class: 'proj-intro' },
      h('div', { class: 'pi-mock', 'aria-hidden': 'true' }, h('div', { class: 'pi-mock-bar' }, icon('projects'), h('b', {}, 'My project')),
        h('div', { class: 'pi-mock-msg' }, 'Welcome to your project. Add instructions and files once, and every chat here starts with them.')),
      h('h2', { class: 'pi-title' }, 'A project keeps your work together'),
      h('p', { class: 'pi-lead' }, 'Give a project a name, a short description and instructions, add the files it needs, and start as many chats inside it as you like.'),
      h('ul', { class: 'pi-points' },
        pt('chat', 'Every chat in the project follows its instructions'),
        pt('file', 'Files you add are available to all of its chats'),
        pt('cloud', 'Saved to your account, on every device')),
      h('button', { class: 'btn primary block pi-continue', onclick: done }, 'Continue')));
  }, { onClose: () => { off?.(); remember(); } });
}

/** New project (reference sheet): Name · What do you want to work on? · Context (+ Add context: upload files, your
 *  existing files, GitHub repositories) · Instructions (optional). Nothing is created until Create succeeds; chosen
 *  uploads are sent into the new project right after it is created. */
export function newProjectSheet() {
  sheet('New project', (s, close) => {
    const name = h('input', { class: 'input', maxlength: '100', placeholder: 'Project name', 'aria-label': 'Project name', autocomplete: 'off' });
    const desc = h('textarea', { class: 'input np-goal', rows: '3', maxlength: '1000', placeholder: 'Describe what you want to achieve…', 'aria-label': 'What do you want to work on? (optional)' });
    const ins = h('textarea', { class: 'input', rows: '4', maxlength: '8000', placeholder: 'Instructions for every chat in this project (optional)', 'aria-label': 'Instructions (optional)' });
    const ctx = { uploads: [], files: [], repos: [] };   // uploads: File objects; files: {id, filename}; repos: "owner/name"
    const chips = h('div', { class: 'np-chips' });
    const drawChips = () => chips.replaceChildren(
      ...ctx.uploads.map((f, i) => chip('file', f.name, () => { ctx.uploads.splice(i, 1); drawChips(); })),
      ...ctx.files.map((f, i) => chip('file', f.filename, () => { ctx.files.splice(i, 1); drawChips(); })),
      ...ctx.repos.map((r, i) => chip('code', r, () => { ctx.repos.splice(i, 1); drawChips(); })));
    const chip = (ic, label, remove) => h('span', { class: 'np-chip' }, icon(ic), h('span', { class: 'np-chip-t' }, label),
      h('button', { class: 'np-chip-x', type: 'button', 'aria-label': `Remove ${label}`, onclick: remove }, icon('close')));
    const fileIn = h('input', { type: 'file', class: 'hidden', multiple: true });
    fileIn.addEventListener('change', () => { for (const f of fileIn.files) if (ctx.uploads.length + ctx.files.length < 50) ctx.uploads.push(f); fileIn.value = ''; panel.classList.add('hidden'); drawChips(); });
    const panelBody = h('div', { class: 'np-panel-body' });
    const panel = h('div', { class: 'np-panel hidden', role: 'menu' },
      h('button', { class: 'list-item', role: 'menuitem', type: 'button', onclick: () => fileIn.click() }, icon('upload'), h('span', { class: 'grow' }, 'Upload files')),
      h('button', { class: 'list-item', role: 'menuitem', type: 'button', onclick: () => pickFiles() }, icon('file'), h('span', { class: 'grow' }, 'Choose from your files')),
      h('button', { class: 'list-item', role: 'menuitem', type: 'button', onclick: () => pickRepos() }, icon('code'), h('span', { class: 'grow' }, 'GitHub repository')),
      panelBody);
    const pickFiles = async () => {
      panelBody.replaceChildren(h('div', { class: 'skeleton line' }));
      try {
        const r = await api('/api/files');
        const free = (r.files || []).filter((f) => !f.project_id && !ctx.files.some((x) => x.id === f.id)).slice(0, 50);
        panelBody.replaceChildren(...(free.length ? free.map((f) => h('button', { class: 'list-item np-pick', type: 'button', onclick: () => { ctx.files.push({ id: f.id, filename: f.filename }); panel.classList.add('hidden'); drawChips(); } },
          icon(f.kind === 'image' ? 'image' : 'file'), h('span', { class: 'grow' }, h('span', { class: 'title' }, f.filename), h('span', { class: 'sub' }, `${fmtBytes(f.size)} · ${fmtTime(f.created_at)}`))))
          : [h('p', { class: 'small muted' }, 'No files outside a project yet. Use Upload files instead.')]));
      } catch (e) { panelBody.replaceChildren(h('p', { class: 'alert error' }, e.message)); }
    };
    const pickRepos = async () => {
      panelBody.replaceChildren(h('div', { class: 'skeleton line' }));
      try {
        const r = await api('/api/code/github/repos');
        if (r.status !== 'connected') {
          panelBody.replaceChildren(h('p', { class: 'small muted' }, r.status === 'setup_required' ? 'GitHub is not set up on this server yet.' : r.status === 'not_connected' ? 'Connect GitHub in Settings → Connectors to add a repository.' : 'GitHub could not be reached. Try again later.'),
            r.status === 'not_connected' ? h('a', { class: 'btn sm', href: '#/settings/connectors', onclick: () => close() }, 'Open Connectors') : null);
          return;
        }
        const left = r.repos.filter((x) => !ctx.repos.includes(x.full_name));
        panelBody.replaceChildren(...(left.length ? left.map((x) => h('button', { class: 'list-item np-pick', type: 'button', onclick: () => { if (ctx.repos.length < 10) ctx.repos.push(x.full_name); panel.classList.add('hidden'); drawChips(); } },
          icon('code'), h('span', { class: 'grow' }, h('span', { class: 'title' }, x.full_name), x.description ? h('span', { class: 'sub' }, x.description) : null)))
          : [h('p', { class: 'small muted' }, 'No more repositories to add.')]));
      } catch (e) { panelBody.replaceChildren(h('p', { class: 'alert error' }, e.message)); }
    };
    const addCtx = h('button', { class: 'btn sm np-add', type: 'button', 'aria-expanded': 'false', onclick: () => {
      const open = panel.classList.toggle('hidden') === false; addCtx.setAttribute('aria-expanded', String(open)); if (open) panelBody.replaceChildren();
    } }, icon('plus'), 'Add context');
    const insWrap = h('details', { class: 'np-more' }, h('summary', {}, 'Instructions (optional)'), ins);
    const err = h('p', { class: 'alert error hidden', role: 'alert' });
    const btn = h('button', { class: 'btn primary block np-create', onclick: async () => {
      if (!name.value.trim()) { err.textContent = 'Give the project a name.'; err.classList.remove('hidden'); name.focus(); return; }
      btn.disabled = true; btn.classList.add('loading');
      try {
        const p = await api('/api/projects', { method: 'POST', body: { name: name.value.trim(), description: desc.value.trim(), instructions: ins.value.trim(),
          context_repos: ctx.repos, file_ids: ctx.files.map((f) => f.id) } });
        const failed = [];
        for (const f of ctx.uploads) { try { await upload(f, p.project.id); } catch (e) { failed.push(`${f.name}: ${e.message}`); } }
        close(); if (failed.length) toast(`Project created. Not uploaded: ${failed.join('; ')}`); go(`#/projects/${p.project.id}`);
      } catch (e) { err.textContent = e.message || 'Could not create the project.'; err.classList.remove('hidden'); btn.disabled = false; btn.classList.remove('loading'); }
    } }, 'Create project');
    s.append(h('div', { class: 'np-form' },
      h('label', { class: 'np-l' }, 'Name'), name,
      h('label', { class: 'np-l' }, 'What do you want to work on? ', h('span', { class: 'muted' }, '(optional)')), desc,
      h('label', { class: 'np-l' }, 'Context ', h('span', { class: 'muted' }, '(optional)')),
      h('p', { class: 'small muted np-hint' }, 'Files and repositories every chat in this project can use.'),
      h('div', { class: 'np-ctx' }, chips, addCtx), panel, fileIn, insWrap, err, btn));
    setTimeout(() => name.focus(), 50);
  });
}

export async function projectView(id, tab = 'threads') {
  hideComposer();
  const { setHeaderTitle, setHeaderActions } = await import('./app.js');
  const r = await api(`/api/projects/${id}`);
  const p = r.project;
  setHeaderTitle(p.name);
  const pins = state.settings?.prefs || {};
  const projPinned = (pins.pinned_projects || []).includes(p.id);
  const reload = (t = tab) => projectView(id, t);
  const editSheet = () => sheet('Project details', (s, close) => {
    const name = h('input', { class: 'input', value: p.name, maxlength: '100', 'aria-label': 'Name' });
    const desc = h('input', { class: 'input', value: p.description, maxlength: '1000', placeholder: 'What is it about?', 'aria-label': 'Description' });
    const instr = h('textarea', { class: 'input', rows: '5', maxlength: '8000', placeholder: 'Instructions every thread in this project follows…', 'aria-label': 'Instructions' }); instr.value = p.instructions;
    s.append(h('div', { class: 'np-form' }, h('label', { class: 'np-l' }, 'Name'), name, h('label', { class: 'np-l' }, 'Description'), desc, h('label', { class: 'np-l' }, 'Instructions'), instr,
      h('button', { class: 'btn primary block', onclick: async () => { try { await api(`/api/projects/${id}`, { method: 'PATCH', body: { name: name.value.trim() || p.name, instructions: instr.value, description: desc.value } }); close(); toast('Saved'); reload(); } catch (e) { toast(e.message); } } }, 'Save'),
      h('button', { class: 'btn danger block', onclick: async () => { if (await confirmDialog('Delete project?', 'Deletes the project and its knowledge files. Threads are kept in your history.', 'Delete', true)) { await api(`/api/projects/${id}`, { method: 'DELETE' }); close(); go('#/projects'); } } }, 'Delete project')));
  });
  setHeaderActions(
    h('button', { class: `icon-btn pin-btn${projPinned ? ' on' : ''}`, 'aria-pressed': String(projPinned), 'aria-label': projPinned ? 'Unpin project' : 'Pin project', title: projPinned ? 'Unpin' : 'Pin', onclick: async () => { try { await togglePin('pinned_projects', p.id); reload(); } catch (e) { toast(e.message); } } }, icon('pin')),
    h('button', { class: 'icon-btn', 'aria-label': 'Project details', title: 'Details', onclick: editSheet }, icon('settings')));
  const fileInput = h('input', { type: 'file', class: 'hidden', multiple: true });
  fileInput.addEventListener('change', async () => { for (const f of fileInput.files) { try { await upload(f, p.id); } catch (e) { toast(`${f.name}: ${e.message}`); } } reload('library'); });
  const TABS = [['threads', 'Threads', r.chats.filter((c) => !c.archived).length], ['library', 'Library', r.files.length], ['scheduled', 'Scheduled', r.scheduled.length]];
  const tabs = h('div', { class: 'tabs proj-tabs', role: 'tablist' }, TABS.map(([k, l, n]) => h('button', { role: 'tab', 'aria-selected': String(k === tab), onclick: () => reload(k) }, l, n ? h('span', { class: 'tab-n' }, String(n)) : null)));
  const empty = (ic, text, action) => h('div', { class: 'proj-empty' }, h('span', { class: 'proj-empty-ic', 'aria-hidden': 'true' }, icon(ic)), h('p', {}, text), action || null);
  const newThread = () => { state.chat = null; state.messages = []; state.projectId = id; location.hash = '#/'; };
  let body;
  if (tab === 'library') {
    body = r.files.length ? h('div', { class: 'list' }, r.files.map((f) => h('div', { class: 'list-item' }, icon('file'), h('div', { class: 'grow' }, h('div', { class: 'title' }, f.filename), h('div', { class: 'sub' }, `${fmtBytes(f.size)} · ${fmtTime(f.created_at)}`)),
      h('button', { class: 'icon-btn', 'aria-label': `Delete ${f.filename}`, onclick: async () => { if (await confirmDialog('Delete file?', f.filename, 'Delete', true)) { await api(`/api/files/${f.id}`, { method: 'DELETE' }); reload('library'); } } }, icon('trash')))))
      : empty('file', 'Files you add here are available to every thread in this project.');
    body = h('div', {}, body, h('button', { class: 'btn', onclick: () => fileInput.click() }, icon('plus'), 'Add files'), fileInput);
  } else if (tab === 'scheduled') {
    const sp = pins.pinned_scheduled || [];
    const items = [...r.scheduled.filter((t) => sp.includes(t.id)), ...r.scheduled.filter((t) => !sp.includes(t.id))];
    body = items.length ? h('div', { class: 'list' }, items.map((t) => h('a', { class: 'list-item', href: '#/scheduled' }, icon('clock'),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, t.name), h('div', { class: 'sub' }, `${t.frequency}${t.enabled ? '' : ' · paused'}${t.next_run_at ? ` · next ${new Date(t.next_run_at).toLocaleString()}` : ''}`)),
      pinButton('pinned_scheduled', t.id, sp.includes(t.id), () => reload('scheduled')))))
      : empty('clock', 'Nothing scheduled in this project yet. Ask Approx in a thread, for example “remind me every Monday at 9 to check stock”.', h('a', { class: 'btn', href: '#/scheduled' }, 'Open Scheduled'));
  } else {
    const live = r.chats.filter((c) => !c.archived); const arch = r.chats.filter((c) => c.archived);
    const trow = (c) => h('a', { class: 'list-item', href: `#/c/${c.id}` }, icon('chat'), h('div', { class: 'grow' }, h('div', { class: 'title' }, c.title), h('div', { class: 'sub' }, fmtTime(c.updated_at))),
      pinButton('pinned_threads', c.id, c.pinned, () => reload('threads')));
    body = live.length || arch.length ? h('div', {}, h('div', { class: 'list' }, live.map(trow)),
      arch.length ? h('details', { class: 'proj-arch' }, h('summary', {}, `Archived (${arch.length})`), h('div', { class: 'list' }, arch.map(trow))) : null)
      : empty('chat', 'No threads yet. Start one and it stays with this project.');
    // Suggested threads: from this project's own goal, files, linked repositories and older threads (server-side).
    const sugg = h('section', { class: 'proj-sugg hidden', 'aria-label': 'Suggested threads' });
    api(`/api/projects/${id}/suggestions`).then((x) => {
      if (!x.suggestions?.length || !sugg.isConnected) return;
      sugg.replaceChildren(h('h3', { class: 'proj-sugg-h' }, 'Suggested threads'), h('div', { class: 'list' }, x.suggestions.map((g) => h('button', { class: 'list-item sugg-item', type: 'button',
        onclick: () => { if (g.chat_id) { location.hash = `#/c/${g.chat_id}`; return; } state.draftPrompt = g.prompt; newThread(); } },
        icon({ goal: 'spark', file: 'file', repo: 'codebr', continue: 'chat' }[g.kind] || 'spark'), h('span', { class: 'grow title' }, g.title), icon('chevr')))));
      sugg.classList.remove('hidden');
    }).catch(() => {});
    body = h('div', {}, sugg, body);
  }
  setMain(h('div', { class: 'page proj-page' }, back('#/projects', 'Projects'),
    h('div', { class: 'proj-head' }, h('h2', {}, p.name), p.description ? h('p', { class: 'muted' }, p.description) : null),
    tabs, h('div', { class: 'proj-body', role: 'tabpanel' }, body),
    h('div', { class: 'float-bar end' }, h('button', { class: 'pill-fab', onclick: newThread }, icon('plus'), 'New thread'))));
}

// ================= WORKSPACE =================
/** Formats the server can make from an artifact, by kind (the first is its own file type). */
export function artifactFormats(a) {
  const own = a.kind === 'code' ? 'code file' : ({ document: 'md', markdown: 'md', table: 'csv', json: 'json', html: 'html' }[a.kind] || 'txt');
  const F = { pdf: 'PDF (.pdf)', docx: 'Word (.docx)', html: 'Web page (.html)', txt: 'Plain text (.txt)', md: 'Markdown (.md)', xlsx: 'Excel (.xlsx)', csv: 'CSV (.csv)', json: 'Data (.json)' };
  const list = a.kind === 'document' || a.kind === 'markdown' ? ['md', 'pdf', 'docx', 'html', 'txt'] : a.kind === 'table' ? ['csv', 'xlsx', 'pdf', 'html', 'json', 'md'] : a.kind === 'html' ? ['html', 'txt', 'md'] : a.kind === 'json' ? ['json', 'pdf', 'html', 'md'] : ['pdf', 'html', 'md'];
  return [[null, `Original (${own})`], ...list.filter((f) => f !== own).map((f) => [f, F[f]])];
}
/** Download an artifact in a chosen format; the server names the file. */
export async function downloadArtifact(a, fmt) {
  const r = await fetch(`/api/workspace/artifacts/${encodeURIComponent(a.id)}/export${fmt ? `?format=${fmt}` : ''}`, { credentials: 'same-origin' });
  if (!r.ok) { let msg = 'Download failed. Please try again.'; try { msg = (await r.json()).error?.message || msg; } catch { /* not JSON */ } throw new Error(msg); }
  const m = /filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') || '');
  const link = h('a', { href: URL.createObjectURL(await r.blob()), download: m ? decodeURIComponent(m[1]) : `${a.title}.${fmt || 'txt'}` });
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}
export function artifactDownloadSheet(a) {
  sheet('Download as', (s, close) => s.append(h('div', { class: 'list' }, artifactFormats(a).map(([fmt, label]) =>
    h('button', { class: 'list-item', onclick: () => { close(); downloadArtifact(a, fmt).catch((e) => toast(e.message)); } }, icon('file'), h('span', { class: 'grow' }, label))))));
}
/** Every artifact in one ZIP. */
export async function downloadAllArtifacts() {
  const r = await fetch('/api/workspace/export.zip', { credentials: 'same-origin' });
  if (!r.ok) { let msg = 'Download failed. Please try again.'; try { msg = (await r.json()).error?.message || msg; } catch { /* not JSON */ } throw new Error(msg); }
  const m = /filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') || '');
  const link = h('a', { href: URL.createObjectURL(await r.blob()), download: m ? decodeURIComponent(m[1]) : 'Approx workspace.zip' });
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

export async function workspaceView() {
  hideComposer();
  const r = await api('/api/workspace/artifacts');
  setMain(h('div', { class: 'page' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Approx Workspace'),
    h('button', { class: 'btn primary', onclick: async () => { const t = await promptDialog('New document', 'Title'); if (t) { const a = await api('/api/workspace/artifacts', { method: 'POST', body: { title: t, kind: 'document', content: `# ${t}\n` } }); go(`#/workspace/${a.artifact.id}`); } } }, icon('plus'), 'New')),
  h('p', { class: 'muted' }, 'Documents, code and tables generated in chat. Editable, versioned and exportable.'),
  r.artifacts.length ? h('div', { class: 'list' }, r.artifacts.map((a) => h('a', { class: 'list-item', href: `#/workspace/${a.id}` }, icon(a.kind === 'code' ? 'code' : a.kind === 'table' ? 'data' : 'doc'),
    h('div', { class: 'grow' }, h('div', { class: 'title' }, a.title), h('div', { class: 'sub' }, `${a.kind}${a.language ? ' · ' + a.language : ''} · v${a.current_version} · ${fmtTime(a.updated_at)}`))))) : h('p', { class: 'muted' }, 'Nothing here yet. Use the save icon on any answer to add it.')));
}

export async function artifactView(id) {
  hideComposer();
  const r = await api(`/api/workspace/artifacts/${id}`);
  const a = r.artifact;
  const editor = h('textarea', { class: 'input code', 'aria-label': 'Artifact content' }); editor.value = a.content;
  const preview = h('div', { class: 'card md hidden' });
  const tabs = h('div', { class: 'tabs' },
    h('button', { 'aria-selected': 'true', onclick: (e) => { editor.classList.remove('hidden'); preview.classList.add('hidden'); for (const b of tabs.children) b.setAttribute('aria-selected', String(b === e.currentTarget)); } }, 'Edit'),
    h('button', { 'aria-selected': 'false', onclick: (e) => { preview.innerHTML = a.kind === 'code' ? markdown('```' + a.language + '\n' + editor.value + '\n```') : markdown(editor.value); editor.classList.add('hidden'); preview.classList.remove('hidden'); for (const b of tabs.children) b.setAttribute('aria-selected', String(b === e.currentTarget)); } }, 'Preview'));
  setMain(h('div', { class: 'page' }, back('#/artifacts', 'Artifacts'),
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, a.title), h('span', { class: 'badge' }, `v${a.current_version}`)),
    tabs, editor, preview,
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: async () => { await api(`/api/workspace/artifacts/${id}`, { method: 'PUT', body: { content: editor.value } }); toast('New version saved'); artifactView(id); } }, icon('save'), 'Save version'),
      h('a', { class: 'btn', href: `/api/workspace/artifacts/${id}/export` }, 'Export'),
      h('button', { class: 'btn', onclick: () => artifactDownloadSheet(a) }, icon('download'), 'Download as…'),
      h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog('Delete artifact?', 'All versions will be deleted.', 'Delete', true)) { await api(`/api/workspace/artifacts/${id}`, { method: 'DELETE' }); go('#/artifacts'); } } }, icon('trash'))),
    h('h3', {}, 'Version history'), h('div', { class: 'list' }, r.versions.map((v) => h('div', { class: 'list-item' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, `v${v.version} — ${v.note}`), h('div', { class: 'sub' }, `${fmtBytes(v.size)} · ${fmtTime(v.created_at)}`)),
      v.version !== a.current_version ? h('button', { class: 'btn', onclick: async () => { await api(`/api/workspace/artifacts/${id}/restore/${v.version}`, { method: 'POST' }); artifactView(id); } }, 'Restore') : h('span', { class: 'badge green' }, 'current'))))));
}

// ================= FABBOX CODE / COEPROX =================
export async function codeProjectsView() {
  hideComposer();
  const [fb, co, caps, tpl] = await Promise.all([api('/api/projects?kind=fabbox'), api('/api/projects?kind=coeprox'), api('/api/fabbox/capabilities'), api('/api/coeprox/templates')]);
  const create = (kind) => async () => {
    const n = await promptDialog(kind === 'fabbox' ? 'New Fabbox Code workspace' : 'New Coeprox project', 'Name'); if (!n) return;
    const p = await api('/api/projects', { method: 'POST', body: { name: n, kind } }); go(`#/code/${p.project.id}`);
  };
  const row = (p) => h('a', { class: 'list-item', href: `#/code/${p.id}` }, icon('code'), h('div', { class: 'grow' }, h('div', { class: 'title' }, p.name), h('div', { class: 'sub' }, `${p.kind.toUpperCase()} · ${fmtTime(p.updated_at)}`)));
  setMain(h('div', { class: 'page' },
    h('h2', {}, 'Approx FABBOX Code'), h('p', { class: 'muted' }, 'Agentic coding workspace: the agent reads your files and proposes edits; nothing changes until you approve.'),
    h('button', { class: 'btn primary', onclick: create('fabbox') }, icon('plus'), 'New Fabbox workspace'),
    h('div', { class: 'list' }, fb.projects.map(row)),
    h('h2', {}, 'COEPROX'), h('p', { class: 'muted' }, `AI software-building workspace with templates: ${tpl.templates.map((t) => t.name).join(', ')}.`),
    h('button', { class: 'btn primary', onclick: create('coeprox') }, icon('plus'), 'New Coeprox project'),
    h('div', { class: 'list' }, co.projects.map(row)),
    h('h3', {}, 'Capabilities in this build'), h('div', { class: 'card small' }, Object.entries(caps).map(([k, v]) => h('div', {}, h('b', {}, k.replace(/_/g, ' ')), ': ', h('span', { class: v.startsWith('unavailable') ? 'muted' : '' }, v))))));
}

export async function codeView(pid) {
  hideComposer();
  const [r, props, tpl] = await Promise.all([api(`/api/fabbox/${pid}/files`), api(`/api/fabbox/${pid}/proposals`), api('/api/coeprox/templates')]);
  const editor = h('textarea', { class: 'input code', 'aria-label': 'File editor', spellcheck: 'false' });
  const pathInput = h('input', { class: 'input', placeholder: 'path/to/file.ext', 'aria-label': 'File path' });
  const open = async (path) => { const f = await api(`/api/fabbox/${pid}/file?path=${encodeURIComponent(path)}`); pathInput.value = f.file.path; editor.value = f.file.content; };
  const instr = h('textarea', { class: 'input', rows: '3', placeholder: 'Tell the agent what to do, e.g. “Add input validation to src/server.js and a test”' });
  const out = h('div');
  const propEl = (p) => h('div', { class: 'card diff' }, h('div', { class: 'row' }, h('b', { class: 'grow' }, p.summary), h('span', { class: `badge ${p.status === 'applied' ? 'green' : ''}` }, p.status)),
    p.changes.map((c) => h('details', {}, h('summary', {}, `${c.op === 'delete' ? 'Delete' : 'Write'} ${c.path}`), c.content !== undefined ? h('pre', { class: 'block' }, c.content.slice(0, 20000)) : null)),
    p.status === 'pending' ? h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: async () => { if (await confirmDialog('Apply changes?', `${p.changes.length} file change(s) will be written to this workspace.`, 'Apply')) { await api(`/api/fabbox/${pid}/proposals/${p.id}/approve`, { method: 'POST' }); codeView(pid); } } }, 'Approve & apply'),
      h('button', { class: 'btn', onclick: async () => { await api(`/api/fabbox/${pid}/proposals/${p.id}/reject`, { method: 'POST' }); codeView(pid); } }, 'Reject')) : null);
  const tplSel = h('select', { class: 'input' }, tpl.templates.map((t) => h('option', { value: t.id }, t.name)));
  setMain(h('div', { class: 'page' }, back('#/code', 'Code projects'),
    h('h2', {}, `${r.project.name}`), h('span', { class: 'badge' }, r.project.kind.toUpperCase()),
    h('h3', {}, 'Agent'), instr,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async (e) => {
      e.target.disabled = true; out.replaceChildren(h('p', { class: 'muted' }, 'Agent is working…'));
      try {
        const p = await api(`/api/fabbox/${pid}/agent`, { method: 'POST', body: { instruction: instr.value, model: state.model, mode: 'high' } });
        if (p.refused) { out.replaceChildren(h('div', { class: 'alert error' }, p.message)); return; }
        // Permissions → Automatic: apply the proposal right away (same endpoint as "Approve & apply").
        if (state.settings?.permissions_mode === 'automatic' && p.proposal?.id) {
          await api(`/api/fabbox/${pid}/proposals/${p.proposal.id}/approve`, { method: 'POST' });
          toast('Changes applied automatically (Permissions: Automatic)');
        }
        codeView(pid);
      }
      catch (err) { out.replaceChildren(h('div', { class: 'alert error' }, err.message)); } finally { e.target.disabled = false; }
    } }, 'Run agent'), h('span', { class: 'small muted' }, state.settings?.permissions_mode === 'automatic'
      ? 'Permissions: Automatic — changes are applied as soon as they are proposed.' : 'Permissions: Manual — proposals wait for your approval.')), out,
    props.proposals.map(propEl),
    h('h3', {}, 'Files'), r.files.length ? h('div', { class: 'list file-tree' }, r.files.map((f) => h('button', { class: 'list-item', onclick: () => open(f.path) }, h('span', { class: 'grow' }, f.path), h('span', { class: 'sub' }, fmtBytes(f.size))))) : h('p', { class: 'muted' }, 'No files yet.'),
    h('div', { class: 'row' }, tplSel, h('button', { class: 'btn', onclick: async () => { await api(`/api/coeprox/${pid}/scaffold`, { method: 'POST', body: { template: tplSel.value } }); codeView(pid); } }, 'Scaffold template')),
    h('h3', {}, 'Editor'), pathInput, editor,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async () => { await api(`/api/fabbox/${pid}/file`, { method: 'PUT', body: { path: pathInput.value, content: editor.value } }); toast('Saved'); codeView(pid); } }, 'Save file'),
      h('button', { class: 'btn danger', onclick: async () => { if (pathInput.value && await confirmDialog('Delete file?', pathInput.value, 'Delete', true)) { await api(`/api/fabbox/${pid}/file?path=${encodeURIComponent(pathInput.value)}`, { method: 'DELETE' }); codeView(pid); } } }, 'Delete file'))));
}

// ================= RESEARCH =================
export async function researchView() {
  hideComposer();
  const q = h('textarea', { class: 'input', rows: '3', placeholder: 'What do you want to research?', 'aria-label': 'Research question' });
  const urls = h('textarea', { class: 'input', rows: '3', placeholder: 'Optional: specific pages to read (one URL per line, up to 6). Leave empty to search the web.', 'aria-label': 'Source URLs (optional)' });
  const out = h('div', { 'aria-live': 'polite' });
  const go1 = h('button', { class: 'btn primary', onclick: async () => {
    if (q.value.trim().length < 3) { toast('Type a research question first'); return; }
    go1.disabled = true; out.replaceChildren(h('p', { class: 'muted' }, 'Searching the web, reading the pages and writing a cited answer… this usually takes 15–40 seconds.'));
    try {
      const r = await api('/api/research', { method: 'POST', body: { query: q.value, urls: urls.value.split('\n').map((s) => s.trim()).filter(Boolean), model: state.model, mode: 'high' } });
      out.replaceChildren(h('div', { class: 'card md research-report', html: markdown(r.report) }),
        h('p', { class: 'small muted' }, `${r.sources.length} page${r.sources.length === 1 ? '' : 's'} read${r.failed.length ? ` · ${r.failed.length} could not be opened` : ''}`),
        h('button', { class: 'btn', onclick: async () => { const a = await api('/api/workspace/artifacts', { method: 'POST', body: { title: `Research: ${q.value.slice(0, 80)}`, kind: 'document', content: r.report } }); go(`#/workspace/${a.artifact.id}`); } }, icon('save'), 'Save report to Workspace'));
    } catch (err) { out.replaceChildren(h('div', { class: 'alert error' }, err.message)); } finally { go1.disabled = false; }
  } }, icon('search'), 'Research');
  setMain(h('div', { class: 'page' }, h('h2', {}, 'Approx Research'),
    h('p', { class: 'muted' }, 'Searches the web, opens and reads the pages, and writes an answer that ends with the sources it used. Retrieved information is used at answer time only — it is never trained into model weights.'),
    h('div', { class: 'field' }, h('label', {}, 'Question'), q), h('div', { class: 'field' }, h('label', {}, 'Specific pages (optional)'), urls), go1, out));
}

