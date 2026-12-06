#!/usr/bin/env node
// Approx device agent — connects YOUR computer to Approx Code so Terminal / Run / Test / Build commands you start in
// Approx run here, on a copy of your Approx repository. Nothing runs unless you start it from your own account.
//
//   node approx-device.mjs pair <CODE> [--server https://approx-ai.vercel.app]   pair (code from Approx → Code → Add device), then run
//   node approx-device.mjs run [--once]                                           run the agent (after pairing)
//   node approx-device.mjs forget                                                 delete the saved device token
//
// Needs Node.js 18+. The device token is saved in ~/.approx-device.json (readable only by you). Remove the device in
// Approx → Code → Devices to revoke it at any time.
//
// Ollama gateway (Lala 3.5): if Ollama runs on this computer (default http://127.0.0.1:11434, override with
// APPROX_OLLAMA_HOST), the agent reports its status and installed models, and — when an administrator assigns this
// device as the Lala 3.5 gateway — answers model requests with the local Ollama. Connections are outbound HTTPS only;
// the Ollama port is never opened to the internet.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';

const CONF = process.env.APPROX_DEVICE_CONFIG || path.join(os.homedir(), '.approx-device.json');
const WORK = process.env.APPROX_DEVICE_WORKDIR || path.join(os.homedir(), '.approx-device', 'work');
const OLLAMA = (process.env.APPROX_OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const args = process.argv.slice(2);
const flag = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const log = (...m) => console.log(`[approx-device ${new Date().toISOString().slice(11, 19)}]`, ...m);

async function api(conf, method, p, body) {
  const r = await fetch(conf.server + p, { method, headers: { 'content-type': 'application/json', ...(conf.token ? { authorization: `Device ${conf.token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error?.message || `HTTP ${r.status}`);
  return data;
}

function safePath(root, rel) {
  const p = path.resolve(root, rel);
  if (!p.startsWith(path.resolve(root) + path.sep)) throw new Error(`unsafe path: ${rel}`);
  return p;
}

function runCommand(command, cwd, timeoutMs = 10 * 60_000, extraEnv = {}) {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(command, { cwd, shell: true, env: { ...process.env, CI: '1', ...extraEnv } });
    const add = (d) => { out += d.toString(); if (out.length > 200_000) out = out.slice(-100_000); process.stdout.write(d); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const timer = setTimeout(() => { out += `\n[approx-device] timed out after ${timeoutMs / 1000}s\n`; child.kill('SIGKILL'); }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ exit_code: code ?? -1, output: out.slice(-64_000) }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ exit_code: -1, output: `${out}\n${e.message}` }); });
  });
}

// ---------------------------------------------------------------- environment rules (Approx Code environments)
// Network "limited": commands get HTTP(S)_PROXY pointing at a small local proxy that only lets through the environment's
// allowed domains (plus package registries when package managers are allowed). "none": the proxy refuses everything.
// This covers tools that honour proxy settings (curl, git, npm, pip, cargo, go…); a program that ignores them is not
// restricted — Approx cannot firewall this computer, and the app says so.
const REGISTRIES = ['registry.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org', 'crates.io', 'static.crates.io', 'index.crates.io',
  'proxy.golang.org', 'sum.golang.org', 'rubygems.org', 'repo.maven.apache.org', 'repo1.maven.org', 'nodejs.org'];
const hostAllowed = (host, rules) => {
  const hst = String(host || '').toLowerCase().replace(/\.$/, '');
  const list = [...(rules.allowed_domains || []), ...(rules.package_managers ? REGISTRIES : [])];
  return list.some((d) => (d.startsWith('*.') ? hst.endsWith(d.slice(1)) : hst === d));
};
async function startProxy(rules) {
  const http = await import('node:http'); const net = await import('node:net');
  const server = http.createServer((req, res) => {   // plain-HTTP requests (absolute URL in the request line)
    let u; try { u = new URL(req.url); } catch { res.writeHead(400); return res.end(); }
    if (!hostAllowed(u.hostname, rules)) { res.writeHead(403, { 'content-type': 'text/plain' }); return res.end(`[approx-device] blocked by the session environment: ${u.hostname} is not an allowed domain\n`); }
    const up = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(up);
  });
  server.on('connect', (req, sock, head) => {   // HTTPS tunnels
    const [host, port] = String(req.url).split(':');
    if (!hostAllowed(host, rules)) { sock.end(`HTTP/1.1 403 Forbidden\r\n\r\n`); log(`blocked ${host} (not an allowed domain)`); return; }
    const up = net.connect(Number(port) || 443, host, () => { sock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.write(head); up.pipe(sock); sock.pipe(up); });
    up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}
function envVars(rules, proxyPort) {
  if (!rules) return {};
  const v = { APPROX_ENVIRONMENT: rules.name, APPROX_NETWORK: rules.network, APPROX_ALLOWED_DOMAINS: (rules.allowed_domains || []).join(',') };
  if (proxyPort) { const px = `http://127.0.0.1:${proxyPort}`; Object.assign(v, { HTTP_PROXY: px, HTTPS_PROXY: px, http_proxy: px, https_proxy: px, ALL_PROXY: px, NO_PROXY: '', no_proxy: '' }); }
  if (!rules.package_managers) Object.assign(v, { npm_config_offline: 'true', YARN_ENABLE_OFFLINE_MODE: '1', PIP_NO_INDEX: '1', CARGO_NET_OFFLINE: 'true', GOFLAGS: '-mod=mod', GOPROXY: 'off' });
  return v;
}

async function handle(conf, job) {
  // One working copy per session: the repository files are synced in (files removed from the repository are removed
  // here too), while what the setup script produced (node_modules, .venv…) is kept between commands of the session.
  const dir = safePath(WORK, job.session_id ? path.join('sessions', String(job.session_id), String(job.project_id)) : String(job.project_id));
  fs.mkdirSync(dir, { recursive: true });
  const manifest = path.join(dir, '.approx-files.json');
  let prev = []; try { prev = JSON.parse(fs.readFileSync(manifest, 'utf8')); } catch { /* first run */ }
  const now = new Set(job.files.map((f) => f.path));
  for (const old of prev) if (!now.has(old)) { try { fs.rmSync(safePath(dir, old), { force: true }); } catch { /* ignore */ } }
  for (const f of job.files) { const p = safePath(dir, f.path); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, f.content); }
  fs.writeFileSync(manifest, JSON.stringify([...now]));
  const rules = job.environment || null;
  const proxy = rules && rules.network !== 'full' ? await startProxy(rules.network === 'none' ? { allowed_domains: [], package_managers: false } : rules) : null;
  const env = envVars(rules, proxy?.address().port);
  try {
    let setupOk;
    const marker = path.join(dir, '.approx-setup-ok');
    if (rules?.setup_script && !fs.existsSync(marker)) {
      log(`environment "${rules.name}": running setup script`);
      fs.writeFileSync(path.join(dir, '.approx-setup.sh'), rules.setup_script);
      const s = await runCommand(process.platform === 'win32' ? 'bash .approx-setup.sh' : 'sh .approx-setup.sh', dir, 20 * 60_000, env);
      if (s.exit_code !== 0) {
        log(`setup script failed (exit ${s.exit_code}); command not run`);
        await api(conf, 'POST', `/api/device/jobs/${job.id}/result`, { exit_code: s.exit_code, output: `[approx-device] the environment setup script failed, so the command was not run.\n${s.output}`, setup_ok: false });
        return;
      }
      fs.writeFileSync(marker, String(Date.now())); setupOk = true;
    }
    log(`${job.kind}: ${job.command}   (in ${dir}, ${job.files.length} files${rules ? `, environment "${rules.name}" · network ${rules.network}` : ''})`);
    const result = await runCommand(job.command, dir, 10 * 60_000, env);
    log(`exit ${result.exit_code}`);
    await api(conf, 'POST', `/api/device/jobs/${job.id}/result`, { ...result, ...(setupOk ? { setup_ok: true } : {}) });
  } finally { proxy?.close(); }
}

// ---------------------------------------------------------------- Ollama (local only)
async function ollamaStatus() {
  try {
    const [v, tags, ps] = await Promise.all([
      fetch(`${OLLAMA}/api/version`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()),
      fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()),
      fetch(`${OLLAMA}/api/ps`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => ({ models: [] })),
    ]);
    return { reachable: true, version: v.version || null, tags: (tags.models || []).map((m) => ({ name: m.name, size: m.size, modified_at: m.modified_at })),
      loaded: (ps.models || []).map((m) => m.name) };
  } catch (e) { return { reachable: false, error: e.cause?.code || e.message, tags: [], loaded: [] }; }
}
// ---------------------------------------------------------------- real local checks (no "ready" from `ollama list`)
const MARKER = 'LALA_35_OLLAMA_OK';
/** One real generation on the local Ollama. Returns { tag, ok, ms, reply, error, at } — error is Ollama's own text. */
async function selfTest(tag, marker = MARKER) {
  const t0 = Date.now();
  try {
    const r = await fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(180_000),
      body: JSON.stringify({ model: tag, prompt: `Reply exactly with: ${marker}`, stream: false, options: { temperature: 0, num_predict: 24 } }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) return { tag, ok: false, ms: Date.now() - t0, error: String(j.error || `HTTP ${r.status}`).slice(0, 300), at: Date.now() };
    const reply = String(j.response || '').trim();
    return { tag, ok: reply.includes(marker), ms: Date.now() - t0, reply: reply.slice(0, 200), ...(reply.includes(marker) ? {} : { error: 'model answered without the exact marker' }), at: Date.now() };
  } catch (e) { return { tag, ok: false, ms: Date.now() - t0, error: e.name === 'TimeoutError' ? 'no answer within 180 s' : (e.cause?.code || e.message), at: Date.now() }; }
}
const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 15_000, windowsHide: true }, (err, stdout, stderr) => res({ ok: !err, out: String(stdout || stderr || err?.message || '').trim() })));
async function findOllama() {
  const r = process.platform === 'win32' ? await run('where.exe', ['ollama']) : await run('sh', ['-c', 'which -a ollama']);
  return r.ok ? [...new Set(r.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))] : [];
}
function runnerFiles(exe) {
  const dir = path.dirname(exe); const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const candidates = [path.join(dir, name), path.join(dir, 'lib', 'ollama', name), path.join(dir, '..', 'lib', 'ollama', name)];
  const libDir = [path.join(dir, 'lib', 'ollama'), path.join(dir, '..', 'lib', 'ollama')].find((d) => fs.existsSync(d)) || null;
  return { llama_server: candidates.find((c) => fs.existsSync(c)) || null, lib_dir: libDir, lib_files: libDir ? fs.readdirSync(libDir).slice(0, 40) : [] };
}

