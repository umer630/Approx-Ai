// Blue-Green release control (scripts/release/bluegreen.mjs), run as the real CLI against a fake Vercel API and fake
// deployments. Proves: every mandatory gate check; a failed gate never changes production; promote is optimistic-locked
// on the live Blue; the switch is verified on the alias; failed live checks cause exactly ONE automatic rollback (no
// loop); automatic promotion is off by default and blocked while a rollback is in effect; canary is refused.
import test from 'node:test'; import assert from 'node:assert/strict';
import http from 'node:http'; import path from 'node:path'; import { spawn } from 'node:child_process';

const SCRIPT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../scripts/release/bluegreen.mjs');
const TOKEN = 'test-token';
const listen = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const addr = (s) => `127.0.0.1:${s.address().port}`;

// A fake Approx AI deployment. `opts` break one check at a time.
async function fakeApp(opts = {}) {
  return listen((req, res) => {
    const viaDomain = req.headers['x-via-domain'] === '1';
    if (opts.protected && req.headers['x-vercel-protection-bypass'] !== 'bypass-secret' && !viaDomain) { res.writeHead(401); return res.end('auth'); }
    const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    const brokenLive = viaDomain && opts.failLive;
    if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><html><title>Approx AI</title></html>'); }
    if (req.url === '/styles.css') { res.writeHead(200); return res.end('x'.repeat(2000)); }
    if (req.url === '/api/health') return json(brokenLive ? 503 : 200, { status: brokenLive ? 'degraded' : 'ok', database: opts.dbDown || brokenLive ? 'error' : 'ok', foreign_keys: 'on',
      auth_configured: !opts.noAuth, fallback: { ok: !opts.aiDown, serving: !opts.aiDown, latency_ms: 12 } });
    if (req.url === '/version.json') return opts.version ? json(200, { version: opts.version }) : json(404, {});
    if (req.url === '/api/maintenance') return json(200, { on: Boolean(opts.maintenance) });
    if (req.url === '/api/chats') return json(opts.openChats ? 200 : opts.maintenance ? 503 : 401, {});
    res.writeHead(404); res.end();
  });
}

async function world({ green = {}, greenTarget = 'production', extra = [] } = {}) {
  const blueApp = await fakeApp(); const greenApp = await fakeApp(green);
  const deps = {
    dpl_blue: { uid: 'dpl_blue', url: addr(blueApp), target: 'production', readyState: 'READY', created: 1000, meta: { githubCommitSha: 'aaaaaaaaaaaaaaaa', githubCommitRef: 'rel' } },
    dpl_green: { uid: 'dpl_green', url: addr(greenApp), target: greenTarget, readyState: 'READY', created: 2000, meta: { githubCommitSha: 'bbbbbbbbbbbbbbbb', approxRelease: 'green' } },
  };
  for (const e of extra) deps[e.uid] = e;
  const st = { alias: 'dpl_blue', calls: [], lastAliasRequest: null, switchDelay: 150 };
  const domain = await listen(async (req, res) => {   // the public domain: forwards to whatever the alias points at
    const r = await fetch(`http://${deps[st.alias].url}${req.url}`, { headers: { 'x-via-domain': '1' } });
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'text/plain' }); res.end(await r.text());
  });
  const api = await listen((req, res) => {
    const u = new URL(req.url, 'http://x'); st.calls.push(`${req.method} ${u.pathname}`);
    const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(403, { error: { message: 'forbidden' } });
    let m;
    if (u.pathname === '/v9/projects/prj_t') return json(200, { id: 'prj_t', lastAliasRequest: st.lastAliasRequest });
    if ((m = /^\/v13\/deployments\/(.+)$/.exec(u.pathname))) return deps[m[1]] ? json(200, { id: m[1], ...deps[m[1]] }) : json(404, { error: { message: 'not found' } });
    if (u.pathname.startsWith('/v4/aliases/')) return json(200, { deploymentId: st.alias });
    if (u.pathname === '/v6/deployments') return json(200, { deployments: Object.values(deps).filter((d) => d.target === 'production').map((d) => ({ ...d, state: d.readyState })) });
    const sw = (to, type) => { st.lastAliasRequest = { type, toDeploymentId: to }; setTimeout(() => { st.alias = to; }, st.switchDelay); json(201, {}); };
    if (req.method === 'POST' && (m = /^\/v10\/projects\/prj_t\/promote\/(.+)$/.exec(u.pathname))) return sw(m[1], 'promote');
    if (req.method === 'POST' && (m = /^\/v9\/projects\/prj_t\/rollback\/(.+)$/.exec(u.pathname))) return sw(m[1], 'rollback');
    json(404, { error: { message: `no route ${u.pathname}` } });
  });
  const close = () => [blueApp, greenApp, domain, api].forEach((s) => { s.close(); s.closeAllConnections?.(); });
  const run = (argv, env = {}) => new Promise((resolve) => {
    const p = spawn(process.execPath, [SCRIPT, ...argv], { env: { PATH: process.env.PATH, VERCEL_TOKEN: TOKEN, VERCEL_PROJECT_ID: 'prj_t', VERCEL_TEAM_ID: 'team_t',
      VERCEL_API: `http://${addr(api)}`, PROD_DOMAIN: addr(domain), DEPLOY_SCHEME: 'http', POLL_MS: '50', SWITCH_TIMEOUT_MS: '5000', ...env } });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => resolve({ code, out }));
  });
  const writes = () => st.calls.filter((c) => c.startsWith('POST'));
  return { st, run, close, writes };
}

