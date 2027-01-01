#!/usr/bin/env node
// Approx AI Blue-Green release control (Vercel, Hobby plan). See docs/deployment/blue-green.md.
//
//   Blue  = the production deployment that approx-ai.vercel.app points at now (serves every public user).
//   Green = a STAGED production build (`vercel deploy --prod --skip-domain`): built with the production settings,
//           reachable only on its own protected URL, serving no public user until it is promoted.
//
// The traffic switch is Vercel's own promote (POST /v10/projects/:id/promote/:deployment): it re-points the production
// domains at the already-built Green deployment in one step, without rebuilding it. Rollback is Vercel's instant
// rollback (POST /v9/projects/:id/rollback/:deployment), which on Hobby can only return to the previous production
// deployment. Canary percentages need Rolling Releases (Pro); this tool refuses them instead of pretending.
//
// Commands (all read-only unless stated):
//   status                                   what the live domain serves, staged candidates, rollback state
//   gate     --deployment <id>  [--sha <commit>]   every mandatory health check against Green
//   promote  --deployment <id>  --expect-current <id>  [--sha <commit>]          CHANGES PRODUCTION
//   rollback --deployment <id>  [--reason <text>]                               CHANGES PRODUCTION
//   auto                                     promotes only when AUTO_PROMOTION=true (off by default)
//   canary                                   always refused (not supported on this plan)
//
// Environment: VERCEL_TOKEN, VERCEL_PROJECT_ID, VERCEL_TEAM_ID, PROD_DOMAIN (default approx-ai.vercel.app),
//   VERCEL_AUTOMATION_BYPASS_SECRET (optional: lets the gate reach Green's protected URL), DRY_RUN=1 (promote/rollback/auto: check everything, change nothing).
//   Tests only: VERCEL_API, DEPLOY_SCHEME, SWITCH_TIMEOUT_MS, POLL_MS.
import fs from 'node:fs';

const env = process.env;
const API = env.VERCEL_API || 'https://api.vercel.com';
const SCHEME = env.DEPLOY_SCHEME || 'https';
const DOMAIN = env.PROD_DOMAIN || 'approx-ai.vercel.app';
const SWITCH_TIMEOUT = Number(env.SWITCH_TIMEOUT_MS || 180000);
const POLL = Number(env.POLL_MS || 3000);
const DRY = env.DRY_RUN === '1';

export class Stop extends Error { constructor(msg, code = 1) { super(msg); this.code = code; } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];
function say(line) { log.push(line); console.log(line); }
function summary(md) { if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, md + '\n'); }

function need(name) { if (!env[name]) throw new Stop(`${name} is not set`); return env[name]; }

