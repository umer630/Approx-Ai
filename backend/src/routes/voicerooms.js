// Approx Voice Rooms (Plan A). A voice room is a real-time audio room on LiveKit: people join from their browsers with
// their own microphones, and the room's agents join as participants through the Approx voice worker
// (services/voice-worker), which hears each person's own audio track, sends phrases here for transcription and routing,
// and speaks agent replies in each agent's voice. The room's agents, conversation, routing, private messages, mute,
// notes and voices are the meeting panel's (routes/meetagents.js): a room is a meetings row with kind 'voice_room'.
//
// Configuration (server only; never sent to browsers except the room URL):
//   LIVEKIT_URL (wss://…), LIVEKIT_API_KEY, LIVEKIT_API_SECRET — the LiveKit project;
//   VOICE_WORKER_KEY — shared secret the voice worker sends in x-voice-worker-key.
// Without them, rooms report "not configured" honestly and cannot be created.
import crypto from 'node:crypto';
import { one, all, run, now } from '../db.js';
import { readJson, readBody, sendJson, bad, notFound, newId, str, HttpError } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';
import { transcribe, sttBackend, STT_MAX_BYTES, AUDIO_TYPES } from '../stt.js';
import { speak, ttsBackend, wavFile } from '../tts.js';
import { addAgents, panelView, processMeeting, namedIn, say, meetingRows, voiceOf, EVERYONE, endMeeting, ROOM_PRESENCE_MS, MAX_AGENTS } from './meetagents.js';

const env = (k) => (process.env[k] || '').trim();
const MAX_GUESTS = 12;
const ROOM_TTL_MS = 24 * 3600_000;                  // a room stays joinable for a day unless ended sooner
const TOKEN_TTL_S = 6 * 3600;

export function roomConfig() {
  const url = env('LIVEKIT_URL'); const key = env('LIVEKIT_API_KEY'); const secret = env('LIVEKIT_API_SECRET'); const worker = env('VOICE_WORKER_KEY');
  const missing = [!url && 'room server', !(key && secret) && 'room credentials', !worker && 'voice worker', !sttBackend() && 'speech recognition', !ttsBackend() && 'agent voices'].filter(Boolean);
  return { url, key, secret, worker, available: !missing.length, missing };
}

const b64u = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
/** A LiveKit access token (HS256 JWT with a video grant). */
export function livekitToken({ key, secret }, { identity, name, room, ttl = TOKEN_TTL_S, metadata, canPublish = true, canSubscribe = true, hidden = false }) {
  const t = Math.floor(Date.now() / 1000);
  const body = `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({ iss: key, sub: identity, name, nbf: t - 10, exp: t + ttl, metadata,
    video: { room, roomJoin: true, canPublish, canSubscribe, canPublishData: true, hidden } })}`;
  return `${body}.${crypto.createHmac('sha256', secret).update(body).digest('base64url')}`;
}

/** Live check that the room server accepts our credentials: LiveKit's RoomService ListRooms with an admin token.
 * Returns { state: 'connected' | 'rejected' | 'unreachable' | 'not_configured', detail, checked_at }. Cached 5 minutes. */
