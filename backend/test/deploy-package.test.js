// Deployment packaging guard. Vercel uploads the repository minus the patterns in .vercelignore, which use
// .gitignore rules: a pattern without a slash ("data") removes every folder of that name at ANY depth.
// On Dec 12, 2026 the pattern "data" silently removed backend/src/data/roadmap-seed.js, the API crashed on
// load with ERR_MODULE_NOT_FOUND and production returned FUNCTION_INVOCATION_FAILED on every request.
//
// 1. No file the deployment needs at runtime may be excluded by .vercelignore.
// 2. The package exactly as Vercel would upload it (tracked files minus .vercelignore) must load
//    api/index.js and answer requests — a missing import fails here instead of in production.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const hasGit = (() => { try { git('rev-parse', '--is-inside-work-tree'); return true; } catch { return false; } })();

// Paths the deployed function and static site need at runtime.
const RUNTIME = /^(api\/|backend\/src\/|backend\/config\/|backend\/package(-lock)?\.json$|web\/|package(-lock)?\.json$|vercel\.json$)/;
const NOT_RUNTIME = /^(web\/test\/|backend\/test\/)/;

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-pkg-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('.vercelignore excludes no file the deployment needs at runtime', { skip: !hasGit && 'git not available' }, () => {
  const ignored = git('ls-files', '-ci', '--exclude-from=.vercelignore').split('\n').filter(Boolean);
  const wrongly = ignored.filter((f) => RUNTIME.test(f) && !NOT_RUNTIME.test(f));
  assert.deepEqual(wrongly, [], `.vercelignore removes runtime files from the deployment: ${wrongly.join(', ')}`);
});

test('the package as Vercel uploads it loads api/index.js and answers requests', { skip: !hasGit && 'git not available' }, async () => {
  const tracked = git('ls-files').split('\n').filter(Boolean);
  const ignored = new Set(git('ls-files', '-ci', '--exclude-from=.vercelignore').split('\n').filter(Boolean));
  const pkg = path.join(scratch, 'pkg');
  let copied = 0;
  for (const f of tracked) {
    if (ignored.has(f) || !RUNTIME.test(f) || NOT_RUNTIME.test(f)) continue;
    const src = path.join(root, f);
    if (!fs.existsSync(src) || fs.lstatSync(src).isSymbolicLink()) continue;
    fs.mkdirSync(path.dirname(path.join(pkg, f)), { recursive: true });
    fs.copyFileSync(src, path.join(pkg, f));
    copied++;
  }
  assert.ok(copied > 50, `expected a full package, copied ${copied} files`);
  // Dependencies: Vercel runs `npm ci` itself; reuse the installed backend dependencies.
  const deps = fs.existsSync(path.join(root, 'node_modules')) ? path.join(root, 'node_modules') : path.join(root, 'backend', 'node_modules');
  fs.symlinkSync(deps, path.join(pkg, 'node_modules'), 'dir');

  const script = `
    const { default: fn } = await import(${JSON.stringify(path.join(pkg, 'api', 'index.js'))});
    const http = await import('node:http');
    const s = http.createServer((q, r) => fn(q, r));
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const out = {};
    for (const p of ['/api/health', '/api/maintenance', '/api/auth/config', '/api/admin/features']) {
      const r = await fetch('http://127.0.0.1:' + s.address().port + p); out[p] = r.status; await r.text();
    }
    console.log('RESULT ' + JSON.stringify(out)); process.exit(0);`;
  const env = { ...process.env, APPROX_ENV: 'test', APPROX_DB_URL: `file:${path.join(scratch, 'pkg.db')}`, APPROX_TEST_EPHEMERAL_DB: '1', VERCEL: '1' };
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { cwd: pkg, env });
  let stdout = '', stderr = '';
  p.stdout.on('data', (d) => { stdout += d; });
  p.stderr.on('data', (d) => { stderr += d; });
  const code = await new Promise((r) => { const t = setTimeout(() => { p.kill(); r('timeout'); }, 60_000); p.on('exit', (c) => { clearTimeout(t); r(c); }); });
  assert.equal(code, 0, `packaged function crashed (exit ${code}):\n${stderr.slice(-2000)}`);
  const m = stdout.match(/RESULT (.*)/);
  assert.ok(m, `no result from the packaged function:\n${stdout}\n${stderr.slice(-2000)}`);
  const res = JSON.parse(m[1]);
  assert.equal(res['/api/health'], 200, JSON.stringify(res));
  assert.equal(res['/api/maintenance'], 200, JSON.stringify(res));
  assert.equal(res['/api/auth/config'], 200, JSON.stringify(res));
  assert.ok(res['/api/admin/features'] < 500, `Feature Catalogue route failed: ${JSON.stringify(res)}`);
});
