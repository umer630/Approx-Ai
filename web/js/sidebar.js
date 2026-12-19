// The new sidebar (Settings → App → Layout: New). Top: Approx, a Chat/Code switch and New. Then pinned chats, the
// person's own sections (Work, Ideas…), a short Recents list, and at the bottom Projects, Library, Explore and Search.
// Everything comes from /api/sidebar. Chats can be dragged into a section, or moved with "Move to section".
import { botNavLink } from './approxbot.js';
import { api, cached, invalidate } from './api.js';
import { h, icon, toast, sheet, confirmDialog, promptDialog, fmtTime } from './ui.js';
import { state, go, newChat, closeDrawer, avatarContent, setHeaderTitle, setHeaderActions, setMain } from './app.js';

const COLLAPSE_KEY = 'approx.sidebar.collapsed';
const readCollapsed = () => { try { return new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]')); } catch { return new Set(); } };
const saveCollapsed = (s) => { try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...s])); } catch { /* storage blocked */ } };
const CHAT_MIME = 'application/x-approx-chat';

/** Move a chat into a section (null: back to Recents). */
export async function moveChatToSection(chatId, sectionId) {
  await api(`/api/chats/${encodeURIComponent(chatId)}/section`, { method: 'PUT', body: { section_id: sectionId } });
  invalidate('/api/sidebar');
}

/** "Move to section" sheet, for the chat menu and for anyone who can't drag. */
export async function openMoveToSection(chatId, after) {
  const r = await api('/api/sections');
  sheet('Move to section', (s, close) => {
    const pick = async (id, label) => { close(); try { await moveChatToSection(chatId, id); toast(label); after?.(); } catch (e) { toast(e.message); } };
    s.append(h('div', { class: 'list' },
      ...r.sections.map((x) => h('button', { class: 'list-item', onclick: () => pick(x.id, `Moved to ${x.name}`) }, icon('folder'), h('span', { class: 'grow' }, x.name))),
      h('button', { class: 'list-item', onclick: () => pick(null, 'Moved back to Recents') }, icon('history'), h('span', { class: 'grow' }, 'No section (Recents)')),
      h('button', { class: 'list-item', onclick: async () => { close(); const sec = await addSectionSheet(); if (sec) await pick(sec.id, `Moved to ${sec.name}`); } }, icon('plus'), h('span', { class: 'grow' }, 'New section…'))));
  });
}

/** Create a section from a suggestion or a name of the person's own. Resolves with the new section or null. */
export function addSectionSheet(suggested) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    sheet('Add a section', (s, close) => {
      const create = async (name) => {
        try { const r = await api('/api/sections', { method: 'POST', body: { name } }); invalidate('/api/sidebar'); close(); toast(`Added ${r.section.name}`); finish(r.section); }
        catch (e) { toast(e.message); }
      };
      const inp = h('input', { class: 'input', maxlength: '40', placeholder: 'Section name', 'aria-label': 'Section name' });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && inp.value.trim()) create(inp.value.trim()); });
      const chips = (suggested || ['Work', 'Saved for later', 'Ideas', 'Personal']);
      s.append(h('p', { class: 'small muted' }, 'Group chats your own way. Drag a chat onto a section, or use Move to section in its menu.'),
        chips.length ? h('div', { class: 'chip-row' }, chips.map((n) => h('button', { class: 'chip', onclick: () => create(n) }, icon('plus'), n))) : null,
        h('div', { class: 'field' }, inp), h('button', { class: 'btn primary block', onclick: () => inp.value.trim() ? create(inp.value.trim()) : inp.focus() }, 'Add section'));
      setTimeout(() => inp.focus(), 50);
    }, { onClose: () => finish(null) });
  });
}

function sectionMenu(sec, refresh) {
  sheet(sec.name, (s, close) => s.append(h('div', { class: 'list' },
    h('button', { class: 'list-item', onclick: async () => {
      close(); const name = await promptDialog('Rename section', 'Name', sec.name); if (!name || name === sec.name) return;
      try { await api(`/api/sections/${sec.id}`, { method: 'PATCH', body: { name } }); invalidate('/api/sidebar'); refresh(); } catch (e) { toast(e.message); }
    } }, icon('edit'), h('span', { class: 'grow' }, 'Rename')),
    h('button', { class: 'list-item danger', onclick: async () => {
      close();
      if (!await confirmDialog('Delete section?', `“${sec.name}” is removed. Its chats are kept and go back to Recents.`, 'Delete section', true)) return;
      try { await api(`/api/sections/${sec.id}`, { method: 'DELETE' }); invalidate('/api/sidebar'); refresh(); toast('Section deleted'); } catch (e) { toast(e.message); }
    } }, icon('trash'), h('span', { class: 'grow' }, 'Delete section')))));
}

