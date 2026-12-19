// Google Meet Agent One (Plan B), end to end: the real Approx server, the real meet-agent worker process (its own
// Chromium) and the owner's panel in another Chromium. A local STUB of the Google Meet page stands in for Google Meet
// (same accessible names as Meet's controls: "Your name", "Ask to join", "Leave call", "Turn on captions", the Captions
// region, "Send a message"). The stub's host admits / removes the agent and injects caption lines; chat messages the
// agent posts are recorded. MOCKS: the stub Meet page and the text model. This does NOT prove a real Google Meet join.
//   node web/test/meet-agent-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os'); const { spawn } = require('child_process');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(250); } return false; };

// ---- stub Google Meet
const meet = { asked: false, admitted: false, removed: false, left: false, name: null, captionsOn: false, captions: [], chat: [], micOff: false, camOff: false };
const STUB = `<!doctype html><title>Meet</title><body><div id="pre">
<input aria-label="Your name"><button aria-label="Turn off microphone">mic</button><button aria-label="Turn off camera">cam</button><button id="ask">Ask to join</button></div>
<div id="wait" hidden>Asking to be let in…</div><div id="denied" hidden>Someone in the call denied your request to join</div>
<div id="call" hidden><button aria-label="Leave call" id="leave">leave</button><button aria-label="Turn on captions" id="cc">cc</button>
<button aria-label="Chat with everyone" id="chatbtn">chat</button><div id="chat" hidden><textarea aria-label="Send a message"></textarea></div>
<div role="region" aria-label="Captions" id="caps"></div></div>
<script>
const post = (p, b) => fetch(p, { method: 'POST', body: JSON.stringify(b || {}) });
document.querySelector('[aria-label="Turn off microphone"]').onclick = () => post('/ev', { micOff: true });
document.querySelector('[aria-label="Turn off camera"]').onclick = () => post('/ev', { camOff: true });
ask.onclick = () => { post('/ev', { asked: true, name: document.querySelector('[aria-label="Your name"]').value }); pre.hidden = true; wait.hidden = false; };
leave.onclick = () => { post('/ev', { left: true }); call.hidden = true; };
cc.onclick = () => { post('/ev', { captionsOn: true }); cc.setAttribute('aria-label', 'Turn off captions'); };
chatbtn.onclick = () => { chat.hidden = false; };
document.querySelector('textarea').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); post('/chat', { text: e.target.value }); e.target.value = ''; } });
setInterval(async () => {
  const s = await (await fetch('/state')).json();
  if (s.removed) { call.hidden = true; wait.hidden = true; denied.hidden = false; return; }
  if (s.admitted && !wait.hidden) { wait.hidden = true; call.hidden = false; }
  if (!s.captionsOn) return;
  for (const c of s.captions) {
    let el = document.querySelector('[data-cid="' + c.id + '"]');
    if (!el) { el = document.createElement('div'); el.dataset.cid = c.id; el.innerHTML = '<div class="n"></div><div class="t"></div>'; caps.append(el); }
    el.querySelector('.n').textContent = c.speaker; el.querySelector('.t').textContent = c.text;
  }
}, 300);
</script>`;
const stub = http.createServer(async (rq, rs) => {
  const b = []; for await (const c of rq) b.push(c); const j = b.length ? JSON.parse(Buffer.concat(b).toString()) : {};
  if (rq.url === '/state') return rs.end(JSON.stringify(meet));
  if (rq.url === '/ev') { Object.assign(meet, j); return rs.end('{}'); }
  if (rq.url === '/chat') { meet.chat.push(j.text); return rs.end('{}'); }
  rs.setHeader('content-type', 'text/html'); rs.end(STUB);
});

