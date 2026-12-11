// Google Meet Agent One (Plan B), server half: not-configured honesty, owner consent, worker auth, job list, status
// reports driving presence (never assumed), captions → agents → replies, leave, ended meetings, voice rooms excluded.
// The browser half (worker + stub Meet page + panel) is web/test/meet-agent-e2e.cjs. MOCK: the text model.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, db } from './helpers.js';

const model = await new Promise((r) => { const s = http.createServer(async (rq, rs) => {
  const b = []; for await (const c of rq) b.push(c);
  rs.setHeader('content-type', 'application/json');
  if (rq.url.endsWith('/models')) return rs.end('{"data":[]}');
  const msgs = JSON.parse(Buffer.concat(b).toString()).messages; const sys = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const who = sys.match(/MEETING CONTEXT\nYou are ([^,]+),/)?.[1] || null;
  let reply = 'ok';
  if (sys.includes('AGENT_PREP_PURPOSE_JSON')) reply = JSON.stringify({ domain: 'planning', goals: ['help'], audience: 'team', deliverables: ['answers'], out_of_scope: ['none'] });
  else if (sys.includes('AGENT_PREP_INSTRUCTIONS')) reply = 'You are a careful, expert colleague. '.repeat(12);
  else if (sys.includes('AGENT_PREP_KNOWLEDGE_JSON')) reply = JSON.stringify({ concepts: [{ term: 'plan', explanation: 'steps' }], practices: ['be clear'] });
  else if (sys.includes('AGENT_PREP_TESTS_JSON')) reply = JSON.stringify({ tasks: [{ task: 'Plan', criteria: 'clear' }, { task: 'Risks', criteria: 'clear' }, { task: 'Sum', criteria: 'clear' }] });
  else if (sys.includes('AGENT_PREP_EVAL_JSON')) reply = JSON.stringify({ score: 4, reason: 'Good.' });
  else if (sys.includes('MEETING_ROUTER_JSON')) reply = JSON.stringify({ agents: [] });
  else if (who) reply = /introduce yourself/i.test(msgs.at(-1).content) ? `Hi, I am ${who}.` : /Meet live caption/.test(msgs.at(-1).content) ? `${who}: answered from the caption.` : `${who}: ok.`;
  rs.setHeader('content-type', 'text/event-stream');
  rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`); rs.end('data: [DONE]\n\n');
}); s.listen(0, '127.0.0.1', () => r(s)); });
Object.assign(process.env, { MEETING_RETRY_MS: '20', GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}`, APPROX_CONNECTOR_KEY: 'test-connector-key-0123456789' });
delete process.env.MEET_BOT_KEY;
after(() => { model.close(); close(); });
const KEY = 'meet-bot-key-0123456789'; const B = { 'x-meet-bot-key': KEY };

let U; let MID; let MA;
test('not configured: the panel says so and a join request is refused', async () => {
  U = await makeUser(); await db.run("INSERT INTO settings (user_id, default_model) VALUES (?, 'gaga-1.5') ON CONFLICT(user_id) DO UPDATE SET default_model = 'gaga-1.5'", U.id);
  const a = (await req('POST', '/api/agents', { token: U.token, body: { name: 'Ana', type: 'custom', custom_type: 'Specialist', purpose: 'Checks budgets and numbers.' } })).data.agent;
  for (let i = 0; i < 40; i++) { const s = (await req('POST', `/api/agents/${a.id}/prepare`, { token: U.token })).data.agent; if (['ready', 'needs_attention', 'failed'].includes(s.status)) break; }
  await req('PATCH', `/api/agents/${a.id}`, { token: U.token, body: { permissions: { meetings: 'ask' } } });
  const mr = await req('POST', '/api/meetings', { token: U.token, body: { url: 'https://meet.google.com/abc-defg-hij', agent_ids: [a.id] } }); assert.equal(mr.status, 201, JSON.stringify(mr.data)); MID = mr.data.meeting.id;
  const panel = (await req('GET', `/api/meetings/${MID}/panel`, { token: U.token })).data;
  MA = panel.agents[0].id;
  await req('POST', `/api/meetings/${MID}/agents/${MA}/initialize`, { token: U.token });
  assert.equal(panel.bot.available, false); assert.match(panel.bot.note, /not set up/);
  assert.equal(panel.agents[0].capabilities.joined_google_meet.ok, false);
  assert.equal((await req('POST', `/api/meetings/${MID}/bot`, { token: U.token, body: { action: 'join', consent: true } })).status, 503);
  assert.equal((await req('GET', '/api/meet-bot/jobs', { headers: B })).status, 401);
});

test('owner consent, worker auth, job list', async () => {
  process.env.MEET_BOT_KEY = KEY;
  assert.equal((await req('POST', `/api/meetings/${MID}/bot`, { token: U.token, body: { action: 'join' } })).status, 400);
  const other = await makeUser();
  assert.equal((await req('POST', `/api/meetings/${MID}/bot`, { token: other.token, body: { action: 'join', consent: true } })).status, 404);
  const j = await req('POST', `/api/meetings/${MID}/bot`, { token: U.token, body: { action: 'join', consent: true } });
  assert.equal(j.status, 202); assert.equal(j.data.status, 'requested'); assert.equal(j.data.in_call, false); assert.ok(j.data.consented_at);
  assert.equal((await req('GET', '/api/meet-bot/jobs', { headers: { 'x-meet-bot-key': 'nope' } })).status, 401);
  const jobs = (await req('GET', '/api/meet-bot/jobs', { headers: B })).data;
  assert.equal(jobs.name, 'Approx (AI agents)'); assert.match(jobs.disclosure, /^Hello\. Approx AI agents joined/);
  const job = jobs.jobs.find((x) => x.id === MID);
  assert.deepEqual([job.action, job.meet_url, job.agents], ['join', 'https://meet.google.com/abc-defg-hij', ['Ana']]);
});

test('presence comes only from live in_call reports; captions route to agents', async () => {
  assert.equal((await req('POST', `/api/meet-bot/meetings/${MID}/captions`, { headers: B, body: { speaker: 'Sara', text: 'Ana?' } })).status, 409);
  await req('POST', `/api/meet-bot/meetings/${MID}/status`, { headers: B, body: { status: 'waiting_admission' } });
  let p = (await req('GET', `/api/meetings/${MID}/panel`, { token: U.token })).data;
  assert.equal(p.bot.status, 'waiting_admission'); assert.equal(p.agents[0].capabilities.joined_google_meet.ok, false);
  assert.equal((await req('POST', `/api/meet-bot/meetings/${MID}/status`, { headers: B, body: { status: 'bogus' } })).status, 400);
  await req('POST', `/api/meet-bot/meetings/${MID}/status`, { headers: B, body: { status: 'in_call' } });
  p = (await req('GET', `/api/meetings/${MID}/panel`, { token: U.token })).data;
  assert.equal(p.bot.in_call, true); assert.equal(p.agents[0].capabilities.joined_google_meet.ok, true);
  // A stale report is not presence.
  await db.run('UPDATE meetings SET bot_seen_at = ? WHERE id = ?', Date.now() - 60_000, MID);
  p = (await req('GET', `/api/meetings/${MID}/panel`, { token: U.token })).data;
  assert.equal(p.bot.status, 'not_responding'); assert.equal(p.agents[0].capabilities.joined_google_meet.ok, false);
  assert.equal((await req('POST', `/api/meet-bot/meetings/${MID}/captions`, { headers: B, body: { speaker: 'Sara', text: 'Ana?' } })).status, 409);
  await req('POST', `/api/meet-bot/meetings/${MID}/status`, { headers: B, body: { status: 'in_call' } });
  const c = await req('POST', `/api/meet-bot/meetings/${MID}/captions`, { headers: B, body: { speaker: 'Sara <b>Khan</b>', text: 'Ana, what is the plan?' } });
  assert.equal(c.status, 200); assert.equal(c.data.heard.speaker, 'Sara bKhan/b'); assert.equal(c.data.heard.addressed, true);
  assert.deepEqual(c.data.replies.map((r) => [r.agent_name, r.content]), [['Ana', 'Ana: answered from the caption.']]);
  const quiet = await req('POST', `/api/meet-bot/meetings/${MID}/captions`, { headers: B, body: { speaker: 'Omar', text: 'Moving on.' } });
  assert.equal(quiet.data.heard.addressed, false); assert.equal(quiet.data.replies.length, 0);
  const r = (await req('GET', `/api/meet-bot/meetings/${MID}/replies?after=0`, { headers: B })).data.replies;
  assert.ok(r.some((x) => x.content === 'Ana: answered from the caption.'));
  p = (await req('GET', `/api/meetings/${MID}/panel`, { token: U.token })).data;
  assert.ok(p.messages.some((m) => m.source === 'meet_caption' && m.speaker_name === 'Omar'));
  assert.ok(p.messages.some((m) => m.kind === 'system' && /joined the Google Meet call/.test(m.content)));
});

test('leave request holds until the worker reports left; ended meetings tell the worker to leave', async () => {
  await req('POST', `/api/meetings/${MID}/bot`, { token: U.token, body: { action: 'leave' } });
  assert.equal((await req('GET', '/api/meet-bot/jobs', { headers: B })).data.jobs.find((x) => x.id === MID).action, 'leave');
  const s = await req('POST', `/api/meet-bot/meetings/${MID}/status`, { headers: B, body: { status: 'in_call' } });
  assert.equal(s.data.leave, true);
  assert.equal((await req('GET', `/api/meetings/${MID}/panel`, { token: U.token })).data.bot.status, 'leave_requested');
  await req('POST', `/api/meet-bot/meetings/${MID}/status`, { headers: B, body: { status: 'left' } });
  const p = (await req('GET', `/api/meetings/${MID}/panel`, { token: U.token })).data;
  assert.equal(p.bot.status, 'left'); assert.equal(p.agents[0].capabilities.joined_google_meet.ok, false);
  await req('POST', `/api/meetings/${MID}/bot`, { token: U.token, body: { action: 'join', consent: true } });
  await req('POST', `/api/meetings/${MID}/end`, { token: U.token });
  assert.equal((await req('GET', '/api/meet-bot/jobs', { headers: B })).data.jobs.find((x) => x.id === MID).action, 'leave');
  assert.equal((await req('POST', `/api/meet-bot/meetings/${MID}/status`, { headers: B, body: { status: 'in_call' } })).data.leave, true);
  assert.equal((await req('POST', `/api/meetings/${MID}/bot`, { token: U.token, body: { action: 'join', consent: true } })).status, 409);
  delete process.env.MEET_BOT_KEY;
});
