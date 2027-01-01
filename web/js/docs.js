// Approx Doc — documents and knowledge inside Approx (same account, same URL). Everything shown comes from /api/docs:
// no placeholder documents, and the assistant's answers come back with the documents they were based on.
import { api, upload } from './api.js';
import { h, icon, toast, sheet, confirmDialog, promptDialog, fmtTime, fmtBytes } from './ui.js';
import { markdown } from './md.js';
import { go, setMain, setHeaderTitle, setHeaderActions, setHeaderBack } from './app.js';
import { slideEditor } from './slidesui.js';
import { evaluateSheet, parseRef, refName, colName, sheetToCsv, csvToSheet, FUNCTIONS, MAX_ROWS, MAX_COLS } from './formula.js';

export const SECTIONS = [
  ['all', 'All Documents', 'doc'], ['files', 'My Files', 'file'], ['recent', 'Recent', 'clock'], ['favorites', 'Favorites', 'skills'],
  ['shared', 'Shared with me', 'people'], ['projects', 'Projects', 'projects'], ['technical', 'Technical Knowledge', 'code'],
  ['business', 'Business Documents', 'chart'], ['chats', 'Chat Records', 'chat'], ['knowledge', 'AI Knowledge Base', 'brain'], ['archived', 'Archived', 'archive'],
];
const KIND = { note: 'Note', file: 'File', ai_response: 'AI response', chat_record: 'Chat record', report: 'Report' };
const page = (...kids) => h('div', { class: 'page doc-page' }, ...kids);
const errBox = (e, retry) => h('div', { class: 'alert error' }, h('span', {}, e.message || String(e)), retry ? h('button', { class: 'btn small', onclick: retry }, 'Try again') : null);
const skel = () => h('div', { class: 'st-group' }, [0, 1, 2].map(() => h('div', { class: 'st-row' }, h('div', { class: 'skeleton line' }))));
const enc = encodeURIComponent;

async function download(id, fallbackName, format) {
  const r = await fetch(`/api/docs/${enc(id)}/download${format ? `?format=${format}` : ''}`, { credentials: 'same-origin' });
  if (!r.ok) { let msg = 'Download failed. Please try again.'; try { msg = (await r.json()).error?.message || msg; } catch { /* not JSON */ } throw new Error(msg); }
  const cd = r.headers.get('content-disposition') || '';
  const m = /filename\*=UTF-8''([^;]+)/.exec(cd);
  const a = h('a', { href: URL.createObjectURL(await r.blob()), download: m ? decodeURIComponent(m[1]) : fallbackName });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Upload files from the device; each becomes a document of kind "file". */
function pickAndUpload({ folderId, after } = {}) {
  const inp = h('input', { type: 'file', multiple: true, class: 'hidden' });
  inp.addEventListener('change', async () => {
    const files = [...inp.files]; inp.remove();
    for (const f of files) {
      try {
        if (f.size > 4 * 1024 * 1024) throw new Error(`${f.name}: files up to 4 MB can be uploaded here`);
        toast(`Uploading ${f.name}…`);
        const up = await upload(f);
        const file = up.file || up;
        if (file.scan_status && file.scan_status !== 'clean') throw new Error(`${f.name} did not pass the security scan`);
        await api('/api/docs', { method: 'POST', body: { title: f.name, file_id: file.id, folder_id: folderId || null } });
        toast(`${f.name} added`);
      } catch (e) { toast(e.message, 4000); }
    }
    after?.();
  });
  document.body.append(inp); inp.click();
}

async function newNote(folderId) {
  sheet('Create', (s, close) => {
    const make = async (format) => {
      close();
      const title = await promptDialog(format === 'sheet' ? 'New sheet' : format === 'slides' ? 'New presentation' : 'New document', 'Title'); if (!title) return;
      const content = format === 'slides' ? { theme: 'light', slides: [{ layout: 'title', title, body: '' }] } : undefined;
      try { const r = await api('/api/docs', { method: 'POST', body: { title, format, content, folder_id: folderId || null } }); go(`#/docs/${r.doc.id}${format === 'markdown' ? '?edit' : ''}`); }
      catch (e) { toast(e.message); }
    };
    const importCsv = () => {
      close();
      const inp = h('input', { type: 'file', accept: '.csv,.tsv,text/csv', class: 'hidden' });
      inp.addEventListener('change', async () => {
        const f = inp.files[0]; inp.remove(); if (!f) return;
        try {
          if (f.size > 2_000_000) throw new Error('CSV files up to 2 MB can be imported');
          const content = csvToSheet(await f.text());
          const r = await api('/api/docs', { method: 'POST', body: { title: f.name.replace(/\.(csv|tsv)$/i, ''), format: 'sheet', content, folder_id: folderId || null } });
          toast(`${f.name} imported`); go(`#/docs/${r.doc.id}`);
        } catch (e) { toast(e.message, 4000); }
      });
      document.body.append(inp); inp.click();
    };
    s.append(h('div', { class: 'list' },
      h('button', { class: 'list-item', onclick: () => make('markdown') }, icon('doc'), h('span', { class: 'grow' }, h('span', { class: 'title' }, 'Document'), h('span', { class: 'sub' }, 'Text with headings, lists and tables'))),
      h('button', { class: 'list-item', onclick: () => make('sheet') }, icon('data'), h('span', { class: 'grow' }, h('span', { class: 'title' }, 'Sheet'), h('span', { class: 'sub' }, 'A spreadsheet with formulas: SUM, IF, VLOOKUP and more'))),
      h('button', { class: 'list-item', onclick: () => make('slides') }, icon('slides'), h('span', { class: 'grow' }, h('span', { class: 'title' }, 'Presentation'), h('span', { class: 'sub' }, 'Slides with layouts, images and themes — export to PowerPoint or PDF'))),
      h('button', { class: 'list-item', onclick: importCsv }, icon('upload'), h('span', { class: 'grow' }, h('span', { class: 'title' }, 'Import CSV as sheet'), h('span', { class: 'sub' }, 'Comma- or tab-separated values')))));
  });
}

function docRow(d, { selectable, selected, onSelect } = {}) {
  const sub = [d.format === 'sheet' ? 'Sheet' : d.format === 'slides' ? 'Presentation' : KIND[d.kind] || d.kind, d.filename && d.file_size != null ? fmtBytes(d.file_size) : null, d.project_name, d.access !== 'owner' ? (d.access === 'edit' ? 'Shared · can edit' : 'Shared · view only') : null, fmtTime(d.updated_at)].filter(Boolean).join(' · ');
  const body = [icon(d.format === 'sheet' ? 'data' : d.format === 'slides' ? 'slides' : d.kind === 'file' ? 'file' : d.kind === 'chat_record' ? 'chat' : d.kind === 'report' ? 'chart' : 'doc'),
    h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, d.title, d.favorite ? h('span', { class: 'doc-fav', title: 'Favorite' }, ' ★') : null),
      h('span', { class: 'st-sub' }, sub), d.snippet ? h('span', { class: 'st-sub doc-snippet' }, d.snippet) : null)];
  if (selectable) {
    const cb = h('input', { type: 'checkbox', 'aria-label': `Select ${d.title}`, checked: selected || undefined, onchange: (e) => onSelect(e.target.checked) });
    return h('label', { class: 'st-row doc-row' }, cb, ...body);
  }
  return h('a', { class: 'st-row doc-row', href: `#/docs/${d.id}` }, ...body, icon('chevr'));
}