test('gate: a healthy staged production Green passes every mandatory check', async () => {
  const w = await world();
  try {
    const r = await w.run(['gate', '--deployment', 'dpl_green', '--sha', 'bbbbbbbb']);
    assert.equal(r.code, 0, r.out);
    for (const name of ['build', 'production build', 'commit', 'application', 'static assets', 'api', 'database', 'ai', 'maintenance gate', 'authentication'])
      assert.match(r.out, new RegExp(`ok {3}${name}:`), `missing passing check ${name}\n${r.out}`);
    assert.deepEqual(w.writes(), []);
  } finally { w.close(); }
});

for (const [label, setup, expect] of [
  ['database down', { green: { dbDown: true } }, /FAIL database/],
  ['AI fallback down', { green: { aiDown: true } }, /FAIL ai/],
  ['authentication not enforced', { green: { openChats: true } }, /FAIL authentication/],
  ['auth provider not configured', { green: { noAuth: true } }, /FAIL authentication/],
  ['a preview build (promote would rebuild it)', { greenTarget: 'preview' }, /FAIL production build/],
  ['a protected URL without the bypass secret', { green: { protected: true } }, /FAIL application: the deployment URL is protected/],
]) {
  test(`gate fails and production is untouched: ${label}`, async () => {
    const w = await world(setup);
    try {
      const g = await w.run(['gate', '--deployment', 'dpl_green']);
      assert.equal(g.code, 1, g.out); assert.match(g.out, expect);
      const p = await w.run(['promote', '--deployment', 'dpl_green', '--expect-current', 'dpl_blue']);
      assert.equal(p.code, 1, p.out); assert.match(p.out, /production was not changed/);
      assert.deepEqual(w.writes(), []); assert.equal(w.st.alias, 'dpl_blue');
    } finally { w.close(); }
  });
}

test('gate: the wrong commit fails; the bypass secret opens a protected Green URL', async () => {
  const w = await world({ green: { protected: true } });
  try {
    const bad = await w.run(['gate', '--deployment', 'dpl_green', '--sha', 'cccc'], { VERCEL_AUTOMATION_BYPASS_SECRET: 'bypass-secret' });
    assert.equal(bad.code, 1); assert.match(bad.out, /FAIL commit/);
    const ok = await w.run(['gate', '--deployment', 'dpl_green'], { VERCEL_AUTOMATION_BYPASS_SECRET: 'bypass-secret' });
    assert.equal(ok.code, 0, ok.out);
  } finally { w.close(); }
});