async function api(method, path, body) {
  const url = new URL(API + path);
  if (env.VERCEL_TEAM_ID) url.searchParams.set('teamId', env.VERCEL_TEAM_ID);
  const r = await fetch(url, { method, headers: { Authorization: `Bearer ${need('VERCEL_TOKEN')}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 300) }; }
  if (!r.ok) throw new Stop(`Vercel API ${method} ${path} answered ${r.status}: ${data?.error?.message || data?.raw || ''}`.trim());
  return data;
}

const project = () => api('GET', `/v9/projects/${need('VERCEL_PROJECT_ID')}`);
const deployment = (id) => api('GET', `/v13/deployments/${encodeURIComponent(id)}`);
export async function liveDeploymentId() {
  const a = await api('GET', `/v4/aliases/${encodeURIComponent(DOMAIN)}?projectId=${need('VERCEL_PROJECT_ID')}`);
  return a.deploymentId || a.alias?.deploymentId || null;
}
async function productionList() {
  const r = await api('GET', `/v6/deployments?projectId=${need('VERCEL_PROJECT_ID')}&target=production&limit=20`);
  return r.deployments || [];
}
/** The project is "rolled back" after an instant rollback until a promote restores it: Vercel then stops giving new
 * production builds the domains. We treat that as a hard stop for automatic promotion (no failure loops). */
function rollbackInEffect(p) {
  const last = p.lastAliasRequest || null;
  return Boolean(p.lastRollbackTarget) || (last && last.type === 'rollback');
}

// ---- health gate ----
async function probe(base, path, { bypass = true } = {}) {
  const headers = { 'User-Agent': 'approx-release-gate' };
  if (bypass && env.VERCEL_AUTOMATION_BYPASS_SECRET) headers['x-vercel-protection-bypass'] = env.VERCEL_AUTOMATION_BYPASS_SECRET;
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`${base}${path}`, { headers, redirect: 'manual', signal: AbortSignal.timeout(25000) });
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: r.status, text, json };
    } catch (e) { last = e; await sleep(500 * (i + 1)); }
  }
  return { status: 0, text: String(last?.message || last), json: null };
}

/** Runs every mandatory check against `base` (a deployment URL or the live domain). Nothing here writes data:
 * the only side effect is the health endpoint's own small AI test generation. */
export async function appChecks(base, { bypass = true } = {}) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  const home = await probe(base, '/', { bypass });
  if (home.status === 401 || home.status === 403) add('application', false, `the deployment URL is protected (${home.status}); set VERCEL_AUTOMATION_BYPASS_SECRET`);
  else add('application', home.status === 200 && /<html/i.test(home.text) && /Approx/.test(home.text), `GET / answered ${home.status}`);
  const css = await probe(base, '/styles.css', { bypass });
  add('static assets', css.status === 200 && css.text.length > 1000, `GET /styles.css answered ${css.status}`);
  const h = await probe(base, '/api/health', { bypass });
  const hj = h.json || {};
  add('api', h.status === 200 && hj.status === 'ok', `GET /api/health answered ${h.status}, status ${hj.status ?? 'missing'}`);
  add('database', hj.database === 'ok' && hj.foreign_keys === 'on', `database ${hj.database ?? 'missing'}, foreign keys ${hj.foreign_keys ?? 'missing'}`);
  add('ai', hj.fallback?.ok === true && hj.fallback?.serving === true, `AI test generation ${hj.fallback?.ok === true ? `ok in ${hj.fallback.latency_ms} ms` : 'failed or missing'}`);
  const m = await probe(base, '/api/maintenance', { bypass });
  const on = m.json?.on;
  add('maintenance gate', m.status === 200 && typeof on === 'boolean', `GET /api/maintenance answered ${m.status}, on=${on}`);
  const c = await probe(base, '/api/chats', { bypass });
  add('authentication', hj.auth_configured === true && (c.status === 401 || (on === true && c.status === 503)),
    `auth configured ${hj.auth_configured}; signed-out GET /api/chats answered ${c.status} (must be 401${on ? ', or 503 while maintenance is on' : ''})`);
  return checks;
}

export async function gate(id, { sha, version } = {}) {
  const d = await deployment(id);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  const commit = d.meta?.githubCommitSha || null;
  add('build', d.readyState === 'READY', `Vercel build state ${d.readyState}`);
  add('production build', d.target === 'production',
    d.target === 'production' ? 'built with the production settings (promote will not rebuild it)' : `target is ${d.target || 'preview'}: promoting a preview rebuilds it, so the tested build would not be the one that goes live`);
  if (sha) add('commit', commit && commit.startsWith(sha), `deployment commit ${commit ? commit.slice(0, 12) : 'unknown'}, expected ${sha.slice(0, 12)}`);
  if (d.readyState === 'READY') {
    checks.push(...await appChecks(`${SCHEME}://${d.url}`));
    if (version) {
      const v = await probe(`${SCHEME}://${d.url}`, '/version.json');
      add('version', v.status === 200 && v.json?.version === Number(version), `/version.json answered ${v.status}, version ${v.json?.version ?? 'missing'}, expected ${version}`);
    }
  }
  return { deployment: { id: d.id || d.uid || id, url: d.url, commit, target: d.target || 'preview', created: d.createdAt || d.created }, checks, passed: checks.every((c) => c.ok) };
}

function report(title, g) {
  say(`${title}: ${g.passed ? 'PASSED' : 'FAILED'}`);
  for (const c of g.checks) say(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`);
  summary(`### ${title}: ${g.passed ? 'passed' : '**failed**'}\n\n| Check | Result | Detail |\n|---|---|---|\n${g.checks.map((c) => `| ${c.name} | ${c.ok ? 'ok' : '**FAIL**'} | ${c.detail} |`).join('\n')}\n`);
}

async function waitForSwitch(target) {
  const until = Date.now() + SWITCH_TIMEOUT;
  let cur;
  while (Date.now() < until) {
    cur = await liveDeploymentId();
    if (cur === target) return true;
    await sleep(POLL);
  }
  throw new Stop(`${DOMAIN} still points at ${cur} after ${SWITCH_TIMEOUT / 1000}s (expected ${target})`);
}

async function liveGate() {
  const checks = await appChecks(`${SCHEME}://${DOMAIN}`, { bypass: false });
  return { checks, passed: checks.every((c) => c.ok) };
}

// ---- commands ----
export async function status() {
  const p = await project();
  const live = await liveDeploymentId();
  const list = await productionList();
  const liveD = list.find((d) => d.uid === live);
  const staged = list.filter((d) => d.uid !== live && (d.state || d.readyState) === 'READY' && (!liveD || d.created > liveD.created));
  const out = { domain: DOMAIN, live, live_commit: liveD?.meta?.githubCommitSha?.slice(0, 12) || null, rollback_in_effect: rollbackInEffect(p),
    staged_candidates: staged.map((d) => ({ id: d.uid, url: d.url, commit: d.meta?.githubCommitSha?.slice(0, 12) || null, ref: d.meta?.githubCommitRef || null })),
    auto_promotion: env.AUTO_PROMOTION === 'true' ? 'enabled' : 'disabled', canary: 'not supported on the Hobby plan (Rolling Releases need Pro)' };
  say(JSON.stringify(out, null, 2));
  summary(`### Release status\n\n- ${DOMAIN} serves **${live}** (${out.live_commit || 'commit unknown'})\n- Rollback in effect: ${out.rollback_in_effect}\n- Staged candidates: ${staged.length}\n- Automatic promotion: ${out.auto_promotion}\n`);
  return out;
}

export async function promote({ green, expectCurrent, sha }) {
  if (!green) throw new Stop('--deployment (Green) is required');
  if (!expectCurrent) throw new Stop('--expect-current (the Blue deployment you saw live) is required, so a concurrent change is never overwritten');
  const blue = await liveDeploymentId();
  if (blue !== expectCurrent) throw new Stop(`${DOMAIN} serves ${blue}, not ${expectCurrent}. Someone changed production; re-check before promoting.`);
  if (blue === green) throw new Stop(`${green} is already live; nothing to promote.`);
  const g = await gate(green, { sha });
  report(`Green ${green} pre-promotion gate`, g);
  if (!g.passed) throw new Stop('Green failed the health gate; production was not changed.');
  if (DRY) { say(`DRY RUN: would promote ${green} and keep ${blue} as the rollback target. Production was not changed.`); return { promoted: false, dry: true, blue, green }; }

  say(`Promoting ${green}; Blue ${blue} stays available for rollback.`);
  await api('POST', `/v10/projects/${need('VERCEL_PROJECT_ID')}/promote/${encodeURIComponent(green)}`, {});
  await waitForSwitch(green);
  say(`${DOMAIN} now points at ${green}.`);
  const post = await liveGate();
  report(`Live ${DOMAIN} after promotion`, post);
  if (post.passed) { summary(`**Promoted ${green}.** Rollback target: ${blue}.`); return { promoted: true, blue, green }; }

  say(`Live checks failed after promotion: rolling back to ${blue} once (no retry loop).`);
  await api('POST', `/v9/projects/${need('VERCEL_PROJECT_ID')}/rollback/${encodeURIComponent(blue)}?description=${encodeURIComponent(`automatic: ${green} failed live checks`)}`, {});
  await waitForSwitch(blue);
  const back = await liveGate();
  report(`Live ${DOMAIN} after automatic rollback`, back);
  throw new Stop(`Promotion of ${green} failed live checks; production was rolled back to ${blue}${back.passed ? ' and is healthy' : ' BUT STILL FAILS CHECKS — investigate now'}. Automatic promotion stays blocked until an owner promotes manually.`, 2);
}

export async function rollback({ to, reason }) {
  if (!to) throw new Stop('--deployment (the earlier production deployment to return to) is required');
  const live = await liveDeploymentId();
  if (live === to) throw new Stop(`${to} is already live.`);
  const d = await deployment(to);
  if (d.readyState !== 'READY' || d.target !== 'production') throw new Stop(`${to} is not a ready production deployment (state ${d.readyState}, target ${d.target || 'preview'})`);
  if (DRY) { say(`DRY RUN: would roll ${DOMAIN} back from ${live} to ${to}. On Hobby only the previous production deployment is allowed; Vercel refuses anything older.`); return { dry: true, from: live, to }; }
  await api('POST', `/v9/projects/${need('VERCEL_PROJECT_ID')}/rollback/${encodeURIComponent(to)}?description=${encodeURIComponent(reason || 'owner rollback')}`, {});
  await waitForSwitch(to);
  const post = await liveGate();
  report(`Live ${DOMAIN} after rollback`, post);
  if (!post.passed) throw new Stop(`Rolled back to ${to}, but live checks fail — investigate now.`, 2);
  return { rolledBack: true, from: live, to };
}

export async function auto() {
  if (env.AUTO_PROMOTION !== 'true') { say('Automatic promotion is disabled (AUTO_PROMOTION is not "true"). Nothing was done.'); return { skipped: 'disabled' }; }
  const p = await project();
  if (rollbackInEffect(p)) throw new Stop('A rollback is in effect. Automatic promotion stays off until an owner promotes a deployment manually.');
  const live = await liveDeploymentId();
  const list = await productionList();
  const liveD = list.find((d) => d.uid === live);
  const cand = list.filter((d) => d.uid !== live && (d.state || d.readyState) === 'READY' && d.meta?.approxRelease === 'green' && (!liveD || d.created > liveD.created))
    .sort((a, b) => b.created - a.created)[0];
  if (!cand) { say(`No staged Green build (meta approxRelease=green) newer than the live one. Nothing was done.`); return { skipped: 'no-candidate' }; }
  return promote({ green: cand.uid, expectCurrent: live, sha: cand.meta?.githubCommitSha });
}

// ---- version registry (docs/deployment/versions.json) ----
const STATUSES = new Set(['candidate', 'active', 'retired', 'failed', 'rolled_back']);
/** Records one event for a version: --version N [--commit sha] [--deployment dpl_] [--status s] [--gate gate.json].
 * Making a version active retires the previous active one (kept for rollback, never deleted). */
export function record(a, file = env.VERSIONS_FILE || new URL('../../docs/deployment/versions.json', import.meta.url)) {
  const n = Number(a.version);
  if (!Number.isInteger(n) || n < 1) throw new Stop('--version must be a positive whole number');
  if (a.status && !STATUSES.has(a.status)) throw new Stop(`--status must be one of ${[...STATUSES].join(', ')}`);
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
  let v = reg.versions.find((x) => x.version === n);
  if (!v) {
    const top = Math.max(0, ...reg.versions.map((x) => x.version));
    if (n !== top + 1) throw new Stop(`the next version number is ${top + 1}, not ${n}`);
    v = { version: n, commit: null, deployment: null, status: 'candidate', since: null, notes: a.notes || '', gates: [] }; reg.versions.push(v);
  }
  if (a.commit) v.commit = a.commit;
  if (a.deployment) v.deployment = a.deployment;
  if (a.gate) { const g = JSON.parse(fs.readFileSync(a.gate, 'utf8')); v.gates.push({ at: new Date().toISOString(), ...g }); }
  if (a.status) {
    if (a.status === 'active') {
      if (!v.deployment) throw new Stop(`version ${n} has no deployment recorded`);
      if (!v.gates.some((g) => g.passed)) throw new Stop(`version ${n} has no passing health gate recorded; it cannot become active`);
      for (const o of reg.versions) if (o !== v && o.status === 'active') { o.status = 'retired'; o.retired_at = new Date().toISOString(); }
    }
    v.status = a.status; if (a.status === 'active') v.since = new Date().toISOString();
  }
  fs.writeFileSync(file, JSON.stringify(reg, null, 1) + '\n');
  say(`version ${n}: ${v.status}${v.deployment ? ` (${v.deployment})` : ''}`);
  return v;
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i];
  return o;
}

export async function main(argv) {
  const [cmd, ...rest] = argv; const a = args(rest);
  switch (cmd) {
    case 'status': return status();
    case 'gate': { if (!a.deployment) throw new Stop('--deployment is required'); const g = await gate(a.deployment, { sha: a.sha, version: a.version }); report(`Green ${a.deployment} gate`, g); if (!g.passed) throw new Stop('Gate failed.'); return g; }
    case 'promote': return promote({ green: a.deployment, expectCurrent: a['expect-current'], sha: a.sha });
    case 'rollback': return rollback({ to: a.deployment, reason: a.reason });
    case 'auto': return auto();
    case 'record': return record(a);
    case 'canary': throw new Stop('Canary / percentage rollout is not supported: Vercel Rolling Releases need the Pro plan, and this project is on Hobby. No percentage was applied.');
    default: throw new Stop('usage: bluegreen.mjs status | gate | promote | rollback | auto | record | canary');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then(() => process.exit(0), (e) => {
    const msg = e instanceof Stop ? e.message : `unexpected error: ${e?.stack || e}`;
    console.error(`STOPPED: ${msg}`); summary(`**STOPPED:** ${msg}`);
    process.exit(e instanceof Stop ? e.code : 1);
  });
}