// ================================================================== Home: sections, folders, documents, search
export async function docsHome(section = 'all', folderId = null) {
  const here = location.hash;
  const sec = SECTIONS.find((s) => s[0] === section) || SECTIONS[0];
  setHeaderTitle(folderId ? 'Folder' : 'Approx Doc'); setHeaderBack(folderId ? '#/docs' : null);
  setHeaderActions(
    h('a', { class: 'icon-btn', href: '#/docs-ai', 'aria-label': 'Document assistant', title: 'Document assistant' }, icon('spark')),
    h('button', { class: 'icon-btn', 'aria-label': 'Upload files', title: 'Upload files', onclick: () => pickAndUpload({ folderId, after: () => docsHome(section, folderId) }) }, icon('upload')),
    h('button', { class: 'icon-btn', 'aria-label': 'New document', title: 'New document', onclick: () => newNote(folderId) }, icon('plus')));
  const chips = h('div', { class: 'doc-sections', role: 'tablist', 'aria-label': 'Sections' }, SECTIONS.map(([k, label, ic]) =>
    h('a', { class: `chip doc-chip${k === sec[0] && !folderId ? ' active' : ''}`, role: 'tab', 'aria-selected': String(k === sec[0] && !folderId), href: k === 'all' ? '#/docs' : `#/docs?s=${k}` }, icon(ic), label)));
  const q = h('input', { class: 'input', type: 'search', placeholder: 'Search titles, text and uploaded files', 'aria-label': 'Search documents' });
  const folders = h('div', {}); const list = h('div', {}, skel());
  setMain(page(chips, h('div', { class: 'doc-search' }, icon('search'), q), folders, list));
  chips.querySelector('.active')?.scrollIntoView?.({ inline: 'center', block: 'nearest' });

  let folderData = [];
  const loadFolders = async () => {
    if (!['all', 'files'].includes(sec[0])) return folders.replaceChildren();
    try {
      folderData = (await api('/api/doc-folders')).folders;
      const cur = folderId ? folderData.find((f) => f.id === folderId) : null;
      if (folderId && !cur) { folders.replaceChildren(h('div', { class: 'alert error' }, 'Folder not found')); return; }
      if (cur) setHeaderTitle(cur.name);
      const kids = folderData.filter((f) => (f.parent_id || null) === (folderId || null));
      folders.replaceChildren(h('div', { class: 'st-label row' }, h('span', { class: 'grow' }, 'Folders'),
        h('button', { class: 'btn small', onclick: async () => {
          const name = await promptDialog('New folder', 'Name'); if (!name) return;
          try { await api('/api/doc-folders', { method: 'POST', body: { name, parent_id: folderId } }); loadFolders(); } catch (e) { toast(e.message); }
        } }, icon('plus'), 'Folder'),
        cur ? h('button', { class: 'btn small', onclick: () => folderMenu(cur, () => docsHome(section, folderId)) }, icon('more')) : null),
      kids.length ? h('div', { class: 'st-group' }, kids.map((f) => h('a', { class: 'st-row', href: `#/docs/f/${f.id}` }, icon('folder'),
        h('span', { class: 'st-text' }, h('span', { class: 'st-title' }, f.name), h('span', { class: 'st-sub' }, `${f.doc_count} document${f.doc_count === 1 ? '' : 's'}`)), icon('chevr'))))
        : h('p', { class: 'muted small' }, folderId ? 'No subfolders.' : 'No folders yet.'));
    } catch (e) { folders.replaceChildren(errBox(e, loadFolders)); }
  };
  const loadDocs = async () => {
    const p = new URLSearchParams({ section: folderId ? 'all' : sec[0] });
    if (folderId) p.set('folder_id', folderId);
    if (q.value.trim()) p.set('q', q.value.trim());
    try {
      const r = await api(`/api/docs?${p}`);
      if (location.hash !== here) return;
      if (!r.docs.length) {
        list.replaceChildren(h('div', { class: 'card empty-card' }, icon(sec[2]), h('h3', {}, q.value.trim() ? 'No matches' : 'Nothing here yet'),
          h('p', { class: 'muted' }, q.value.trim() ? 'No document matches your search.' : {
            shared: 'Documents other people share with you appear here.', favorites: 'Mark documents as favorites to find them quickly.',
            chats: 'Save a reply or a whole chat from the chat menu to keep it here.', knowledge: 'Add documents to the AI Knowledge Base so the document assistant uses them first.',
            archived: 'Archived documents appear here; restore them any time.', projects: 'Documents linked to a project appear here.',
          }[sec[0]] || 'Create a document or upload files to get started.'),
          ['all', 'files'].includes(sec[0]) && !q.value.trim() ? h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => newNote(folderId) }, icon('plus'), 'New document'),
            h('button', { class: 'btn', onclick: () => pickAndUpload({ folderId, after: loadDocs }) }, icon('upload'), 'Upload')) : null));
        return;
      }
      list.replaceChildren(h('div', { class: 'st-label' }, folderId ? 'Documents in this folder' : sec[1]), h('div', { class: 'st-group' }, r.docs.map((d) => docRow(d))));
    } catch (e) { list.replaceChildren(errBox(e, loadDocs)); }
  };
  let t = null; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(loadDocs, 250); });
  await Promise.all([loadFolders(), loadDocs()]);
}

