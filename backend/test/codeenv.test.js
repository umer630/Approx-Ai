// Approx Code environments: validation (domains, wildcards, explicit confirmation for full network), ownership, the
// session's environment, and — with the real device agent — that the setup script runs once per session (a failing one
// stops the command), package managers are switched off, and a domain outside the allow-list is refused by the proxy.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { req, makeUser, close, BASE } from './helpers.js';
import { parseDomains, validateEnv } from '../src/routes/codeenv.js';

after(close);
const until = async (fn, what, ms = 20000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 150)); } };

test('domains: one per line, leading *. wildcard only, no URLs, ports or IPs', () => {
  assert.deepEqual(parseDomains('github.com\n*.githubusercontent.com\n GitHub.com \n').domains, ['github.com', '*.githubusercontent.com']);
  const bad = parseDomains('https://x.com/a\nx.com:443\n*\nfoo.*.com\n10.1.2.3\nnot_a_domain').errors.join(' | ');
  for (const w of ['not a URL', 'ports', 'only a leading', 'IP addresses', 'not a valid domain']) assert.match(bad, new RegExp(w));
  assert.throws(() => validateEnv({ name: 'Default' }), /built-in/);
  assert.throws(() => validateEnv({ name: 'X', network: 'full' }), /confirm it explicitly/);
  assert.throws(() => validateEnv({ name: 'X', network: 'none', allowed_domains: 'a.com' }), /leave Allowed domains empty/);
  assert.throws(() => validateEnv({ name: 'A', network: 'limited' }, ['a']), /already have/);
  assert.equal(validateEnv({ name: 'X', network: 'full', confirm_full: true }).network, 'full');
});

test('environments API: Default built in, presets not pre-created, create / list / own only / delete → sessions fall back to Default', async () => {
  const u = await makeUser(); const other = await makeUser();
  let l = (await req('GET', '/api/code/environments', { token: u.token })).data;
  assert.deepEqual(l.environments.map((e) => e.id), ['default']);
  assert.deepEqual(l.presets.map((p) => [p.id, p.exists]), [['approx-ai', false], ['github', false], ['slack', false]]);
  assert.match(l.presets.find((p) => p.id === 'slack').description, /not the Slack connector/);
  const badRes = await req('POST', '/api/code/environments', { token: u.token, body: { name: 'Bad', allowed_domains: 'https://x.com' } });
  assert.equal(badRes.status, 400); assert.ok(badRes.data.error.errors.length >= 1);
  assert.equal((await req('POST', '/api/code/environments', { token: u.token, body: { name: 'Wide', network: 'full' } })).status, 400, 'full needs confirmation');
  const e = (await req('POST', '/api/code/environments', { token: u.token, body: { name: 'Approx-AI', preset: 'approx-ai', allowed_domains: ['github.com'], package_managers: false, setup_script: 'echo hi' } })).data.environment;
  assert.equal(e.type, 'Approx-AI development'); assert.equal(e.package_managers, false); assert.equal(e.has_setup_script, true);
  l = (await req('GET', '/api/code/environments', { token: u.token })).data;
  assert.equal(l.environments.length, 2); assert.equal(l.presets.find((p) => p.id === 'approx-ai').exists, true);
  assert.equal((await req('POST', '/api/code/environments', { token: u.token, body: { name: 'approx-ai' } })).status, 400, 'names are unique (case-insensitive)');
  const pr = (await req('POST', '/api/workspaces/code/projects', { token: u.token, body: { name: 'r' } })).data.project;
  assert.equal((await req('POST', '/api/work-sessions', { token: other.token, body: { workspace: 'code', environment_id: e.id } })).status, 404, 'someone else’s environment');
  const s = (await req('POST', '/api/work-sessions', { token: u.token, body: { workspace: 'code', project_id: pr.id, environment_id: e.id } })).data.session;
  assert.equal(s.environment.name, 'Approx-AI'); assert.equal(s.environment.network, 'limited');
  const d = (await req('POST', '/api/work-sessions', { token: u.token, body: { workspace: 'code', project_id: pr.id } })).data.session;
  assert.equal(d.environment.id, 'default');
  assert.equal((await req('DELETE', `/api/code/environments/${e.id}`, { token: other.token })).status, 404);
  assert.equal((await req('DELETE', `/api/code/environments/${e.id}`, { token: u.token })).data.sessions_moved_to_default, 1);
  assert.equal((await req('GET', `/api/work-sessions/${s.id}`, { token: u.token })).data.session.environment.id, 'default');
});