/** Builds the new sidebar. Returns its element and refresh(). */
export function newDrawer() {
  const body = h('div', { class: 'sb-body' });
  const collapsed = readCollapsed();
  const chatItem = (c) => {
    const a = h('a', { href: `#/c/${c.id}`, class: `recent-item${state.chat?.id === c.id ? ' active' : ''}`, draggable: 'true', title: `${c.title} · ${fmtTime(c.updated_at)}`, onclick: () => closeDrawer() },
      h('span', { class: 'recent-title' }, c.title || 'New chat'));
    a.addEventListener('dragstart', (e) => { e.dataTransfer.setData(CHAT_MIME, c.id); e.dataTransfer.effectAllowed = 'move'; a.classList.add('dragging'); });
    a.addEventListener('dragend', () => a.classList.remove('dragging'));
    return a;
  };
  const dropZone = (el, sectionId) => {
    el.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes(CHAT_MIME)) { e.preventDefault(); el.classList.add('drop-on'); } });
    el.addEventListener('dragleave', () => el.classList.remove('drop-on'));
    el.addEventListener('drop', async (e) => {
      el.classList.remove('drop-on');
      const id = e.dataTransfer.getData(CHAT_MIME); if (!id) return;
      e.preventDefault();
      try { await moveChatToSection(id, sectionId); refresh(); } catch (err) { toast(err.message); }
    });
    return el;
  };
  const group = (key, label, items, { menu, empty, sectionId } = {}) => {
    const open = !collapsed.has(key);
    const list = h('div', { class: 'sb-list' }, items.length ? items : (empty ? [h('div', { class: 'sb-empty small muted' }, empty)] : []));
    list.classList.toggle('hidden', !open);
    const toggle = h('button', { class: 'sb-group-toggle', 'aria-expanded': String(open), onclick: () => {
      const now = list.classList.toggle('hidden'); toggle.setAttribute('aria-expanded', String(!now));
      if (now) collapsed.add(key); else collapsed.delete(key); saveCollapsed(collapsed);
    } }, h('span', { class: 'sb-chev', 'aria-hidden': 'true' }, icon('chevr')), h('span', {}, label));
    const g = h('section', { class: 'sb-group', 'aria-label': label }, h('div', { class: 'sb-group-head' }, toggle, menu || null), list);
    return sectionId !== undefined ? dropZone(g, sectionId) : g;
  };
  async function refresh() {
    const draw = (d) => {
      const nodes = [];
      const pins = d.pinned.map(chatItem);
      // Pinned projects sit with pinned chats (pins are kept in the person's preferences).
      for (const p of (d.pinned_projects || [])) pins.push(h('a', { href: `#/projects/${p.id}`, class: 'recent-item', onclick: () => closeDrawer() }, icon('projects'), h('span', { class: 'recent-title' }, p.name)));
      if (d.has_scheduled) pins.push(h('a', { href: '#/scheduled', class: 'recent-item', onclick: () => closeDrawer() }, icon('clock'), h('span', { class: 'recent-title' }, 'Scheduled')));
      if (pins.length) nodes.push(group('pinned', 'Pinned', pins));
      for (const sec of d.sections) {
        nodes.push(group(`sec:${sec.id}`, sec.name, sec.chats.map(chatItem), {
          sectionId: sec.id, empty: 'Drag chats here',
          menu: h('button', { class: 'icon-btn sm', 'aria-label': `${sec.name} options`, onclick: () => sectionMenu(sec, refresh) }, icon('more')) }));
      }
      nodes.push(h('button', { class: 'sb-add', onclick: async () => { if (await addSectionSheet(d.suggested_sections)) refresh(); } }, icon('plus'), h('span', {}, 'Add section')));
      const spanBtn = h('button', { class: 'icon-btn sm', 'aria-label': 'Recents options', title: d.recents_span === 'week' ? 'Showing the last week' : 'Showing the last day',
        onclick: () => sheet('Recents', (s, close) => s.append(h('div', { class: 'list' }, [['day', 'Last day'], ['week', 'Last week']].map(([v, l]) =>
          h('button', { class: 'list-item', 'aria-pressed': String(d.recents_span === v), onclick: async () => {
            close(); try { const r = await api('/api/settings', { method: 'PATCH', body: { prefs: { recents_span: v } } }); if (state.settings) state.settings.prefs = r.settings.prefs; invalidate('/api/sidebar'); refresh(); } catch (e) { toast(e.message); }
          } }, icon(d.recents_span === v ? 'check' : 'clock'), h('span', { class: 'grow' }, l)))))) }, icon('more'));
      const recentItems = d.recents.map(chatItem);
      recentItems.push(h('a', { href: '#/library', class: 'sb-show-all small', onclick: () => closeDrawer() }, 'Show more'));
      nodes.push(group('recents', 'Recents', recentItems, { menu: spanBtn, sectionId: null }));
      body.replaceChildren(...nodes);
    };
    if (!body.childElementCount) body.replaceChildren(...[1, 2, 3, 4].map(() => h('div', { class: 'skeleton line' })));
    try { draw(await cached('/api/sidebar', 10_000, draw)); } catch { body.replaceChildren(h('div', { class: 'small muted pad' }, 'Could not load your chats.')); }
  }

  const route = () => location.hash || '#/';
  const moreLink = (href, ic, label) => h('a', { href, class: 'drawer-link sb-foot-link', 'data-route': href, onclick: () => closeDrawer() }, icon(ic), h('span', {}, label));
  // More (design system §4.3): every destination in one quiet list; nothing removed, nothing on the home screen.
  const more = group('more', 'More', [
    moreLink('#/projects', 'projects', 'Projects'), moreLink('#/scheduled', 'clock', 'Scheduled'), moreLink('#/settings/connectors', 'blocks', 'Connectors'),
    botNavLink('drawer-link sb-foot-link', closeDrawer),
    moreLink('#/history', 'chat', 'History'), moreLink('#/w/education', 'school', 'Education'), moreLink('#/w/code', 'code', 'Approx Code'), moreLink('#/w/work', 'spark', 'Approx Work'),
    moreLink('#/library', 'layers', 'Library'), moreLink('#/explore', 'globe', 'Explore')]);
  const startNew = () => { closeDrawer(); if (route().startsWith('#/w/code') || route().startsWith('#/code')) go('#/code/new'); else newChat(); };
  const el = h('div', { class: 'sb' },
    h('div', { class: 'drawer-head' },
      h('a', { class: 'drawer-brand', href: '#/', onclick: () => { closeDrawer(); newChat(); } }, h('img', { src: '/assets/logo-mark-64.png', alt: '' }), h('span', {}, 'Approx')),
      h('button', { class: 'icon-btn drawer-close', 'aria-label': 'Close menu', onclick: closeDrawer }, icon('close'))),
    h('div', { class: 'sb-scroll' }, body, more),
    // Bottom row (reference): Settings · Search · New chat.
    h('div', { class: 'sb-bottom' },
      h('a', { class: 'icon-btn sb-settings', href: '#/settings', 'aria-label': 'Settings', title: 'Settings', onclick: () => closeDrawer() }, icon('settings')),
      h('a', { class: 'sb-search', href: '#/history?search', onclick: () => closeDrawer() }, icon('search'), h('span', {}, 'Search')),
      h('button', { class: 'sb-new', 'aria-label': 'New chat', title: 'New chat', onclick: startNew }, icon('edit'))));
  return { el, refresh };
}