function folderMenu(f, refresh) {
  sheet(f.name, (s, close) => {
    const item = (ic, label, fn, danger) => h('button', { class: `list-item${danger ? ' danger' : ''}`, onclick: async () => { close(); try { await fn(); } catch (e) { toast(e.message); } } }, icon(ic), h('span', { class: 'grow' }, label));
    s.append(h('div', { class: 'list' },
      item('edit', 'Rename', async () => { const n = await promptDialog('Rename folder', 'Name', f.name); if (!n) return; await api(`/api/doc-folders/${f.id}`, { method: 'PATCH', body: { name: n } }); refresh(); }),
      item('spark', 'Ask the assistant about this folder', () => go(`#/docs-ai?folder=${f.id}`)),
      item('trash', 'Delete folder', async () => {
        if (!(await confirmDialog('Delete folder?', 'Only empty folders can be deleted. Documents are never deleted with a folder.', 'Delete', true))) return;
        await api(`/api/doc-folders/${f.id}`, { method: 'DELETE' }); toast('Folder deleted'); go(f.parent_id ? `#/docs/f/${f.parent_id}` : '#/docs');
      }, true)));
  });
}

// ================================================================== One document: preview, edit, versions, share
export async function docPage(id, { edit = false } = {}) {
  const here = location.hash;
  setHeaderTitle('Document'); setHeaderBack('#/docs');
  setMain(page(skel()));
  let d;
  try { d = (await api(`/api/docs/${enc(id)}`)).doc; } catch (e) { setMain(page(errBox(e, () => docPage(id, { edit })))); return; }
  if (location.hash !== here) return;
  setHeaderTitle(d.title);
  if (d.folder_id && d.owner) setHeaderBack(`#/docs/f/${d.folder_id}`);
  const canEdit = d.access === 'owner' || d.access === 'edit';
  const isSheet = d.format === 'sheet';
  const isSlides = d.format === 'slides';
  let sheetEd = null; let slideEd = null;
  let editing = edit && canEdit && d.kind !== 'file';
  let dirty = false;
  const titleIn = h('input', { class: 'input doc-title-in', value: d.title, 'aria-label': 'Title', maxlength: '200' });
  const area = h('textarea', { class: 'input doc-editor', 'aria-label': 'Document text (Markdown)', spellcheck: 'true' });
  area.value = d.content || '';
  const status = h('span', { class: 'muted small doc-status' }, `Version ${d.version} · saved ${fmtTime(d.updated_at)}`);
  const body = h('div', { class: 'doc-body' });
  const markDirty = () => { dirty = true; status.textContent = 'Unsaved changes'; };
  titleIn.addEventListener('input', markDirty); area.addEventListener('input', markDirty);

  const save = async () => {
    if (!dirty) return;
    try {
      const r = await api(`/api/docs/${d.id}`, { method: 'PATCH', body: { title: titleIn.value, content: area.value, base_version: d.version } });
      d = { ...d, ...r.doc }; dirty = false; setHeaderTitle(d.title);
      status.textContent = `Version ${d.version} · saved just now`; toast('Saved');
    } catch (e) {
      if (e.status === 409) {
        status.textContent = 'Not saved — changed elsewhere';
        if (await confirmDialog('Newer version exists', 'Someone saved this document after you opened it. Reload to see it? Copy your text first if you need it.', 'Reload')) docPage(d.id, { edit: true });
      } else toast(e.message);
    }
  };
  area.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } });

  const renderBody = () => {
    if (isSheet) {
      sheetEd ||= sheetEditor(d, canEdit, (nd) => { d = { ...d, ...nd }; });
      body.replaceChildren(h('div', { class: 'doc-meta muted small' }, ['Sheet', d.owner_email ? `Shared by ${d.owner_email} · ${d.access === 'edit' ? 'you can edit' : 'view only'}` : null, d.archived ? 'Archived' : null].filter(Boolean).join(' · ')), sheetEd.el);
      return;
    }
    if (isSlides) {
      slideEd ||= slideEditor(d, canEdit, (nd) => { d = { ...d, ...nd }; });
      body.replaceChildren(h('div', { class: 'doc-meta muted small' }, ['Presentation', d.owner_email ? `Shared by ${d.owner_email} · ${d.access === 'edit' ? 'you can edit' : 'view only'}` : null, d.archived ? 'Archived' : null].filter(Boolean).join(' · ')), slideEd.el);
      return;
    }
    if (editing) { body.replaceChildren(titleIn, area, h('div', { class: 'row' }, status, h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => { if (dirty && !confirm('Discard unsaved changes?')) return; dirty = false; area.value = d.content; titleIn.value = d.title; editing = false; renderBody(); } }, 'Done'), h('button', { class: 'btn primary', onclick: save }, icon('save'), 'Save'))); setTimeout(() => area.focus(), 30); return; }
    const kids = [];
    if (d.file) {
      kids.push(h('div', { class: 'card doc-file' }, icon('file'), h('span', { class: 'grow' }, h('strong', {}, d.file.filename), h('span', { class: 'muted small' }, ` · ${fmtBytes(d.file.size)}`)),
        h('button', { class: 'btn small', onclick: () => download(d.id, d.file.filename).catch((e) => toast(e.message)) }, icon('download'), 'Download')));
      kids.push(d.file.has_text ? h('pre', { class: 'doc-filetext' }, d.file.text_preview)
        : h('p', { class: 'muted' }, d.file.kind === 'image' ? 'Images are stored and can be downloaded; their text is not read here.' : 'No text could be read from this file (for example a scanned PDF). It can still be downloaded.'));
    }
    if (d.content) kids.push(h('div', { class: 'md doc-md', html: markdown(d.content) }));
    if (!d.file && !d.content) kids.push(h('p', { class: 'muted' }, canEdit ? 'This document is empty. Tap Edit to write.' : 'This document is empty.'));
    body.replaceChildren(h('div', { class: 'doc-meta muted small' }, [KIND[d.kind], d.category !== 'general' ? (d.category === 'technical' ? 'Technical' : 'Business') : null, d.knowledge ? 'In AI Knowledge Base' : null,
      d.owner_email ? `Shared by ${d.owner_email} · ${d.access === 'edit' ? 'you can edit' : 'view only'}` : null, `Version ${d.version}`, `Updated ${fmtTime(d.updated_at)}`, d.archived ? 'Archived' : null].filter(Boolean).join(' · ')), ...kids);
  };

  const more = () => sheet(d.title, (s, close) => {
    const item = (ic, label, fn, danger) => h('button', { class: `list-item${danger ? ' danger' : ''}`, onclick: async () => { close(); try { await fn(); } catch (e) { toast(e.message); } } }, icon(ic), h('span', { class: 'grow' }, label));
    const patch = async (b, msg) => { const r = await api(`/api/docs/${d.id}`, { method: 'PATCH', body: b }); d = { ...d, ...r.doc }; renderBody(); toast(msg); };
    s.append(h('div', { class: 'list' },
      item('skills', d.favorite ? 'Remove from favorites' : 'Add to favorites', async () => { const r = await api(`/api/docs/${d.id}/favorite`, { method: 'POST', body: { favorite: !d.favorite } }); d.favorite = r.favorite; toast(r.favorite ? 'Added to favorites' : 'Removed from favorites'); }),
      item('spark', 'Ask the assistant about this document', () => go(`#/docs-ai?doc=${d.id}`)),
      item('history', 'Version history', () => versionsSheet(d, () => docPage(d.id))),
      isSlides ? item('download', 'Download PowerPoint (.pptx)', async () => { if (slideEd?.dirty()) toast('Unsaved changes are not in the download — save first'); await download(d.id, `${d.title}.pptx`, 'pptx'); }) : null,
      isSlides ? item('file', 'Download PDF', async () => { if (slideEd?.dirty()) toast('Unsaved changes are not in the download — save first'); await download(d.id, `${d.title}.pdf`, 'pdf'); }) : null,
      isSlides ? null : item('download', isSheet ? 'Download CSV' : d.file ? 'Download' : 'Download Markdown (.md)', () => download(d.id, d.file?.filename || `${d.title}.${isSheet ? 'csv' : 'md'}`)),
      isSlides || isSheet || d.file ? null : item('file', 'Download Word (.docx)', () => download(d.id, `${d.title}.docx`, 'docx').catch((e) => toast(e.message))),
      isSlides || d.file ? null : item('file', isSheet ? 'Download Excel (.xlsx)' : 'Download PDF', () => download(d.id, `${d.title}.${isSheet ? 'xlsx' : 'pdf'}`, isSheet ? 'xlsx' : 'pdf').catch((e) => toast(e.message))),
      isSlides || d.file ? null : item('download', 'More download formats', () => sheet('Download', (s2, c2) => s2.append(h('div', { class: 'list' },
        (isSheet ? [['pdf', 'PDF (.pdf)'], ['html', 'Web page (.html)'], ['json', 'Data (.json)']] : [['html', 'Web page (.html)'], ['txt', 'Plain text (.txt)'], ['xlsx', 'Excel — tables in the document (.xlsx)']]).map(([fmt, label]) =>
          h('button', { class: 'list-item', onclick: () => { c2(); download(d.id, `${d.title}.${fmt}`, fmt).catch((e) => toast(e.message)); } }, icon('file'), h('span', { class: 'grow' }, label))))))),
      d.owner ? item('share', 'Share', () => shareSheet(d)) : null,
      d.owner ? item('folder', 'Move to folder', () => moveSheet(d, (fid) => patch({ folder_id: fid }, 'Moved'))) : null,
      d.owner ? item('projects', 'Link to project', () => projectSheet(d, (pid) => patch({ project_id: pid }, pid ? 'Linked to project' : 'Unlinked'))) : null,
      d.owner ? item('filter', 'Category', () => sheet('Category', (s2, c2) => s2.append(h('div', { class: 'list' }, [['general', 'General'], ['technical', 'Technical Knowledge'], ['business', 'Business Documents']].map(([k, l]) =>
        h('button', { class: 'list-item', onclick: () => { c2(); patch({ category: k }, `Category: ${l}`).catch((e) => toast(e.message)); } }, icon(k === d.category ? 'check' : 'doc'), h('span', { class: 'grow' }, l))))))) : null,
      d.owner ? item('brain', d.knowledge ? 'Remove from AI Knowledge Base' : 'Add to AI Knowledge Base', () => patch({ knowledge: !d.knowledge }, d.knowledge ? 'Removed from the Knowledge Base' : 'Added to the Knowledge Base')) : null,
      d.owner ? item(d.archived ? 'restore' : 'archive', d.archived ? 'Restore from archive' : 'Archive', () => patch({ archived: !d.archived }, d.archived ? 'Restored' : 'Archived')) : null,
      d.owner && d.archived ? item('trash', 'Delete permanently', async () => {
        if (!(await confirmDialog('Delete permanently?', 'The document and its version history are deleted. This cannot be undone. An uploaded file stays in your Files.', 'Delete', true))) return;
        await api(`/api/docs/${d.id}`, { method: 'DELETE' }); toast('Deleted'); go('#/docs?s=archived');
      }, true) : null));
  });

  setHeaderActions(
    canEdit && d.kind !== 'file' && !isSheet && !isSlides ? h('button', { class: 'icon-btn', 'aria-label': 'Edit', title: 'Edit', onclick: () => { editing = true; renderBody(); } }, icon('edit')) : null,
    d.owner ? h('button', { class: 'icon-btn', 'aria-label': 'Share', title: 'Share', onclick: () => shareSheet(d) }, icon('share')) : null,
    h('button', { class: 'icon-btn', 'aria-label': 'More', title: 'More', onclick: more }, icon('more')));
  renderBody();
  setMain(page(body));
  const leave = () => { if (location.hash !== here) { window.removeEventListener('hashchange', leave); if (dirty || sheetEd?.dirty() || slideEd?.dirty()) toast('Unsaved changes were not saved'); } };
  window.addEventListener('hashchange', leave);
}

