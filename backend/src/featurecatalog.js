// Admin Feature Catalogue + the 12-year Tuesday/Friday release calendar.
//
// * The calendar is computed, not stored: every Tuesday and Friday from PROGRAM_START up to (not including)
//   PROGRAM_END, numbered D1, D2, … in date order. Nothing in it deploys anything.
// * Features are rows in `feature_catalog`. A feature moves through: proposed → approved/rejected (approval),
//   not_started → in_progress → done (implementation), not_tested → passed/failed (staging tests), and finally a
//   production decision (pending → approved_for_production → released, or rejected). Production approval is refused
//   unless the feature is approved AND its staging tests passed. Every change is kept in the feature's history.
// * Seeded once (when the table is empty) from the existing roadmap proposals, all as "proposed".
import { one, all, run, now } from './db.js';
import { bad, notFound } from './http.js';
import SEED from './data/roadmap-seed.js';
import * as REV from './data/roadmap-rev-2026-12-18.js';

export const PROGRAM_START = '2026-12-15';   // first Tuesday after the programme was set (Sat 12 Dec 2026)
export const PROGRAM_YEARS = 12;
export const CATEGORIES = ['UI/UX', 'AI models and routing', 'Approx Code', 'Approx Work', 'Education', 'Productivity and automation',
  'Voice and meetings', 'Connectors and integrations', 'Admin and HR tools', 'Security and privacy', 'Performance and scalability', 'New technologies'];
export const PRIORITIES = ['critical', 'high', 'medium', 'low'];
export const APPROVAL = ['proposed', 'approved', 'rejected'];
export const IMPL = ['not_started', 'in_progress', 'done'];
export const TESTS = ['not_tested', 'passed', 'failed'];
export const PROMOTION = ['pending', 'approved_for_production', 'released', 'rejected'];
// The roadmap's areas map onto the programme categories.
const AREA = { AI: 'AI models and routing', Accessibility: 'UI/UX', Artifacts: 'Productivity and automation', Chat: 'UI/UX', Code: 'Approx Code',
  Education: 'Education', Files: 'Productivity and automation', Mobile: 'UI/UX', Performance: 'Performance and scalability', Projects: 'Productivity and automation',
  Quality: 'Performance and scalability', Security: 'Security and privacy', Settings: 'UI/UX', UX: 'UI/UX', Work: 'Approx Work' };

const day = (iso) => new Date(`${iso}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
let _slots = null;
/** Every Tuesday and Friday in the programme, as [{ id: 'D1', date: '2026-12-15', weekday: 'Tue' }, …]. */
export function releaseSlots() {
  if (_slots) return _slots;
  const start = day(PROGRAM_START), end = new Date(start); end.setUTCFullYear(end.getUTCFullYear() + PROGRAM_YEARS);
  const out = [];
  for (let d = new Date(start); d < end; d.setUTCDate(d.getUTCDate() + 1)) {
    const w = d.getUTCDay();
    if (w === 2 || w === 5) out.push({ id: `D${out.length + 1}`, date: iso(d), weekday: w === 2 ? 'Tue' : 'Fri' });
  }
  return (_slots = out);
}
export function programSummary() {
  const s = releaseSlots(), end = day(PROGRAM_START); end.setUTCFullYear(end.getUTCFullYear() + PROGRAM_YEARS); end.setUTCDate(end.getUTCDate() - 1);
  return { start: PROGRAM_START, end: iso(end), years: PROGRAM_YEARS, tuesdays: s.filter((x) => x.weekday === 'Tue').length,
    fridays: s.filter((x) => x.weekday === 'Fri').length, total_releases: s.length, first: s[0], last: s.at(-1) };
}
const slotOf = (id) => releaseSlots().find((x) => x.id === id) || null;

let seeded = false;
async function ensureSeed() {
  if (seeded) return;
  if (!(await one('SELECT 1 x FROM feature_catalog LIMIT 1'))) {
    const t = now();
    for (const f of SEED) {
      await run(`INSERT OR IGNORE INTO feature_catalog (id, name, description, category, priority, release_id, dependencies, approval, impl_status, test_status,
        promotion, test_requirements, release_notes, history, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      `f_${f.id.toLowerCase()}`, f.name, f.description, AREA[f.category] || 'UI/UX', 'medium', f.id, '[]', 'proposed', 'not_started', 'not_tested',
      'pending', f.acceptance.join('\n'), '', JSON.stringify([{ at: t, by: 'system', change: 'Imported from the roadmap as a proposal' }]), t, t);
    }
  }
  await applyRevision();
  seeded = true;
}

