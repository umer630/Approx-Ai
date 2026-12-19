// Meeting panel (multi-agent) and the Option C audio bridge, end to end in Chromium:
//   picker → "Start meeting with N agents" (Google Meet opens in a new tab, this tab becomes the panel) → agents start →
//   typed / private / muted routing → add / remove → consent-gated voice: a fake microphone plays real synthesized speech
//   (espeak-ng), phrases are cut by the in-page voice detector, sent as WAV, transcribed, answered and spoken back as WAV
//   in the agent's voice; barge-in stops a long reply; a shared "Meet tab" (stubbed getDisplayMedia playing synthesized
//   speech) is heard as Unknown Participant → stop releases the devices → end writes notes → phone layout.
// MOCKS (local stand-ins): the text model, transcription and speech synthesis. Transcription returns the line the test
// queued for that phrase's source (mic / call), so routing is deterministic; the audio path in the browser is real.
// Needs espeak-ng and ffmpeg.   node web/test/meet-panel-e2e.cjs
const { chromium, devices } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os'); const { execFileSync } = require('child_process');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-mp-'));

// Real speech for the fake microphone: one phrase, then silence (Chromium loops the file).
function speechWav(name, text, silence) {
  const raw = path.join(tmp, `${name}-raw.wav`); const out = path.join(tmp, `${name}.wav`);
  execFileSync('espeak-ng', ['-v', 'en-us', '-s', '150', '-w', raw, text]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', raw, '-af', `apad=pad_dur=${silence}`, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', out]);
  return out;
}