test('promote: dry run checks everything and changes nothing', async () => {
  const w = await world();
  try {
    const r = await w.run(['promote', '--deployment', 'dpl_green', '--expect-current', 'dpl_blue'], { DRY_RUN: '1' });
    assert.equal(r.code, 0, r.out); assert.match(r.out, /DRY RUN/);
    assert.deepEqual(w.writes(), []); assert.equal(w.st.alias, 'dpl_blue');
  } finally { w.close(); }
});

test('promote: refuses when production is not the Blue the operator saw (no concurrent overwrite)', async () => {
  const w = await world();
  try {
    const r = await w.run(['promote', '--deployment', 'dpl_green', '--expect-current', 'dpl_other']);
    assert.equal(r.code, 1); assert.match(r.out, /Someone changed production/);
    assert.deepEqual(w.writes(), []);
    const r2 = await w.run(['promote', '--deployment', 'dpl_green']);
    assert.equal(r2.code, 1); assert.match(r2.out, /--expect-current/);
  } finally { w.close(); }
});

test('promote: one atomic switch, verified on the alias and the live domain; Blue is kept for rollback', async () => {
  const w = await world();
  try {
    const r = await w.run(['promote', '--deployment', 'dpl_green', '--expect-current', 'dpl_blue', '--sha', 'bbbbbbbb']);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(w.writes(), ['POST /v10/projects/prj_t/promote/dpl_green']);
    assert.equal(w.st.alias, 'dpl_green');
    assert.match(r.out, /now points at dpl_green/); assert.match(r.out, /Live .* after promotion: PASSED/);
  } finally { w.close(); }
});

test('promote: failed live checks after the switch cause exactly one rollback to Blue, then stop', async () => {
  const w = await world({ green: { failLive: true } });
  try {
    const r = await w.run(['promote', '--deployment', 'dpl_green', '--expect-current', 'dpl_blue']);
    assert.equal(r.code, 2, r.out);
    assert.deepEqual(w.writes(), ['POST /v10/projects/prj_t/promote/dpl_green', 'POST /v9/projects/prj_t/rollback/dpl_blue']);
    assert.equal(w.st.alias, 'dpl_blue');
    assert.match(r.out, /rolled back to dpl_blue and is healthy/);
    // No loop: automatic promotion now refuses while the rollback is in effect.
    const a = await w.run(['auto'], { AUTO_PROMOTION: 'true' });
    assert.equal(a.code, 1); assert.match(a.out, /rollback is in effect/);
    assert.equal(w.writes().length, 2);
  } finally { w.close(); }
});

test('auto: disabled by default — no Vercel call at all', async () => {
  const w = await world();
  try {
    const r = await w.run(['auto'], {});
    assert.equal(r.code, 0); assert.match(r.out, /Automatic promotion is disabled/);
    assert.deepEqual(w.st.calls, []);
  } finally { w.close(); }
});

test('auto: when the owner enables it, promotes only the newest staged Green build (never an untagged production build)', async () => {
  const w = await world({ extra: [{ uid: 'dpl_other_branch', url: '127.0.0.1:9', target: 'production', readyState: 'READY', created: 3000, meta: { githubCommitRef: 'feature-x' } }] });
  try {
    const r = await w.run(['auto'], { AUTO_PROMOTION: 'true' });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(w.writes(), ['POST /v10/projects/prj_t/promote/dpl_green']);
    const again = await w.run(['auto'], { AUTO_PROMOTION: 'true' });
    assert.equal(again.code, 0); assert.match(again.out, /Nothing was done/);
    assert.equal(w.writes().length, 1);
  } finally { w.close(); }
});

