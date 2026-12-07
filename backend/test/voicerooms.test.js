// Approx Voice Rooms (Plan A), server half: configuration honesty, room creation, invite + per-person consent, LiveKit
// tokens, the voice worker API (auth, rooms, presence, per-person heard phrases with verified speaker names, replies,
// speech) and separation from Google Meet routes. The real-time half (LiveKit + worker + browsers) is
// web/test/voice-room-e2e.cjs. MOCKS: the text model and the speech model (transcription + speech) — local stand-ins.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { req, makeUser, close, db } from './helpers.js';

const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const body = async (rq) => { const b = []; for await (const c of rq) b.push(c); return Buffer.concat(b).toString(); };
let heard = 'Hello.'; const seen = [];
const model = await serve(async (rq, rs) => {
  const b = await body(rq);
  rs.setHeader('content-type', 'application/json');
  if (rq.url.endsWith('/models')) return rs.end('{"data":[]}');
  if (rq.url.includes(':generateContent')) {
    const j = JSON.parse(b);
    if (j.generationConfig?.responseModalities?.includes('AUDIO')) return rs.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: Buffer.alloc(4800, 3).toString('base64') } }] } }] }));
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
  else if (who) { seen.push({ who, sys, user: msgs.filter((m) => m.role === 'user').map((m) => m.content).join('\n') }); reply = /introduce yourself/i.test(msgs.at(-1).content) ? `Hi, I am ${who}.` : `${who} here: a short spoken answer.`; }
  rs.setHeader('content-type', 'text/event-stream');
  rs.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
  rs.end('data: [DONE]\n\n');
});
const LK = { LIVEKIT_URL: 'wss://rooms.example.test', LIVEKIT_API_KEY: 'APItestkey', LIVEKIT_API_SECRET: 'test-secret-0123456789abcdef0123456789', VOICE_WORKER_KEY: 'worker-key-0123456789' };
Object.assign(process.env, {
  MEETING_RETRY_MS: '20', GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}`, APPROX_CONNECTOR_KEY: 'test-connector-key-0123456789',
  STT_URL: `http://127.0.0.1:${model.address().port}/v1beta`, TTS_URL: `http://127.0.0.1:${model.address().port}/v1beta`, VOICE_TTS: '',
});
after(() => { model.close(); close(); });

const realUser = async (name) => { const u = await makeUser(); await db.run("INSERT INTO settings (user_id, default_model) VALUES (?, 'gaga-1.5') ON CONFLICT(user_id) DO UPDATE SET default_model = 'gaga-1.5'", u.id);
  if (name) await db.run('UPDATE profiles SET display_name = ? WHERE user_id = ?', name, u.id); return u; };