let probeCache = null;
export async function livekitProbe({ fresh = false, fetchImpl = fetch } = {}) {
  const cfg = roomConfig();
  if (!cfg.url || !cfg.key || !cfg.secret) return { state: 'not_configured', detail: 'LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET missing', checked_at: Date.now() };
  const sig = crypto.createHash('sha256').update(`${cfg.url}\n${cfg.key}\n${cfg.secret}`).digest('hex');   // new keys → new check
  if (!fresh && probeCache && probeCache.sig === sig && Date.now() - probeCache.checked_at < 300_000) return probeCache.result;
  const t = Math.floor(Date.now() / 1000);
  const body = `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({ iss: cfg.key, sub: 'approx-health', nbf: t - 10, exp: t + 60, video: { roomList: true } })}`;
  const jwt = `${body}.${crypto.createHmac('sha256', cfg.secret).update(body).digest('base64url')}`;
  const base = cfg.url.trim().replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:').replace(/\/+$/, '');
  let out;
  try {
    const r = await fetchImpl(`${base}/twirp/livekit.RoomService/ListRooms`, { method: 'POST', headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(8000) });
    out = r.ok ? { state: 'connected', detail: 'Room server accepted the API key and secret' }
      : r.status === 401 || r.status === 403 ? { state: 'rejected', detail: `Room server rejected the API key/secret (HTTP ${r.status})` }
        : { state: 'unreachable', detail: `Room server answered HTTP ${r.status}` };
  } catch (e) { out = { state: 'unreachable', detail: `Could not reach the room server (${e.name === 'TimeoutError' ? 'timeout' : 'network error'})` }; }
  const result = { ...out, checked_at: Date.now() };
  probeCache = { sig, checked_at: result.checked_at, result };
  return result;
}
export const resetLivekitProbe = () => { probeCache = null; };

const unavailable = (cfg) => new HttpError(503, 'voice_rooms_unavailable', `Voice rooms are not available on this server yet (missing: ${cfg.missing.join(', ')}).`);
const joinCode = () => crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x').slice(0, 12);
const userIdentity = (uid) => `u:${uid}`;
const profileName = async (uid) => (await one('SELECT display_name, full_name FROM profiles WHERE user_id = ?', uid)) || {};
const nameOf = async (uid) => { const p = await profileName(uid); return (p.display_name || p.full_name || '').trim() || (await one('SELECT email FROM users WHERE id = ?', uid))?.email?.split('@')[0] || 'Participant'; };

async function memberRoom(uid, id) {
  const m = await one("SELECT * FROM meetings WHERE id = ? AND kind = 'voice_room'", id);
  const mem = m && await one('SELECT * FROM voice_room_members WHERE meeting_id = ? AND user_id = ?', m.id, uid);
  if (!m || !mem) throw notFound('Voice room not found');
  return { m, mem };
}
const open_ = (m) => !m.ended_at && now() - m.created_at < ROOM_TTL_MS;

/** What a member sees: the room, its agents (presence), people, and the shared conversation (private messages only for the host). */
async function roomView(uid, m) {
  const isOwner = m.user_id === uid;
  const rows = (await meetingRows(m.id)).filter((r) => !r.removed_at);
  const agents = Object.fromEntries((await all('SELECT id, name, icon FROM agents WHERE user_id = ?', m.user_id)).map((a) => [a.id, a]));
  const members = await all('SELECT * FROM voice_room_members WHERE meeting_id = ? ORDER BY created_at', m.id);
  const msgs = await all('SELECT * FROM meeting_messages WHERE meeting_id = ? ORDER BY created_at, id LIMIT 500', m.id);
  const cfg = roomConfig(); const t = now();
  return {
    room: { id: m.id, title: m.title, is_host: isOwner, ended_at: m.ended_at || null, open: open_(m), notes: m.notes || null, created_at: m.created_at,
      join_code: isOwner ? m.join_code : undefined },
    available: cfg.available, missing: cfg.missing,
    agents: rows.map((r) => ({ id: r.id, agent_id: r.agent_id, name: agents[r.agent_id]?.name || 'Agent', icon: agents[r.agent_id]?.icon || 'bot', voice: voiceOf(rows, r.agent_id),
      status: r.status, muted: !!r.muted, identity: `agent:${r.agent_id}`, in_room: !!r.in_room_at && t - r.in_room_at < ROOM_PRESENCE_MS && !m.ended_at })),
    people: await Promise.all(members.map(async (x) => ({ identity: userIdentity(x.user_id), name: await nameOf(x.user_id), role: x.role, you: x.user_id === uid,
      consented: !!x.consent_at, in_room: !!x.seen_at && t - x.seen_at < ROOM_PRESENCE_MS && !m.ended_at }))),
    messages: msgs.filter((x) => isOwner || !x.to_agent_id).map((x) => ({ id: x.id, kind: x.kind, agent_id: x.agent_id, agent_name: x.agent_id ? agents[x.agent_id]?.name || 'Agent' : null,
      to_agent_id: x.to_agent_id, content: x.content, speaker_name: x.speaker_name, source: x.source, created_at: x.created_at })),
  };
}

