// One-time database move: copies every table from APPROX_DB_URL into TURSO_DATABASE_URL, read-only on the source,
// idempotent, and closed to anyone without the move token.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-move-'));
process.env.APPROX_DB_URL = `file:${path.join(dir, 'old.db')}`;
process.env.APPROX_TEST_EPHEMERAL_DB = '1';
process.env.TURSO_DATABASE_URL = `file:${path.join(dir, 'new.db')}`;
process.env.APPROX_DB_MOVE_ALLOW_FILE = '1';
const TOKEN = 'm'.repeat(40);
process.env.APPROX_DB_MOVE_TOKEN = TOKEN;
const { req, makeUser, db, close } = await import('./helpers.js');
test.after(close);

const move = (body, token = TOKEN) => req('POST', '/api/ops/db-move', { body, headers: token ? { 'x-approx-db-move-token': token } : {} });

test('the move route is invisible without the right token', async () => {
  await makeUser();
  assert.equal((await move({ action: 'status' }, null)).status, 404);
  assert.equal((await move({ action: 'status' }, 'x'.repeat(40))).status, 404);
  assert.equal((await req('GET', '/api/ops/db-move?action=status&t=wrong')).status, 404);
  const g = await req('GET', `/api/ops/db-move?action=status&t=${TOKEN}`);
  assert.equal(g.status, 200);
  assert.ok(Array.isArray(g.data.tables));
});

test('create tables, copy every row, add indexes; counts match and a second pass changes nothing', async () => {
  for (let i = 0; i < 5; i++) await makeUser();
  const before = (await move({ action: 'status' })).data;
  assert.ok(before.source_rows > 0);
  assert.equal(before.target_rows, 0);
  assert.equal((await move({ action: 'create_tables' })).status, 200);
  let next = {}; let rounds = 0;
  do { const r = (await move({ action: 'copy', batch: 7, ...next })).data; next = r.next || {}; rounds++; if (r.done) break; } while (rounds < 500);
  assert.equal((await move({ action: 'finish' })).status, 200);
  const after = (await move({ action: 'status' })).data;
  assert.equal(after.matched, true, JSON.stringify(after.tables.filter((t) => t.source !== t.target)));
  // A catch-up pass picks up rows written after the first copy and skips the rest.
  await makeUser();
  let r; next = {};
  do { r = (await move({ action: 'copy', ...next })).data; next = r.next || {}; } while (!r.done);
  assert.equal((await move({ action: 'status' })).data.matched, true);
  // Row-by-row check passes on an exact copy, then catches a changed row and a missing row by key.
  const runVerify = async () => { let v, n = {}, problems = 0, checked = 0; const miss = [], diff = [];
    do { v = (await move({ action: 'verify', batch: 9, ...n })).data; n = v.next || {}; problems += v.problems; checked += v.checked; miss.push(...v.missing); diff.push(...v.mismatched); } while (!v.done);
    return { problems, checked, miss, diff }; };
  const ok = await runVerify();
  assert.equal(ok.problems, 0, JSON.stringify(ok)); assert.ok(ok.checked >= after.source_rows - 50);
  const dst0 = createClient({ url: process.env.TURSO_DATABASE_URL, intMode: 'number' });
  const two = (await dst0.execute('SELECT id FROM users ORDER BY id LIMIT 2')).rows;
  await dst0.execute({ sql: "UPDATE users SET email = 'changed@example.com' WHERE id = ?", args: [two[0].id] });
  await dst0.execute({ sql: 'DELETE FROM users WHERE id = ?', args: [two[1].id] });
  const bad = await runVerify();
  // The deleted user takes its own rows with it (foreign keys), and each one is reported as missing.
  assert.deepEqual(bad.diff.map((x) => [x.table, x.key[0]]), [['users', two[0].id]]);
  assert.deepEqual(bad.miss.filter((x) => x.table === 'users').map((x) => x.key[0]), [two[1].id]);
  assert.ok(bad.miss.some((x) => x.table === 'settings'));
  assert.equal(bad.problems, bad.diff.length + bad.miss.length);
  assert.equal(JSON.stringify(bad).includes('changed@example.com'), false, 'no values in the report');
  // After the switch, an "insert" pass adds only missing rows and never overwrites what the new database changed.
  next = {}; do { r = (await move({ action: 'copy', mode: 'insert', ...next })).data; next = r.next || {}; } while (!r.done);
  assert.equal((await dst0.execute({ sql: 'SELECT email FROM users WHERE id = ?', args: [two[0].id] })).rows[0].email, 'changed@example.com');
  assert.equal((await dst0.execute({ sql: 'SELECT COUNT(*) n FROM users WHERE id = ?', args: [two[1].id] })).rows[0].n, 1);
  // Before the switch, the default "update" pass puts changed rows back to the live values.
  dst0.close();
  next = {}; do { r = (await move({ action: 'copy', ...next })).data; next = r.next || {}; } while (!r.done);
  assert.equal(r.skipped, 0);
  { const f = await runVerify(); assert.equal(f.problems, 0, JSON.stringify(f)); }
  // Same user rows, byte for byte, in the new database.
  const dst = createClient({ url: process.env.TURSO_DATABASE_URL, intMode: 'number' });
  const a = await db.all('SELECT id, email FROM users ORDER BY id');
  const b = (await dst.execute('SELECT id, email FROM users ORDER BY id')).rows.map((x) => ({ id: x.id, email: x.email }));
  assert.deepEqual(b, a.map((x) => ({ id: x.id, email: x.email })));
  dst.close();
});

