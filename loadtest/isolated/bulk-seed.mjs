// Approx AI — bulk synthetic data for the isolated load test (loadtest/isolated only).
//
// Fills the SCRATCH database of environment.mjs with filler rows, so the load test runs against large tables
// instead of nearly empty ones. Every row is synthetic: users are bulk-<n>@example.test with an unusable password
// hash, and chat/message text is generated filler. It writes straight into the scratch SQLite file with node:sqlite,
// because going through the HTTP API would take days at these sizes.
//
// Refuses to run on anything that is not a local file inside the scratch directory that environment.mjs created.
//
//   BULK_ROWS=10000000 node loadtest/isolated/environment.mjs     # ~10 million rows in total
// Split: 1% users, 1% projects, 10% chats, the rest messages (about 9 messages per chat).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function bulkSeed(dbFile, total, log = console.log) {
  const real = fs.realpathSync(path.dirname(dbFile));
  if (!real.startsWith(fs.realpathSync(os.tmpdir()) + path.sep) || !path.basename(real).startsWith('approx-isolated-')) {
    throw new Error(`bulk seed refused: ${dbFile} is not inside an isolated scratch directory`);
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -1048576;');
  const nUsers = Math.max(1, Math.floor(total / 100));
  const nProjects = nUsers;
  const nChats = Math.max(1, Math.floor(total / 10));
  const nMessages = Math.max(0, total - nUsers - nProjects - nChats);
  const now = Date.now();
  const yearMs = 365 * 24 * 3600 * 1000;
  const words = 'plan review draft budget launch customer report sprint meeting design invoice summary model data chart search answer follow update notes'.split(' ');
  const text = (i, n) => { let s = ''; for (let k = 0; k < n; k++) s += words[(i * 7 + k * 13) % words.length] + ' '; return s.trim(); };
  const ts = (i) => now - Math.floor(((i * 2654435761) % 1000003) / 1000003 * yearMs);
  const t0 = Date.now();
  const batch = (label, count, stmt, row) => {
    const step = 200_000;
    for (let start = 0; start < count; start += step) {
      db.exec('BEGIN');
      const end = Math.min(count, start + step);
      for (let i = start; i < end; i++) stmt.run(...row(i));
      db.exec('COMMIT');
      if ((end % 2_000_000) === 0 || end === count) log(`  bulk ${label}: ${end.toLocaleString('en-US')} / ${count.toLocaleString('en-US')} (${Math.round((Date.now() - t0) / 1000)} s)`);
    }
  };
  const uid = (i) => `bulk-u-${i}`;
  batch('users', nUsers, db.prepare("INSERT INTO users (id, email, password_hash, email_verified, created_at, updated_at) VALUES (?, ?, 'bulk-synthetic-no-login', 1, ?, ?)"),
    (i) => [uid(i), `bulk-${i}@example.test`, ts(i), ts(i)]);
  batch('projects', nProjects, db.prepare('INSERT INTO projects (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'),
    (i) => [`bulk-p-${i}`, uid(i % nUsers), `bulk project ${i}`, ts(i), ts(i)]);
  batch('chats', nChats, db.prepare("INSERT INTO chats (id, user_id, project_id, title, model_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'approx-sim', ?, ?)"),
    (i) => [`bulk-c-${i}`, uid(i % nUsers), i % 3 === 0 ? `bulk-p-${i % nProjects}` : null, `bulk chat ${text(i, 4)}`, ts(i), ts(i)]);
  batch('messages', nMessages, db.prepare('INSERT INTO messages (id, chat_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    (i) => { const c = i % nChats; return [`bulk-m-${i}`, `bulk-c-${c}`, uid(c % nUsers), i % 2 ? 'assistant' : 'user', text(i, 18), ts(i)]; });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE); ANALYZE;');
  db.close();
  const bytes = fs.readdirSync(path.dirname(dbFile)).reduce((s, f) => s + fs.statSync(path.join(path.dirname(dbFile), f)).size, 0);
  const result = { users: nUsers, projects: nProjects, chats: nChats, messages: nMessages, total: nUsers + nProjects + nChats + nMessages, seconds: Math.round((Date.now() - t0) / 1000), db_bytes: bytes };
  log(`  bulk done: ${result.total.toLocaleString('en-US')} rows in ${result.seconds} s, database ${(bytes / 1e9).toFixed(1)} GB`);
  return result;
}

// Run as its own process (environment.mjs does this), so no other SQLite connection shares this process's file locks.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  const [file, rows] = process.argv.slice(2);
  bulkSeed(file, parseInt(rows, 10)).then((r) => { fs.writeFileSync(`${file}.bulk.json`, JSON.stringify(r)); }, (e) => { console.error(e.message); process.exit(1); });
}
