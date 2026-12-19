// Project "Suggested threads": built only from the project's own data, owner only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { run, now } from '../src/db.js';
after(() => close());

test('suggested threads come from goal, files, repos and stale threads; owner only', async () => {
  const a = await makeUser(); const b = await makeUser();
  const empty = (await req('POST', '/api/projects', { token: a.token, body: { name: 'Empty' } })).data.project;
  let r = await req('GET', `/api/projects/${empty.id}/suggestions`, { token: a.token });
  assert.equal(r.status, 200); assert.deepEqual(r.data.suggestions, [], 'nothing invented for an empty project');

  const p = (await req('POST', '/api/projects', { token: a.token, body: { name: 'Shop', description: 'Launch the spring sale page', context_repos: ['acme/shop'] } })).data.project;
  await run("INSERT INTO files (id,user_id,project_id,filename,mime,kind,size,sha256,storage_key,scan_status,created_at) VALUES ('f_s1',?,?,'prices.csv','text/csv','text',10,'x','k1','clean',?)", a.id, p.id, now());
  await run("INSERT INTO files (id,user_id,project_id,filename,mime,kind,size,sha256,storage_key,scan_status,created_at) VALUES ('f_s2',?,?,'virus.exe','application/octet-stream','other',10,'y','k2','pending',?)", a.id, p.id, now());
  const chat = (await req('POST', '/api/chats', { token: a.token, body: { project_id: p.id } })).data.chat;
  await run("UPDATE chats SET title = 'Banner copy', updated_at = ? WHERE id = ?", now() - 5 * 86_400_000, chat.id);

  r = await req('GET', `/api/projects/${p.id}/suggestions`, { token: a.token });
  const s = r.data.suggestions;
  assert.deepEqual(s.map((x) => x.kind), ['goal', 'file', 'repo', 'continue']);
  assert.match(s[0].prompt, /Launch the spring sale page/);
  assert.equal(s[1].file_id, 'f_s1', 'only scanned (clean) files');
  assert.equal(s[2].repo, 'acme/shop');
  assert.equal(s[3].chat_id, chat.id); assert.match(s[3].title, /Banner copy/);

  assert.equal((await req('GET', `/api/projects/${p.id}/suggestions`, { token: b.token })).status, 404, "another person's project is not found");
});