// ================================================================== Sheet editor (formulas computed by formula.js)
function sheetEditor(doc, canEdit, onSaved) {
  let data = { rows: 20, cols: 8, cells: {} };
  try { data = { ...data, ...JSON.parse(doc.content || '{}') }; } catch { /* empty sheet */ }
  let cells = { ...data.cells }; let rows = data.rows; let cols = data.cols;
  let version = doc.version; let dirty = false; let sel = 'A1';
  const nameBox = h('span', { class: 'sheet-name', 'aria-live': 'polite' }, 'A1');
  const bar = h('input', { class: 'input sheet-bar', 'aria-label': 'Cell contents or formula', placeholder: canEdit ? 'Type a value or a formula like =SUM(A1:A5)' : '', readonly: !canEdit || undefined, spellcheck: 'false', autocomplete: 'off' });
  const status = h('span', { class: 'muted small' }, `Version ${version}`);
  const grid = h('div', { class: 'sheet-grid', role: 'grid', 'aria-label': 'Sheet', tabindex: '0' });
  let ev = evaluateSheet(cells);

  const td = (ref) => grid.querySelector(`[data-ref="${ref}"]`);
  const paintCell = (el, ref) => {
    const v = ev.get(ref); const txt = ev.display(ref);
    el.textContent = txt; el.title = cells[ref]?.startsWith('=') ? `${cells[ref]}` : '';
    el.classList.toggle('is-num', typeof v === 'number'); el.classList.toggle('is-err', !!(v && v.code));
    el.classList.toggle('is-fx', !!cells[ref]?.startsWith('='));
  };
  const build = () => {
    const table = h('table', { class: 'sheet-table' });
    table.append(h('thead', {}, h('tr', {}, h('th', { class: 'corner' }), Array.from({ length: cols }, (_, c) => h('th', { scope: 'col' }, colName(c))))));
    const tb = h('tbody');
    for (let r = 0; r < rows; r++) {
      const tr = h('tr', {}, h('th', { scope: 'row' }, String(r + 1)));
      for (let c = 0; c < cols; c++) { const ref = refName(c, r); const cell = h('td', { 'data-ref': ref, role: 'gridcell' }); paintCell(cell, ref); tr.append(cell); }
      tb.append(tr);
    }
    table.append(tb); grid.replaceChildren(table); select(sel, false);
  };
  const repaint = () => { ev = evaluateSheet(cells); for (const el of grid.querySelectorAll('td[data-ref]')) paintCell(el, el.dataset.ref); };
  function select(ref, focusBar = false) {
    grid.querySelector('td.sel')?.classList.remove('sel');
    sel = ref; nameBox.textContent = ref; bar.value = cells[ref] ?? '';
    const el = td(ref); if (el) { el.classList.add('sel'); el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }
    if (focusBar && canEdit) bar.focus();
  }
  const move = (dc, dr) => { const p = parseRef(sel); select(refName(Math.min(cols - 1, Math.max(0, p.c + dc)), Math.min(rows - 1, Math.max(0, p.r + dr)))); };
  const commit = () => {
    if (!canEdit) return;
    const v = bar.value; const old = cells[sel] ?? '';
    if (v === old) return;
    if (v === '') delete cells[sel]; else cells[sel] = v;
    dirty = true; status.textContent = 'Unsaved changes'; repaint();
  };
  grid.addEventListener('click', (e) => { const el = e.target.closest('td[data-ref]'); if (el) { commit(); select(el.dataset.ref, true); } });
  grid.addEventListener('keydown', (e) => {
    const k = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    if (k) { e.preventDefault(); move(...k); return; }
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); select(sel, true); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && canEdit) { e.preventDefault(); bar.value = ''; commit(); select(sel); return; }
    if (canEdit && e.key.length === 1 && !e.ctrlKey && !e.metaKey) { bar.value = ''; bar.focus(); }
  });
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); move(0, 1); grid.focus(); }
    else if (e.key === 'Tab') { e.preventDefault(); commit(); move(e.shiftKey ? -1 : 1, 0); grid.focus(); }
    else if (e.key === 'Escape') { bar.value = cells[sel] ?? ''; grid.focus(); }
  });
  bar.addEventListener('blur', () => commit());

  const save = async () => {
    commit();
    if (!dirty) { toast('No changes to save'); return; }
    try {
      const r = await api(`/api/docs/${doc.id}`, { method: 'PATCH', body: { content: { rows, cols, cells }, base_version: version } });
      version = r.doc.version; dirty = false; status.textContent = `Version ${version} · saved just now`; onSaved(r.doc); toast('Saved');
    } catch (e) {
      if (e.status === 409) { status.textContent = 'Not saved — changed elsewhere'; if (await confirmDialog('Newer version exists', 'Someone saved this sheet after you opened it. Reload to see it?', 'Reload')) docPage(doc.id); }
      else toast(e.message);
    }
  };
  const addRows = () => { if (rows >= MAX_ROWS) { toast(`Sheets have at most ${MAX_ROWS} rows`); return; } rows = Math.min(MAX_ROWS, rows + 10); dirty = true; status.textContent = 'Unsaved changes'; build(); };
  const addCol = () => { if (cols >= MAX_COLS) { toast(`Sheets have at most ${MAX_COLS} columns`); return; } cols += 1; dirty = true; status.textContent = 'Unsaved changes'; build(); };
  const help = () => sheet('Formulas', (s) => s.append(h('p', { class: 'muted small' }, 'Start with = . Use cell references (A1, $B$2), ranges (A1:B5) and + - * / ^ & % = <> < > <= >=.'),
    h('p', {}, FUNCTIONS.join(', ')), h('p', { class: 'muted small' }, 'Examples: =SUM(B2:B10) · =IF(C2>100,"high","low") · =VLOOKUP("Tea",A2:C9,3,FALSE) · =SUMIF(A2:A9,"Tea",C2:C9)')));
  const tools = h('div', { class: 'row sheet-tools' },
    canEdit ? h('button', { class: 'btn small', onclick: addRows }, icon('plus'), 'Rows') : null,
    canEdit ? h('button', { class: 'btn small', onclick: addCol }, icon('plus'), 'Column') : null,
    h('button', { class: 'btn small', onclick: help }, icon('help'), 'Functions'),
    h('span', { class: 'grow' }), status,
    canEdit ? h('button', { class: 'btn small primary', onclick: save }, icon('save'), 'Save') : null);
  build();
  const el = h('div', { class: 'sheet-doc' }, h('div', { class: 'sheet-fx' }, nameBox, h('span', { class: 'sheet-fx-label', 'aria-hidden': 'true' }, 'fx'), bar), grid, tools);
  return { el, dirty: () => dirty };
}