(async () => {
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const STUB_URL = `http://127.0.0.1:${stub.address().port}`;
  // ---- mock model
  const model = http.createServer(async (rq, rs) => {
    const b = []; for await (const c of rq) b.push(c);
    rs.setHeader('content-type', 'application/json');
    if (rq.url.endsWith('/models')) return rs.end('{"data":[]}');
    const msgs = JSON.parse(Buffer.concat(b).toString()).messages; const sys = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const user = msgs.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    const who = sys.match(/MEETING CONTEXT\nYou are ([^,]+),/)?.[1] || null;
    let reply = 'ok';
    if (sys.includes('AGENT_PREP_PURPOSE_JSON')) reply = JSON.stringify({ domain: 'planning', goals: ['help'], audience: 'team', deliverables: ['answers'], out_of_scope: ['none'] });
    else if (sys.includes('AGENT_PREP_INSTRUCTIONS')) reply = 'You are a careful, expert colleague. '.repeat(12);
    else if (sys.includes('AGENT_PREP_KNOWLEDGE_JSON')) reply = JSON.stringify({ concepts: [{ term: 'plan', explanation: 'steps' }], practices: ['be clear'] });
    else if (sys.includes('AGENT_PREP_TESTS_JSON')) reply = JSON.stringify({ tasks: [{ task: 'Plan', criteria: 'clear' }, { task: 'Risks', criteria: 'clear' }, { task: 'Sum', criteria: 'clear' }] });
    else if (sys.includes('AGENT_PREP_EVAL_JSON')) reply = JSON.stringify({ score: 4, reason: 'Good.' });
    else if (sys.includes('MEETING_ROUTER_JSON')) reply = JSON.stringify({ agents: [] });
    else if (who) reply = /introduce yourself/i.test(user) ? `Hi, I am ${who}.` : /Meet live caption/.test(user) && /budget/i.test(user) ? `${who} here: the budget is 40 thousand.` : `${who} here: noted.`;
    rs.setHeader('content-type', 'text/event-stream');
    rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`); rs.end('data: [DONE]\n\n');
  });
  await new Promise((r) => model.listen(0, '127.0.0.1', r));
  const M = `http://127.0.0.1:${model.address().port}`;
  const KEY = 'meet-bot-test-key-0123456789';
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-mb-')), APPROX_ENV: 'test', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    MEETING_RETRY_MS: '20', GAGA_API_KEY: 'test-only', GAGA_API_URL: M, MEET_BOT_KEY: KEY });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `mb_${Date.now()}@example.com`, password = 'Meeting42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);

  const browser = await chromium.launch(); const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 900 } });
  const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login?method=email', { waitUntil: 'networkidle' });
  await p.fill('#email', email); await p.fill('#password', password); await p.getByRole('button', { name: 'Sign in' }).click(); await p.waitForSelector('#prompt');
  const call = (u, method = 'GET', b) => p.evaluate(async ([u, m, x]) => { const { api } = await import('/js/api.js'); try { return await api(u, { method: m, body: x }); } catch (e) { return { error: e.message, status: e.status }; } }, [u, method, b]);
  await call('/api/settings', 'PATCH', { default_model: 'gaga-1.5', display_name: 'Sam Host' });
  let ana = (await call('/api/agents', 'POST', { name: 'Ana', type: 'custom', custom_type: 'Specialist', purpose: 'Checks budgets.' })).agent;
  for (let i = 0; i < 40; i++) { ana = (await call(`/api/agents/${ana.id}/prepare`, 'POST')).agent; if (['ready', 'needs_attention', 'failed'].includes(ana.status)) break; }
  ana = (await call(`/api/agents/${ana.id}`, 'PATCH', { permissions: { meetings: 'ask' } })).agent;
  const mtgR = await call('/api/meetings', 'POST', { url: 'https://meet.google.com/abc-defg-hij', title: 'Budget sync', agent_ids: [ana.id] }); const mtg = mtgR.meeting; if (!mtg) console.log(JSON.stringify(mtgR), JSON.stringify(ana).slice(0,300));
  ok('meeting with one agent created', !!mtg?.id, JSON.stringify(mtg));

  // ---- worker API is locked without the key
  const noKey = await fetch(BASE + '/api/meet-bot/jobs'); const badKey = await fetch(BASE + '/api/meet-bot/jobs', { headers: { 'x-meet-bot-key': 'wrong' } });
  ok('worker API refuses a missing or wrong key (401)', noKey.status === 401 && badKey.status === 401);
  ok('join without consent is refused (400 consent_required)', (await call(`/api/meetings/${mtg.id}/bot`, 'POST', { action: 'join' })).status === 400);

  // ---- panel: agent starts, Meet agent card is honest before joining
  await p.evaluate((id) => { location.hash = `#/meetings/${id}/live`; }, mtg.id);
  await p.waitForSelector('#mp-bot');
  await until(async () => (await p.locator('.mp-agent[data-status="ready"]').count()) === 1, 30000);
  ok('agent started in the panel', await p.locator('.mp-agent[data-status="ready"]').count() === 1);
  ok('before joining: "Joined Google Meet" is not claimed', await p.locator('.mp-cap.no[data-cap="joined_google_meet"]').count() === 1 && (await p.locator('#mp-bot-status').innerText()) === 'Not in the call');
  ok('join button disabled until the owner consents', await p.locator('#mp-bot-join').isDisabled());
  await p.check('#mp-bot-consent'); await p.click('#mp-bot-join');
  await until(async () => (await p.locator('#mp-bot').getAttribute('data-status')) === 'requested', 8000);
  ok('owner request recorded (Joining soon)', (await p.locator('#mp-bot').getAttribute('data-status')) === 'requested');

  // ---- the real worker process
  const worker = spawn(process.execPath, [path.join(__dirname, '../../services/meet-agent/index.mjs')], {
    env: { ...process.env, APPROX_URL: BASE, MEET_BOT_KEY: KEY, MEET_HEADLESS: '1', MEET_POLL_MS: '1000', MEET_ROUTE_TO: STUB_URL, MEET_PROFILE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-mbp-')) },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let wlog = ''; worker.stdout.on('data', (d) => { wlog += d; }); worker.stderr.on('data', (d) => { wlog += d; });
  await until(() => meet.asked, 30000);
  ok('worker opened Meet, named itself, turned off mic and camera, asked to join', meet.asked && meet.name === 'Approx (AI agents)' && meet.micOff && meet.camOff, JSON.stringify(meet) + wlog.slice(-800));
  await until(async () => (await p.locator('#mp-bot').getAttribute('data-status')) === 'waiting_admission', 15000);
  ok('panel: waiting for the host to admit it — still not "joined"', (await p.locator('#mp-bot').getAttribute('data-status')) === 'waiting_admission' && await p.locator('.mp-cap.ok[data-cap="joined_google_meet"]').count() === 0);
  meet.admitted = true;
  await until(() => meet.chat.length >= 1 && meet.captionsOn, 20000);
  ok('after admission: captions turned on and disclosure posted in Meet chat', meet.captionsOn && /Approx AI agents joined at the host’s request/.test(meet.chat[0] || ''), JSON.stringify(meet.chat));
  ok('disclosure greeting is neutral', /^Hello\./.test(meet.chat[0] || ''));
  await until(async () => (await p.locator('.mp-cap.ok[data-cap="joined_google_meet"]').count()) === 1, 15000);
  ok('panel: "Joined Google Meet" only now, from the worker\'s live report', await p.locator('.mp-cap.ok[data-cap="joined_google_meet"]').count() === 1 && (await p.locator('#mp-bot-status').innerText()) === 'In the call');

  // ---- captions → agent → Meet chat
  meet.captions.push({ id: 1, speaker: 'Sara Khan', text: 'Ana, what is the' });
  await sleep(600); meet.captions[0].text = 'Ana, what is the budget for the launch?';
  await until(() => meet.chat.some((x) => x.startsWith('Ana: ')), 20000);
  ok('caption line reached Ana; her reply posted in Meet chat as "Ana: …"', meet.chat.includes('Ana: Ana here: the budget is 40 thousand.'), JSON.stringify(meet.chat));
  await until(async () => (await p.locator('.mp-msg.user[data-source="meet_caption"]').count()) === 1, 8000);
  const capMsg = p.locator('.mp-msg.user[data-source="meet_caption"]');
  ok('panel shows the caption once, with the Meet speaker name (not a growing duplicate)', await capMsg.count() === 1 && (await capMsg.innerText()).includes('Sara Khan') && (await capMsg.innerText()).includes('budget for the launch'));
  meet.captions.push({ id: 2, speaker: 'Omar', text: 'Thanks, moving on to the timeline.' });
  await sleep(3500);
  ok('caption not addressed to an agent: saved, no reply posted', await p.locator('.mp-msg.user[data-source="meet_caption"]').count() === 2 && meet.chat.filter((x) => x.startsWith('Ana: ')).length === 1);

  // ---- typed in the panel → posted in Meet chat
  await p.fill('#mp-input', 'Ana, please also confirm the budget owner.'); await p.click('#mp-send');
  await until(() => meet.chat.filter((x) => x.startsWith('Ana: ')).length === 2, 20000);
  ok('reply to a question typed in the panel is also posted in Meet chat', meet.chat.filter((x) => x.startsWith('Ana: ')).length === 2, JSON.stringify(meet.chat));

  // ---- leave on request
  await p.click('#mp-bot-leave');
  await until(() => meet.left, 15000);
  ok('"Remove from the call": worker clicked Leave call', meet.left);
  await until(async () => (await p.locator('#mp-bot').getAttribute('data-status')) === 'left', 15000);
  ok('panel: Left the call, "Joined Google Meet" no longer claimed', (await p.locator('#mp-bot').getAttribute('data-status')) === 'left' && await p.locator('.mp-cap.ok[data-cap="joined_google_meet"]').count() === 0);
  ok('panel conversation records joined / left', await p.locator('.mp-msg.system', { hasText: 'joined the Google Meet call' }).count() === 1 && await p.locator('.mp-msg.system', { hasText: 'left the Google Meet call' }).count() === 1);
  const afterLeft = await fetch(`${BASE}/api/meet-bot/meetings/${mtg.id}/captions`, { method: 'POST', headers: { 'x-meet-bot-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ speaker: 'X', text: 'Ana?' }) });
  ok('captions refused once the agent is not in the call (409)', afterLeft.status === 409);

  // ---- denied by host
  Object.assign(meet, { asked: false, admitted: false, removed: false, left: false, captionsOn: false, captions: [], chat: [] });
  await p.check('#mp-bot-consent'); await p.click('#mp-bot-join');
  await until(() => meet.asked, 20000); meet.removed = true;
  await until(async () => (await p.locator('#mp-bot').getAttribute('data-status')) === 'failed', 20000);
  ok('host denies the request: panel shows "Could not join" with the reason', (await p.locator('#mp-bot').getAttribute('data-status')) === 'failed' && (await p.locator('#mp-bot-error').innerText()).includes('did not admit'));

  // ---- no key configured: honest "not set up"
  ok('no console errors in the panel', errs.length === 0, errs.join(' | '));
  worker.kill('SIGTERM'); await sleep(500);
  delete process.env.MEET_BOT_KEY;
  await p.reload(); await p.waitForSelector('#mp-bot-note');
  ok('without MEET_BOT_KEY the panel says the Meet agent is not set up', (await p.locator('#mp-bot-note').innerText()).includes('not set up'));
  ok('without MEET_BOT_KEY a join request is refused (503)', (await call(`/api/meetings/${mtg.id}/bot`, 'POST', { action: 'join', consent: true })).status === 503);

  await browser.close(); app.close(); model.close(); stub.close(); supabase.close?.();
  const failed = results.filter((x) => !x[1]);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log(wlog.slice(-2000));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