// Gateway state shared with the heartbeat: the mapped Lala tag (from the server) and the latest real self-check.
const gw = { tag: null, check: null, lastStart: 0, starting: false };
async function maybeStartOllama(status) {
  // Only when Ollama is NOT answering, at most every 5 minutes, one detached `ollama serve` (no duplicates: a second
  // server could not bind the same port anyway). Disable with APPROX_OLLAMA_AUTOSTART=0.
  if (status.reachable || process.env.APPROX_OLLAMA_AUTOSTART === '0' || Date.now() - gw.lastStart < 5 * 60_000) return false;
  const exe = (await findOllama())[0];
  if (!exe) return false;
  gw.lastStart = Date.now(); gw.starting = true;
  log(`Ollama is not running — starting "${exe} serve"`);
  try { spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch (e) { log(`could not start Ollama: ${e.message}`); gw.starting = false; }
  setTimeout(() => { gw.starting = false; }, 60_000);
  return true;
}
const beatBody = async () => {
  const ollama = await ollamaStatus();
  if (gw.tag) {
    if (!ollama.reachable) { gw.check = null; await maybeStartOllama(ollama); }   // a restart needs a NEW real check
    else if (!gw.check || gw.check.tag !== gw.tag || Date.now() - gw.check.at > (gw.check.ok ? 10 * 60_000 : 60_000)) {   // a failure is retried after 1 min
      gw.check = await selfTest(gw.tag);   // real local generation; Ollama's exact error is reported if it fails
      log(`self-check ${gw.tag}: ${gw.check.ok ? `OK in ${gw.check.ms} ms` : `FAILED — ${gw.check.error}`}`);
    }
  }
  return { ollama: { ...ollama, starting: gw.starting && !ollama.reachable, self_check: gw.check } };
};

async function inference(conf, job) {
  const post = (what, body) => api(conf, 'POST', `/api/device/inference/${job.id}/${what}`, body);
  log(`model ${job.op}: ${job.model_tag}`);
  try {
    if (job.op !== 'chat') {
      const r = await fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: job.model_tag, keep_alive: job.op === 'unload' ? 0 : '5m' }), signal: AbortSignal.timeout(120_000) });
      if (!r.ok) throw new Error(`Ollama HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
      await r.text(); await post('done', {}); return;
    }
    const r = await fetch(`${OLLAMA}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: job.model_tag, messages: job.messages, stream: true, options: job.options || {} }), signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`Ollama HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
    let seq = 0; let pending = ''; let last = Date.now(); let buf = ''; let final = {};
    const flush = async () => { if (!pending) return; const text = pending; pending = ''; seq += 1; await post('chunk', { seq, text }); };
    const dec = new TextDecoder();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        const j = JSON.parse(line);
        if (j.error) throw new Error(j.error);
        if (j.message?.content) pending += j.message.content;
        if (j.done) final = j;
      }
      if (Date.now() - last > 300) { last = Date.now(); await flush(); }   // stream to Approx about 3 times a second
    }
    await flush();
    await post('done', { prompt_tokens: final.prompt_eval_count || 0, completion_tokens: final.eval_count || 0, total_duration_ms: final.total_duration ? Math.round(final.total_duration / 1e6) : null });
    log(`model done (${final.eval_count || 0} tokens)`);
  } catch (e) {
    log(`model error: ${e.message}`);
    await post('fail', { error: e.message }).catch(() => {});
  }
}

async function agent(conf, once) {
  let me = await api(conf, 'POST', '/api/device/heartbeat', await beatBody());
  gw.tag = me.lala_model_tag || null;
  if (gw.tag) me = await api(conf, 'POST', '/api/device/heartbeat', await beatBody());   // first real self-check right away
  log(`connected as "${me.name}" to ${conf.server}.${me.inference_gateway ? ' This computer is the Lala 3.5 gateway (local Ollama).' : ''} Waiting for work… (Ctrl+C to stop)`);
  let beat = Date.now(); let gateway = !!me.inference_gateway; let running = 0;
  for (;;) {
    try {
      if (running < 2) {
        const { job } = await api(conf, 'GET', '/api/device/jobs/next');
        if (job && job.kind === 'inference') {
          running += 1;
          inference(conf, job).finally(() => { running -= 1; });   // in parallel: commands keep flowing
          if (once) { while (running) await new Promise((r) => setTimeout(r, 200)); return; }
          continue;
        }
        if (job) { await handle(conf, job); if (once) return; continue; }
      }
      if (Date.now() - beat > 15_000) { const hb = await api(conf, 'POST', '/api/device/heartbeat', await beatBody()); gateway = !!hb.inference_gateway; gw.tag = hb.lala_model_tag || null; beat = Date.now(); }
    } catch (e) {
      log(`error: ${e.message} — retrying`);
      if (/revoked|Unknown/i.test(e.message)) process.exit(1);
      await new Promise((r) => setTimeout(r, 5000));   // network down / server error: back off, then reconnect
    }
    if (once && process.env.APPROX_DEVICE_ONCE_TIMEOUT && Date.now() - beat > Number(process.env.APPROX_DEVICE_ONCE_TIMEOUT)) return;
    await new Promise((r) => setTimeout(r, gateway ? 700 : 2000));
  }
}

const cmd = args[0];
if (cmd === 'pair') {
  const code = args[1];
  const server = (flag('--server', 'https://approx-ai.vercel.app') || '').replace(/\/+$/, '');
  if (!code) { console.error('usage: node approx-device.mjs pair <CODE> [--server URL]'); process.exit(2); }
  const r = await api({ server }, 'POST', '/api/device/claim', { code, hostname: os.hostname(), platform: `${os.platform()} ${os.arch()}` });
  fs.writeFileSync(CONF, JSON.stringify({ server, token: r.device_token, device_id: r.device_id }, null, 2), { mode: 0o600 });
  log(`paired as "${r.name}". Token saved to ${CONF}.`);
  if (!args.includes('--no-run')) await agent({ server, token: r.device_token }, args.includes('--once'));
} else if (cmd === 'run') {
  if (!fs.existsSync(CONF)) { console.error('Not paired yet: node approx-device.mjs pair <CODE>'); process.exit(2); }
  await agent(JSON.parse(fs.readFileSync(CONF, 'utf8')), args.includes('--once'));
} else if (cmd === 'doctor') {
  // Local diagnosis of the Ollama install + real generations: node approx-device.mjs doctor [model …]
  const models = args.slice(1).filter((a) => !a.startsWith('--'));
  const exes = await findOllama();
  console.log(`Ollama executable(s): ${exes.length ? exes.join(' | ') : 'NOT FOUND on PATH'}`);
  for (const exe of exes) {
    const v = await run(exe, ['--version']);
    const rf = runnerFiles(exe);
    console.log(`  ${exe}\n    version: ${v.out.replace(/\s+/g, ' ')}\n    llama-server: ${rf.llama_server || 'MISSING'}\n    runtime dir: ${rf.lib_dir || 'MISSING'}${rf.lib_files.length ? ` (${rf.lib_files.length} entries)` : ''}`);
  }
  const st = await ollamaStatus();
  console.log(`Ollama server (${OLLAMA}): ${st.reachable ? `reachable, version ${st.version}` : `NOT reachable (${st.error})`}`);
  console.log(`Installed models: ${st.tags.map((x) => x.name).join(', ') || 'none'}`);
  const want = models.length ? models : ['phi4-mini', 'lala-3.5'].filter((m) => st.tags.some((x) => x.name === m || x.name === `${m}:latest`));
  const results = [];
  for (const m of want) {
    const r = await selfTest(m);
    results.push(r);
    console.log(`Real generation ${m}: ${r.ok ? `PASS in ${r.ms} ms — reply "${r.reply}"` : `FAIL — ${r.error}`}`);
  }
  console.log(JSON.stringify({ executables: exes.map((e) => ({ path: e, ...runnerFiles(e) })), server: st, generations: results }, null, 2));
} else if (cmd === 'ollama') {
  console.log(JSON.stringify(await ollamaStatus(), null, 2));   // local check only: what this agent would report
} else if (cmd === 'forget') {
  fs.rmSync(CONF, { force: true }); log('device token deleted (also remove the device in Approx → Code → Devices)');
} else {
  console.log('Approx device agent\n  node approx-device.mjs pair <CODE> [--server URL]\n  node approx-device.mjs run [--once]\n  node approx-device.mjs ollama   (show local Ollama status)\n  node approx-device.mjs doctor [model …]   (diagnose the Ollama install + real test generations)\n  node approx-device.mjs forget');
}