async function versionsSheet(d, reload) {
  let r;
  try { r = await api(`/api/docs/${d.id}/versions`); } catch (e) { toast(e.message); return; }
  sheet('Version history', (s, close) => {
    s.append(h('div', { class: 'list' }, r.versions.map((v) => h('div', { class: 'list-item doc-version' }, icon('history'),
      h('span', { class: 'grow' }, h('strong', {}, `Version ${v.version}${v.version === r.current ? ' (current)' : ''}`), h('span', { class: 'muted small' }, ` · ${fmtTime(v.created_at)} · ${v.author || 'unknown'}${v.note ? ' · ' + v.note : ''}`)),
      h('button', { class: 'btn small', onclick: async () => {
        try { const x = (await api(`/api/docs/${d.id}/versions/${v.version}`)).version; sheet(`Version ${v.version}`, (s2) => s2.append(h('h3', {}, x.title), d.format === 'sheet' ? h('pre', { class: 'doc-filetext' }, sheetToCsv(x.content) || '(empty)') : d.format === 'slides' ? h('pre', { class: 'doc-filetext' }, deckText(x.content)) : h('div', { class: 'md doc-md', html: markdown(x.content || '*(empty)*') }))); } catch (e) { toast(e.message); }
      } }, 'View'),
      v.version !== r.current && (d.access === 'owner' || d.access === 'edit') ? h('button', { class: 'btn small primary', onclick: async () => {
        if (!(await confirmDialog(`Restore version ${v.version}?`, 'This adds a new version with that content. Nothing in the history is removed.', 'Restore'))) return;
        try { await api(`/api/docs/${d.id}/versions/${v.version}/restore`, { method: 'POST', body: {} }); close(); toast('Restored'); reload(); } catch (e) { toast(e.message); }
      } }, 'Restore') : null))));
  });
}

