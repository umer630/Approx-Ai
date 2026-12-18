// One-time move of the live database into the new Turso database (Dec 2026). The owner's old database account is
// lost, but the live app still holds its connection in APPROX_DB_URL / APPROX_DB_AUTH_TOKEN, so the copy runs here,
// server-side, and no credential ever leaves Vercel.
//   source = APPROX_DB_URL + APPROX_DB_AUTH_TOKEN  (only ever READ here; never changed or deleted)
//   target = TURSO_DATABASE_URL + TURSO_AUTH_TOKEN (the Vercel Turso integration's database)
// The route is disabled unless APPROX_DB_MOVE_TOKEN (32+ chars) is set, and every call must carry that token.
// Remove the env var once the move is verified, and the route switches itself off.
import crypto from 'node:crypto';
import { createClient } from '@libsql/client';
import { readJson, sendJson, HttpError } from '../http.js';
import { config } from '../config.js';

// Tests may use local files; production never can.
const fileOk = () => process.env.APPROX_DB_MOVE_ALLOW_FILE === '1' && config.env !== 'production';

const MIN_TOKEN = 32;
function checkToken(req, url) {
  const want = process.env.APPROX_DB_MOVE_TOKEN || '';
  if (want.length < MIN_TOKEN) throw new HttpError(404, 'not_found', 'Not found');
  const got = String(req.headers['x-approx-db-move-token'] || url?.searchParams.get('t') || '');
  const a = crypto.createHash('sha256').update(got).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  if (!crypto.timingSafeEqual(a, b)) throw new HttpError(404, 'not_found', 'Not found');
}

