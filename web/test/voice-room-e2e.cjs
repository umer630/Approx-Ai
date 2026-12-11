// Approx Voice Rooms (Plan A), real time, end to end: a real LiveKit server (local, dev mode), the real voice worker
// (services/voice-worker) and two real browsers — the host and an invited guest — each with its own fake microphone.
// The host's microphone plays synthesized speech (espeak-ng); the guest's is silent. Checks: create room → host starts
// agents → per-person consent → both join over WebRTC → the worker joins the agents + a visible transcriber → the host's
// speech is heard on the host's own track with the host's account name → the named agent answers → its voice reaches the
// guest's browser through LiveKit (LiveKit reports the agent speaking) → barge-in → guest sees the shared conversation →
// host ends the room → everyone disconnected, notes written, worker leaves.
// MOCKS (local stand-ins): the text model, transcription and speech synthesis (a tone as the agent's voice).
// Needs: LIVEKIT_SERVER=<path to livekit-server binary>, espeak-ng, ffmpeg, services/voice-worker/node_modules.
//   LIVEKIT_SERVER=/path/livekit-server node web/test/voice-room-e2e.cjs
const { chromium } = require('playwright');
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os'); const { execFileSync, spawn } = require('child_process');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-vr-'));
const LK_BIN = process.env.LIVEKIT_SERVER; if (!LK_BIN || !fs.existsSync(LK_BIN)) { console.error('Set LIVEKIT_SERVER to a livekit-server binary.'); process.exit(2); }
const until = async (fn, ms = 20000, step = 250) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch { /* retry */ } await new Promise((r) => setTimeout(r, step)); } return false; };
function speechWav(name, text, silence) {
  const raw = path.join(tmp, `${name}-raw.wav`); const out = path.join(tmp, `${name}.wav`);
  if (text) execFileSync('espeak-ng', ['-v', 'en-us', '-s', '150', '-w', raw, text]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...(text ? ['-i', raw, '-af', `apad=pad_dur=${silence}`] : ['-f', 'lavfi', '-i', `anullsrc=r=48000:cl=mono`, '-t', String(silence)]), '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', out]);
  return out;
}