async function shareSheet(d) {
  sheet('Share document', (s) => {
    const list = h('div', {}, skel());
    const email = h('input', { class: 'input', type: 'email', placeholder: 'name@example.com', 'aria-label': 'Email of an Approx account' });
    const perm = h('select', { class: 'input', 'aria-label': 'Permission' }, h('option', { value: 'view' }, 'Can view'), h('option', { value: 'edit' }, 'Can edit'));
    const load = async () => {
      try {
        const r = await api(`/api/docs/${d.id}/shares`);
        list.replaceChildren(r.shares.length ? h('div', { class: 'list' }, r.shares.map((x) => h('div', { class: 'list-item' }, icon('user'), h('span', { class: 'grow' }, x.email, h('span', { class: 'muted small' }, ` · ${x.permission === 'edit' ? 'can edit' : 'can view'}`)),
          h('button', { class: 'btn small', onclick: async () => { try { await api(`/api/docs/${d.id}/shares/${x.id}`, { method: 'DELETE' }); toast('Access removed'); load(); } catch (e) { toast(e.message); } } }, 'Remove'))))
          : h('p', { class: 'muted small' }, 'Only you can see this document.'));
      } catch (e) { list.replaceChildren(errBox(e, load)); }
    };
    s.append(h('p', { class: 'muted small' }, 'Share with another Approx account. They sign in to see it; nobody else can open it, and you can remove access at any time.'),
      h('div', { class: 'row doc-share-form' }, email, perm, h('button', { class: 'btn primary', onclick: async () => {
        try { await api(`/api/docs/${d.id}/shares`, { method: 'POST', body: { email: email.value, permission: perm.value } }); email.value = ''; toast('Shared'); load(); } catch (e) { toast(e.message, 4000); }
      } }, 'Share')), list);
    load();
  });
}

