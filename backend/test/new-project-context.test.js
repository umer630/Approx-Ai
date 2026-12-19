// New project sheet: "What do you want to work on?" (description) and Context (existing files, GitHub repositories)
// are stored on the project and reach the model through the project context. Only the person's own files move.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { one } from '../src/db.js';
after(() => close());

test('new project: goal + context files + repositories; validation; ownership', async () => {
  const a = await makeUser(); const b = await makeUser();
  const up = (u, name) => req('POST', '/api/files', { token: u.token, raw: true, body: 'Quarterly targets: 40 new schools', headers: { 'x-filename': name } });
  const f1 = (await up(a, 'targets.txt')).data.file.id;
  const fb = (await up(b, 'theirs.txt')).data.file.id;

  const r = await req('POST', '/api/projects', { token: a.token, body: { name: 'School outreach', description: 'Plan the spring outreach campaign',
    context_repos: ['acme/outreach', 'acme/outreach'], file_ids: [f1, fb] } });
  assert.equal(r.status, 201);
  const p = r.data.project;
  assert.equal(p.description, 'Plan the spring outreach campaign');
  assert.deepEqual(p.context_repos, ['acme/outreach'], 'duplicates removed');
  assert.equal(p.file_count, 1, "only a's own file moved into the project");
  assert.equal((await one('SELECT project_id FROM files WHERE id = ?', f1)).project_id, p.id);
  assert.equal((await one('SELECT project_id FROM files WHERE id = ?', fb)).project_id, null, "b's file is untouched");

  // The goal and the repositories reach the model (project context of a chat in the project).
  const { projectContextForTest } = await import('../src/engine.js');
  const ctxText = await projectContextForTest(a.id, p.id, 'what are the targets?');
  assert.match(ctxText, /What the person wants to work on in this project: Plan the spring outreach campaign/);
  assert.match(ctxText, /Linked GitHub repositories: acme\/outreach/);
  assert.match(ctxText, /targets\.txt/);

  for (const bad of [{ context_repos: 'x' }, { context_repos: ['no-slash'] }, { context_repos: Array.from({ length: 11 }, (_, i) => `o/r${i}`) }, { file_ids: 'x' }]) {
    assert.equal((await req('POST', '/api/projects', { token: a.token, body: { name: 'Bad', ...bad } })).status, 400, JSON.stringify(bad));
  }
  // Edit: repositories can be changed and cleared; a plain project has none.
  assert.deepEqual((await req('PATCH', `/api/projects/${p.id}`, { token: a.token, body: { context_repos: [] } })).data.project.context_repos, []);
  assert.deepEqual((await req('POST', '/api/projects', { token: a.token, body: { name: 'Plain' } })).data.project.context_repos, []);
});
