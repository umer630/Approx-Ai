// Multi-agent meeting panel (Option C): several agents in one meeting — selection checks, each agent starts on its own
// (real model call), coordinated replies (named / everyone / router / PASS / private), mute, replies off, remove + re-add,
// reconnect after an error, an agent turned off mid-meeting, end with notes, owner isolation, honest capability levels.
// MOCK: the text model is a local stand-in with the OpenAI-compatible streaming shape; it proves the server's logic.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, db } from './helpers.js';

const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const readBody = async (rq) => { const b = []; for await (const c of rq) b.push(c); return Buffer.concat(b).toString(); };
const behave = {}; let routerPick = []; const calls = [];
const model = await serve(async (rq, rs) => {
  const b = await readBody(rq);
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  const msgs = JSON.parse(b).messages; const sys = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const user = msgs.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  const who = sys.match(/MEETING CONTEXT\nYou are ([^,]+),/)?.[1] || null;
  calls.push({ who, sys, user });
  let reply = 'A careful answer.';
  if (sys.includes('AGENT_PREP_PURPOSE_JSON')) reply = JSON.stringify({ domain: 'planning', goals: ['help'], audience: 'team', deliverables: ['answers'], out_of_scope: ['none'] });
  else if (sys.includes('AGENT_PREP_INSTRUCTIONS')) reply = 'You are a careful, expert colleague. '.repeat(12);
  else if (sys.includes('AGENT_PREP_KNOWLEDGE_JSON')) reply = JSON.stringify({ concepts: [{ term: 'plan', explanation: 'steps' }], practices: ['be clear'] });
  else if (sys.includes('AGENT_PREP_TESTS_JSON')) reply = JSON.stringify({ tasks: [{ task: 'Plan a launch', criteria: 'clear' }, { task: 'List risks', criteria: 'clear' }, { task: 'Summarize', criteria: 'clear' }] });
  else if (sys.includes('AGENT_PREP_EVAL_JSON')) reply = JSON.stringify({ score: 4, reason: 'Good.' });
  else if (sys.includes('MEETING_ROUTER_JSON')) reply = JSON.stringify({ agents: routerPick });
  else if (sys.includes('MEETING_PANEL_NOTES')) reply = 'The team discussed the launch. Decisions: ship Friday. Action items: None';
  else if (who) {
    const mode = behave[who] || 'ok';
    if (mode === 'fail') { rs.statusCode = 400; rs.setHeader('content-type', 'application/json'); return rs.end('{"error":{"message":"bad request upstream"}}'); }
    if (mode === 'busy-once') { behave[who] = 'ok'; rs.statusCode = 429; rs.setHeader('content-type', 'application/json'); return rs.end('{"error":{"message":"Resource exhausted"}}'); }
    reply = mode === 'pass' ? 'PASS' : mode === 'sim' ? '[Development simulator] not real' : `${who} here: a distinct point from my role.`;
  }
  rs.setHeader('content-type', 'text/event-stream');
  rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
  rs.end('data: [DONE]\n\n');
});
Object.assign(process.env, { MEETING_RETRY_MS: '20', GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}`, APPROX_CONNECTOR_KEY: 'test-connector-key-0123456789' });
after(() => { model.close(); close(); });

const realUser = async () => { const u = await makeUser(); await db.run("INSERT INTO settings (user_id, default_model) VALUES (?, 'gaga-1.5') ON CONFLICT(user_id) DO UPDATE SET default_model = 'gaga-1.5'", u.id); return u; };
async function readyAgent(u, name, purpose, { meetings = 'ask' } = {}) {
  const a = (await req('POST', '/api/agents', { token: u.token, body: { name, type: 'custom', custom_type: 'Specialist', purpose } })).data.agent;
  let s; for (let i = 0; i < 40; i++) { s = (await req('POST', `/api/agents/${a.id}/prepare`, { token: u.token })).data.agent; if (['ready', 'needs_attention', 'failed'].includes(s.status)) break; }
  assert.ok(['ready', 'needs_attention'].includes(s.status), `${name} prepared: ${s.status}`);
  return (await req('PATCH', `/api/agents/${a.id}`, { token: u.token, body: { permissions: { meetings } } })).data.agent;
}
const start = (u, ids) => req('POST', '/api/meetings', { token: u.token, body: { url: 'https://meet.google.com/abc-defg-hij', title: 'Launch sync', agent_ids: ids } });
const P = (u, mid, sub = '/panel', method = 'GET', body) => req(method, `/api/meetings/${mid}${sub}`, { token: u.token, body });
const say = (u, mid, content, to) => P(u, mid, '/messages', 'POST', { content, to_agent_id: to });
const byName = (p, n) => p.agents.find((x) => x.name === n);
const agentMsgs = (p, n) => p.messages.filter((x) => x.kind === 'agent' && x.agent_name === n);

let U; let DAF; let ANA; let RIS; let MID;
test('start with three agents: order kept, each starts on its own with an introduction, honest capabilities', async () => {
  U = await realUser();
  DAF = await readyAgent(U, 'Daf', 'Facilitates: agenda, decisions and owners.');
  ANA = await readyAgent(U, 'Ana', 'Finance analyst: costs and budgets.');
  RIS = await readyAgent(U, 'Ris', 'Risk reviewer: delivery and security risks.');
  const off = await readyAgent(U, 'Offy', 'Not allowed in meetings.', { meetings: 'off' });
  assert.equal((await start(U, [DAF.id, off.id])).status, 409, 'an agent not allowed in meetings is refused');
  assert.equal((await start(U, Array.from({ length: 9 }, (_, i) => `agt_${i}`))).status, 400, 'at most 8');
  const r = await start(U, [DAF.id, ANA.id, RIS.id]);
  assert.equal(r.status, 201, JSON.stringify(r.data)); MID = r.data.meeting.id;
  let p = (await P(U, MID)).data;
  assert.deepEqual(p.agents.map((a) => a.name), ['Daf', 'Ana', 'Ris']);
  assert.ok(p.agents.every((a) => a.status === 'initializing'));
  assert.equal(new Set(p.agents.map((a) => a.voice)).size, 3, 'distinct voices');
  for (const a of p.agents) assert.equal((await P(U, MID, `/agents/${a.id}/initialize`, 'POST')).status, 200);
  p = (await P(U, MID)).data;
  assert.ok(p.agents.every((a) => a.status === 'ready' && a.initialized_at), JSON.stringify(p.agents.map((a) => [a.name, a.status, a.error])));
  for (const n of ['Daf', 'Ana', 'Ris']) assert.equal(agentMsgs(p, n).length, 1, `${n} introduced itself`);
  const c = byName(p, 'Daf').capabilities;
  assert.equal(c.initialized.ok, true); assert.equal(c.side_panel.ok, true);
  assert.equal(c.joined_google_meet.ok, false); assert.equal(c.live_audio.ok, false, 'no live audio claimed without the bridge');
  assert.ok(p.can_add.some((x) => x.name === 'Offy' && x.needs_permission));
});

test('named agent answers alone; "everyone" gets all; router picks otherwise; PASS stays quiet', async () => {
  let p = (await say(U, MID, 'Ana, what does the beta cost?')).data;
  assert.equal(agentMsgs(p, 'Ana').length, 2); assert.equal(agentMsgs(p, 'Daf').length, 1); assert.equal(agentMsgs(p, 'Ris').length, 1);
  p = (await say(U, MID, 'Thoughts from everyone on the date?')).data;
  assert.deepEqual(['Daf', 'Ana', 'Ris'].map((n) => agentMsgs(p, n).length), [2, 3, 2]);
  routerPick = ['Ris'];
  p = (await say(U, MID, 'Is the auth flow safe enough to ship?')).data;
  assert.equal(agentMsgs(p, 'Ris').length, 3, 'router chose Ris'); assert.equal(agentMsgs(p, 'Daf').length, 2);
  behave.Daf = 'pass';
  p = (await say(U, MID, 'Anything to add, everyone?')).data;
  assert.equal(agentMsgs(p, 'Daf').length, 2, 'PASS is not posted'); assert.match(byName(p, 'Daf').activity, /nothing new/);
  behave.Daf = 'ok';
  const last = calls.filter((c) => c.who === 'Ana').at(-1);
  assert.match(last.sys, /Other Approx agents in this panel: Daf .*Ris/); assert.match(last.user, /Ana here: a distinct point/);
});

test('private message: only that agent answers, and others never see it', async () => {
  const before = calls.length;
  const p = (await say(U, MID, 'Privately: any concern about the budget owner?', ANA.id)).data;
  const priv = p.messages.filter((m) => m.to_agent_id === ANA.id);
  assert.equal(priv.length, 2, 'private question + private reply');
  assert.deepEqual(calls.slice(before).filter((c) => c.who).map((c) => c.who), ['Ana']);
  routerPick = ['Daf']; await say(U, MID, 'What is next on the agenda?');
  assert.ok(!calls.filter((c) => c.who === 'Daf').at(-1).user.includes('budget owner'), 'Daf never sees the private exchange');
});

test('mute, replies off, remove and re-add, reconnect after an error, a turned-off agent', async () => {
  let p = (await P(U, MID)).data;
  const ana0 = agentMsgs(p, 'Ana').length;
  await P(U, MID, `/agents/${byName(p, 'Ana').id}`, 'PATCH', { muted: true });
  p = (await say(U, MID, 'Ana, are you there?')).data;
  assert.equal(agentMsgs(p, 'Ana').length, ana0, `muted agent stays quiet in the shared conversation: ${JSON.stringify(p.messages.slice(-3).map((m) => [m.kind, m.agent_name, m.content]))}`);
  assert.match(p.messages.at(-1).content, /Ana is muted/);
  await P(U, MID, `/agents/${byName(p, 'Ana').id}`, 'PATCH', { muted: false });
  await P(U, MID, `/agents/${byName(p, 'Ris').id}`, 'PATCH', { replies_enabled: false });
  const ris0 = agentMsgs(p, 'Ris').length;
  p = (await say(U, MID, 'Ris, any risks?')).data;
  assert.equal(agentMsgs(p, 'Ris').length, ris0, 'replies off → no reply');
  await P(U, MID, `/agents/${byName(p, 'Ris').id}`, 'PATCH', { replies_enabled: true });
  p = (await P(U, MID, `/agents/${byName(p, 'Ris').id}`, 'DELETE')).data;
  assert.equal(byName(p, 'Ris').status, 'unavailable'); assert.match(p.messages.at(-1).content, /Ris was removed/);
  p = (await P(U, MID, '/agents', 'POST', { agent_id: RIS.id })).data;
  assert.equal(byName(p, 'Ris').status, 'initializing');
  behave.Ris = 'fail';
  p = (await P(U, MID, `/agents/${byName(p, 'Ris').id}/initialize`, 'POST')).data;
  assert.equal(byName(p, 'Ris').status, 'error'); assert.ok(byName(p, 'Ris').error);
  behave.Ris = 'busy-once';
  p = (await P(U, MID, `/agents/${byName(p, 'Ris').id}/initialize`, 'POST')).data;
  assert.equal(byName(p, 'Ris').status, 'ready', 'reconnect works, a busy provider is retried');
  await req('PATCH', `/api/agents/${DAF.id}`, { token: U.token, body: { disabled: true } });
  p = (await say(U, MID, 'Daf, wrap up please.')).data;
  assert.equal(byName(p, 'Daf').status, 'unavailable'); assert.match(byName(p, 'Daf').error, /Turned off/);
  await req('PATCH', `/api/agents/${DAF.id}`, { token: U.token, body: { disabled: false } });
});

test('owner isolation; end writes notes; ended meeting refuses new messages', async () => {
  const other = await realUser();
  assert.equal((await P(other, MID)).status, 404);
  assert.equal((await say(other, MID, 'hi')).status, 404);
  const p = (await P(U, MID, '/end', 'POST')).data;
  assert.match(p.meeting.notes, /Decisions: ship Friday/); assert.ok(p.meeting.ended_at);
  assert.ok(p.agents.every((a) => a.status === 'unavailable'));
  assert.equal((await say(U, MID, 'one more')).status, 409);
});