(async () => {
  const hostMic = speechWav('host', 'Daf, what is the next milestone for the project?', 7);
  const guestMic = speechWav('guest', null, 5);
  const lk = spawn(LK_BIN, ['--dev', '--bind', '127.0.0.1', '--node-ip', '127.0.0.1', '--port', '7899', '--rtc.tcp_port', '7898', '--udp-port', '7897'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let lkLog = ''; lk.stdout.on('data', (d) => { lkLog += d; }); lk.stderr.on('data', (d) => { lkLog += d; });
  ok('LiveKit server started', await until(async () => (await fetch('http://127.0.0.1:7899/')).ok, 15000), lkLog.slice(-400));

  // ---- mock model + speech
  const queue = []; let longGiven = false; const ttsTexts = [];
  const body = async (rq) => { const b = []; for await (const c of rq) b.push(c); return Buffer.concat(b).toString(); };
  const model = http.createServer(async (rq, rs) => {
    const b = await body(rq); rs.setHeader('content-type', 'application/json');
    if (rq.url.endsWith('/models')) return rs.end('{"data":[]}');
    if (rq.url.includes(':generateContent')) {
      const j = JSON.parse(b);
      if (j.generationConfig?.responseModalities?.includes('AUDIO')) {
        const text = j.contents[0].parts[0].text; ttsTexts.push(text);
        const secs = /long version/i.test(text) ? 9 : 1.5; const n = Math.round(24000 * secs); const pcm = Buffer.alloc(n * 2);
        for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 24000 * 2 * Math.PI * 330) * 12000 * (0.6 + 0.4 * Math.sin(i / 24000 * 2 * Math.PI * 3))), i * 2);
        return rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }] } }] }));
      }
      return rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: queue.shift() || 'Thanks, that helps.' }] } }] }));
    }
    const msgs = JSON.parse(b).messages; const sys = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const user = msgs.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    const who = sys.match(/MEETING CONTEXT\nYou are ([^,]+),/)?.[1] || null;
    let reply = 'ok';
    if (sys.includes('AGENT_PREP_PURPOSE_JSON')) reply = JSON.stringify({ domain: 'planning', goals: ['help'], audience: 'team', deliverables: ['answers'], out_of_scope: ['none'] });
    else if (sys.includes('AGENT_PREP_INSTRUCTIONS')) reply = 'You are a careful, expert colleague. '.repeat(12);
    else if (sys.includes('AGENT_PREP_KNOWLEDGE_JSON')) reply = JSON.stringify({ concepts: [{ term: 'plan', explanation: 'steps' }], practices: ['be clear'] });
    else if (sys.includes('AGENT_PREP_TESTS_JSON')) reply = JSON.stringify({ tasks: [{ task: 'Plan', criteria: 'clear' }, { task: 'Risks', criteria: 'clear' }, { task: 'Sum', criteria: 'clear' }] });
    else if (sys.includes('AGENT_PREP_EVAL_JSON')) reply = JSON.stringify({ score: 4, reason: 'Good.' });
    else if (sys.includes('MEETING_ROUTER_JSON')) reply = JSON.stringify({ agents: [] });
    else if (sys.includes('MEETING_PANEL_NOTES')) reply = 'Summary: milestone agreed. Decisions: ship beta. Action items: Daf drafts the plan.';
    else if (who) {
      const long = !longGiven && /give me the long version/i.test(user); if (long) longGiven = true;
      reply = /introduce yourself/i.test(user) ? `Hi, I am ${who}.` : long ? `${who}: here is the long version of the plan.` : `${who} here: the next milestone is the beta.`;
    }
    rs.setHeader('content-type', 'text/event-stream');
    rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`); rs.end('data: [DONE]\n\n');
  });
  await new Promise((r) => model.listen(0, '127.0.0.1', r)); const M = `http://127.0.0.1:${model.address().port}`;
  const WORKER_KEY = 'e2e-worker-key-0123456789';
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-vrd-')), APPROX_ENV: 'test', APPROX_CONNECTOR_KEY: 'test-key-123456789', MEETING_RETRY_MS: '20',
    GAGA_API_KEY: 'test-only', GAGA_API_URL: M, STT_URL: `${M}/v1beta`, TTS_URL: `${M}/v1beta`, VOICE_TTS: '',
    LIVEKIT_URL: 'ws://127.0.0.1:7899', LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'secret', VOICE_WORKER_KEY: WORKER_KEY });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const worker = spawn(process.execPath, [path.join(__dirname, '../../services/voice-worker/index.mjs')], { env: { ...process.env, APPROX_API_URL: BASE, VOICE_WORKER_KEY: WORKER_KEY, POLL_MS: '1000' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let wLog = ''; worker.stdout.on('data', (d) => { wLog += d; }); worker.stderr.on('data', (d) => { wLog += d; });

  const signup = async (email) => { await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'Meeting42x' }) }); supabase.confirm(email); };
  const hostEmail = `vrh_${Date.now()}@example.com`; const guestEmail = `vrg_${Date.now()}@example.com`; await signup(hostEmail); await signup(guestEmail);
  const errs = []; const consoleLog = [];
  const flags = (mic) => ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${mic}`, '--autoplay-policy=no-user-gesture-required'];
  const hb = await chromium.launch({ args: flags(hostMic) }); const gb = await chromium.launch({ args: flags(guestMic) });
  async function signedIn(browser, email, name) {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, permissions: ['microphone'] });
    const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(`${name}: ${e}`));
    p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) consoleLog.push(`${name} ${m.type()}: ${m.text().slice(0, 300)}`); });
    await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
    await p.fill('#email', email); await p.fill('#password', 'Meeting42x'); await p.getByRole('button', { name: 'Sign in' }).click(); await p.waitForSelector('#prompt');
    p.call = (u, m = 'GET', b) => p.evaluate(async ([u2, m2, b2]) => { const { api } = await import('/js/api.js'); return api(u2, { method: m2, body: b2 }); }, [u, m, b]);
    await p.call('/api/settings', 'PATCH', { default_model: 'gaga-1.5', display_name: name });
    return p;
  }
  const host = await signedIn(hb, hostEmail, 'Sam Host'); const guest = await signedIn(gb, guestEmail, 'Gia Guest');
  async function agent(name, purpose) {
    const a = (await host.call('/api/agents', 'POST', { name, type: 'custom', custom_type: 'Specialist', purpose })).agent;
    for (let i = 0; i < 40; i++) { const s = (await host.call(`/api/agents/${a.id}/prepare`, 'POST')).agent; if (['ready', 'needs_attention', 'failed'].includes(s.status)) break; }
    return (await host.call(`/api/agents/${a.id}`, 'PATCH', { permissions: { meetings: 'ask' } })).agent;
  }
  const daf = await agent('Daf', 'Plans the project timeline.'); const ana = await agent('Ana', 'Checks budgets and numbers.');

  // ---- create from the UI
  await host.evaluate(() => { location.hash = '#/meetings'; }); await host.waitForSelector('#open-voice-rooms');
  await host.click('#open-voice-rooms'); await host.waitForSelector('#vr-create');
  ok('voice rooms reachable from Live Meetings; available on this server', await host.locator('#vr-unavailable').count() === 0);
  await host.fill('#vr-title', 'Standup'); await host.click(`#vr-agents .mp-opt[data-agent="${daf.id}"]`); await host.click(`#vr-agents .mp-opt[data-agent="${ana.id}"]`);
  await host.click('#vr-create'); await host.waitForURL(/#\/rooms\/mtg_\w+$/); const rid = host.url().match(/mtg_\w+/)[0];
  await host.waitForSelector('#vr-consent');
  ok('host must consent before joining', await host.locator('#vr-join').isDisabled());
  ok('host starts the agents (introductions)', await until(async () => (await host.call(`/api/voice-rooms/${rid}`)).messages.filter((m) => /Hi, I am/.test(m.content)).length === 2, 20000));
  await host.check('#vr-consent'); await host.click('#vr-join');
  ok('host connected over LiveKit with microphone', await until(async () => (await host.getAttribute('#voice-room', 'data-state')) === 'connected', 20000));

  // ---- worker joins agents + transcriber
  const here = (p, identity) => p.locator(`.vr-person[data-identity="${identity}"][data-here="1"]`).count();
  ok('voice worker joined both agents and the visible transcriber', await until(async () => (await here(host, `agent:${daf.id}`)) && (await here(host, `agent:${ana.id}`)) && (await here(host, 'approx:transcriber')), 30000), wLog.slice(-600));
  ok('agents report "in the room" (from the worker, not assumed)', await until(async () => (await host.call(`/api/voice-rooms/${rid}`)).agents.every((a) => a.in_room), 15000));
  const panel = await host.call(`/api/meetings/${rid}/panel`);
  ok('agent capabilities: joined the voice room, live audio on', panel.agents.every((a) => a.capabilities.joined_voice_room.ok && a.capabilities.live_audio.ok));

  // ---- guest joins by invite link
  const invite = await host.inputValue('#vr-invite-link');
  ok('host has an invite link', /#\/rooms\/join\/[A-Za-z0-9]{12}$/.test(invite), invite);
  await guest.evaluate((h) => { location.hash = h; }, invite.slice(invite.indexOf('#')));
  await guest.waitForURL(new RegExp(`#/rooms/${rid}$`)); await guest.waitForSelector('#vr-consent');
  ok('guest cannot end the room or see the invite', await guest.locator('#vr-end').count() === 0 && await guest.locator('#vr-invite-link').count() === 0);
  await guest.check('#vr-consent'); await guest.click('#vr-join');
  ok('guest connected', await until(async () => (await guest.getAttribute('#voice-room', 'data-state')) === 'connected', 20000));
  ok('everyone sees each other: host sees the guest, guest sees host + agents', await until(async () => {
    const hostIds = await host.locator('.vr-person[data-here="1"]').evaluateAll((e) => e.map((x) => x.dataset.identity));
    const guestIds = await guest.locator('.vr-person[data-here="1"]').evaluateAll((e) => e.map((x) => x.dataset.identity));
    return hostIds.length === 5 && guestIds.length === 5;
  }, 20000));

  // Record, in the guest's browser, whether LiveKit ever reports the agent speaking and whether the agent's audio track is attached.
  await guest.evaluate((id) => { window.__agentSpoke = false; new MutationObserver(() => { if (document.querySelector(`.vr-person[data-identity="agent:${id}"][data-speaking="1"]`)) window.__agentSpoke = true; })
    .observe(document.body, { subtree: true, attributes: true, childList: true }); }, daf.id);

  // ---- speech: the host's own microphone track
  queue.push('Daf, what is the next milestone?', 'Daf, give me the long version.');
  ok('host speech transcribed on the host’s own track with the host’s account name', await until(async () => (await guest.call(`/api/voice-rooms/${rid}`)).messages.some((m) => m.source === 'room' && m.speaker_name === 'Sam Host' && /next milestone/.test(m.content)), 30000), wLog.slice(-800));
  ok('the named agent answered (only that agent)', await until(async () => { const ms = (await host.call(`/api/voice-rooms/${rid}`)).messages; return ms.some((m) => m.kind === 'agent' && /^Daf here/.test(m.content)) && !ms.some((m) => /^Ana here/.test(m.content)); }, 30000));
  ok('the agent’s voice reached the guest through LiveKit (agent reported speaking; audio track attached)', await until(async () => await guest.evaluate(() => window.__agentSpoke)
    && await guest.locator(`.vr-person[data-identity="agent:${daf.id}"][data-audio="1"]`).count() === 1, 30000), wLog.slice(-600));
  ok('replies spoken without markdown', ttsTexts.length >= 1 && ttsTexts.every((t) => !/[*_`#]/.test(t)));
  ok('barge-in: the host talking interrupts the long reply', await until(() => /interrupted agent:/.test(wLog), 45000), wLog.slice(-800));
  ok('guest sees the heard line and the reply in the conversation', await until(async () => await guest.locator('#vr-conv .mp-msg.heard[data-source="room"]', { hasText: 'Sam Host' }).count() >= 1
    && await guest.locator('#vr-conv .mp-msg.agent', { hasText: 'Daf here' }).count() >= 1, 15000));
  ok('the guest’s silent microphone produced no transcript lines', !(await host.call(`/api/voice-rooms/${rid}`)).messages.some((m) => m.speaker_name === 'Gia Guest'));

  // ---- end
  host.once('dialog', (d) => d.accept());
  await host.click('#vr-end'); const c = host.locator('.sheet .btn.danger').last(); if (await c.count()) await c.click();
  ok('host ends the room: notes written', await until(async () => await host.locator('#vr-notes').count() === 1, 30000) && (await host.locator('#vr-notes').innerText()).includes('Action items'));
  ok('guest is told the room ended', await until(async () => await guest.locator('#vr-ended').count() === 1, 15000));
  ok('worker left: agents no longer in the room', await until(() => /left/.test(wLog), 15000) && await until(async () => (await host.call(`/api/voice-rooms/${rid}`)).agents.every((a) => !a.in_room), 5000));
  ok('no page errors', errs.length === 0, errs.join(' | '));

  worker.kill('SIGTERM'); await hb.close(); await gb.close(); app.close(); model.close(); lk.kill('SIGTERM'); supabase.close?.();
  const pass = results.filter((r) => r[1]).length; console.log(`\n${pass}/${results.length} passed`);
  if (pass !== results.length) console.log('--- worker log ---\n' + wLog.slice(-2500) + '\n--- browser console ---\n' + consoleLog.slice(0, 40).join('\n'));
  process.exit(pass === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