// The code review of 18 Dec 2026 (data/roadmap-rev-2026-12-18.js), applied once. It never changes an owner's
// approval, tests or production decision, and only re-plans proposals the owner has not approved, rejected or released.
async function applyRevision() {
  const marker = `f_${REV.added[0].id.toLowerCase()}`;
  if (await one('SELECT 1 x FROM feature_catalog WHERE id = ?', marker)) return;
  const t = now(); const by = `roadmap review ${REV.REVISION}`;
  const note = async (id, change, sets = {}) => {
    const f = await one('SELECT * FROM feature_catalog WHERE id = ?', id); if (!f) return;
    const history = [...JSON.parse(f.history || '[]'), { at: t, by, change }].slice(-100);
    const keys = Object.keys(sets);
    await run(`UPDATE feature_catalog SET ${keys.map((k) => `${k} = ?, `).join('')}history = ?, updated_at = ? WHERE id = ?`, ...keys.map((k) => sets[k]), JSON.stringify(history), t, id);
  };
  for (const [sid, why] of Object.entries(REV.done)) {
    const f = await one('SELECT impl_status FROM feature_catalog WHERE id = ?', `f_${sid.toLowerCase()}`);
    if (f && f.impl_status !== 'done') await note(`f_${sid.toLowerCase()}`, `Already in the app: ${why}`, { impl_status: 'done' });
  }
  for (const [sid, why] of Object.entries(REV.started)) {
    const f = await one('SELECT impl_status FROM feature_catalog WHERE id = ?', `f_${sid.toLowerCase()}`);
    if (f && f.impl_status === 'not_started') await note(`f_${sid.toLowerCase()}`, `Partly built: ${why}`, { impl_status: 'in_progress' });
  }
  for (const a of REV.added) {
    await run(`INSERT OR IGNORE INTO feature_catalog (id, name, description, category, priority, release_id, dependencies, approval, impl_status, test_status,
      promotion, test_requirements, release_notes, history, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    `f_${a.id.toLowerCase()}`, a.name, a.description, a.category, a.priority, null, '[]', 'proposed', 'not_started', 'not_tested', 'pending',
    a.acceptance.join('\n'), '', JSON.stringify([{ at: t, by, change: 'Proposed in the code review' }]), t, t);
  }
  // Re-plan untouched proposals from the first release slot after today.
  const today = new Date(t).toISOString().slice(0, 10);
  const slots = releaseSlots(); let k = slots.findIndex((x) => x.date > today); if (k < 0) return;
  const free = await all("SELECT id, release_id FROM feature_catalog WHERE approval = 'proposed' AND impl_status IN ('not_started', 'in_progress') AND promotion = 'pending'");
  const num = (r) => (r ? Number(String(r).slice(1)) : 1e9);
  const pos = new Map(REV.order.map((x, i) => [`f_${x.toLowerCase()}`, i]));
  free.sort((a, b) => (pos.get(a.id) ?? 1e6) - (pos.get(b.id) ?? 1e6) || num(a.release_id) - num(b.release_id) || a.id.localeCompare(b.id));
  for (const f of free) {
    const slot = slots[k++]; if (!slot) break;
    if (f.release_id !== slot.id) await note(f.id, `Release: ${f.release_id ?? '—'} → ${slot.id} (${slot.date})`, { release_id: slot.id });
  }
}

const view = (r) => ({ id: r.id, name: r.name, description: r.description, category: r.category, priority: r.priority,
  release_id: r.release_id, planned_date: slotOf(r.release_id)?.date || null, dependencies: JSON.parse(r.dependencies || '[]'),
  approval: r.approval, impl_status: r.impl_status, test_status: r.test_status, test_results: r.test_results || '', promotion: r.promotion,
  test_requirements: r.test_requirements, release_notes: r.release_notes, history: JSON.parse(r.history || '[]'), created_at: r.created_at, updated_at: r.updated_at });

export async function listFeatures({ q = '', category = '', approval = '', release = '' } = {}) {
  await ensureSeed();
  const where = ['1=1'], args = [];
  if (q) { where.push('(name LIKE ? OR description LIKE ? OR id LIKE ? OR release_id = ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`, q.toUpperCase()); }
  if (category) { where.push('category = ?'); args.push(category); }
  if (approval) { where.push('approval = ?'); args.push(approval); }
  if (release) { where.push('release_id = ?'); args.push(release.toUpperCase()); }
  const rows = await all(`SELECT * FROM feature_catalog WHERE ${where.join(' AND ')}
    ORDER BY CAST(substr(COALESCE(release_id, 'D999999'), 2) AS INTEGER), name LIMIT 500`, ...args);
  const counts = await all('SELECT approval k, COUNT(*) n FROM feature_catalog GROUP BY approval');
  return { features: rows.map(view), counts: Object.fromEntries(counts.map((c) => [c.k, c.n])), total: (await one('SELECT COUNT(*) n FROM feature_catalog')).n };
}

