// Sidebar for the new layout: pinned chats, the person's own sections (Work, Ideas…) and a short Recents list.
// Sections hold only the person's own live chats; deleting a section never deletes its chats, they just leave it.
import { one, all, run, now, tx } from '../db.js';
import { readJson, sendJson, notFound, newId, str, HttpError } from '../http.js';
import { requireUser } from '../security.js';
import { readPrefs } from '../prefs.js';

const MAX_SECTIONS = 20;
const PER_SECTION = 50;
const DAY = 86_400_000;
export const SUGGESTED_SECTIONS = ['Work', 'Saved for later', 'Ideas', 'Personal'];

async function ownSection(uid, id) {
  const s = await one('SELECT * FROM chat_sections WHERE id = ? AND user_id = ?', String(id), uid);
  if (!s) throw notFound('Section not found');
  return s;
}
const view = (s, chats = []) => ({ id: s.id, name: s.name, position: s.position, created_at: s.created_at, chats });

export function registerSectionRoutes(r) {
  // Everything the new sidebar shows, in one request.
  r.get('/api/sidebar', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const prefs = readPrefs((await one('SELECT prefs FROM settings WHERE user_id = ?', u.id))?.prefs);
    const live = 'user_id = ? AND deleted_at IS NULL AND temporary = 0 AND session_id IS NULL';
    const pinIds = prefs.pinned_chats;
    const pinRows = pinIds.length ? await all(`SELECT id, title, updated_at FROM chats WHERE ${live} AND id IN (${pinIds.map(() => '?').join(',')})`, u.id, ...pinIds) : [];
    const pinned = pinIds.map((id) => pinRows.find((x) => x.id === id)).filter(Boolean);
    const secs = await all('SELECT * FROM chat_sections WHERE user_id = ? ORDER BY position, created_at', u.id);
    const inSec = secs.length ? await all(`SELECT id, title, updated_at, section_id FROM chats WHERE ${live} AND archived = 0 AND section_id IS NOT NULL ORDER BY updated_at DESC`, u.id) : [];
    const sections = secs.map((s) => view(s, inSec.filter((c) => c.section_id === s.id).slice(0, PER_SECTION).map(({ section_id, ...c }) => c)));
    // Recents: chats not pinned and not in a section, from the last day (or week), and never fewer than the last three.
    const span = prefs.recents_span === 'week' ? 7 * DAY : DAY;
    const loose = await all(`SELECT id, title, updated_at FROM chats WHERE ${live} AND archived = 0 AND section_id IS NULL ORDER BY updated_at DESC LIMIT 40`, u.id);
    const unpinned = loose.filter((c) => !pinIds.includes(c.id));
    const since = now() - span;
    const recents = unpinned.filter((c, i) => i < 3 || c.updated_at >= since).slice(0, 20);
    const total = (await one(`SELECT COUNT(*) n FROM chats WHERE ${live} AND archived = 0`, u.id)).n;
    const scheduled = (await one('SELECT COUNT(*) n FROM scheduled_tasks WHERE user_id = ?', u.id)).n;
    const pp = prefs.pinned_projects || [];
    const projRows = pp.length ? await all(`SELECT id, name FROM projects WHERE user_id = ? AND id IN (${pp.map(() => '?').join(',')})`, u.id, ...pp) : [];
    const pinned_projects = pp.map((id) => projRows.find((x) => x.id === id)).filter(Boolean);
    sendJson(res, 200, { pinned, pinned_projects, sections, recents, recents_span: prefs.recents_span, more_chats: Math.max(0, total - pinned.length - recents.length - inSec.length),
      has_scheduled: scheduled > 0, suggested_sections: SUGGESTED_SECTIONS.filter((n) => !secs.some((s) => s.name.toLowerCase() === n.toLowerCase())) });
  });

  r.get('/api/sections', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { sections: (await all('SELECT * FROM chat_sections WHERE user_id = ? ORDER BY position, created_at', u.id)).map((s) => view(s)) });
  });

  r.post('/api/sections', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    const name = str(b.name, 'name', { min: 1, max: 40 }).trim();
    if (!name) throw new HttpError(400, 'invalid_request', 'name is required');
    const s = await tx(async () => {
      const n = (await one('SELECT COUNT(*) n, COALESCE(MAX(position), -1) p FROM chat_sections WHERE user_id = ?', u.id));
      if (n.n >= MAX_SECTIONS) throw new HttpError(400, 'too_many_sections', `You can have up to ${MAX_SECTIONS} sections.`);
      if (await one('SELECT id FROM chat_sections WHERE user_id = ? AND lower(name) = lower(?)', u.id, name)) throw new HttpError(409, 'section_exists', 'You already have a section with that name.');
      const row = { id: newId('sec_'), user_id: u.id, name, position: n.p + 1, created_at: now() };
      await run('INSERT INTO chat_sections (id, user_id, name, position, created_at) VALUES (?,?,?,?,?)', row.id, row.user_id, row.name, row.position, row.created_at);
      return row;
    });
    sendJson(res, 201, { section: view(s) });
  });

  r.patch('/api/sections/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const s = await ownSection(u.id, p.id);
    const b = await readJson(req);
    if (b.name !== undefined) {
      const name = str(b.name, 'name', { min: 1, max: 40 }).trim();
      if (!name) throw new HttpError(400, 'invalid_request', 'name is required');
      if (await one('SELECT id FROM chat_sections WHERE user_id = ? AND lower(name) = lower(?) AND id <> ?', u.id, name, s.id)) throw new HttpError(409, 'section_exists', 'You already have a section with that name.');
      await run('UPDATE chat_sections SET name = ? WHERE id = ?', name, s.id);
    }
    if (b.position !== undefined) {
      const pos = Number(b.position);
      if (!Number.isInteger(pos) || pos < 0 || pos > 1000) throw new HttpError(400, 'invalid_request', 'position must be a whole number from 0 to 1000');
      await run('UPDATE chat_sections SET position = ? WHERE id = ?', pos, s.id);
    }
    sendJson(res, 200, { section: view(await ownSection(u.id, s.id)) });
  });

  r.delete('/api/sections/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const s = await ownSection(u.id, p.id);
    await tx(async () => {
      await run('UPDATE chats SET section_id = NULL WHERE user_id = ? AND section_id = ?', u.id, s.id);
      await run('DELETE FROM chat_sections WHERE id = ? AND user_id = ?', s.id, u.id);
    });
    sendJson(res, 200, { deleted: true });
  });

  // Move a chat into a section, or out of one (section_id null).
  r.put('/api/chats/:id/section', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const c = await one('SELECT id FROM chats WHERE id = ? AND user_id = ? AND deleted_at IS NULL', String(p.id), u.id);
    if (!c) throw notFound('Chat not found');
    const b = await readJson(req);
    const sid = b.section_id == null || b.section_id === '' ? null : (await ownSection(u.id, b.section_id)).id;
    await run('UPDATE chats SET section_id = ? WHERE id = ? AND user_id = ?', sid, c.id, u.id);
    sendJson(res, 200, { chat_id: c.id, section_id: sid });
  });
}