// ---------------- Library: older chats and artifacts in one place ----------------
function libraryTabs(active) {
  return h('div', { class: 'tabs lib-tabs', role: 'tablist', 'aria-label': 'Library' },
    [['chats', '#/library', 'Chats'], ['artifacts', '#/library/artifacts', 'Artifacts']].map(([k, href, l]) =>
      h('a', { href, role: 'tab', class: `tab${k === active ? ' active' : ''}`, 'aria-selected': String(k === active) }, l)));
}
export async function libraryPage(which, pages, wsp) {
  if (which === 'artifacts') await wsp.artifactsPage(); else await pages.historyPage();
  setHeaderTitle('Library');
  document.querySelector('#main > .page')?.prepend(libraryTabs(which === 'artifacts' ? 'artifacts' : 'chats'));
}

// ---------------- Explore: connectors, plugins and the rest of Approx, moved out of the sidebar ----------------
const EXPLORE = [
  ['Connect your tools', [
    ['#/settings/connectors', 'blocks', 'Connectors', 'Gmail, Drive, GitHub and more. Shown as connected only after a real check.'],
    ['#/settings/plugins', 'layers', 'Plugins', 'Skills and add-ons for Approx.'],
    ['#/settings/helpers', 'bot', 'Helpers', 'Let Approx Bot ask for tasks, each one approved by you.'],
    ['#/approx-bot', 'phone', 'Approx Bot', 'Coming soon: a smarter workspace with intelligent automation.']]],
  ['Workspaces', [
    ['#/w/education', 'school', 'Education', 'Study help, question papers and lesson plans.'],
    ['#/research', 'research', 'Research', 'Answers with cited sources.'],
    ['#/docs', 'doc', 'Approx Doc', 'Documents you can edit and share.'],
    ['#/scheduled', 'clock', 'Scheduled', 'Tasks that run on a schedule.']]],
  ['Create', [
    ['#/social', 'spark', 'Social posts', 'Drafts for X, LinkedIn, Instagram, Facebook and TikTok. You post them yourself.']]],
  ['People and personality', [
    ['#/agents', 'people', 'Agents', 'Assistants with their own instructions and tools.'],
    ['#/messages', 'mail', 'Messages', 'Direct messages with other people.'],
    ['#/settings/character', 'spark', 'Character', 'Choose or design the assistant character.']]],
];
export async function explorePage() {
  setHeaderTitle('Explore');
  setHeaderActions();
  const fab = state.models.some((m) => m.workspace === 'fab500x-code' && m.available);
  setMain(h('div', { class: 'page explore' },
    h('div', { class: 'page-head' }, h('h1', {}, 'Explore'), h('p', { class: 'muted' }, 'Everything else Approx can do, in one place.')),
    ...EXPLORE.map(([title, items]) => h('section', { class: 'explore-group' }, h('h2', { class: 'section' }, title),
      h('div', { class: 'explore-grid' }, items.map(([href, ic, name, sub]) => h('a', { class: 'explore-card', href }, h('span', { class: 'explore-ic', 'aria-hidden': 'true' }, icon(ic)),
        h('span', { class: 'grow' }, h('b', {}, name), h('span', { class: 'small muted' }, sub))))))),
    fab ? h('a', { class: 'explore-card fab', href: '#/fab500x' }, h('span', { class: 'explore-ic' }, icon('shield')), h('span', { class: 'grow' }, h('b', {}, 'FAB 500X Code'), h('span', { class: 'small muted' }, 'Your private code workspace.'))) : null));
}