const pick = (v, list, name) => { if (!list.includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}`); return v; };
const text = (v, name, max, min = 0) => { const s = String(v ?? '').trim(); if (s.length < min || s.length > max) throw bad(`${name} must be ${min ? `${min}–` : 'at most '}${max} characters`); return s; };

export async function createFeature(b, actor) {
  await ensureSeed();
  const t = now(), id = `f_${t.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const rel = b.release_id ? String(b.release_id).toUpperCase() : null;
  if (rel && !slotOf(rel)) throw bad(`Unknown release ${rel}`);
  await run(`INSERT INTO feature_catalog (id, name, description, category, priority, release_id, dependencies, approval, impl_status, test_status, promotion,
    test_requirements, release_notes, history, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  id, text(b.name, 'name', 120, 1), text(b.description, 'description', 2000), pick(b.category || 'UI/UX', CATEGORIES, 'category'),
  pick(b.priority || 'medium', PRIORITIES, 'priority'), rel, '[]', 'proposed', 'not_started', 'not_tested', 'pending',
  text(b.test_requirements, 'test requirements', 4000), '', JSON.stringify([{ at: t, by: actor, change: 'Proposed' }]), t, t);
  return view(await one('SELECT * FROM feature_catalog WHERE id = ?', id));
}

export async function updateFeature(id, b, actor) {
  await ensureSeed();
  const f = await one('SELECT * FROM feature_catalog WHERE id = ?', id);
  if (!f) throw notFound('Feature not found');
  const next = { ...f };
  const changes = [];
  const set = (k, v, label) => { if (v !== undefined && v !== f[k]) { next[k] = v; changes.push(`${label}: ${f[k] ?? '—'} → ${v ?? '—'}`); } };
  if (b.name !== undefined) set('name', text(b.name, 'name', 120, 1), 'Name');
  if (b.description !== undefined) set('description', text(b.description, 'description', 2000), 'Description');
  if (b.category !== undefined) set('category', pick(b.category, CATEGORIES, 'category'), 'Category');
  if (b.priority !== undefined) set('priority', pick(b.priority, PRIORITIES, 'priority'), 'Priority');
  if (b.release_id !== undefined) { const r = b.release_id ? String(b.release_id).toUpperCase() : null; if (r && !slotOf(r)) throw bad(`Unknown release ${r}`); set('release_id', r, 'Release'); }
  if (b.approval !== undefined) set('approval', pick(b.approval, APPROVAL, 'approval'), 'Approval');
  if (b.impl_status !== undefined) set('impl_status', pick(b.impl_status, IMPL, 'implementation status'), 'Implementation');
  if (b.test_status !== undefined) set('test_status', pick(b.test_status, TESTS, 'test status'), 'Staging tests');
  if (b.test_results !== undefined) set('test_results', text(b.test_results, 'test results', 4000), 'Test results');
  if (b.test_requirements !== undefined) set('test_requirements', text(b.test_requirements, 'test requirements', 4000), 'Test requirements');
  if (b.release_notes !== undefined) set('release_notes', text(b.release_notes, 'release notes', 4000), 'Release notes');
  if (b.dependencies !== undefined) {
    const deps = (Array.isArray(b.dependencies) ? b.dependencies : String(b.dependencies).split(',')).map((x) => String(x).trim()).filter(Boolean).slice(0, 20);
    for (const d of deps) { if (d === id) throw bad('A feature cannot depend on itself'); if (!(await one('SELECT 1 x FROM feature_catalog WHERE id = ?', d))) throw bad(`Unknown dependency ${d}`); }
    set('dependencies', JSON.stringify(deps), 'Dependencies');
  }
  if (b.promotion !== undefined) {
    const p = pick(b.promotion, PROMOTION, 'production decision');
    if ((p === 'approved_for_production' || p === 'released') && (next.approval !== 'approved' || next.test_status !== 'passed'))
      throw bad('Production promotion needs an approved feature whose staging tests passed');
    if (p === 'released' && next.impl_status !== 'done') throw bad('Only a finished feature can be marked released');
    if (p === 'released') {
      for (const d of JSON.parse(next.dependencies || '[]')) {
        const dep = await one('SELECT name, promotion FROM feature_catalog WHERE id = ?', d);
        if (dep && dep.promotion !== 'released') throw bad(`Dependency “${dep.name}” is not released yet`);
      }
    }
    set('promotion', p, 'Production');
  }
  if (!changes.length) return view(f);
  const history = [...JSON.parse(f.history || '[]'), { at: now(), by: actor, change: changes.join('; ') }].slice(-100);
  await run(`UPDATE feature_catalog SET name=?, description=?, category=?, priority=?, release_id=?, dependencies=?, approval=?, impl_status=?, test_status=?,
    test_results=?, promotion=?, test_requirements=?, release_notes=?, history=?, updated_at=? WHERE id = ?`,
  next.name, next.description, next.category, next.priority, next.release_id, next.dependencies, next.approval, next.impl_status, next.test_status,
  next.test_results || '', next.promotion, next.test_requirements, next.release_notes, JSON.stringify(history), now(), id);
  return view(await one('SELECT * FROM feature_catalog WHERE id = ?', id));
}

/** Release calendar page: slots with the features assigned to each. */
export async function releaseCalendar({ from = 0, limit = 40 } = {}) {
  await ensureSeed();
  const slots = releaseSlots().slice(Math.max(0, from), Math.max(0, from) + Math.min(200, Math.max(1, limit)));
  const ids = slots.map((s) => s.id);
  const rows = ids.length ? await all(`SELECT * FROM feature_catalog WHERE release_id IN (${ids.map(() => '?').join(',')})`, ...ids) : [];
  return { summary: programSummary(), from, slots: slots.map((s) => ({ ...s, features: rows.filter((r) => r.release_id === s.id).map(view) })) };
}

export async function releaseHistory() {
  await ensureSeed();
  return (await all("SELECT * FROM feature_catalog WHERE promotion IN ('released','approved_for_production') ORDER BY updated_at DESC LIMIT 200")).map(view);
}