test('it refuses a target that holds tables the app never had', async () => {
  const dst = createClient({ url: process.env.TURSO_DATABASE_URL });
  await dst.execute('CREATE TABLE someone_elses (x)');
  dst.close();
  assert.equal((await move({ action: 'create_tables' })).status, 409);
});

test('Vercel Preview never uses the production database', async () => {
  const { chooseDatabase } = await import('../src/db.js');
  const prod = { APPROX_DB_URL: 'libsql://live.example', APPROX_DB_AUTH_TOKEN: 'a', TURSO_DATABASE_URL: 'libsql://new.example', TURSO_AUTH_TOKEN: 'b' };
  assert.equal(chooseDatabase({ ...prod, VERCEL_ENV: 'production' }).url, 'libsql://live.example');
  assert.equal(chooseDatabase({ ...prod, VERCEL_ENV: 'production' }, 'turso').url, 'libsql://new.example');
  for (const primary of ['source', 'turso']) {
    assert.throws(() => chooseDatabase({ ...prod, VERCEL_ENV: 'preview' }, primary), (e) => e.code === 'preview_database_not_configured');
    assert.throws(() => chooseDatabase({ ...prod, VERCEL_ENV: 'preview', APPROX_PREVIEW_DB_URL: 'libsql://new.example' }, primary), (e) => e.code === 'preview_database_not_configured');
    const pv = chooseDatabase({ ...prod, VERCEL_ENV: 'preview', APPROX_PREVIEW_DB_URL: 'libsql://preview.example', APPROX_PREVIEW_DB_AUTH_TOKEN: 'p' }, primary);
    assert.deepEqual(pv, { url: 'libsql://preview.example', authToken: 'p', preview: true });
  }
});

test('the backup copy keeps working while Maintenance Mode is ON (still token-only); client API stays closed', async () => {
  const { resetMaintenanceCache } = await import('../src/maintenance.js');
  await db.run("INSERT INTO platform_settings (key,value,updated_by,updated_at) VALUES ('maintenance','{\"on\":true,\"since\":1}','test',1) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  resetMaintenanceCache();
  try {
    assert.equal((await req('GET', '/api/chats')).status, 503, 'client API is closed');
    assert.equal((await move({ action: 'status' }, null)).status, 404, 'no token: still invisible');
    assert.equal((await req('GET', '/api/ops/db-move?action=status&t=wrong')).status, 404);
    const s = await move({ action: 'status' });
    assert.equal(s.status, 200); assert.ok(Array.isArray(s.data.tables));
    assert.equal((await move({ action: 'verify' })).status, 200);
  } finally {
    await db.run("DELETE FROM platform_settings WHERE key = 'maintenance'"); resetMaintenanceCache();
  }
});