test('GitHub repositories are never invented: setup required / not connected are reported as such', async () => {
  const u = await makeUser();
  const r = (await req('GET', '/api/code/github/repos', { token: u.token })).data;
  assert.ok(['setup_required', 'not_connected'].includes(r.status)); assert.deepEqual(r.repos, []);
  const imp = await req('POST', '/api/code/import/github', { token: u.token, body: { repo: 'octo/demo' } });
  assert.equal(imp.status, 409); assert.match(imp.data.error.code, /github_(setup_required|not_connected)/);
});

test('real device agent: setup script once per session, failing setup stops the command, package managers off, blocked domain refused', async () => {
  const u = await makeUser();
  const pair = (await req('POST', '/api/devices', { token: u.token, body: { name: 'Env box' } })).data;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-env-'));
  const env = { ...process.env, APPROX_DEVICE_CONFIG: path.join(dir, 'conf.json'), APPROX_DEVICE_WORKDIR: path.join(dir, 'work') };
  const agentJs = path.resolve('../web/tools/approx-device.mjs');
  const runOnce = (args) => new Promise((resolve) => { const a = spawn(process.execPath, [agentJs, ...args], { env }); let out = ''; a.stdout.on('data', (x) => { out += x; }); a.stderr.on('data', (x) => { out += x; }); a.on('exit', () => resolve(out)); });
  await runOnce(['pair', pair.pairing_code, '--server', BASE, '--no-run']);
  const pr = (await req('POST', '/api/workspaces/code/projects', { token: u.token, body: { name: 'envrepo' } })).data.project;
  const e = (await req('POST', '/api/code/environments', { token: u.token, body: { name: 'Locked', allowed_domains: 'allowed.example.com', package_managers: false, setup_script: 'echo setup-ran >> setup.log' } })).data.environment;
  const s = (await req('POST', '/api/work-sessions', { token: u.token, body: { workspace: 'code', project_id: pr.id, device_id: pair.device.id, environment_id: e.id } })).data.session;
  const job = async (session, command) => {
    const q = await req('POST', `/api/code/${pr.id}/run`, { token: u.token, body: { command, session_id: session.id } });
    assert.equal(q.status, 202, JSON.stringify(q.data));
    const out = await runOnce(['run', '--once']);
    return until(async () => { const j = (await req('GET', `/api/code/jobs/${q.data.job.id}`, { token: u.token })).data.job; return ['completed', 'failed'].includes(j.status) ? j : null; }, `job ${command}`).then((j) => ({ ...j, agent: out }));
  };
  const j1 = await job(s, 'cat setup.log; echo "net=$APPROX_NETWORK offline=$npm_config_offline"; curl -s -x "$HTTP_PROXY" http://blocked.example.com/ ; echo');
  assert.equal(j1.exit_code, 0, j1.output + j1.agent);
  assert.match(j1.output, /setup-ran/); assert.match(j1.output, /net=limited offline=true/);
  assert.match(j1.output, /blocked by the session environment: blocked\.example\.com is not an allowed domain/);
  const j2 = await job(s, 'cat setup.log');
  assert.equal(j2.output.trim().split('\n').filter((x) => x === 'setup-ran').length, 1, `setup runs once per session: ${j2.output}`);
  assert.equal((await req('GET', `/api/work-sessions/${s.id}`, { token: u.token })).data.session.environment.setup_done, true);
  const bad = (await req('POST', '/api/code/environments', { token: u.token, body: { name: 'Broken', setup_script: 'echo failing; exit 3' } })).data.environment;
  const s2 = (await req('POST', '/api/work-sessions', { token: u.token, body: { workspace: 'code', project_id: pr.id, device_id: pair.device.id, environment_id: bad.id } })).data.session;
  const j3 = await job(s2, 'echo SHOULD-NOT-RUN');
  assert.equal(j3.exit_code, 3); assert.match(j3.output, /setup script failed, so the command was not run/); assert.doesNotMatch(j3.output, /SHOULD-NOT-RUN/);
});