test('rollback: returns the domain to an earlier production deployment and verifies it; refuses previews', async () => {
  const w = await world();
  try {
    await w.run(['promote', '--deployment', 'dpl_green', '--expect-current', 'dpl_blue']);
    const r = await w.run(['rollback', '--deployment', 'dpl_blue', '--reason', 'test']);
    assert.equal(r.code, 0, r.out); assert.equal(w.st.alias, 'dpl_blue');
    assert.match(r.out, /after rollback: PASSED/);
  } finally { w.close(); }
  const w2 = await world({ greenTarget: 'preview' });
  try {
    const r = await w2.run(['rollback', '--deployment', 'dpl_green']);
    assert.equal(r.code, 1); assert.match(r.out, /not a ready production deployment/); assert.deepEqual(w2.writes(), []);
  } finally { w2.close(); }
});

test('canary is refused: no fake percentages on the Hobby plan', async () => {
  const w = await world();
  try {
    const r = await w.run(['canary']);
    assert.equal(r.code, 1); assert.match(r.out, /Rolling Releases need the Pro plan/); assert.deepEqual(w.st.calls, []);
  } finally { w.close(); }
});

test('gate: Green must serve the expected version number at /version.json', async () => {
  const w = await world({ green: { version: 2 } });
  try {
    const ok = await w.run(['gate', '--deployment', 'dpl_green', '--version', '2']);
    assert.equal(ok.code, 0, ok.out); assert.match(ok.out, /ok {3}version:/);
    const bad = await w.run(['gate', '--deployment', 'dpl_green', '--version', '3']);
    assert.equal(bad.code, 1); assert.match(bad.out, /FAIL version/);
  } finally { w.close(); }
});

test('version registry: numbers are consecutive; active needs a deployment and a passing gate; the old active is retired, not deleted', async () => {
  const fs = await import('node:fs'); const os = await import('node:os');
  const { record } = await import(SCRIPT);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-ver-')); const file = path.join(dir, 'versions.json');
  fs.writeFileSync(file, JSON.stringify({ versions: [{ version: 1, commit: 'a', deployment: 'dpl_v1', status: 'active', gates: [{ passed: true }] }] }));
  assert.throws(() => record({ version: '3' }, file), /next version number is 2/);
  record({ version: '2', commit: 'b' }, file);
  assert.throws(() => record({ version: '2', status: 'active' }, file), /no deployment/);
  record({ version: '2', deployment: 'dpl_v2' }, file);
  assert.throws(() => record({ version: '2', status: 'active' }, file), /no passing health gate/);
  const failed = path.join(dir, 'g1.json'); fs.writeFileSync(failed, JSON.stringify({ passed: false, checks: ['database FAIL'] }));
  record({ version: '2', gate: failed }, file);
  assert.throws(() => record({ version: '2', status: 'active' }, file), /no passing health gate/);
  const passed = path.join(dir, 'g2.json'); fs.writeFileSync(passed, JSON.stringify({ passed: true, checks: ['all ok'] }));
  record({ version: '2', gate: passed }, file);
  record({ version: '2', status: 'active' }, file);
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(reg.versions.map((v) => [v.version, v.status]), [[1, 'retired'], [2, 'active']]);
  assert.equal(reg.versions[0].deployment, 'dpl_v1', 'the retired version keeps its deployment for rollback');
  assert.equal(reg.versions[1].gates.length, 2, 'failed and passed gates are both kept in the history');
  assert.throws(() => record({ version: '2', status: 'live' }, file), /--status must be one of/);
});

test('the repository registry is valid: exactly one active version, consecutive numbers, and web/version.json names a registered version', async () => {
  const fs = await import('node:fs');
  const root = path.resolve(path.dirname(SCRIPT), '../..');
  const reg = JSON.parse(fs.readFileSync(path.join(root, 'docs/deployment/versions.json'), 'utf8'));
  assert.equal(reg.versions.filter((v) => v.status === 'active').length, 1);
  reg.versions.forEach((v, i) => assert.equal(v.version, i + 1));
  const served = JSON.parse(fs.readFileSync(path.join(root, 'web/version.json'), 'utf8'));
  assert.ok(reg.versions.some((v) => v.version === served.version));
});