// ------------------------------------------------------------------ voice worker auth
function requireWorker(req) {
  const cfg = roomConfig(); const got = String(req.headers['x-voice-worker-key'] || '');
  if (!cfg.worker || got.length !== cfg.worker.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(cfg.worker))) throw new HttpError(401, 'unauthorized', 'Voice worker key required');
  return cfg;
}
async function workerRoom(id) {
  const m = await one("SELECT * FROM meetings WHERE id = ? AND kind = 'voice_room'", id);
  if (!m) throw notFound('Voice room not found');
  const owner = await one("SELECT * FROM users WHERE id = ? AND status = 'active'", m.user_id);
  if (!owner) throw new HttpError(409, 'owner_unavailable', 'The room host’s account is not active.');
  return { m, owner };
}

export function registerVoiceRoomRoutes(r) {
  r.get('/api/voice-rooms/status', async (req, res, ctx) => {
    requireUser(ctx); const cfg = roomConfig();
    sendJson(res, 200, { available: cfg.available, missing: cfg.missing });
  });

  r.get('/api/voice-rooms', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const rows = await all(`SELECT m.*, v.role member_role FROM voice_room_members v JOIN meetings m ON m.id = v.meeting_id
      WHERE v.user_id = ? AND m.kind = 'voice_room' ORDER BY m.created_at DESC LIMIT 50`, u.id);
    const cfg = roomConfig();
    sendJson(res, 200, { available: cfg.available, missing: cfg.missing, rooms: await Promise.all(rows.map(async (m) => ({ id: m.id, title: m.title, is_host: m.user_id === u.id,
      open: open_(m), ended_at: m.ended_at || null, created_at: m.created_at,
      agents: (await meetingRows(m.id)).filter((x) => !x.removed_at).length }))) });
  });

  r.post('/api/voice-rooms', async (req, res, ctx) => {
    const u = requireUser(ctx); requireVerified(u);
    await rateLimit(`voice-room-create:${u.id}`, 30, 3600_000);
    const cfg = roomConfig(); if (!cfg.available) throw unavailable(cfg);
    const b = await readJson(req);
    const title = str(b.title || 'Voice room', 'title', { min: 1, max: 120 });
    const ids = Array.isArray(b.agent_ids) ? b.agent_ids.map(String).slice(0, MAX_AGENTS + 1) : [];
    if (!ids.length) throw bad('Choose at least one agent for the room.');
    if (ids.length > MAX_AGENTS) throw bad(`A room can have at most ${MAX_AGENTS} agents.`);
    const id = newId('mtg_'); const t = now();
    await run(`INSERT INTO meetings (id, user_id, agent_id, meet_url, meeting_code, title, status, kind, room_name, join_code, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id, u.id, ids[0], '', '', title, 'linked', 'voice_room', `approx-${id}`, joinCode(), t, t);
    await run("INSERT INTO voice_room_members (meeting_id, user_id, role, created_at) VALUES (?,?,'owner',?)", id, u.id, t);
    try { await addAgents(u, await one('SELECT * FROM meetings WHERE id = ?', id), ids); } catch (e) { await run('DELETE FROM meetings WHERE id = ?', id); throw e; }
    sendJson(res, 201, await roomView(u.id, await one('SELECT * FROM meetings WHERE id = ?', id)));
  });

  r.get('/api/voice-rooms/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const { m } = await memberRoom(u.id, p.id);
    sendJson(res, 200, await roomView(u.id, m));
  });

  // Join by invite code (the link the host shares). Joining the audio still needs the person's own consent (token below).
  r.post('/api/voice-rooms/join', async (req, res, ctx) => {
    const u = requireUser(ctx); requireVerified(u);
    await rateLimit(`voice-room-join:${u.id}`, 60, 3600_000);
    const code = str((await readJson(req)).code, 'code', { min: 6, max: 40 });
    const m = await one("SELECT * FROM meetings WHERE join_code = ? AND kind = 'voice_room'", code);
    if (!m || !open_(m)) throw notFound('This room link is not valid or the room has ended.');
    if (!await one('SELECT 1 FROM voice_room_members WHERE meeting_id = ? AND user_id = ?', m.id, u.id)) {
      if ((await one('SELECT COUNT(*) n FROM voice_room_members WHERE meeting_id = ?', m.id)).n >= MAX_GUESTS + 1) throw new HttpError(409, 'room_full', 'This room is full.');
      await run("INSERT INTO voice_room_members (meeting_id, user_id, role, created_at) VALUES (?,?,'guest',?)", m.id, u.id, now());
    }
    sendJson(res, 200, await roomView(u.id, m));
  });

  // A token to join the room's audio. Requires this person's explicit consent to agents listening, transcribing and replying.
  r.post('/api/voice-rooms/:id/token', async (req, res, ctx, p) => {
    const u = requireUser(ctx); requireVerified(u);
    await rateLimit(`voice-room-token:${u.id}`, 120, 3600_000);
    const cfg = roomConfig(); if (!cfg.available) throw unavailable(cfg);
    const { m, mem } = await memberRoom(u.id, p.id);
    if (!open_(m)) throw new HttpError(409, 'room_ended', 'This room has ended.');
    if ((await readJson(req)).consent !== true) throw new HttpError(400, 'consent_required', 'Agree that AI agents in this room will listen, transcribe and reply aloud before joining.');
    if (!mem.consent_at) await run('UPDATE voice_room_members SET consent_at = ? WHERE meeting_id = ? AND user_id = ?', now(), m.id, u.id);
    await run('UPDATE voice_room_members SET joined_at = ? WHERE meeting_id = ? AND user_id = ?', now(), m.id, u.id);
    const name = await nameOf(u.id);
    sendJson(res, 200, { url: cfg.url, room: m.room_name, identity: userIdentity(u.id), name,
      token: livekitToken(cfg, { identity: userIdentity(u.id), name, room: m.room_name, metadata: JSON.stringify({ kind: 'person' }) }) });
  });

  r.post('/api/voice-rooms/:id/end', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const { m } = await memberRoom(u.id, p.id);
    if (m.user_id !== u.id) throw new HttpError(403, 'host_only', 'Only the host can end the room.');
    await endMeeting(u, m);
    sendJson(res, 200, await roomView(u.id, await one('SELECT * FROM meetings WHERE id = ?', m.id)));
  });

  r.delete('/api/voice-rooms/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const { m } = await memberRoom(u.id, p.id);
    if (m.user_id === u.id) await run('DELETE FROM meetings WHERE id = ? AND user_id = ?', m.id, u.id);
    else await run('DELETE FROM voice_room_members WHERE meeting_id = ? AND user_id = ?', m.id, u.id);    // a guest leaves the list
    sendJson(res, 200, { ok: true });
  });

  // ---------------------------------------------------------------- voice worker API (x-voice-worker-key)
  // Rooms the worker should be in: open rooms, their room names, agents (with voice) and the people who consented.
  r.get('/api/voice-worker/rooms', async (req, res) => {
    requireWorker(req);
    await (await import('../healthstatus.js')).workerSeen('voice_worker');   // Admin → API Health: "Running" from real polls
    const rooms = await all("SELECT * FROM meetings WHERE kind = 'voice_room' AND ended_at IS NULL AND created_at > ? ORDER BY created_at", now() - ROOM_TTL_MS);
    sendJson(res, 200, { rooms: await Promise.all(rooms.map(async (m) => {
      const rows = (await meetingRows(m.id)).filter((x) => !x.removed_at);
      const names = Object.fromEntries((await all('SELECT id, name FROM agents WHERE user_id = ?', m.user_id)).map((a) => [a.id, a.name]));
      const people = await all('SELECT user_id FROM voice_room_members WHERE meeting_id = ? AND consent_at IS NOT NULL', m.id);
      return { id: m.id, room: m.room_name, title: m.title,
        agents: rows.filter((x) => x.initialized_at).map((x) => ({ agent_id: x.agent_id, identity: `agent:${x.agent_id}`, name: names[x.agent_id] || 'Agent', voice: voiceOf(rows, x.agent_id), muted: !!x.muted })),
        consented: people.map((x) => userIdentity(x.user_id)) };
    })) });
  });

  // The worker reports who is in the room: agents it joined and people it can hear. Drives honest presence in the UI.
  r.post('/api/voice-worker/rooms/:id/presence', async (req, res, ctx, p) => {
    requireWorker(req); const { m } = await workerRoom(p.id);
    const b = await readJson(req); const t = now();
    const agentIds = (Array.isArray(b.agents) ? b.agents : []).map(String).filter((x) => x.startsWith('agent:')).map((x) => x.slice(6));
    for (const aid of agentIds) await run('UPDATE meeting_agents SET in_room_at = ? WHERE meeting_id = ? AND agent_id = ? AND removed_at IS NULL', t, m.id, aid);
    const people = (Array.isArray(b.people) ? b.people : []).map(String).filter((x) => x.startsWith('u:')).map((x) => x.slice(2));
    for (const uid of people) await run('UPDATE voice_room_members SET seen_at = ? WHERE meeting_id = ? AND user_id = ?', t, m.id, uid);
    if (b.speaking !== undefined) {
      const sp = String(b.speaking || '').replace(/^agent:/, '');
      await run("UPDATE meeting_agents SET status = CASE WHEN agent_id = ? THEN 'responding' WHEN status = 'responding' THEN 'ready' ELSE status END, activity = CASE WHEN agent_id = ? THEN 'Speaking in the room' ELSE activity END WHERE meeting_id = ? AND removed_at IS NULL AND status IN ('ready','responding')", sp, sp, m.id);
    }
    sendJson(res, 200, { ok: true, ended: !!m.ended_at });
  });

  // One phrase from one person's own microphone track. The speaker is that person's Approx account (verified by the
  // LiveKit identity the worker heard it on, and only people who consented are accepted). Returns the transcript line
  // and any new shared agent replies for the worker to speak.
  r.post('/api/voice-worker/rooms/:id/heard', async (req, res, ctx, p) => {
    requireWorker(req); const { m, owner } = await workerRoom(p.id);
    if (!open_(m)) throw new HttpError(409, 'room_ended', 'This room has ended.');
    const identity = String(req.headers['x-approx-speaker'] || '');
    if (!identity.startsWith('u:')) throw bad('Unknown speaker identity.');
    const mem = await one('SELECT * FROM voice_room_members WHERE meeting_id = ? AND user_id = ?', m.id, identity.slice(2));
    if (!mem?.consent_at) throw new HttpError(403, 'no_consent', 'That participant has not agreed to be transcribed.');
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!AUDIO_TYPES.has(mime)) throw new HttpError(415, 'unsupported_audio', 'Send the phrase as WAV or WebM audio.');
    const audio = await readBody(req, STT_MAX_BYTES);
    if (audio.length < 1000) throw bad('The phrase is too short.');
    const since = await one('SELECT MAX(created_at) t FROM meeting_messages WHERE meeting_id = ?', m.id);
    const rows = (await meetingRows(m.id)).filter((r) => !r.removed_at);
    const agentNames = (await all('SELECT id, name FROM agents WHERE user_id = ?', m.user_id)).filter((a) => rows.some((r) => r.agent_id === a.id)).map((a) => a.name);
    const speaker = await nameOf(mem.user_id);
    let text;
    try { text = (await transcribe(audio, /wav/.test(mime) ? 'audio/wav' : mime, { names: [...agentNames, speaker] })).text.trim(); } catch (e) {
      if (e instanceof HttpError && e.code === 'no_speech') return sendJson(res, 200, { heard: null, replies: [] });
      throw e;
    }
    if (!text) return sendJson(res, 200, { heard: null, replies: [] });
    const addressed = agentNames.some((n) => namedIn(text, n)) || EVERYONE.test(text);
    const id = await say(m, 'user', text, { speaker_name: speaker, source: 'room', answered_at: addressed ? null : now() });
    if (addressed) await processMeeting(owner, m.id);
    const replies = await all("SELECT id, agent_id, content FROM meeting_messages WHERE meeting_id = ? AND kind = 'agent' AND to_agent_id IS NULL AND created_at > ? ORDER BY created_at, id", m.id, since?.t || 0);
    sendJson(res, 200, { heard: { id, text, speaker, identity, addressed }, replies });
  });

  // New shared agent replies since a message (typed questions from the host's panel are answered there; the worker speaks them).
  r.get('/api/voice-worker/rooms/:id/replies', async (req, res, ctx, p) => {
    requireWorker(req); const { m } = await workerRoom(p.id);
    const after = Number(new URL(req.url, 'http://x').searchParams.get('after') || 0);
    sendJson(res, 200, { now: now(), replies: await all("SELECT id, agent_id, content, created_at FROM meeting_messages WHERE meeting_id = ? AND kind = 'agent' AND to_agent_id IS NULL AND created_at > ? ORDER BY created_at, id LIMIT 20", m.id, after) });
  });

  // An agent reply as speech (WAV) in that agent's voice.
  r.get('/api/voice-worker/rooms/:id/messages/:mmid/speech', async (req, res, ctx, p) => {
    requireWorker(req); const { m } = await workerRoom(p.id);
    const msg = await one("SELECT * FROM meeting_messages WHERE id = ? AND meeting_id = ? AND kind = 'agent' AND to_agent_id IS NULL", p.mmid, m.id);
    if (!msg) throw notFound('Message not found');
    const s = await speak(msg.content, voiceOf(await meetingRows(m.id), msg.agent_id));
    const wav = wavFile(s.pcm, s.sampleRate);
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'cache-control': 'no-store' }); res.end(wav);
  });

  // Tokens for the worker's participants: each agent (publishes its voice) and one visible "Approx transcriber" that
  // subscribes to people's audio, so everyone in the room can see that transcription is running.
  r.post('/api/voice-worker/rooms/:id/tokens', async (req, res, ctx, p) => {
    const cfg = requireWorker(req); const { m } = await workerRoom(p.id);
    if (!open_(m)) throw new HttpError(409, 'room_ended', 'This room has ended.');
    const rows = (await meetingRows(m.id)).filter((r) => !r.removed_at && r.initialized_at);
    const names = Object.fromEntries((await all('SELECT id, name FROM agents WHERE user_id = ?', m.user_id)).map((a) => [a.id, a.name]));
    sendJson(res, 200, { url: cfg.url, room: m.room_name,
      listener: { identity: 'approx:transcriber', name: 'Approx transcriber', token: livekitToken(cfg, { identity: 'approx:transcriber', name: 'Approx transcriber', room: m.room_name, canPublish: false, metadata: JSON.stringify({ kind: 'transcriber' }) }) },
      agents: rows.map((r) => ({ agent_id: r.agent_id, identity: `agent:${r.agent_id}`, name: names[r.agent_id] || 'Agent', voice: voiceOf(rows, r.agent_id),
        token: livekitToken(cfg, { identity: `agent:${r.agent_id}`, name: names[r.agent_id] || 'Agent', room: m.room_name, canSubscribe: false, metadata: JSON.stringify({ kind: 'agent', voice: voiceOf(rows, r.agent_id) }) }) })) });
  });
}