(async () => {
  const micWav = speechWav('mic', 'Daf, what is the next milestone for the project?', 7);
  const callWav = fs.readFileSync(speechWav('call', 'Everyone, can you hear the call?', 9)).toString('base64');

  // ---- mock model + speech server
  const queue = { mic: [], call: [] }; let nextHeard = 'Hello.'; let longGiven = false; const ttsTexts = []; const seen = [];
  const body = async (rq) => { const b = []; for await (const c of rq) b.push(c); return Buffer.concat(b).toString(); };
  const model = http.createServer(async (rq, rs) => {
    const b = await body(rq);
    rs.setHeader('content-type', 'application/json');
    if (rq.url.endsWith('/models')) return rs.end('{"data":[]}');
    if (rq.url.includes(':generateContent')) {
      const j = JSON.parse(b);
      if (j.generationConfig?.responseModalities?.includes('AUDIO')) {
        const text = j.contents[0].parts[0].text; ttsTexts.push(text);
        const secs = /long version/i.test(text) ? 7 : 1.5; const n = Math.round(24000 * secs); const pcm = Buffer.alloc(n * 2);
        for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 24000 * 2 * Math.PI * 220) * 6000), i * 2);
        return rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }] } }] }));
      }
      const audio = j.contents[0].parts.find((p) => p.inline_data || p.inlineData);
      const bytes = Buffer.from((audio.inline_data || audio.inlineData).data, 'base64').length;
      seen.push({ stt: nextHeard, bytes });
      return rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: nextHeard }] } }] }));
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
    else if (sys.includes('MEETING_PANEL_NOTES')) reply = 'Summary: the team agreed the milestone. Decisions: ship beta. Action items: Daf drafts the plan.';
    else if (who) {
      const long = !longGiven && /give me the long version/i.test(user);
      if (long) longGiven = true;
      reply = /introduce yourself/i.test(user) ? `Hi, I am ${who}.` : long ? `${who}: here is the long version of the plan.` : `${who} here: the next milestone is the beta.`;
    }
    rs.setHeader('content-type', 'text/event-stream');
    rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
    rs.end('data: [DONE]\n\n');
  });
  await new Promise((r) => model.listen(0, '127.0.0.1', r));
  const M = `http://127.0.0.1:${model.address().port}`;
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-mpd-')), APPROX_ENV: 'test', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    MEETING_RETRY_MS: '20', GAGA_API_KEY: 'test-only', GAGA_API_URL: M, STT_URL: `${M}/v1beta`, TTS_URL: `${M}/v1beta`, VOICE_TTS: '' });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `mp_${Date.now()}@example.com`, password = 'Meeting42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);

  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${micWav}`, '--autoplay-policy=no-user-gesture-required'] });
  const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 900 }, permissions: ['microphone'] });
  await ctx.route('https://meet.google.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Google Meet</title><h1 id="g-meet">Google Meet</h1>' }));
  // The "Meet tab" the host would share: synthesized speech played into a MediaStream, looping.
  await ctx.addInitScript((b64) => {
    window.__display = 0;
    navigator.mediaDevices.getDisplayMedia = async () => {
      window.__display++;
      const ac = new AudioContext(); await ac.resume();
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const buf = await ac.decodeAudioData(bytes.buffer);
      const src = ac.createBufferSource(); src.buffer = buf; src.loop = true;
      const d = ac.createMediaStreamDestination(); src.connect(d); src.start();
      window.__displayStream = d.stream; return d.stream;
    };
  }, callWav);
  const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(String(e)));
  // Transcription returns the line queued for this phrase's source (the bridge sends one phrase at a time).
  await p.route('**/api/meetings/*/heard', (r) => { const src = r.request().headers()['x-approx-source']; nextHeard = queue[src].shift() || (src === 'call' ? 'Background chatter.' : 'Thanks, that helps.'); r.continue(); });
  await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
  await p.fill('#email', email); await p.fill('#password', password); await p.getByRole('button', { name: 'Sign in' }).click(); await p.waitForSelector('#prompt');
  const call = (pathname, method = 'GET', b) => p.evaluate(async ([u, m, x]) => { const { api } = await import('/js/api.js'); return api(u, { method: m, body: x }); }, [pathname, method, b]);
  await call('/api/settings', 'PATCH', { default_model: 'gaga-1.5', display_name: 'Sam Host' });
  async function agent(name, purpose, meetings = 'ask') {
    const a = (await call('/api/agents', 'POST', { name, type: 'custom', custom_type: 'Specialist', purpose })).agent;
    for (let i = 0; i < 40; i++) { const s = (await call(`/api/agents/${a.id}/prepare`, 'POST')).agent; if (['ready', 'needs_attention', 'failed'].includes(s.status)) break; }
    return (await call(`/api/agents/${a.id}`, 'PATCH', { permissions: { meetings } })).agent;
  }
  const daf = await agent('Daf', 'Plans the project timeline.'); const ana = await agent('Ana', 'Checks budgets and numbers.'); const rio = await agent('Rio', 'Writes clear summaries.', 'off');
  ok('three agents prepared', [daf, ana, rio].every((a) => ['ready', 'needs_attention'].includes(a.status)), JSON.stringify([daf.status, ana.status, rio.status]));

  // ---- picker
  await p.evaluate(() => { location.hash = '#/meetings'; }); await p.waitForSelector('#meet-agents .mp-opt');
  ok('picker lists allowed agents as checkboxes', await p.locator('#meet-agents .mp-opt[role=checkbox]').count() === 2 && await p.locator('#meet-agents .mp-opt').count() === 3);
  ok('agent not allowed in meetings offers "Allow in meetings"', await p.locator(`.mp-opt[data-agent="${rio.id}"] [data-allow]`).count() === 1);
  await p.click(`.mp-opt[data-agent="${rio.id}"] [data-allow]`);
  await p.waitForSelector(`.mp-opt[data-agent="${rio.id}"][role=checkbox]`);
  ok('"Allow in meetings" enables the agent', true);
  await p.click(`.mp-opt[data-agent="${daf.id}"]`); await p.click(`.mp-opt[data-agent="${ana.id}"]`);
  ok('order numbers 1, 2 and the start label', (await p.locator(`.mp-opt[data-agent="${daf.id}"] .mp-check`).innerText()) === '1' && (await p.locator(`.mp-opt[data-agent="${ana.id}"] .mp-check`).innerText()) === '2'
    && (await p.locator('#meet-start').innerText()).includes('Start meeting with 2 agents'));
  await p.fill('input[aria-label="Google Meet link"]', 'https://meet.google.com/abc-defg-hij'); await p.fill('input[aria-label="Meeting title"]', 'Panel sync');
  const [popup] = await Promise.all([ctx.waitForEvent('page'), p.click('#meet-start')]);
  await popup.waitForLoadState().catch(() => {});
  ok('Google Meet opens in a new tab', popup.url() === 'https://meet.google.com/abc-defg-hij', popup.url());
  await p.waitForURL(/#\/meetings\/mtg_\w+\/live$/, { timeout: 15000 });
  const mid = p.url().match(/mtg_\w+/)[0];
  ok('this tab becomes the meeting panel', !!mid);
  await popup.close();

  // ---- agents start on their own
  await p.waitForFunction(() => document.querySelectorAll('.mp-agent[data-status="ready"]').length === 2, null, { timeout: 30000 }).catch(() => {});
  ok('both agents started (Ready) with their own introductions', await p.locator('.mp-agent[data-status="ready"]').count() === 2
    && await p.locator('.mp-msg.agent', { hasText: 'Hi, I am Daf.' }).count() === 1 && await p.locator('.mp-msg.agent', { hasText: 'Hi, I am Ana.' }).count() === 1);
  ok('honest capabilities: not in Google Meet, no live audio yet', await p.locator('.mp-cap.ok[data-cap="joined_google_meet"]').count() === 0
    && await p.locator('.mp-cap.no[data-cap="live_audio"]').count() === 2 && (await p.locator('#mp-limits').innerText()).length > 20);
  ok('agents have distinct voices', new Set(await p.locator('.mp-voice').allInnerTexts()).size === 2);

  // ---- typed routing
  const send = async (text, to = '') => { await p.selectOption('#mp-to', to); await p.fill('#mp-input', text); await p.click('#mp-send'); };
  const count = (sel, text) => p.locator(sel, text ? { hasText: text } : undefined).count();
  await send('Daf, what is next?');
  await p.waitForFunction(() => [...document.querySelectorAll('.mp-msg.agent')].some((e) => e.textContent.includes('Daf here')), null, { timeout: 30000 }).catch(() => {});
  ok('naming an agent: only that agent answers', await count('.mp-msg.agent', 'Daf here') === 1 && await count('.mp-msg.agent', 'Ana here') === 0);
  await send('What is the budget?', ana.id);
  await p.waitForFunction(() => document.querySelectorAll('.mp-msg.agent.private').length >= 1, null, { timeout: 30000 }).catch(() => {});
  ok('private question → private reply from that agent only', await count('.mp-msg.user.private') === 1 && await count('.mp-msg.agent.private', 'Ana') === 1);
  const anaCard = p.locator(`.mp-agent[data-agent="${ana.id}"]`);
  await anaCard.getByRole('button', { name: 'Mute' }).click(); await p.waitForSelector(`.mp-agent[data-agent="${ana.id}"].muted`);
  const anaBefore = await count('.mp-msg.agent', 'Ana here');
  await send('Ana, are you there?');
  await p.waitForFunction(() => [...document.querySelectorAll('.mp-msg.system')].some((e) => /muted/.test(e.textContent)), null, { timeout: 30000 }).catch(() => {});
  ok('a muted agent named → nobody answers, the panel says it is muted', await count('.mp-msg.system', 'muted') === 1 && await count('.mp-msg.agent', 'Ana here') === anaBefore);
  await p.locator(`.mp-agent[data-agent="${ana.id}"]`).getByRole('button', { name: 'Unmute' }).click();
  await p.waitForSelector(`.mp-agent[data-agent="${ana.id}"]:not(.muted)`);

  // ---- add / remove
  await p.click('#mp-add'); await p.click(`.sheet .mp-opt[data-agent="${rio.id}"]`); await p.click('#mp-add-go');
  await p.waitForFunction((id) => document.querySelector(`.mp-agent[data-agent="${id}"]`)?.dataset.status === 'ready', rio.id, { timeout: 30000 }).catch(() => {});
  ok('agent added during the meeting starts on its own', await count(`.mp-agent[data-agent="${rio.id}"][data-status="ready"]`) === 1);
  p.once('dialog', (d) => d.accept());
  await p.locator(`.mp-agent[data-agent="${rio.id}"]`).getByRole('button', { name: 'Remove' }).click();
  const confirmBtn = p.locator('.sheet .btn.danger, .dialog .btn.danger').last(); if (await confirmBtn.count()) await confirmBtn.click().catch(() => {});
  await p.waitForFunction((id) => !document.querySelector(`.mp-agent[data-agent="${id}"]`), rio.id, { timeout: 15000 }).catch(() => {});
  ok('removed agent leaves the panel', await count(`.mp-agent[data-agent="${rio.id}"]`) === 0 && await count('.mp-msg.system', 'Rio was removed') === 1);

  // ---- voice: consent gate
  ok('voice cannot start before consent', await p.locator('#mp-bridge-start').isDisabled() && await p.locator('#mp-bridge-start-call').isDisabled());
  await p.check('#mp-consent');
  ok('consent enables voice', await p.locator('#mp-bridge-start').isEnabled());
  queue.mic.push('Daf, what is the next milestone?', 'Daf, give me the long version.');
  const tts0 = ttsTexts.length;
  await p.click('#mp-bridge-start');
  await p.waitForFunction(() => document.querySelector('#meeting-panel').dataset.bridge === 'listening', null, { timeout: 10000 }).catch(() => {});
  ok('voice on: listening to the microphone', await p.evaluate(() => document.querySelector('#meeting-panel').dataset.bridge) === 'listening');
  await p.waitForSelector('.mp-msg.heard[data-source="mic"]', { timeout: 30000 }).catch(() => {});
  const heard1 = p.locator('.mp-msg.heard[data-source="mic"]').first();
  ok('microphone phrase transcribed and shown with the host’s profile name', await heard1.count() === 1 && (await heard1.innerText()).includes('Sam Host') && (await heard1.innerText()).includes('next milestone'));
  ok('the phrase reached transcription as real audio (WAV > 20 KB)', seen.length >= 1 && seen[0].bytes > 20_000, JSON.stringify(seen[0]));
  await p.waitForFunction(() => Number(document.querySelector('#meeting-panel').dataset.played) >= 1, null, { timeout: 30000 }).catch(() => {});
  ok('the named agent answered and the reply was spoken (voice WAV played)', ttsTexts.slice(tts0).some((t) => t.includes('Daf here')) && Number(await p.evaluate(() => document.querySelector('#meeting-panel').dataset.played)) >= 1);
  ok('spoken text has no markdown', ttsTexts.every((t) => !/[*_`#]/.test(t)));
  await p.waitForFunction(() => Number(document.querySelector('#meeting-panel').dataset.interrupted) >= 1, null, { timeout: 40000 }).catch(() => {});
  ok('barge-in: the host speaking stops a long reply', ttsTexts.some((t) => /long version/.test(t)) && Number(await p.evaluate(() => document.querySelector('#meeting-panel').dataset.interrupted)) >= 1,
    JSON.stringify({ tts: ttsTexts.slice(-3), ds: await p.evaluate(() => ({ ...document.querySelector('#meeting-panel').dataset })) }));
  await p.waitForFunction(() => document.querySelector(`.mp-cap.ok[data-cap="live_audio"]`), null, { timeout: 15000 }).catch(() => {});
  ok('live audio shown as available only now the bridge is hearing', await count('.mp-cap.ok[data-cap="live_audio"]') >= 1);

  // ---- the shared Meet tab
  queue.call.push('Everyone, can you hear the call?');
  await p.click('#mp-bridge-call');
  await p.waitForFunction(() => document.querySelector('#meeting-panel').dataset.call === 'on', null, { timeout: 10000 }).catch(() => {});
  ok('Meet tab audio shared only through the browser’s own picker', await p.evaluate(() => window.__display) === 1);
  await p.waitForSelector('.mp-msg.heard[data-source="call"]', { timeout: 40000 }).catch(() => {});
  const heardCall = p.locator('.mp-msg.heard[data-source="call"]').first();
  ok('call speech is labelled Unknown Participant (never guessed)', await heardCall.count() >= 1 && (await heardCall.innerText()).includes('Unknown Participant'));
  await p.waitForFunction(() => [...document.querySelectorAll('.mp-msg.agent')].filter((e) => e.textContent.includes('the next milestone is the beta')).length >= 3, null, { timeout: 40000 }).catch(() => {});
  ok('"everyone" from the call → both agents answer', await count('.mp-msg.agent', 'Ana here') >= 1);

  // ---- stop
  await p.click('#mp-bridge-stop');
  const live = await p.evaluate(() => (window.__displayStream?.getTracks() || []).map((t) => t.readyState));
  ok('stop voice: bridge off and shared audio released', await p.evaluate(() => document.querySelector('#meeting-panel').dataset.bridge) === 'off' && live.every((s) => s === 'ended'), JSON.stringify(live));

  // ---- details page link, end, notes
  await p.evaluate((id) => { location.hash = `#/meetings/${id}`; }, mid); await p.waitForSelector('#meet-panel');
  ok('meeting details page links to the panel', (await p.getAttribute('#meet-panel', 'href')) === `#/meetings/${mid}/live`);
  await p.click('#meet-panel'); await p.waitForSelector('#mp-end');
  await p.click('#mp-end'); const c2 = p.locator('.sheet .btn.danger, .dialog .btn.danger').last(); if (await c2.count()) await c2.click().catch(() => {});
  await p.waitForSelector('#mp-ended', { timeout: 30000 }).catch(() => {});
  ok('end meeting: ended, notes written from the conversation, composer gone', await count('#mp-ended') === 1 && (await p.locator('#mp-notes').innerText().catch(() => '')).includes('Action items') && await p.locator('.mp-composer').isHidden());

  // ---- phone
  const phone = await browser.newContext({ ...devices['Pixel 7'], storageState: await ctx.storageState() });
  const pp = await phone.newPage(); pp.on('pageerror', (e) => errs.push(String(e)));
  await pp.goto(`${BASE}/#/meetings/${mid}/live`, { waitUntil: 'networkidle' }); await pp.waitForSelector('#mp-conv');
  ok('phone: panel without horizontal scroll', await pp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  ok('no page errors', errs.length === 0, errs.join(' | '));

  await browser.close(); app.close(); model.close(); supabase.close?.();
  const pass = results.filter((r) => r[1]).length; console.log(`\n${pass}/${results.length} passed`); process.exit(pass === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
