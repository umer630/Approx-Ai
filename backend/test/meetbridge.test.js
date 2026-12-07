// Option C audio bridge (server half). Phrases from the host's microphone (speaker = the host's own profile name) or
// the shared Meet tab (speaker = Unknown Participant, never guessed) are transcribed into the panel; agents answer when
// addressed; each agent reply is spoken as a WAV in that agent's own voice. The browser half is web/test/meet-bridge-e2e.cjs.
// MOCKS (local stand-ins proving the server logic only): the text model, and the speech model (transcription + speech).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, db } from './helpers.js';

const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const body = async (rq) => { const b = []; for await (const c of rq) b.push(c); return Buffer.concat(b).toString(); };
let heard = 'Hello.'; const seen = []; const sttHints = [];
const model = await serve(async (rq, rs) => {
  const b = await body(rq);
  rs.setHeader('content-type', 'application/json');
  if (rq.url.endsWith('/models')) return rs.end('{"data":[]}');
  if (rq.url.includes(':generateContent')) {
    const j = JSON.parse(b);
    if (j.generationConfig?.responseModalities?.includes('AUDIO')) {
      const v = j.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName;
      return rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: Buffer.alloc(4800, v.length).toString('base64') } }] } }] }));
    }
    sttHints.push(j.contents[0].parts[0].text);
    return rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: heard }] } }] }));
  }
  const msgs = JSON.parse(b).messages; const sys = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const who = sys.match(/MEETING CONTEXT\nYou are ([^,]+),/)?.[1] || null;
  let reply = 'ok';
  if (sys.includes('AGENT_PREP_PURPOSE_JSON')) reply = JSON.stringify({ domain: 'planning', goals: ['help'], audience: 'team', deliverables: ['answers'], out_of_scope: ['none'] });
  else if (sys.includes('AGENT_PREP_INSTRUCTIONS')) reply = 'You are a careful, expert colleague. '.repeat(12);
  else if (sys.includes('AGENT_PREP_KNOWLEDGE_JSON')) reply = JSON.stringify({ concepts: [{ term: 'plan', explanation: 'steps' }], practices: ['be clear'] });
  else if (sys.includes('AGENT_PREP_TESTS_JSON')) reply = JSON.stringify({ tasks: [{ task: 'Plan', criteria: 'clear' }, { task: 'Risks', criteria: 'clear' }, { task: 'Sum', criteria: 'clear' }] });
  else if (sys.includes('AGENT_PREP_EVAL_JSON')) reply = JSON.stringify({ score: 4, reason: 'Good.' });
  else if (sys.includes('MEETING_ROUTER_JSON')) reply = JSON.stringify({ agents: [] });
  else if (sys.includes('MEETING_PANEL_NOTES')) reply = 'Summary. Decisions: none. Action items: None';
  else if (who) { seen.push({ who, sys, user: msgs.filter((m) => m.role === 'user').map((m) => m.content).join('\n') }); reply = `${who} here: a **short** spoken answer.`; }
  rs.setHeader('content-type', 'text/event-stream');
  rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
  rs.end('data: [DONE]\n\n');
});
Object.assign(process.env, {
  MEETING_RETRY_MS: '20', GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}`, APPROX_CONNECTOR_KEY: 'test-connector-key-0123456789',
  STT_URL: `http://127.0.0.1:${model.address().port}/v1beta`, TTS_URL: `http://127.0.0.1:${model.address().port}/v1beta`, VOICE_TTS: '',
});
after(() => { model.close(); close(); });

const realUser = async () => { const u = await makeUser(); await db.run("INSERT INTO settings (user_id, default_model) VALUES (?, 'gaga-1.5') ON CONFLICT(user_id) DO UPDATE SET default_model = 'gaga-1.5'", u.id); return u; };
async function readyAgent(u, name, purpose) {
  const a = (await req('POST', '/api/agents', { token: u.token, body: { name, type: 'custom', custom_type: 'Specialist', purpose } })).data.agent;
  for (let i = 0; i < 40; i++) { const s = (await req('POST', `/api/agents/${a.id}/prepare`, { token: u.token })).data.agent; if (['ready', 'needs_attention', 'failed'].includes(s.status)) break; }
  return (await req('PATCH', `/api/agents/${a.id}`, { token: u.token, body: { permissions: { meetings: 'ask' } } })).data.agent;
}
const wav = (n = 3200) => { const h = Buffer.alloc(44); h.write('RIFF'); h.write('WAVE', 8); return Buffer.concat([h, Buffer.alloc(n)]); };
const hear = (u, mid, text, source = 'mic', x = {}) => { heard = text; return req('POST', `/api/meetings/${mid}/heard`, { token: u.token, raw: true, body: x.audio || wav(), headers: { 'content-type': x.mime || 'audio/wav', 'x-approx-source': source } }); };
const agentMsgs = (p, n) => p.messages.filter((x) => x.kind === 'agent' && x.agent_name === n);
const panel = async (u, mid) => (await req('GET', `/api/meetings/${mid}/panel`, { token: u.token })).data;

