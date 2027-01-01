// Approx Doc — documents, folders, versions, favorites, sharing, search and a document assistant grounded in the
// person's own documents. Same account, same session and same URL as the rest of Approx: every query is scoped to the
// signed-in user, and a shared document is reachable only through an active (not revoked) share to that user.
import { one, all, run, now } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, HttpError, securityHeaders, isEmail } from '../http.js';
import { requireUser, rateLimit } from '../security.js';
import { complete, selectPassages } from '../engine.js';
import * as storage from '../storage.js';
import { normalizeSheet, sheetToCsv } from '../../../web/js/formula.js';
import { normalizeDeck, deckOutline, SlidesError } from '../../../web/js/slides.js';
import { deckToPptx, deckToPdf } from '../slidesexport.js';
import { markdownToDocx } from '../docxexport.js';
import { markdownToPdf, markdownToHtml, markdownToText, markdownTablesToXlsx, sheetToXlsx, parseCsv, sendFile } from '../docexport.js';

const KINDS = ['note', 'file', 'ai_response', 'chat_record', 'report'];
const CATEGORIES = ['general', 'technical', 'business'];
const MAX_CONTENT = 2_000_000;
const MAX_SLIDES_CONTENT = 3_200_000; // presentations carry their images (data URLs); Vercel accepts request bodies up to 4.5 MB
const FORMATS = ['markdown', 'sheet', 'slides'];
const maxFor = (format) => (format === 'slides' ? MAX_SLIDES_CONTENT : MAX_CONTENT);
const tooLarge = (format) => bad(format === 'slides' ? 'Presentation is too large (images included, about 3 MB). Use fewer or smaller images.' : 'Document is too large (max 2,000,000 characters)', 'too_large');
const SECTIONS = ['all', 'files', 'recent', 'favorites', 'shared', 'projects', 'technical', 'business', 'chats', 'knowledge', 'archived'];

const forbidden = (msg) => new HttpError(403, 'forbidden', msg);
const s = (v, name, max, { required = false } = {}) => {
  if (v === undefined || v === null || v === '') { if (required) throw bad(`${name} is required`); return null; }
  if (typeof v !== 'string') throw bad(`${name} must be text`);
  const t = v.trim();
  if (required && !t) throw bad(`${name} is required`);
  if (t.length > max) throw bad(`${name} is too long (max ${max} characters)`);
  return t;
};

/** 'owner' | 'edit' | 'view' | null — what this user may do with the document. */
export async function docAccess(userId, docId) {
  const d = await one('SELECT * FROM documents WHERE id = ?', String(docId));
  if (!d) return { doc: null, access: null };
  if (d.user_id === userId) return { doc: d, access: 'owner' };
  const sh = await one("SELECT permission FROM document_shares WHERE document_id = ? AND user_id = ? AND revoked_at IS NULL ORDER BY permission = 'edit' DESC LIMIT 1", d.id, userId);
  return { doc: sh ? d : null, access: sh ? sh.permission : null };
}
async function need(userId, docId, level) {
  const { doc, access } = await docAccess(userId, docId);
  if (!doc) throw notFound('Document not found');
  const ok = level === 'view' ? true : level === 'edit' ? access === 'owner' || access === 'edit' : access === 'owner';
  if (!ok) throw forbidden(level === 'edit' ? 'You can view this document but not edit it' : 'Only the owner can do this');
  return { doc, access };
}
async function ownFolder(userId, id) {
  if (!id) return null;
  const f = await one('SELECT id FROM doc_folders WHERE id = ? AND user_id = ?', String(id), userId);
  if (!f) throw bad('Folder not found', 'folder_not_found');
  return f.id;
}
async function ownProject(userId, id) {
  if (!id) return null;
  const p = await one('SELECT id FROM projects WHERE id = ? AND user_id = ?', String(id), userId);
  if (!p) throw bad('Project not found', 'project_not_found');
  return p.id;
}

function view(d, access, extra = {}) {
  return {
    id: d.id, title: d.title, kind: d.kind, format: d.format || 'markdown', category: d.category, folder_id: d.folder_id, project_id: d.project_id,
    file_id: d.file_id, source_type: d.source_type, source_id: d.source_id, knowledge: !!d.knowledge, version: d.version,
    archived: !!d.archived_at, archived_at: d.archived_at, last_opened_at: d.last_opened_at, created_at: d.created_at, updated_at: d.updated_at,
    access, owner: access === 'owner', ...extra,
  };
}