async function moveSheet(d, apply) {
  let folders;
  try { folders = (await api('/api/doc-folders')).folders; } catch (e) { toast(e.message); return; }
  const path = (f) => { const p = []; let c = f; for (let i = 0; c && i < 12; i++) { p.unshift(c.name); c = folders.find((x) => x.id === c.parent_id); } return p.join(' / '); };
  sheet('Move to folder', (s, close) => s.append(h('div', { class: 'list' },
    h('button', { class: 'list-item', onclick: () => { close(); apply(null).catch((e) => toast(e.message)); } }, icon(d.folder_id ? 'doc' : 'check'), h('span', { class: 'grow' }, 'No folder')),
    folders.map((f) => h('button', { class: 'list-item', onclick: () => { close(); apply(f.id).catch((e) => toast(e.message)); } }, icon(f.id === d.folder_id ? 'check' : 'folder'), h('span', { class: 'grow' }, path(f))))),
  folders.length ? null : h('p', { class: 'muted small' }, 'No folders yet — create one in Approx Doc.')));
}
async function projectSheet(d, apply) {
  let projects;
  try { projects = (await api('/api/projects')).projects || []; } catch (e) { toast(e.message); return; }
  sheet('Link to project', (s, close) => s.append(h('div', { class: 'list' },
    d.project_id ? h('button', { class: 'list-item', onclick: () => { close(); apply(null).catch((e) => toast(e.message)); } }, icon('close'), h('span', { class: 'grow' }, 'Unlink from project')) : null,
    projects.map((p) => h('button', { class: 'list-item', onclick: () => { close(); apply(p.id).catch((e) => toast(e.message)); } }, icon(p.id === d.project_id ? 'check' : 'projects'), h('span', { class: 'grow' }, p.name)))),
  projects.length ? null : h('p', { class: 'muted small' }, 'No projects yet.')));
}

