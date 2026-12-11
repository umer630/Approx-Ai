// D-update deployment system (scripts/release): exercised end to end against a throwaway local git "origin".
// Covers: dry run pushes nothing; only `ready` updates deploy; foreign commits are refused; a real deploy pushes the code
// merge + record commit + tags; a second deploy of the same update is refused; rollback reverts only that update's code.
import test from 'node:test'; import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).trim();
const PROD = 'prod-main';
function run(cwd, script, env) {
  const r = spawnSync('bash', [`scripts/release/${script}`], { cwd, encoding: 'utf8', env: { ...process.env, PROD_BRANCH: PROD, SKIP_TESTS: '1', VERIFY: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GITHUB_STEP_SUMMARY: '', ...env } });
  return { code: r.status, out: r.stdout + r.stderr };
}
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-rel-'));
  const origin = path.join(dir, 'origin.git'); const work = path.join(dir, 'work');
  sh(dir, 'init', '-q', '--bare', origin); fs.mkdirSync(work); sh(work, 'init', '-q', '-b', PROD);
  fs.mkdirSync(path.join(work, 'scripts/release'), { recursive: true }); fs.mkdirSync(path.join(work, 'docs/roadmap'), { recursive: true }); fs.mkdirSync(path.join(work, 'web'));
  for (const f of fs.readdirSync(path.join(REPO, 'scripts/release'))) fs.copyFileSync(path.join(REPO, 'scripts/release', f), path.join(work, 'scripts/release', f));
  const data = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/roadmap/updates.json'), 'utf8'));
  data.updates.find((u) => u.id === 'D1').status = 'ready'; data.updates.find((u) => u.id === 'D3').status = 'ready';
  fs.writeFileSync(path.join(work, 'docs/roadmap/updates.json'), JSON.stringify(data, null, 1) + '\n');
  fs.writeFileSync(path.join(work, 'web/index.html'), 'base\n');
  sh(work, 'add', '-A'); sh(work, 'commit', '-qm', 'base'); sh(work, 'remote', 'add', 'origin', origin); sh(work, 'push', '-q', 'origin', PROD);
  const branch = (name, file, msg) => { sh(work, 'checkout', '-q', '-b', name, PROD); fs.writeFileSync(path.join(work, file), name + '\n'); sh(work, 'add', '-A'); sh(work, 'commit', '-qm', msg); sh(work, 'push', '-q', 'origin', name); sh(work, 'checkout', '-q', PROD); };
  branch('release/D1', 'web/d1.txt', '[D1] Edit a sent message');
  branch('release/D3', 'web/d3.txt', 'unrelated work');
  return { origin, work };
}
const remoteHead = (origin) => sh(origin, 'rev-parse', PROD);
const status = (origin, id) => JSON.parse(sh(origin, 'show', `${PROD}:docs/roadmap/updates.json`)).updates.find((u) => u.id === id).status;

test('deploy/rollback system: guards, dry run, deploy, rollback', () => {
  const { origin, work } = setup();
  const base = remoteHead(origin);
  let r = run(work, 'deploy-update.sh', { UPDATE: 'D2', DRY_RUN: '0' });
  assert.notEqual(r.code, 0); assert.match(r.out, /D2 status is 'planned', not 'ready'/);
  r = run(work, 'deploy-update.sh', { UPDATE: 'D3', DRY_RUN: '0' });
  assert.notEqual(r.code, 0); assert.match(r.out, /not part of D3/);
  r = run(work, 'deploy-update.sh', { UPDATE: 'x; rm -rf /', DRY_RUN: '0' });
  assert.notEqual(r.code, 0); assert.match(r.out, /must look like D1/);
  r = run(work, 'deploy-update.sh', { UPDATE: 'D1', DRY_RUN: '1' });
  assert.equal(r.code, 0, r.out); assert.match(r.out, /DRY RUN passed/);
  assert.equal(remoteHead(origin), base, 'dry run must not push');
  assert.equal(spawnSync('git', ['rev-parse', '-q', '--verify', 'refs/tags/D1'], { cwd: origin }).status, 1, 'dry run must not push tags');
  sh(work, 'tag', '-d', 'D1'); sh(work, 'tag', '-d', 'pre-D1');   // the dry run's local tags
  r = run(work, 'deploy-update.sh', { UPDATE: 'D1', DRY_RUN: '0' });
  assert.equal(r.code, 0, r.out);
  assert.equal(sh(origin, 'show', `${PROD}:web/d1.txt`), 'release/D1');
  assert.equal(status(origin, 'D1'), 'deployed');
  assert.equal(JSON.parse(sh(origin, 'show', `${PROD}:web/release.json`)).release, 'D1');
  assert.match(sh(origin, 'log', '-2', '--format=%s', PROD), /Record D1 deployment \[skip release\]\nDeploy D1: .*\[skip release\]/);
  assert.equal(sh(origin, 'rev-parse', 'pre-D1'), base);
  assert.match(sh(origin, 'show', `${PROD}:docs/deployment/history.md`), /\| deployed \| D1 \|/);
  r = run(work, 'deploy-update.sh', { UPDATE: 'D1', DRY_RUN: '0' });
  assert.notEqual(r.code, 0); assert.match(r.out, /status is 'deployed'|already deployed/);
  r = run(work, 'rollback-update.sh', { UPDATE: 'D1', DRY_RUN: '0' });
  assert.equal(r.code, 0, r.out);
  assert.equal(spawnSync('git', ['cat-file', '-e', `${PROD}:web/d1.txt`], { cwd: origin }).status !== 0, true, 'D1 code removed');
  assert.equal(status(origin, 'D1'), 'rolled-back');
  assert.equal(JSON.parse(sh(origin, 'show', `${PROD}:web/release.json`)).release, 'rollback-D1');
  assert.equal(sh(origin, 'show', `${PROD}:web/index.html`), 'base', 'unrelated files untouched');
  assert.ok(sh(origin, 'merge-base', '--is-ancestor', base, PROD) === '', 'history kept (no force push)');
});
