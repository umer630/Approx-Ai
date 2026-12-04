// Approx Doc Supabase migration, executed in real Postgres (PGlite) on top of the core schema, with the same auth stub
// as supabase-rls.test.js. Checks: additive + idempotent, owner access, share view/edit, revocation, no re-sharing,
// no reading other people's favorites, anon gets nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const CORE = fs.readFileSync(new URL('../../supabase/migrations/20261127000000_approx_core.sql', import.meta.url), 'utf8');
const DOC = fs.readFileSync(new URL('../../supabase/migrations/20261204000000_approx_doc.sql', import.meta.url), 'utf8')
  + fs.readFileSync(new URL('../../supabase/migrations/20261204010000_approx_doc_format.sql', import.meta.url), 'utf8')
  + fs.readFileSync(new URL('../../supabase/migrations/20261205000000_approx_doc_slides.sql', import.meta.url), 'utf8');
const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const t = 1795300000000;
const as = async (sub, fn) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${sub || ''}', false); set role ${sub ? 'authenticated' : 'anon'};`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
};
const rows = async (q, p) => (await db.query(q, p)).rows;
const fails = async (fn) => { try { await fn(); return false; } catch { return true; } };

test('doc migration applies on top of core, twice, keeping data; RLS on every new table', async () => {
  await db.exec(`create schema auth; create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon; create role authenticated; grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`);
  await db.exec(CORE);
  for (const [uid, id] of [[A, 'usr_a'], [B, 'usr_b'], [C, 'usr_c']]) {
    await db.exec(`insert into auth.users values ('${uid}', '${id}@example.com');
      insert into public.users (id,email,supabase_uid,email_verified,created_at,updated_at) values ('${id}','${id}@example.com','${uid}',true,${t},${t});`);
  }
  await db.exec(DOC);
  await db.exec(`insert into public.doc_folders (id,user_id,name,created_at,updated_at) values ('dfl_a','usr_a','A folder',${t},${t});
    insert into public.documents (id,user_id,folder_id,title,kind,content,created_at,updated_at) values ('doc_a','usr_a','dfl_a','A doc','note','secret of a',${t},${t});
    insert into public.document_versions values ('doc_a',1,'A doc','secret of a','usr_a','',${t});
    insert into public.document_favorites values ('usr_a','doc_a',${t});`);
  await db.exec(DOC);
  assert.equal((await rows('select count(*)::int n from public.documents'))[0].n, 1, 'second run kept the data');
  assert.equal((await rows("select format from public.documents where id = 'doc_a'"))[0].format, 'markdown', 'existing rows default to markdown');
  assert.ok(await fails(() => db.query("update public.documents set format = 'deck' where id = 'doc_a'")), 'format is checked');
  assert.equal((await db.query("update public.documents set format = 'slides' where id = 'doc_a'")).affectedRows, 1, 'slides allowed');
  await db.query("update public.documents set format = 'markdown' where id = 'doc_a'");
  const noRls = await rows(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
  assert.deepEqual(noRls, []);
});

test('owner sees their documents; others and anon see nothing', async () => {
  assert.equal((await as(A, () => rows('select * from public.documents'))).length, 1);
  for (const tb of ['documents', 'doc_folders', 'document_versions', 'document_favorites', 'document_shares']) {
    assert.equal((await as(B, () => rows(`select * from public.${tb}`))).length, 0, `B: ${tb}`);
    const anon = await as(null, () => rows(`select * from public.${tb}`).catch((e) => e));
    assert.ok(anon instanceof Error || anon.length === 0, `anon: ${tb}`);
  }
  assert.equal((await as(B, () => db.query("update public.documents set content = 'hacked' where id = 'doc_a'"))).affectedRows, 0);
  assert.equal((await as(B, () => db.query("delete from public.documents where id = 'doc_a'"))).affectedRows, 0);
});

test('inserts must point at your own folder/file, and shares only for documents you own', async () => {
  assert.ok(await fails(() => as(B, () => db.query(`insert into public.documents (id,user_id,folder_id,title,kind,created_at,updated_at) values ('doc_x','usr_b','dfl_a','x','note',${t},${t})`))), 'B into A\'s folder');
  assert.ok(await fails(() => as(B, () => db.query(`insert into public.documents (id,user_id,title,kind,created_at,updated_at) values ('doc_y','usr_a','x','note',${t},${t})`))), 'B as A');
  assert.ok(await fails(() => as(B, () => db.query(`insert into public.document_shares values ('dsh_x','doc_a','usr_b','usr_b','edit',${t},null)`))), 'B shares A\'s doc to self');
  assert.ok(await fails(() => as(B, () => db.query(`insert into public.document_favorites values ('usr_b','doc_a',${t})`))), 'cannot favorite an inaccessible doc');
});

test('view share: read only; edit share: update content; revoke: gone; recipients cannot re-share or delete', async () => {
  await as(A, () => db.query(`insert into public.document_shares values ('dsh_1','doc_a','usr_a','usr_b','view',${t},null)`));
  assert.equal((await as(B, () => rows('select content from public.documents')))[0].content, 'secret of a');
  assert.equal((await as(B, () => rows('select * from public.document_versions'))).length, 1);
  assert.equal((await as(B, () => db.query("update public.documents set content = 'by b' where id = 'doc_a'"))).affectedRows, 0, 'view cannot edit');
  assert.equal((await as(C, () => rows('select * from public.documents'))).length, 0, 'C has nothing');
  await as(A, () => db.query("update public.document_shares set permission = 'edit' where id = 'dsh_1'"));
  assert.equal((await as(B, () => db.query("update public.documents set content = 'by b' where id = 'doc_a'"))).affectedRows, 1, 'edit can edit');
  assert.ok(await fails(() => as(B, () => db.query(`insert into public.document_versions values ('doc_a',2,'A doc','by b','usr_a','',${t})`))), 'cannot write a version as someone else');
  assert.equal((await as(B, () => db.query(`insert into public.document_versions values ('doc_a',2,'A doc','by b','usr_b','',${t})`))).affectedRows, 1);
  assert.equal((await as(B, () => db.query("delete from public.documents where id = 'doc_a'"))).affectedRows, 0, 'editor cannot delete');
  assert.ok(await fails(() => as(B, () => db.query(`insert into public.document_shares values ('dsh_2','doc_a','usr_b','usr_c','view',${t},null)`))), 'no re-sharing');
  assert.equal((await as(B, () => rows('select * from public.document_favorites'))).length, 0, 'A\'s favorites stay private');
  await as(A, () => db.query(`update public.document_shares set revoked_at = ${t} where id = 'dsh_1'`));
  assert.equal((await as(B, () => rows('select * from public.documents'))).length, 0, 'revoked');
  assert.equal((await as(B, () => db.query("update public.documents set content = 'again' where id = 'doc_a'"))).affectedRows, 0);
});