// ================================================================== Document assistant
const ACTIONS = [
  ['ask', 'Ask', 'Ask a question about your documents'], ['summarize', 'Summarize', 'Key points, decisions, figures'],
  ['compare', 'Compare', 'Agreements and differences (2+ documents)'], ['extract', 'Extract', 'Pull specific items into a table'],
  ['analyze', 'Analyze data', 'Spreadsheets and CSV: figures, totals, trends'], ['report', 'Report', 'A structured report from the documents'],
  ['create', 'Create document', 'Write a new document'],
];
export async function docsAiPage(params) {
  const here = location.hash;
  setHeaderTitle('Document assistant'); setHeaderBack('#/docs');
  const sel = new Set(params.get('doc') ? [params.get('doc')] : []);
  const folder = params.get('folder');
  let action = sel.size ? 'summarize' : 'ask';
  const actionsEl = h('div', { class: 'doc-sections' });
  const prompt = h('textarea', { class: 'input', rows: '3', 'aria-label': 'Request', maxlength: '4000' });
  const saveCb = h('input', { type: 'checkbox', 'aria-label': 'Save the result as a document' });
  const pickEl = h('div', {}, skel());
  const out = h('div', { class: 'doc-ai-out' });
  const scopeNote = h('p', { class: 'muted small' });
  const run = h('button', { class: 'btn primary block' }, icon('spark'), 'Run');
  const renderActions = () => {
    actionsEl.replaceChildren(...ACTIONS.map(([k, l]) => h('button', { class: `chip doc-chip${k === action ? ' active' : ''}`, 'aria-pressed': String(k === action), onclick: () => { action = k; renderActions(); } }, l)));
    const a = ACTIONS.find((x) => x[0] === action);
    prompt.placeholder = { ask: 'What do you want to know?', extract: 'What should be extracted? e.g. every deadline with its owner', create: 'Describe the document to write', analyze: 'Optional focus, e.g. monthly totals', summarize: 'Optional focus', compare: 'Optional focus', report: 'Optional topic' }[action];
    scopeNote.textContent = `${a[2]}. ${folder ? 'Uses the documents in this folder.' : sel.size ? `Uses the ${sel.size} selected document${sel.size === 1 ? '' : 's'}.` : action === 'create' ? 'Select documents to use as sources (optional).' : 'Uses your AI Knowledge Base and recent documents — or select documents below.'}`;
  };
  setMain(page(h('div', { class: 'st-label' }, 'What should the assistant do?'), actionsEl, scopeNote, prompt,
    h('label', { class: 'row doc-save' }, saveCb, h('span', {}, 'Save the result as a new document')), run, out,
    folder ? null : h('div', { class: 'st-label' }, 'Sources'), folder ? null : pickEl));
  renderActions();
  run.addEventListener('click', async () => {
    run.disabled = true; run.replaceChildren(icon('spark'), 'Working…');
    out.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'skeleton line' }), h('div', { class: 'skeleton line' })));
    try {
      const r = await api('/api/docs/ai', { method: 'POST', body: { action, prompt: prompt.value, document_ids: folder ? undefined : [...sel], folder_id: folder || undefined, save: saveCb.checked } });
      if (location.hash !== here) return;
      out.replaceChildren(h('div', { class: 'card doc-answer' }, h('div', { class: 'md', html: markdown(r.text) }),
        r.sources.length ? h('div', { class: 'doc-sources' }, h('div', { class: 'st-label' }, 'Sources'), r.sources.map((x) => h('a', { class: `chip${r.cited.some((c) => c.id === x.id) ? ' active' : ''}`, href: `#/docs/${x.id}`, title: r.cited.some((c) => c.id === x.id) ? 'Cited in the answer' : 'Provided, not cited' }, `[${x.n}] ${x.title}`))) : null,
        h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => { navigator.clipboard.writeText(r.text); toast('Copied'); } }, icon('copy'), 'Copy'),
          r.doc ? h('a', { class: 'btn small primary', href: `#/docs/${r.doc.id}` }, icon('doc'), 'Open saved document') : null)));
    } catch (e) { out.replaceChildren(errBox(e)); }
    finally { run.disabled = false; run.replaceChildren(icon('spark'), 'Run'); }
  });
  if (folder) return;
  try {
    const r = await api('/api/docs?section=all');
    const shared = await api('/api/docs?section=shared').catch(() => ({ docs: [] }));
    if (location.hash !== here) return;
    const docs = [...r.docs, ...shared.docs];
    pickEl.replaceChildren(docs.length ? h('div', { class: 'st-group' }, docs.map((d) => docRow(d, { selectable: true, selected: sel.has(d.id), onSelect: (on) => { if (on) { if (sel.size >= 10) { toast('Choose up to 10 documents'); return; } sel.add(d.id); } else sel.delete(d.id); renderActions(); } })))
      : h('p', { class: 'muted' }, 'You have no documents yet. The assistant answers only from your documents, so add or upload some first.'));
  } catch (e) { pickEl.replaceChildren(errBox(e)); }
}

/** Save an assistant reply (or a whole chat) into Approx Doc — used from the chat. */
export async function saveMessageToDoc(messageId) {
  const r = await api('/api/docs/from-message', { method: 'POST', body: { message_id: messageId } });
  toast('Saved to Approx Doc'); return r.doc;
}
export async function saveChatToDoc(chatId) {
  const r = await api('/api/docs/from-chat', { method: 'POST', body: { chat_id: chatId } });
  toast('Chat saved to Approx Doc'); return r.doc;
}

function deckText(content) {
  try { return JSON.parse(content).slides.map((s, i) => `Slide ${i + 1}: ${s.title || '(untitled)'}${s.body ? `\n${s.body}` : ''}${s.body2 ? `\n${s.body2}` : ''}${s.image ? '\n[Image]' : ''}`).join('\n\n') || '(empty)'; } catch { return '(empty)'; }
}