/** Text the assistant and search can read: the document body, or the extracted text of its file. */
async function readable(d) {
  if (d.format === 'sheet') { try { const csv = sheetToCsv(d.content); return csv ? `Spreadsheet "${d.title}" (computed values, CSV):\n${csv}` : ''; } catch { return ''; } }
  if (d.format === 'slides') { try { const o = deckOutline(d.content || ''); return o ? `Presentation "${d.title}":\n${o}` : ''; } catch { return ''; } }
  if (d.content) return d.content;
  if (d.file_id) {
    const f = await one("SELECT extracted_text FROM files WHERE id = ? AND user_id = ? AND scan_status = 'clean'", d.file_id, d.user_id);
    return f?.extracted_text || '';
  }
  return '';
}

/** Content for storage: Markdown as given; a sheet or a presentation validated and normalised (JSON). */
function storedContent(format, content) {
  if (format === 'slides') {
    try { return JSON.stringify(normalizeDeck(content ?? '')); } catch (e) { throw bad(e instanceof SlidesError ? e.message : 'Presentation data is not valid', 'invalid_slides'); }
  }
  if (format !== 'sheet') return typeof content === 'string' ? content : '';
  try { return JSON.stringify(normalizeSheet(content ?? '')); } catch (e) { throw bad(e.message, 'invalid_sheet'); }
}

export async function createDoc(u, b, extra = {}) {
  const title = s(b.title, 'title', 200, { required: true });
  const kind = extra.kind || (KINDS.includes(b.kind) ? b.kind : 'note');
  const category = b.category === undefined ? 'general' : CATEGORIES.includes(b.category) ? b.category : (() => { throw bad('category must be general, technical or business'); })();
  const format = FORMATS.includes(b.format) ? b.format : 'markdown';
  const content = storedContent(format, b.content);
  if (content.length > maxFor(format)) throw tooLarge(format);
  let fileId = null;
  if (b.file_id) {
    const f = await one("SELECT id, scan_status FROM files WHERE id = ? AND user_id = ?", String(b.file_id), u.id);
    if (!f) throw bad('File not found', 'file_not_found');
    if (f.scan_status !== 'clean') throw forbidden('This file did not pass the security scan');
    fileId = f.id;
  }
  const id = newId('doc_'); const t = now();
  if (format !== 'markdown' && fileId) throw bad('A sheet or presentation cannot be attached to an uploaded file');
  await run(`INSERT INTO documents (id,user_id,folder_id,project_id,title,kind,format,category,content,file_id,source_type,source_id,knowledge,version,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`, id, u.id, await ownFolder(u.id, b.folder_id), await ownProject(u.id, b.project_id), title,
  fileId && !extra.kind ? 'file' : kind, format, category, content, fileId, extra.source_type || null, extra.source_id || null, b.knowledge ? 1 : 0, t, t);
  await run('INSERT INTO document_versions (document_id,version,title,content,author_id,note,created_at) VALUES (?,?,?,?,?,?,?)', id, 1, title, content, u.id, extra.note || 'Created', t);
  return one('SELECT * FROM documents WHERE id = ?', id);
}

function snippet(text, q) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return '';
  const a = Math.max(0, i - 60);
  return (a ? '…' : '') + text.slice(a, i + q.length + 100).replace(/\s+/g, ' ').trim() + '…';
}