let _src, _dst;
function source() {
  const url = process.env.APPROX_DB_URL;
  if (!url || (url.startsWith('file:') && !fileOk())) throw new HttpError(409, 'no_source', 'APPROX_DB_URL is not a remote database');
  return (_src ||= createClient({ url, authToken: process.env.APPROX_DB_AUTH_TOKEN || undefined, intMode: 'number' }));
}
function target() {
  const url = process.env.TURSO_DATABASE_URL;
  if (!url || (url.startsWith('file:') && !fileOk())) throw new HttpError(409, 'no_target', 'TURSO_DATABASE_URL is not set');
  if (url === process.env.APPROX_DB_URL) throw new HttpError(409, 'same_database', 'Source and target are the same database');
  return (_dst ||= createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined, intMode: 'number' }));
}
import fs from 'node:fs';
import path from 'node:path';
const dbPrimary = () => { try { return process.env.APPROX_DB_PRIMARY || JSON.parse(fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../config/db-primary.json'), 'utf8')).primary; } catch { return 'source'; } };
const host = (u) => { try { return new URL(String(u).replace(/^libsql:/, 'https:')).host; } catch { return '?'; } };
const q = (name) => `"${String(name).replace(/"/g, '""')}"`;
const ifNotExists = (sql) => sql.replace(/^\s*CREATE\s+(UNIQUE\s+)?(TABLE|INDEX|TRIGGER|VIEW)\s+(?!IF\s+NOT\s+EXISTS)/i,
  (_m, u, kind) => `CREATE ${u || ''}${kind.toUpperCase()} IF NOT EXISTS `);

async function objects(c) {
  return (await c.execute(`SELECT type, name, tbl_name, sql FROM sqlite_master
    WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_litestream%' AND name NOT LIKE 'libsql_%'
    ORDER BY rowid`)).rows;
}
const isTable = (o) => o.type === 'table' && !/^\s*CREATE\s+VIRTUAL/i.test(o.sql);
const noRowid = (o) => /WITHOUT\s+ROWID/i.test(o.sql);

async function counts(c, tables) {
  const out = {};
  for (const t of tables) {
    try { out[t.name] = Number((await c.execute(`SELECT COUNT(*) AS n FROM ${q(t.name)}`)).rows[0].n); }
    catch { out[t.name] = null; }
  }
  return out;
}

async function status() {
  const src = source(), dst = target();
  const sObjs = await objects(src); const dObjs = await objects(dst);
  const sTables = sObjs.filter(isTable); const dNames = new Set(dObjs.filter(isTable).map((o) => o.name));
  const sc = await counts(src, sTables); const dc = await counts(dst, sTables.filter((t) => dNames.has(t.name)));
  const tables = sTables.map((t) => ({ name: t.name, source: sc[t.name], target: dNames.has(t.name) ? dc[t.name] : null }));
  const extra = [...dNames].filter((n) => !sTables.some((t) => t.name === n));
  return {
    source_host: host(process.env.APPROX_DB_URL), target_host: host(process.env.TURSO_DATABASE_URL),
    app_uses: dbPrimary(),
    tables, extra_target_tables: extra,
    matched: tables.every((t) => t.source === t.target),
    source_rows: tables.reduce((a, t) => a + (t.source || 0), 0), target_rows: tables.reduce((a, t) => a + (t.target || 0), 0),
    other_objects: { source: sObjs.length - sTables.length, target: dObjs.length - dNames.size },
  };
}

async function createTables() {
  const src = source(), dst = target();
  const sObjs = await objects(src); const dObjs = await objects(dst);
  const srcNames = new Set(sObjs.map((o) => o.name));
  const foreign = dObjs.filter((o) => isTable(o) && !srcNames.has(o.name)).map((o) => o.name);
  // Refuse to write into a database that holds tables the live app never had: it is not the empty new database.
  if (foreign.length) throw new HttpError(409, 'target_not_empty', `Target has other tables: ${foreign.slice(0, 10).join(', ')}`);
  const made = [];
  for (const o of sObjs.filter(isTable)) { await dst.execute(ifNotExists(o.sql)); made.push(o.name); }
  return { created_tables: made.length };
}

// Indexes, triggers and views come after the rows, so triggers never fire on copied data.
async function finish() {
  const src = source(), dst = target();
  const rest = (await objects(src)).filter((o) => !isTable(o));
  let n = 0;
  for (const o of rest) { await dst.execute(ifNotExists(o.sql)); n++; }
  return { created_other: n };
}

async function copy(body) {
  const src = source(), dst = target();
  const sTables = (await objects(src)).filter(isTable);
  const budgetMs = Math.min(Math.max(Number(body.budget_ms) || 40_000, 1_000), 45_000);
  const limit = Math.min(Math.max(Number(body.batch) || 300, 10), 1000);
  const started = Date.now();
  let ti = Math.max(0, sTables.findIndex((t) => t.name === body.table));
  if (body.table && sTables[ti]?.name !== body.table) throw new HttpError(400, 'bad_table', 'Unknown table');
  let after = Number(body.after) || 0; let copied = 0; let skipped = 0; const skippedAt = [];
  const upsert = body.mode !== 'insert';
  while (ti < sTables.length && Date.now() - started < budgetMs) {
    const t = sTables[ti];
    const sql = noRowid(t)
      ? `SELECT * FROM ${q(t.name)} ORDER BY 1 LIMIT ${limit} OFFSET ${after}`
      : `SELECT rowid AS "__rid", * FROM ${q(t.name)} WHERE rowid > ? ORDER BY rowid LIMIT ${limit}`;
    const r = await src.execute({ sql, args: noRowid(t) ? [] : [after] });
    if (!r.rows.length) { ti++; after = 0; continue; }
    const cols = r.columns.filter((c) => c !== '__rid');
    // Columns only, never the hidden rowid: an INTEGER PRIMARY KEY is a named column and is copied as is, and a text
    // key decides duplicates, so a second (catch-up) pass skips rows already copied without clashing with new ones.
    const colList = cols.map(q).join(', ');
    const marks = new Array(cols.length).fill('?').join(', ');
    // Only rows whose values really differ are updated, so append-only tables (audit log) are never touched.
    // Before the switch (mode "update", the default) a row that changed in the live database since the last pass is
    // updated in place by its primary key (no delete, so nothing cascades). After the switch (mode "insert") rows
    // already in the new database are never overwritten: only rows still missing are added.
    const pk = upsert ? await pkCols(src, t.name) : [];
    const rest = cols.filter((c) => !pk.includes(c));
    const sqlOne = pk.length
      ? `INSERT INTO ${q(t.name)} (${colList}) VALUES (${marks}) ON CONFLICT(${pk.map(q).join(', ')}) DO ${rest.length ? `UPDATE SET ${rest.map((c) => `${q(c)} = excluded.${q(c)}`).join(', ')} WHERE ${rest.map((c) => `${q(c)} IS NOT excluded.${q(c)}`).join(' OR ')}` : 'NOTHING'}`
      : `INSERT OR IGNORE INTO ${q(t.name)} (${colList}) VALUES (${marks})`;
    const stmts = r.rows.map((row) => ({ sql: sqlOne, args: cols.map((c) => row[c] ?? null) }));
    try { await dst.batch(stmts, 'write'); }
    catch {
      // One row clashed with another unique rule: write the rest one by one and count the rows left out.
      for (const st of stmts) { try { await dst.execute(st); } catch (e) { if (process.env.APPROX_DB_MOVE_DEBUG) console.error(t.name, e.message); skipped++; if (skippedAt.length < 20) skippedAt.push(t.name); } }
    }
    copied += r.rows.length;
    after = noRowid(t) ? after + r.rows.length : Number(r.rows[r.rows.length - 1].__rid);
  }
  const done = ti >= sTables.length;
  return { copied, skipped, skipped_tables: [...new Set(skippedAt)], mode: upsert ? 'update' : 'insert', done, next: done ? null : { table: sTables[ti].name, after } };
}

// Row-by-row check: every source row must exist in the target with exactly the same values, matched by primary key.
// Resumable like copy (table + after). Reports missing and mismatched keys (first 20 per call) without any values.
const rowHash = (row, cols) => crypto.createHash('sha256').update(JSON.stringify(cols.map((c) => {
  const v = row[c];
  return v instanceof ArrayBuffer ? Buffer.from(v).toString('base64') : ArrayBuffer.isView(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') : v ?? null;
}))).digest('hex');
async function pkCols(c, table) {
  const info = (await c.execute(`PRAGMA table_info(${q(table)})`)).rows;
  return info.filter((r) => Number(r.pk) > 0).sort((a, b) => Number(a.pk) - Number(b.pk)).map((r) => r.name);
}
async function verify(body) {
  const src = source(), dst = target();
  const sTables = (await objects(src)).filter(isTable);
  const budgetMs = Math.min(Math.max(Number(body.budget_ms) || 40_000, 1_000), 45_000);
  const limit = Math.min(Math.max(Number(body.batch) || 200, 10), 500);
  const started = Date.now();
  let ti = Math.max(0, sTables.findIndex((t) => t.name === body.table));
  if (body.table && sTables[ti]?.name !== body.table) throw new HttpError(400, 'bad_table', 'Unknown table');
  let after = Number(body.after) || 0;
  let checked = 0; const missing = []; const mismatched = []; const noKey = []; let problems = 0;
  while (ti < sTables.length && Date.now() - started < budgetMs) {
    const t = sTables[ti];
    const pk = await pkCols(src, t.name);
    if (!pk.length || noRowid(t)) { if (after === 0) noKey.push(t.name); ti++; after = 0; continue; }   // counts only
    const r = await src.execute({ sql: `SELECT rowid AS "__rid", * FROM ${q(t.name)} WHERE rowid > ? ORDER BY rowid LIMIT ${limit}`, args: [after] });
    if (!r.rows.length) { ti++; after = 0; continue; }
    const cols = r.columns.filter((c) => c !== '__rid');
    const where = pk.length === 1 ? `${q(pk[0])} IN (${r.rows.map(() => '?').join(',')})`
      : r.rows.map(() => `(${pk.map((k) => `${q(k)} = ?`).join(' AND ')})`).join(' OR ');
    const args = r.rows.flatMap((row) => pk.map((k) => row[k]));
    const d = await dst.execute({ sql: `SELECT ${cols.map(q).join(', ')} FROM ${q(t.name)} WHERE ${where}`, args });
    const key = (row) => JSON.stringify(pk.map((k) => row[k]));
    const theirs = new Map(d.rows.map((row) => [key(row), rowHash(row, cols)]));
    for (const row of r.rows) {
      const h = theirs.get(key(row));
      if (h === undefined) { problems++; if (missing.length < 20) missing.push({ table: t.name, key: pk.map((k) => row[k]) }); }
      else if (h !== rowHash(row, cols)) { problems++; if (mismatched.length < 20) mismatched.push({ table: t.name, key: pk.map((k) => row[k]) }); }
    }
    checked += r.rows.length;
    after = Number(r.rows[r.rows.length - 1].__rid);
  }
  const done = ti >= sTables.length;
  return { checked, problems, missing, mismatched, counts_only_tables: noKey, done, next: done ? null : { table: sTables[ti].name, after } };
}

async function handle(res, body) {
  res.setHeader('Cache-Control', 'no-store');
  const action = body?.action;
  let out;
  if (action === 'status') out = await status();
  else if (action === 'create_tables') out = await createTables();
  else if (action === 'copy') out = await copy(body);
  else if (action === 'finish') out = await finish();
  else if (action === 'verify') out = await verify(body);
  else throw new HttpError(400, 'bad_action', 'action must be status, create_tables, copy, verify or finish');
  sendJson(res, 200, out);
}

export function registerDbMoveRoutes(r) {
  r.post('/api/ops/db-move', async (req, res, ctx, params, url) => {
    checkToken(req, url);
    await handle(res, await readJson(req, 4096).catch(() => ({})));
  });
  // GET form, for running the move from Vercel's own tooling (which can only GET): same token, as ?t=.
  r.get('/api/ops/db-move', async (req, res, ctx, params, url) => {
    checkToken(req, url);
    const p = url.searchParams;
    await handle(res, { action: p.get('action'), table: p.get('table') || undefined, after: p.get('after'), batch: p.get('batch'), budget_ms: p.get('budget_ms'), mode: p.get('mode') || undefined });
  });
}