async function readyAgent(u, name, purpose) {
  const a = (await req('POST', '/api/agents', { token: u.token, body: { name, type: 'custom', custom_type: 'Specialist', purpose } })).data.agent;
  for (let i = 0; i < 40; i++) { const s = (await req('POST', `/api/agents/${a.id}/prepare`, { token: u.token })).data.agent; if (['ready', 'needs_attention', 'failed'].includes(s.status)) break; }
  return (await req('PATCH', `/api/agents/${a.id}`, { token: u.token, body: { permissions: { meetings: 'ask' } } })).data.agent;
}
const W = { 'x-voice-worker-key': LK.VOICE_WORKER_KEY };
const wav = (n = 3200) => { const h = Buffer.alloc(44); h.write('RIFF'); h.write('WAVE', 8); return Buffer.concat([h, Buffer.alloc(n)]); };
const hear = (rid, identity, text) => { heard = text; return req('POST', `/api/voice-worker/rooms/${rid}/heard`, { raw: true, body: wav(), headers: { ...W, 'content-type': 'audio/wav', 'x-approx-speaker': identity } }); };
const verifyJwt = (t, secret) => { const [h, p, s] = t.split('.'); assert.equal(crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url'), s); return JSON.parse(Buffer.from(p, 'base64url').toString()); };

let HOST; let GUEST; let OTHER; let RID; let DAF; let ANA;
test('not configured: status says what is missing and rooms cannot be created', async () => {
  HOST = await realUser('Sam Host');
  const s = await req('GET', '/api/voice-rooms/status', { token: HOST.token });
  assert.equal(s.data.available, false); assert.ok(s.data.missing.includes('room server') && s.data.missing.includes('voice worker'));
  const r = await req('POST', '/api/voice-rooms', { token: HOST.token, body: { title: 'x', agent_ids: ['agt_x'] } });
  assert.equal(r.status, 503); assert.equal(r.data.error.code, 'voice_rooms_unavailable');
});

test('host creates a room with two agents; CSP allows the room server; Google Meet lists ignore it', async () => {
  Object.assign(process.env, LK);
  DAF = await readyAgent(HOST, 'Daf', 'Plans the project timeline.'); ANA = await readyAgent(HOST, 'Ana', 'Checks budgets and numbers.');
  assert.equal((await req('POST', '/api/voice-rooms', { token: HOST.token, body: { title: 'Standup', agent_ids: [] } })).status, 400);
  const r = await req('POST', '/api/voice-rooms', { token: HOST.token, body: { title: 'Standup', agent_ids: [DAF.id, ANA.id] } });
  assert.equal(r.status, 201, JSON.stringify(r.data)); RID = r.data.room.id;
  assert.equal(r.data.room.is_host, true); assert.match(r.data.room.join_code, /^[A-Za-z0-9]{12}$/);
  assert.deepEqual(r.data.agents.map((a) => [a.name, a.in_room]), [['Daf', false], ['Ana', false]]);
  assert.notEqual(r.data.agents[0].voice, r.data.agents[1].voice);
  assert.match(r.headers.get('content-security-policy'), /connect-src 'self' https:\/\/accounts\.google\.com\/gsi\/ wss:\/\/rooms\.example\.test https:\/\/rooms\.example\.test;/);
  assert.equal((await req('GET', '/api/meetings', { token: HOST.token })).data.meetings.some((m) => m.id === RID), false);
  assert.equal((await req('POST', `/api/meetings/${RID}/sync`, { token: HOST.token })).status, 404);
  const p = (await req('GET', `/api/meetings/${RID}/panel`, { token: HOST.token })).data;
  assert.equal(p.meeting.kind, 'voice_room'); assert.equal(p.bridge.available, false);
  assert.ok(p.agents.every((a) => a.capabilities.joined_voice_room && !a.capabilities.joined_voice_room.ok && !a.capabilities.joined_google_meet));
  for (const ma of p.agents) await req('POST', `/api/meetings/${RID}/agents/${ma.id}/initialize`, { token: HOST.token });
  assert.equal((await req('POST', `/api/meetings/${RID}/heard`, { token: HOST.token, raw: true, body: wav(), headers: { 'content-type': 'audio/wav' } })).status, 409);
});

test('joining: token needs consent; LiveKit token is signed with the room grant; guests join by code', async () => {
  const noConsent = await req('POST', `/api/voice-rooms/${RID}/token`, { token: HOST.token, body: {} });
  assert.equal(noConsent.status, 400); assert.equal(noConsent.data.error.code, 'consent_required');
  const t = await req('POST', `/api/voice-rooms/${RID}/token`, { token: HOST.token, body: { consent: true } });
  assert.equal(t.status, 200); assert.equal(t.data.url, LK.LIVEKIT_URL); assert.equal(t.data.name, 'Sam Host');
  const claims = verifyJwt(t.data.token, LK.LIVEKIT_API_SECRET);
  assert.equal(claims.iss, LK.LIVEKIT_API_KEY); assert.equal(claims.sub, `u:${HOST.id}`); assert.equal(claims.video.room, `approx-${RID}`);
  assert.equal(claims.video.roomJoin, true); assert.ok(claims.exp > Date.now() / 1000);
  GUEST = await realUser('Gia Guest'); OTHER = await realUser('Oli Other');
  assert.equal((await req('GET', `/api/voice-rooms/${RID}`, { token: GUEST.token })).status, 404);
  assert.equal((await req('POST', `/api/voice-rooms/${RID}/token`, { token: GUEST.token, body: { consent: true } })).status, 404);
  assert.equal((await req('POST', '/api/voice-rooms/join', { token: GUEST.token, body: { code: 'wrongcode123' } })).status, 404);
  const code = (await req('GET', `/api/voice-rooms/${RID}`, { token: HOST.token })).data.room.join_code;
  const j = await req('POST', '/api/voice-rooms/join', { token: GUEST.token, body: { code } });
  assert.equal(j.status, 200); assert.equal(j.data.room.is_host, false); assert.equal(j.data.room.join_code, undefined);
  assert.equal((await req('POST', `/api/voice-rooms/${RID}/end`, { token: GUEST.token })).status, 403);
  assert.equal((await req('GET', `/api/meetings/${RID}/panel`, { token: GUEST.token })).status, 404);
});

test('voice worker API: key required; rooms list only consenting people; tokens; presence makes agents honestly "in the room"', async () => {
  assert.equal((await req('GET', '/api/voice-worker/rooms')).status, 401);
  assert.equal((await req('GET', '/api/voice-worker/rooms', { headers: { 'x-voice-worker-key': 'wrong-key-0123456789' } })).status, 401);
  const rooms = (await req('GET', '/api/voice-worker/rooms', { headers: W })).data.rooms;
  const room = rooms.find((x) => x.id === RID);
  assert.deepEqual(room.agents.map((a) => a.name), ['Daf', 'Ana']); assert.deepEqual(room.consented, [`u:${HOST.id}`]);
  const tk = (await req('POST', `/api/voice-worker/rooms/${RID}/tokens`, { headers: W })).data;
  const lc = verifyJwt(tk.listener.token, LK.LIVEKIT_API_SECRET); assert.equal(lc.sub, 'approx:transcriber'); assert.equal(lc.video.canPublish, false);
  const ac = verifyJwt(tk.agents[0].token, LK.LIVEKIT_API_SECRET); assert.equal(ac.sub, `agent:${DAF.id}`); assert.equal(ac.name, 'Daf'); assert.equal(ac.video.canSubscribe, false);
  const pr = await req('POST', `/api/voice-worker/rooms/${RID}/presence`, { headers: W, body: { agents: [`agent:${DAF.id}`, `agent:${ANA.id}`], people: [`u:${HOST.id}`] } });
  assert.equal(pr.status, 200);
  const v = (await req('GET', `/api/voice-rooms/${RID}`, { token: HOST.token })).data;
  assert.ok(v.agents.every((a) => a.in_room)); assert.equal(v.people.find((x) => x.you).in_room, true);
  const p = (await req('GET', `/api/meetings/${RID}/panel`, { token: HOST.token })).data;
  assert.ok(p.agents.every((a) => a.capabilities.joined_voice_room.ok && a.capabilities.live_audio.ok));
});

test('heard phrases: speaker is the verified account name; only consenting people; named agent answers; replies are returned to speak', async () => {
  assert.equal((await hear(RID, `u:${GUEST.id}`, 'Daf, hello?')).status, 403);       // the guest has not consented yet
  assert.equal((await hear(RID, `u:${OTHER.id}`, 'Daf, hello?')).status, 403);       // not a member
  assert.equal((await hear(RID, 'agent:x', 'hi')).status, 400);
  await req('POST', `/api/voice-rooms/${RID}/token`, { token: GUEST.token, body: { consent: true } });
  const r = await hear(RID, `u:${GUEST.id}`, 'Daf, when is the launch?');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.heard.speaker, 'Gia Guest'); assert.equal(r.data.heard.addressed, true);
  assert.deepEqual(r.data.replies.map((x) => x.agent_id), [DAF.id]); assert.match(r.data.replies[0].content, /^Daf here/);
  const s = seen.at(-1); assert.equal(s.who, 'Daf'); assert.match(s.sys, /Approx voice room "Standup"/); assert.match(s.user, /Gia Guest \(said in the room\): Daf, when is the launch\?/);
  const ctx = await hear(RID, `u:${HOST.id}`, 'I think that sounds fine.');
  assert.equal(ctx.data.heard.addressed, false); assert.deepEqual(ctx.data.replies, []);
  const all2 = await hear(RID, `u:${HOST.id}`, 'Everyone, any risks?');
  assert.deepEqual(all2.data.replies.map((x) => x.agent_id).sort(), [DAF.id, ANA.id].sort());
  const sp = await req('GET', `/api/voice-worker/rooms/${RID}/messages/${r.data.replies[0].id}/speech`, { headers: W });
  assert.equal(sp.status, 200); assert.equal(sp.headers.get('content-type'), 'audio/wav');
  const rep = (await req('GET', `/api/voice-worker/rooms/${RID}/replies?after=0`, { headers: W })).data.replies;
  assert.ok(rep.length >= 5 && rep.every((x) => x.agent_id));
});

test('guests see the shared conversation but not the host’s private messages; host ends the room with notes', async () => {
  const panel = (await req('GET', `/api/meetings/${RID}/panel`, { token: HOST.token })).data;
  await req('POST', `/api/meetings/${RID}/messages`, { token: HOST.token, body: { content: 'Secret budget?', to_agent_id: ANA.id } });
  const g = (await req('GET', `/api/voice-rooms/${RID}`, { token: GUEST.token })).data;
  assert.ok(g.messages.length >= panel.messages.length); assert.ok(g.messages.every((m) => !m.to_agent_id));
  assert.ok((await req('GET', `/api/voice-rooms/${RID}`, { token: HOST.token })).data.messages.some((m) => m.to_agent_id));
  const e = await req('POST', `/api/voice-rooms/${RID}/end`, { token: HOST.token });
  assert.equal(e.status, 200); assert.ok(e.data.room.ended_at); assert.match(e.data.room.notes, /Summary/);
  assert.ok(!(await req('GET', '/api/voice-worker/rooms', { headers: W })).data.rooms.some((x) => x.id === RID));
  assert.equal((await req('POST', `/api/voice-rooms/${RID}/token`, { token: GUEST.token, body: { consent: true } })).status, 409);
  assert.equal((await hear(RID, `u:${HOST.id}`, 'Daf?')).status, 409);
  assert.ok(e.data.agents.every((a) => !a.in_room));
});