export function registerDocRoutes(r) {
  // ---------- folders ----------
  r.get('/api/doc-folders', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const arch = url.searchParams.get('archived') === '1';
    const rows = await all(`SELECT f.*, (SELECT COUNT(*) FROM documents d WHERE d.folder_id = f.id AND d.archived_at IS NULL) AS doc_count
      FROM doc_folders f WHERE f.user_id = ? AND (f.archived_at IS ${arch ? 'NOT ' : ''}NULL) ORDER BY f.name COLLATE NOCASE`, u.id);
    sendJson(res, 200, { folders: rows.map((f) => ({ id: f.id, name: f.name, parent_id: f.parent_id, project_id: f.project_id, archived: !!f.archived_at, doc_count: Number(f.doc_count), created_at: f.created_at, updated_at: f.updated_at })) });
  });
  r.post('/api/doc-folders', async (req, res, ctx) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const name = s(b.name, 'name', 120, { required: true });
    const parent = await ownFolder(u.id, b.parent_id);
    if (parent) {   // keep nesting reasonable
      let depth = 1; let cur = parent;
      while (cur && depth < 12) { cur = (await one('SELECT parent_id FROM doc_folders WHERE id = ?', cur))?.parent_id; depth++; }
      if (depth >= 12) throw bad('Folders can be nested at most 10 levels deep');
    }
    const id = newId('dfl_'); const t = now();
    await run('INSERT INTO doc_folders (id,user_id,parent_id,project_id,name,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', id, u.id, parent, await ownProject(u.id, b.project_id), name, t, t);
    sendJson(res, 201, { folder: { id, name, parent_id: parent, project_id: b.project_id || null, archived: false, doc_count: 0, created_at: t, updated_at: t } });
  });
  r.patch('/api/doc-folders/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const f = await one('SELECT * FROM doc_folders WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!f) throw notFound('Folder not found');
    const name = b.name !== undefined ? s(b.name, 'name', 120, { required: true }) : f.name;
    let parent = f.parent_id;
    if (b.parent_id !== undefined) {
      parent = await ownFolder(u.id, b.parent_id);
      for (let cur = parent, i = 0; cur && i < 20; i++) {         // never move a folder inside itself
        if (cur === f.id) throw bad('A folder cannot be moved inside itself');
        cur = (await one('SELECT parent_id FROM doc_folders WHERE id = ?', cur))?.parent_id;
      }
    }
    const arch = b.archived === undefined ? f.archived_at : b.archived ? (f.archived_at || now()) : null;
    await run('UPDATE doc_folders SET name = ?, parent_id = ?, archived_at = ?, updated_at = ? WHERE id = ?', name, parent, arch, now(), f.id);
    sendJson(res, 200, { ok: true });
  });
  r.delete('/api/doc-folders/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const f = await one('SELECT * FROM doc_folders WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!f) throw notFound('Folder not found');
    const n = await one('SELECT (SELECT COUNT(*) FROM documents WHERE folder_id = ?) + (SELECT COUNT(*) FROM doc_folders WHERE parent_id = ?) AS n', f.id, f.id);
    if (Number(n.n)) throw new HttpError(409, 'folder_not_empty', 'Move or delete what is inside this folder first');
    await run('DELETE FROM doc_folders WHERE id = ?', f.id);
    sendJson(res, 200, { ok: true });
  });

  // ---------- documents ----------
  r.get('/api/docs', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const sp = url.searchParams;
    const section = SECTIONS.includes(sp.get('section')) ? sp.get('section') : 'all';
    const q = (sp.get('q') || '').trim().slice(0, 200);
    const where = []; const args = [];
    let from = 'documents d';
    if (section === 'shared') {
      from = "documents d JOIN document_shares sh ON sh.document_id = d.id AND sh.user_id = ? AND sh.revoked_at IS NULL"; args.push(u.id);
      where.push('d.archived_at IS NULL');
    } else {
      where.push('d.user_id = ?'); args.push(u.id);
      where.push(section === 'archived' ? 'd.archived_at IS NOT NULL' : 'd.archived_at IS NULL');
      if (section === 'files') where.push("d.kind = 'file'");
      if (section === 'chats') where.push("d.kind IN ('chat_record','ai_response')");
      if (section === 'technical' || section === 'business') { where.push('d.category = ?'); args.push(section); }
      if (section === 'knowledge') where.push('d.knowledge = 1');
      if (section === 'projects') where.push('d.project_id IS NOT NULL');
      if (section === 'favorites') { where.push('d.id IN (SELECT document_id FROM document_favorites WHERE user_id = ?)'); args.push(u.id); }
    }
    if (sp.get('folder_id')) { where.push('d.folder_id = ?'); args.push(sp.get('folder_id')); } else if (sp.get('root') === '1') where.push('d.folder_id IS NULL');
    if (sp.get('project_id')) { where.push('d.project_id = ?'); args.push(sp.get('project_id')); }
    if (q) {
      const like = `%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
      where.push(`(d.title LIKE ? ESCAPE '\\' OR d.content LIKE ? ESCAPE '\\' OR d.file_id IN (SELECT id FROM files WHERE user_id = d.user_id AND extracted_text LIKE ? ESCAPE '\\'))`);
      args.push(like, like, like);
    }
    const order = section === 'recent' ? 'COALESCE(d.last_opened_at, d.updated_at) DESC' : 'd.updated_at DESC';
    const rows = await all(`SELECT d.*, (SELECT 1 FROM document_favorites fv WHERE fv.user_id = ? AND fv.document_id = d.id) AS fav,
      (SELECT filename FROM files WHERE id = d.file_id) AS filename, (SELECT size FROM files WHERE id = d.file_id) AS file_size,
      (SELECT name FROM projects WHERE id = d.project_id) AS project_name
      FROM ${from} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${section === 'recent' ? 30 : 300}`, u.id, ...args);
    const docs = [];
    for (const d of rows) {
      const access = d.user_id === u.id ? 'owner' : (await docAccess(u.id, d.id)).access;
      let snip = '';
      if (q) snip = (d.format === 'slides' ? snippet(await readable(d), q) : snippet(d.content || '', q)) || (d.file_id ? snippet(await readable(d), q) : '') || '';
      docs.push(view(d, access, { favorite: !!d.fav, filename: d.filename || null, file_size: d.file_size ?? null, project_name: d.project_name || null, snippet: snip, preview: d.format === 'sheet' || d.format === 'slides' ? '' : (d.content || '').slice(0, 160) }));
    }
    sendJson(res, 200, { section, docs });
  });

  r.post('/api/docs', async (req, res, ctx) => {
    const u = requireUser(ctx); const b = await readJson(req, 4 * 1024 * 1024);
    const d = await createDoc(u, b);
    sendJson(res, 201, { doc: view(d, 'owner', { content: d.content }) });
  });

  r.get('/api/docs/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const { doc: d, access } = await need(u.id, p.id, 'view');
    if (access === 'owner') await run('UPDATE documents SET last_opened_at = ? WHERE id = ?', now(), d.id);
    const fav = await one('SELECT 1 AS x FROM document_favorites WHERE user_id = ? AND document_id = ?', u.id, d.id);
    const file = d.file_id ? await one("SELECT id, filename, mime, kind, size, extracted_text FROM files WHERE id = ? AND user_id = ? AND scan_status = 'clean'", d.file_id, d.user_id) : null;
    const owner = access === 'owner' ? null : await one('SELECT email FROM users WHERE id = ?', d.user_id);
    sendJson(res, 200, {
      doc: view(d, access, {
        content: d.content, favorite: !!fav, owner_email: owner?.email || null,
        file: file ? { id: file.id, filename: file.filename, mime: file.mime, kind: file.kind, size: file.size, text_preview: (file.extracted_text || '').slice(0, 200_000), has_text: !!file.extracted_text } : null,
      }),
    });
  });

  r.patch('/api/docs/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const b = await readJson(req, 4 * 1024 * 1024);
    const ownerOnly = ['folder_id', 'project_id', 'category', 'knowledge', 'archived'].some((k) => b[k] !== undefined);
    const { doc: d } = await need(u.id, p.id, ownerOnly ? 'owner' : 'edit');
    const title = b.title !== undefined ? s(b.title, 'title', 200, { required: true }) : d.title;
    const content = b.content === undefined ? d.content : d.format === 'sheet' || d.format === 'slides' ? storedContent(d.format, b.content)
      : typeof b.content === 'string' ? b.content : (() => { throw bad('content must be text'); })();
    if (content.length > maxFor(d.format)) throw tooLarge(d.format);
    const changed = title !== d.title || content !== d.content;
    if (changed && b.base_version !== undefined && Number(b.base_version) !== d.version) {
      throw new HttpError(409, 'version_conflict', 'This document was changed by someone else. Reload to see the latest version.', { version: d.version });
    }
    const version = changed ? d.version + 1 : d.version;
    const folder = b.folder_id !== undefined ? await ownFolder(u.id, b.folder_id) : d.folder_id;
    const project = b.project_id !== undefined ? await ownProject(u.id, b.project_id) : d.project_id;
    const category = b.category !== undefined ? (CATEGORIES.includes(b.category) ? b.category : (() => { throw bad('category must be general, technical or business'); })()) : d.category;
    const knowledge = b.knowledge !== undefined ? (b.knowledge ? 1 : 0) : d.knowledge;
    const archived = b.archived !== undefined ? (b.archived ? (d.archived_at || now()) : null) : d.archived_at;
    const t = now();
    // Optimistic concurrency at the database level too: the row changes only if nobody saved in between.
    const up = await run(`UPDATE documents SET title = ?, content = ?, version = ?, folder_id = ?, project_id = ?, category = ?, knowledge = ?, archived_at = ?, updated_at = ?
      WHERE id = ? AND version = ?`, title, content, version, folder, project, category, knowledge, archived, t, d.id, d.version);
    if (!up.rowsAffected && !up.changes) throw new HttpError(409, 'version_conflict', 'This document was changed by someone else. Reload to see the latest version.');
    if (changed) await run('INSERT INTO document_versions (document_id,version,title,content,author_id,note,created_at) VALUES (?,?,?,?,?,?,?)', d.id, version, title, content, u.id, s(b.note, 'note', 200) || '', t);
    const nd = await one('SELECT * FROM documents WHERE id = ?', d.id);
    sendJson(res, 200, { doc: view(nd, d.user_id === u.id ? 'owner' : 'edit', { content: nd.content }) });
  });

  r.delete('/api/docs/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const { doc: d } = await need(u.id, p.id, 'owner');
    if (!d.archived_at) throw new HttpError(409, 'not_archived', 'Archive the document first; only archived documents can be deleted permanently');
    await run('DELETE FROM documents WHERE id = ?', d.id);   // versions, shares and favorites go with it (ON DELETE CASCADE); the uploaded file stays in Files
    sendJson(res, 200, { ok: true });
  });

  r.post('/api/docs/:id/favorite', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const { doc: d } = await need(u.id, p.id, 'view');
    if (b.favorite === false) await run('DELETE FROM document_favorites WHERE user_id = ? AND document_id = ?', u.id, d.id);
    else await run('INSERT OR IGNORE INTO document_favorites (user_id,document_id,created_at) VALUES (?,?,?)', u.id, d.id, now());
    sendJson(res, 200, { favorite: b.favorite !== false });
  });

  // ---------- versions ----------
  r.get('/api/docs/:id/versions', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const { doc: d } = await need(u.id, p.id, 'view');
    const rows = await all('SELECT v.version, v.title, v.note, v.created_at, length(v.content) AS size, us.email AS author FROM document_versions v LEFT JOIN users us ON us.id = v.author_id WHERE v.document_id = ? ORDER BY v.version DESC LIMIT 200', d.id);
    sendJson(res, 200, { current: d.version, versions: rows.map((v) => ({ ...v, size: Number(v.size), author: v.author === u.email ? 'You' : v.author })) });
  });
  r.get('/api/docs/:id/versions/:v', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const { doc: d } = await need(u.id, p.id, 'view');
    const v = await one('SELECT version, title, content, note, created_at FROM document_versions WHERE document_id = ? AND version = ?', d.id, Number(p.v));
    if (!v) throw notFound('Version not found');
    sendJson(res, 200, { version: v });
  });
  r.post('/api/docs/:id/versions/:v/restore', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const { doc: d } = await need(u.id, p.id, 'edit');
    const v = await one('SELECT title, content FROM document_versions WHERE document_id = ? AND version = ?', d.id, Number(p.v));
    if (!v) throw notFound('Version not found');
    const nv = d.version + 1; const t = now();   // restoring adds a new version; history is never rewritten
    await run('UPDATE documents SET title = ?, content = ?, version = ?, updated_at = ? WHERE id = ?', v.title, v.content, nv, t, d.id);
    await run('INSERT INTO document_versions (document_id,version,title,content,author_id,note,created_at) VALUES (?,?,?,?,?,?,?)', d.id, nv, v.title, v.content, u.id, `Restored version ${Number(p.v)}`, t);
    sendJson(res, 200, { version: nv });
  });

  // ---------- sharing (with other Approx accounts, by email; revocable) ----------
  r.get('/api/docs/:id/shares', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const { doc: d } = await need(u.id, p.id, 'owner');
    const rows = await all('SELECT s.id, s.permission, s.created_at, us.email FROM document_shares s JOIN users us ON us.id = s.user_id WHERE s.document_id = ? AND s.revoked_at IS NULL ORDER BY s.created_at', d.id);
    sendJson(res, 200, { shares: rows });
  });
  r.post('/api/docs/:id/shares', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const { doc: d } = await need(u.id, p.id, 'owner');
    await rateLimit(`doc-share:${u.id}`, 30, 3_600_000);
    const email = String(b.email || '').trim().toLowerCase();
    if (!isEmail(email)) throw bad('Enter a valid email address');
    const permission = b.permission === 'edit' ? 'edit' : 'view';
    const target = await one('SELECT id FROM users WHERE lower(email) = ?', email);
    // Same answer for "no such account" and "cannot share": the response never reveals who has an Approx account.
    if (!target || target.id === u.id) throw bad('That person needs an Approx account with this email before you can share with them', 'share_target_unavailable');
    await run('UPDATE document_shares SET revoked_at = ? WHERE document_id = ? AND user_id = ? AND revoked_at IS NULL', now(), d.id, target.id);
    const id = newId('dsh_');
    await run('INSERT INTO document_shares (id,document_id,owner_id,user_id,permission,created_at) VALUES (?,?,?,?,?,?)', id, d.id, u.id, target.id, permission, now());
    sendJson(res, 201, { share: { id, email, permission } });
  });
  r.delete('/api/docs/:id/shares/:sid', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const { doc: d } = await need(u.id, p.id, 'owner');
    const up = await run('UPDATE document_shares SET revoked_at = ? WHERE id = ? AND document_id = ? AND revoked_at IS NULL', now(), p.sid, d.id);
    if (!up.rowsAffected && !up.changes) throw notFound('Share not found');
    sendJson(res, 200, { ok: true });
  });

  // ---------- download (note → .md; file → the original upload) ----------
  r.get('/api/docs/:id/download', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const { doc: d } = await need(u.id, p.id, 'view');
    securityHeaders(res);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    if (d.file_id) {
      const f = await one("SELECT * FROM files WHERE id = ? AND user_id = ? AND scan_status = 'clean'", d.file_id, d.user_id);
      if (!f || /chunked:/.test(f.scan_detail || '')) throw notFound('File not found');
      const data = await storage.get('uploads', f.storage_key);
      if (!data) throw notFound('File content not found');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`, 'Content-Length': data.length, 'Cache-Control': 'private, no-store' });
      return res.end(data);
    }
    const base = d.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\.(md|csv|pptx|pdf|docx|xlsx|html|txt|json)$/i, '').slice(0, 100) || 'document';
    if (d.format === 'slides') {
      const want = url.searchParams.get('format') === 'pdf' ? 'pdf' : 'pptx';
      let file;
      try { file = want === 'pdf' ? deckToPdf(d.content || '', { title: d.title }) : deckToPptx(d.content || '', { title: d.title, now: d.updated_at }); } catch (e) { throw bad(e instanceof SlidesError ? e.message : 'This presentation could not be exported', 'export_failed'); }
      const type = want === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
      res.writeHead(200, { 'Content-Type': type, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${base}.${want}`)}`, 'Content-Length': file.length, 'Cache-Control': 'private, no-store' });
      return res.end(file);
    }
    const sheet = d.format === 'sheet';
    const want = url.searchParams.get('format') || (sheet ? 'csv' : 'md');
    if (['pdf', 'xlsx'].includes(want)) await rateLimit(`export:${u.id}`, 120, 3600_000);   // the heavier conversions
    const sub = `Approx AI document · updated ${new Date(d.updated_at || Date.now()).toISOString().slice(0, 10)}`;
    if (sheet) {
      // Sheets: CSV (computed values), Excel (.xlsx, formulas kept where Excel knows them), PDF, HTML or JSON.
      let csv; try { csv = sheetToCsv(d.content); } catch (e) { throw bad(e.message, 'export_failed'); }
      const rows = parseCsv(csv); const mdTable = rows.length ? [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map((r) => `| ${r.map((v) => String(v).replace(/\|/g, '\\|')).join(' | ')} |`).join('\n') : '';
      const make = {
        csv: () => '\uFEFF' + csv, xlsx: () => sheetToXlsx(d.content, { title: d.title }),
        pdf: () => markdownToPdf({ title: d.title, markdown: mdTable, subtitle: sub }), html: () => markdownToHtml({ title: d.title, markdown: mdTable }),
        json: () => JSON.stringify({ title: d.title, rows }, null, 2),
      };
      if (!make[want]) throw bad('A sheet downloads as csv, xlsx, pdf, html or json', 'bad_format');
      return sendFile(res, make[want](), `${base}.${want}`, want);
    }
    const md = `# ${d.title}\n\n${d.content || ''}`;
    const make = {
      md: () => md,
      docx: () => markdownToDocx({ title: d.title, markdown: d.content || '', updatedAt: d.updated_at }),   // headings, lists, tables, links, Urdu right-to-left
      pdf: () => markdownToPdf({ title: d.title, markdown: d.content || '', subtitle: sub }),
      html: () => markdownToHtml({ title: d.title, markdown: d.content || '' }),
      txt: () => markdownToText({ title: d.title, markdown: d.content || '' }),
      xlsx: () => { const x = markdownTablesToXlsx(d.content || '', { title: d.title }); if (!x) throw bad('This document has no tables to put in a spreadsheet', 'no_tables'); return x; },
    };
    if (!make[want]) throw bad('A document downloads as md, docx, pdf, html, txt or xlsx', 'bad_format');
    return sendFile(res, make[want](), `${base}.${want}`, want);
  });

  // ---------- save from chat ----------
  r.post('/api/docs/from-message', async (req, res, ctx) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const m = await one("SELECT m.id, m.content, m.role, c.title AS chat_title, c.project_id FROM messages m JOIN chats c ON c.id = m.chat_id WHERE m.id = ? AND m.user_id = ? AND c.user_id = ?", String(b.message_id || ''), u.id, u.id);
    if (!m) throw notFound('Message not found');
    if (!m.content.trim()) throw bad('This message has no text to save');
    const title = s(b.title, 'title', 200) || `${m.role === 'assistant' ? 'AI response' : 'Note'} — ${m.chat_title}`.slice(0, 200);
    const d = await createDoc(u, { ...b, title, content: m.content, project_id: b.project_id ?? m.project_id }, { kind: m.role === 'assistant' ? 'ai_response' : 'note', source_type: 'message', source_id: m.id, note: 'Saved from chat' });
    sendJson(res, 201, { doc: view(d, 'owner') });
  });
  r.post('/api/docs/from-chat', async (req, res, ctx) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const c = await one('SELECT id, title, project_id FROM chats WHERE id = ? AND user_id = ? AND deleted_at IS NULL', String(b.chat_id || ''), u.id);
    if (!c) throw notFound('Chat not found');
    const msgs = await all("SELECT role, content, created_at FROM messages WHERE chat_id = ? AND role IN ('user','assistant') AND status = 'complete' ORDER BY created_at, rowid", c.id);
    if (!msgs.length) throw bad('This chat has no messages to save');
    const content = msgs.map((m) => `### ${m.role === 'user' ? 'You' : 'Approx'} — ${new Date(m.created_at).toISOString().slice(0, 16).replace('T', ' ')} UTC\n\n${m.content}`).join('\n\n---\n\n');
    const d = await createDoc(u, { ...b, title: s(b.title, 'title', 200) || `Chat record — ${c.title}`.slice(0, 200), content: content.slice(0, MAX_CONTENT), project_id: b.project_id ?? c.project_id }, { kind: 'chat_record', source_type: 'chat', source_id: c.id, note: 'Saved from chat' });
    sendJson(res, 201, { doc: view(d, 'owner') });
  });
  r.post('/api/docs/from-artifact', async (req, res, ctx) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const a = await one('SELECT a.id, a.title, a.project_id, v.content FROM artifacts a JOIN artifact_versions v ON v.artifact_id = a.id AND v.version = a.current_version WHERE a.id = ? AND a.user_id = ?', String(b.artifact_id || ''), u.id);
    if (!a) throw notFound('Artifact not found');
    const d = await createDoc(u, { ...b, title: s(b.title, 'title', 200) || a.title, content: a.content, project_id: b.project_id ?? a.project_id }, { kind: 'report', source_type: 'artifact', source_id: a.id, note: 'Saved from artifact' });
    sendJson(res, 201, { doc: view(d, 'owner') });
  });

  // ---------- document assistant (answers only from the person's own or shared documents, with sources) ----------
  r.post('/api/docs/ai', async (req, res, ctx) => {
    const u = requireUser(ctx); const b = await readJson(req);
    const action = ['ask', 'summarize', 'compare', 'extract', 'report', 'create', 'analyze'].includes(b.action) ? b.action : 'ask';
    const prompt = s(b.prompt, 'prompt', 4000, { required: action === 'ask' || action === 'create' || action === 'extract' }) || '';
    await rateLimit(`docs-ai:${u.id}`, 60, 3_600_000);

    // Which documents: explicit ids (each checked), a folder or project of the person's, or their knowledge base + recent docs.
    let docs = [];
    if (Array.isArray(b.document_ids) && b.document_ids.length) {
      if (b.document_ids.length > 10) throw bad('Choose up to 10 documents');
      for (const id of b.document_ids) docs.push((await need(u.id, id, 'view')).doc);
    } else if (b.folder_id) {
      docs = await all('SELECT * FROM documents WHERE user_id = ? AND folder_id = ? AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 25', u.id, await ownFolder(u.id, b.folder_id));
    } else if (b.project_id) {
      docs = await all('SELECT * FROM documents WHERE user_id = ? AND project_id = ? AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 25', u.id, await ownProject(u.id, b.project_id));
    } else if (action !== 'create') {
      docs = await all(`SELECT d.* FROM documents d WHERE d.archived_at IS NULL AND (d.user_id = ? OR d.id IN (SELECT document_id FROM document_shares WHERE user_id = ? AND revoked_at IS NULL))
        ORDER BY d.knowledge DESC, d.updated_at DESC LIMIT 40`, u.id, u.id);
    }
    if (action === 'compare' && docs.length < 2) throw bad('Choose at least two documents to compare');
    const sources = [];
    for (const d of docs) { const text = await readable(d); if (text.trim()) sources.push({ id: d.id, title: d.title, extracted_text: text, filename: `${sources.length + 1}` }); }
    if (action !== 'create' && !sources.length) {
      throw new HttpError(422, 'no_readable_documents', docs.length ? 'These documents have no readable text yet (for example a scanned PDF or an image). Nothing to answer from.' : 'There are no documents to answer from. Add or upload a document first.');
    }

    const task = {
      ask: `Answer this question using only the sources: ${prompt}`,
      summarize: `Summarize ${sources.length > 1 ? 'each source and then the set as a whole' : 'the source'}: key points, decisions, figures and open questions.${prompt ? ' Focus: ' + prompt : ''}`,
      compare: `Compare the sources: what they agree on, where they differ (with specifics), and what is only in one of them.${prompt ? ' Focus: ' + prompt : ''}`,
      extract: `Extract the following from the sources as a Markdown table, with one row per item and a Source column: ${prompt}`,
      report: `Write a structured report (title, executive summary, findings, details, recommendations) based on the sources.${prompt ? ' Topic: ' + prompt : ''}`,
      analyze: `Analyze the source data: structure, key figures, totals or averages you can verify from the text, trends and anomalies. Show calculations you rely on.${prompt ? ' Focus: ' + prompt : ''}`,
      create: `Write the document described below in Markdown.${sources.length ? ' Use the sources where relevant and cite them.' : ''}\n\n${prompt}`,
    }[action];
    const budget = 60_000;
    const picked = sources.length ? selectPassages(sources, prompt || task, budget) : new Map();
    let ctxText = '';
    for (const src of sources) {
      const parts = picked.get(src.filename);
      if (parts?.length) ctxText += `\n\n<source n="${src.filename}" title="${src.title.replace(/"/g, '')}">\n${parts.join('\n…\n')}\n</source>`;
    }
    const systemExtra = sources.length
      ? `You are Approx Doc's document assistant. Use ONLY the numbered sources below. Cite them inline as [n]. If the sources do not contain the answer, say so plainly and do not guess or use outside knowledge for facts about these documents.\n<sources>${ctxText}\n</sources>`
      : "You are Approx Doc's writing assistant. Write clear, well-structured Markdown.";
    const out = await complete({ user: u, chat: null, text: task.slice(0, 90_000), requestedMode: 'medium', source: 'docs', requestId: ctx.requestId || newId('req_'), history: [], skipMemoryCapture: true, systemExtra });
    const used = sources.filter((x) => new RegExp(`\\[${x.filename}\\]`).test(out.text)).map((x) => ({ n: Number(x.filename), id: x.id, title: x.title }));
    let saved = null;
    if (b.save && !out.refused && out.text.trim()) {
      const title = s(b.title, 'title', 200) || ({ create: prompt.slice(0, 80), report: 'Report', summarize: 'Summary', compare: 'Comparison', extract: 'Extraction', analyze: 'Analysis', ask: 'Answer' }[action] + (sources.length === 1 && action !== 'create' ? ` — ${sources[0].title}` : '')).slice(0, 200);
      const refs = sources.length ? `\n\n---\n**Sources:** ${sources.map((x) => `[${x.filename}] ${x.title}`).join('; ')}` : '';
      saved = view(await createDoc(u, { title, content: out.text + refs, folder_id: b.folder_id, project_id: b.project_id }, { kind: action === 'create' ? 'note' : 'report', source_type: 'docs_ai', note: `Created by the document assistant (${action})` }), 'owner');
    }
    sendJson(res, 200, {
      action, text: out.text, refused: !!out.refused,
      sources: sources.map((x) => ({ n: Number(x.filename), id: x.id, title: x.title })), cited: used,
      usage: { prompt_tokens: out.usage?.prompt_tokens || 0, completion_tokens: out.usage?.completion_tokens || 0 }, doc: saved,
    });
  });
}