let U; let MID;
test('bridge reported; distinct voices; no live audio claimed before anything was heard', async () => {
  U = await realUser();
  await db.run("UPDATE profiles SET display_name = 'Sam Host' WHERE user_id = ?", U.id);
  const a1 = await readyAgent(U, 'Daf', 'Plans the project timeline.'); const a2 = await readyAgent(U, 'Ana', 'Checks budgets and numbers.');
  const r = await req('POST', '/api/meetings', { token: U.token, body: { url: 'https://meet.google.com/abc-defg-hij', title: 'Bridge sync', agent_ids: [a1.id, a2.id] } });
  assert.equal(r.status, 201, JSON.stringify(r.data)); MID = r.data.meeting.id;
  for (const ma of (await panel(U, MID)).agents) await req('POST', `/api/meetings/${MID}/agents/${ma.id}/initialize`, { token: U.token });
  const p = await panel(U, MID);
  assert.deepEqual(p.bridge, { available: true, listening: true, voices: true, active: false });
  assert.equal(new Set(p.agents.map((a) => a.voice)).size, 2);
  assert.ok(p.agents.every((a) => a.status === 'ready' && !a.capabilities.live_audio.ok && !a.capabilities.joined_google_meet.ok));
});

test('microphone phrase naming an agent: host is the verified speaker, that agent answers in live-speech mode', async () => {
  const p0 = await panel(U, MID); const d0 = agentMsgs(p0, 'Daf').length; const a0 = agentMsgs(p0, 'Ana').length;
  const r = await hear(U, MID, 'Daf, what is the next milestone?');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const { id, ...h } = r.data.heard; assert.ok(id);
  assert.deepEqual(h, { text: 'Daf, what is the next milestone?', speaker: 'Sam Host', verified: true, source: 'mic', addressed: true });
  const line = r.data.messages.find((x) => x.id === id); assert.equal(line.speaker_name, 'Sam Host'); assert.equal(line.source, 'mic');
  assert.equal(agentMsgs(r.data, 'Daf').length, d0 + 1); assert.equal(agentMsgs(r.data, 'Ana').length, a0);
  const s = seen.at(-1); assert.equal(s.who, 'Daf'); assert.match(s.sys, /audio bridge/); assert.match(s.sys, /Unknown Participant/);
  assert.match(s.user, /Sam Host \(said aloud\): Daf, what is the next milestone\?/); assert.match(s.user, /addressed you by name/);
  assert.match(sttHints.at(-1), /Daf, Ana, Sam Host/, 'agent and host names help the transcription');
  const daf = r.data.agents.find((a) => a.name === 'Daf');
  assert.equal(daf.capabilities.live_audio.ok, true); assert.equal(daf.capabilities.joined_google_meet.ok, false);
  assert.equal(r.data.bridge.active, true);
});

test('call audio: Unknown Participant; unaddressed speech is context only; "everyone" gets both', async () => {
  const before = seen.length;
  const r = await hear(U, MID, 'I think the budget looks fine for this quarter.', 'call');
  assert.equal(r.data.heard.speaker, 'Unknown Participant'); assert.equal(r.data.heard.verified, false); assert.equal(r.data.heard.addressed, false);
  assert.equal(seen.length, before, 'no agent called'); assert.ok(r.data.messages.find((x) => x.id === r.data.heard.id).answered_at);
  const a0 = agentMsgs(r.data, 'Ana').length;
  const r2 = await hear(U, MID, 'Ana, does that budget work?', 'call');
  assert.equal(agentMsgs(r2.data, 'Ana').length, a0 + 1);
  assert.match(seen.at(-1).user, /Unknown Participant \(heard in the call\): I think the budget looks fine/);
  const n0 = agentMsgs(r2.data, 'Daf').length + agentMsgs(r2.data, 'Ana').length;
  const r3 = await hear(U, MID, 'Thanks everyone, any final thoughts?');
  assert.equal(agentMsgs(r3.data, 'Daf').length + agentMsgs(r3.data, 'Ana').length, n0 + 2);
});

test('each agent reply is spoken as a WAV in its own voice; only agent lines are spoken', async () => {
  const p = await panel(U, MID);
  const daf = agentMsgs(p, 'Daf').at(-1); const ana = agentMsgs(p, 'Ana').at(-1);
  const s1 = await req('GET', `/api/meetings/${MID}/messages/${daf.id}/speech`, { token: U.token });
  const s2 = await req('GET', `/api/meetings/${MID}/messages/${ana.id}/speech`, { token: U.token });
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  const w = Buffer.from(s1.data.wav_b64, 'base64');
  assert.equal(w.subarray(0, 4).toString(), 'RIFF'); assert.equal(w.readUInt32LE(24), 24000); assert.equal(w.length, 44 + 4800);
  assert.equal(s1.data.voice, p.agents.find((a) => a.name === 'Daf').voice); assert.notEqual(s1.data.voice, s2.data.voice);
  const userLine = p.messages.find((x) => x.kind === 'user');
  assert.equal((await req('GET', `/api/meetings/${MID}/messages/${userLine.id}/speech`, { token: U.token })).status, 404);
});

test('silence, bad audio, other users and ended meetings are refused honestly', async () => {
  const n = (await panel(U, MID)).messages.length;
  const sil = await hear(U, MID, '[[NO_SPEECH]]');
  assert.equal(sil.status, 200); assert.equal(sil.data.heard, null); assert.equal(sil.data.messages.length, n);
  assert.equal((await hear(U, MID, 'x', 'mic', { mime: 'text/plain' })).status, 415);
  assert.equal((await hear(U, MID, 'x', 'mic', { audio: Buffer.alloc(200) })).status, 400);
  assert.equal((await hear(await realUser(), MID, 'Daf, hello')).status, 404);
  assert.equal((await req('POST', `/api/meetings/${MID}/end`, { token: U.token })).status, 200);
  assert.equal((await hear(U, MID, 'Daf, hello')).status, 409);
  assert.equal((await panel(U, MID)).bridge.active, false);
});
