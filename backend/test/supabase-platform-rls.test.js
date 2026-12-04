// Supabase platform migration (skills, plugins, connectors, approvals, agents, meetings, activity) in real Postgres
// (PGlite): applies twice on top of core + doc, RLS on every table, secrets unreadable by any client, server-vouched
// rows read-only, owner isolation. NOT applied to the live project.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const mig = (f) => fs.readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8');
const CORE = mig('20261127000000_approx_core.sql');
const DOC = mig('20261204000000_approx_doc.sql') + mig('20261204010000_approx_doc_format.sql') + mig('20261205000000_approx_doc_slides.sql');
const PLAT = mig('20261206000000_approx_platform.sql');
const db = new PGlite();
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const t = 1795300000000;
const as = async (sub, fn) => {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${sub || ''}', false); set role ${sub ? 'authenticated' : 'anon'};`);
  try { return await fn(); } finally { await db.exec('reset role;'); }
};
const rows = async (q) => (await db.query(q)).rows;
const fails = async (fn) => { try { await fn(); return false; } catch { return true; } };

test('platform migration applies on top of core + doc, twice, keeping data; RLS on every table', async () => {
  await db.exec(`create schema auth; create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon; create role authenticated; grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`);
  await db.exec(CORE); await db.exec(DOC);
  for (const [uid, id] of [[A, 'usr_a'], [B, 'usr_b']]) {
    await db.exec(`insert into auth.users values ('${uid}', '${id}@example.com');
      insert into public.users (id,email,supabase_uid,email_verified,created_at,updated_at) values ('${id}','${id}@example.com','${uid}',true,${t},${t});
      insert into public.chats (id,user_id,title,model_id,created_at,updated_at) values ('cht_${id}','${id}','c','m',${t},${t});`);
  }
  await db.exec(PLAT);
  await db.exec(`insert into public.skills (id,user_id,name,instructions,created_at,updated_at) values ('skl_a','usr_a','Mine','do x',${t},${t});
    insert into public.skills (id,user_id,name,instructions,plugin_id,created_at,updated_at) values ('skl_p','usr_a','From plugin','do y','plg_a',${t},${t});
    insert into public.plugins (id,user_id,slug,name,version,data,created_at,updated_at) values ('plg_a','usr_a','p','P','1.0.0','{}',${t},${t});
    insert into public.connector_accounts (id,user_id,connector_id,status,token_enc,account_label,created_at) values ('ca_a','usr_a','github','connected','SEALED-TOKEN','octo',${t});
    insert into public.custom_connectors (id,user_id,name,url,auth_mode,secret_enc,created_at) values ('cc_a','usr_a','M','https://x','bearer','SEALED-SECRET',${t});
    insert into public.connector_oauth_states values ('h','usr_a','github','SEALED-VERIFIER',${t});
    insert into public.tool_approvals (id,user_id,connector_key,tool,created_at) values ('ap_a','usr_a','github','create_branch',${t});
    insert into public.agents (id,user_id,name,type,purpose,icon,created_at,updated_at) values ('agt_a','usr_a','Helper','general','p','bot',${t},${t});
    insert into public.meetings (id,user_id,meet_url,meeting_code,title,created_at,updated_at) values ('mt_a','usr_a','https://meet.google.com/abc-defg-hij','abc-defg-hij','M',${t},${t});
    insert into public.activity_events (id,task_id,seq,user_id,activity_type,activity_label,status,started_at) values ('ae_a','tk',1,'usr_a','thinking','Thinking','completed',${t});
    insert into public.usage_events (user_id,source,model_id,mode,request_id,created_at) values ('usr_a','chat','m','low','r',${t});`);
  await db.exec(PLAT);
  assert.equal((await rows('select count(*)::int n from public.skills'))[0].n, 2, 'second run kept the data');
  const noRls = await rows(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
  assert.deepEqual(noRls, []);
});

test('secrets: no client can read sealed tokens; the status view exposes no token columns', async () => {
  for (const sub of [A, B, null]) for (const tb of ['connector_accounts', 'custom_connectors', 'connector_oauth_states']) {
    assert.ok(await as(sub, () => fails(() => rows(`select * from public.${tb}`))), `${sub || 'anon'} cannot read ${tb}`);
  }
  const mine = await as(A, () => rows('select * from public.connector_status'));
  assert.equal(mine.length, 1); assert.equal(mine[0].account_label, 'octo');
  assert.ok(!JSON.stringify(mine).includes('SEALED'), 'no token material');
  assert.ok(!Object.keys(mine[0]).some((k) => k.endsWith('_enc')));
  assert.equal((await as(B, () => rows('select * from public.connector_status'))).length, 0);
  assert.ok(await as(null, () => fails(() => rows('select * from public.connector_status'))));
});

test('server-vouched rows are read-only to the owner (an approval cannot be forged)', async () => {
  assert.equal((await as(A, () => rows('select * from public.tool_approvals'))).length, 1);
  assert.ok(await as(A, () => fails(() => db.query("update public.tool_approvals set status = 'approved' where id = 'ap_a'"))));
  assert.ok(await as(A, () => fails(() => db.query(`insert into public.tool_approvals (id,user_id,connector_key,tool,status,created_at) values ('ap_x','usr_a','github','push','approved',${t})`))));
  assert.ok(await as(A, () => fails(() => db.query("update public.plugins set enabled = true where id = 'plg_a'"))));
  assert.ok(await as(A, () => fails(() => db.query(`insert into public.activity_events (id,task_id,seq,user_id,activity_type,activity_label,status,started_at) values ('x','t',1,'usr_a','a','b','completed',${t})`))));
  assert.ok(await as(A, () => fails(() => db.query("update public.meetings set summary = 'fake' where id = 'mt_a'"))));
  // Agents: renaming is fine, status/permissions are the server's.
  assert.equal((await as(A, () => db.query("update public.agents set name = 'Renamed' where id = 'agt_a'"))).affectedRows, 1);
  assert.ok(await as(A, () => fails(() => db.query("update public.agents set status = 'ready' where id = 'agt_a'"))));
  assert.ok(await as(A, () => fails(() => db.query(`update public.agents set permissions = '{"web_research":"on"}' where id = 'agt_a'`))));
});

test('skills: own skills editable, plugin skills read-only; chat links only to your own chat and skill', async () => {
  assert.equal((await as(A, () => db.query("update public.skills set name = 'x' where id = 'skl_a'"))).affectedRows, 1);
  assert.equal((await as(A, () => db.query("update public.skills set name = 'x' where id = 'skl_p'"))).affectedRows, 0);
  assert.equal((await as(A, () => db.query("delete from public.skills where id = 'skl_p'"))).affectedRows, 0);
  assert.ok(await as(A, () => fails(() => db.query(`insert into public.skills (id,user_id,name,instructions,plugin_id,created_at,updated_at) values ('s2','usr_a','n','i','plg_a',${t},${t})`))));
  assert.ok(await as(B, () => fails(() => db.query(`insert into public.chat_skills values ('cht_usr_b','usr_b','skl_a',${t})`))), 'B cannot link A\'s skill');
  assert.ok(await as(A, () => fails(() => db.query(`insert into public.chat_connectors values ('cht_usr_b','usr_a','github',${t})`))), 'A cannot write into B\'s chat');
  await as(A, () => db.query(`insert into public.chat_connectors values ('cht_usr_a','usr_a','github',${t})`));
  await as(A, () => db.query(`insert into public.tool_permissions values ('usr_a','github','create_branch','ask',${t})`));
});

test('isolation: another account and anon see nothing', async () => {
  for (const tb of ['skills', 'chat_skills', 'plugins', 'chat_connectors', 'tool_permissions', 'tool_approvals', 'agents', 'agent_actions', 'agent_workflows', 'meetings', 'activity_events', 'usage_events']) {
    assert.equal((await as(B, () => rows(`select * from public.${tb}`))).length, 0, `B: ${tb}`);
    const anon = await as(null, () => rows(`select * from public.${tb}`).catch((e) => e));
    assert.ok(anon instanceof Error || anon.length === 0, `anon: ${tb}`);
  }
  assert.equal((await as(B, () => db.query("delete from public.meetings where id = 'mt_a'"))).affectedRows, 0);
  assert.equal((await as(A, () => db.query("delete from public.meetings where id = 'mt_a'"))).affectedRows, 1, 'owner may delete their meeting');
});