// ---------------- Welcome to the new look (once per account) ----------------
const TOUR = [
  ['A cleaner sidebar', 'Switch between Chat and Code at the top, and start anything new with one button.'],
  ['Your own sections', 'Make sections like Work or Ideas, then drag chats into them. Pinned chats stay on top.'],
  ['Library and Explore', 'Older chats and artifacts live in Library. Connectors, plugins and the rest of Approx are in Explore.'],
];
export function layoutTour({ onClassic }) {
  let i = 0; let saved = false;
  const remember = async (patch) => {
    if (saved) return; saved = true;
    try { const r = await api('/api/settings', { method: 'PATCH', body: { prefs: { layout_tour_seen: true, ...patch } } }); if (state.settings) state.settings.prefs = r.settings.prefs; } catch { saved = false; }
  };
  sheet('Welcome to the new look', (s, close) => {
    const title = h('h3', {}); const text = h('p', { class: 'muted' }); const dots = h('div', { class: 'tour-dots', 'aria-hidden': 'true' });
    const next = h('button', { class: 'btn primary' });
    const draw = () => {
      title.textContent = TOUR[i][0]; text.textContent = TOUR[i][1];
      dots.replaceChildren(...TOUR.map((_, k) => h('i', { class: k === i ? 'on' : '' })));
      next.textContent = i < TOUR.length - 1 ? 'Next' : 'Try it out';
    };
    next.onclick = () => { if (i < TOUR.length - 1) { i++; draw(); } else { remember({}); close(); } };
    s.append(h('div', { class: 'tour' }, h('div', { class: 'small muted' }, 'Approx has a new sidebar.'), title, text, dots,
      h('div', { class: 'row tour-actions' }, h('button', { class: 'btn', onclick: async () => { await remember({ ui_layout: 'classic' }); close(); onClassic?.(); } }, 'Use the old look'), next),
      h('p', { class: 'small muted' }, 'You can switch any time in Settings → App → Layout.')));
    draw();
  }, { onClose: () => remember({}) });
}
