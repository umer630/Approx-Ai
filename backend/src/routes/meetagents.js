// Multi-agent meeting panel (Option C — Google Meet mode). The person keeps Google Meet open in one tab and the Approx
// meeting panel in another. Several of their agents take part in the panel, each with its own identity, role, status and
// controls, in one shared conversation (plus private messages to a single agent). With the audio bridge, the panel tab
// also listens (the host's microphone → speaker = the host; the shared Meet tab → speaker unknown, because Meet mixes
// everyone's audio) and speaks agent replies in each agent's own voice; the host presents that tab in Meet with tab
// audio, so the call hears them. The agents are NOT participants in Google Meet and the panel never claims they are.
import { one, all, run, now } from '../db.js';
import { readJson, readBody, sendJson, bad, notFound, newId, str, HttpError } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';
import { complete } from '../engine.js';
import { agentSystem, preferredModel, logAction } from '../agents.js';
import { transcribe, sttBackend, STT_MAX_BYTES, AUDIO_TYPES } from '../stt.js';
import { speak, ttsBackend, VOICES, wavFile } from '../tts.js';
import { botView, botInCall, BOT_NAME } from './meetbot.js';

const J = (x, d) => { try { return typeof x === 'string' ? JSON.parse(x) : x ?? d; } catch { return d; } };
export const MAX_AGENTS = 8;
export const UNKNOWN_SPEAKER = 'Unknown Participant';
const ACTIVE = ['initializing', 'ready', 'processing', 'waiting', 'responding'];
const SIM = /\[Development simulator/;
const BRIDGE_ACTIVE_MS = 120_000;
const BUDGET_MS = 48_000;                 // stay inside one serverless request; the panel resumes anything left
export const NOT_IN_MEET = 'Not supported: your agents work in the Approx meeting panel beside the call. They are not participants in Google Meet.';
export const NO_LIVE_AUDIO = 'Off: start the audio bridge to talk with your agents by voice through your Approx tab.';
export const BRIDGE_AUDIO = 'On, through the audio bridge: agents are heard through the Approx tab you present in Meet, and the tab listens to your microphone and the shared call audio.';
// Voice rooms (Plan A): the agents are real participants in the Approx voice room (LiveKit), joined by the voice worker.
export const ROOM_PRESENCE_MS = 30_000;
export const isRoom = (m) => m?.kind === 'voice_room';
const IN_ROOM = 'In the voice room: the voice worker joined this agent as a participant, so it hears people and speaks in its own voice.';
const NOT_IN_ROOM = 'Not in the voice room right now: the voice worker has not joined this agent (it joins within a few seconds when the voice service is running).';
const IN_MEET = 'In the Google Meet call through the Approx Meet agent (one visible participant named "Approx (AI agents)"): it reads live captions and posts this agent\'s replies in the Meet chat.';
const ROOM_LIMITS = 'This is an Approx voice room. Agents join it as participants through the Approx voice service; each person is heard on their own microphone and identified by their Approx account. It is not a Google Meet call.';
// Strictly increasing timestamps for rows written by this instance, so creation order is kept even within one millisecond.
let lastTick = 0;
const tick = () => (lastTick = Math.max(now(), lastTick + 1));
const retryMs = () => Number(process.env.MEETING_RETRY_MS || 1500);
const esc = (x) => x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const namedIn = (text, name) => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(name)}([^\\p{L}\\p{N}]|$)`, 'u').test(String(text).toLowerCase());
const EVERYONE = /\b(everyone|everybody|all of you|each of you|you all|team|approx)\b/i;
const voiceOf = (rows, agentId) => VOICES[Math.max(0, rows.findIndex((r) => r.agent_id === agentId)) % VOICES.length];

export async function ownMeeting(uid, id) {
  const m = await one('SELECT * FROM meetings WHERE id = ? AND user_id = ?', id, uid);
  if (!m) throw notFound('Meeting not found');
  return m;
}
const meetingRows = (mid) => all('SELECT * FROM meeting_agents WHERE meeting_id = ? ORDER BY created_at, id', mid);
const setMa = (id, f) => { const k = Object.keys(f); return run(`UPDATE meeting_agents SET ${k.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...k.map((c) => f[c]), now(), id); };
const say = async (m, kind, content, x = {}) => {
  const id = newId('mmsg_');
  await run('INSERT INTO meeting_messages (id,meeting_id,user_id,kind,agent_id,to_agent_id,content,model,speaker_name,source,answered_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    id, m.id, m.user_id, kind, x.agent_id || null, x.to_agent_id || null, String(content).slice(0, 8000), x.model || null, x.speaker_name || null, x.source || null,
    x.answered_at ?? null, x.at || tick());
  return id;
};
const roleFor = (a) => String(a.purpose || '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Meeting assistant';

/** Why an agent cannot take part (null when it can). */
function unusable(a) {
  if (!a) return 'Agent not found';
  if (a.disabled) return 'Turned off';
  if (!['ready', 'needs_attention'].includes(a.status)) return 'Not prepared yet';
  if (J(a.permissions, {}).meetings === 'off') return 'Not allowed in meetings';
  return null;
}

// ---------------------------------------------------------------- views
function maView(ma, a, m, { bridge = false, voice = null } = {}) {
  const live = ACTIVE.includes(ma.status) && !ma.removed_at && !m.ended_at;
  const inRoom = isRoom(m) && live && !!ma.in_room_at && now() - ma.in_room_at < ROOM_PRESENCE_MS;
  return {
    id: ma.id, agent_id: ma.agent_id, name: a?.name || 'Agent', icon: a?.icon || 'bot', type: a?.type || null, role: ma.role,
    status: ma.removed_at ? 'unavailable' : ma.status, activity: ma.activity, error: ma.error, voice,
    muted: !!ma.muted, replies_enabled: !!ma.replies_enabled, removed: !!ma.removed_at, initialized_at: ma.initialized_at,
    capabilities: {
      initialized: { ok: !!ma.initialized_at && !ma.removed_at, note: ma.initialized_at ? 'Started with its own instructions and role' : 'Not started yet' },
      side_panel: { ok: live, note: live ? 'Taking part in this meeting panel' : 'Not taking part right now' },
      transcript: { ok: m.transcript_status === 'available', note: m.transcript_status === 'available' ? 'Google Meet transcript available' : 'Google Meet provides a transcript only after the meeting, if transcription was on' },
      ...(isRoom(m) ? {
        joined_voice_room: inRoom ? { ok: true, note: IN_ROOM } : { ok: false, note: NOT_IN_ROOM },
        live_audio: inRoom ? { ok: true, note: IN_ROOM } : { ok: false, note: NOT_IN_ROOM },
      } : {
        joined_google_meet: botInCall(m) ? { ok: true, note: IN_MEET } : { ok: false, note: NOT_IN_MEET },
        live_audio: bridge && live ? { ok: true, note: BRIDGE_AUDIO } : { ok: false, note: NO_LIVE_AUDIO },
      }),
    },
  };
}

export async function panelView(u, m) {
  const rows = await meetingRows(m.id);
  const agents = Object.fromEntries((await all('SELECT * FROM agents WHERE user_id = ?', u.id)).map((a) => [a.id, a]));
  const msgs = await all('SELECT * FROM meeting_messages WHERE meeting_id = ? ORDER BY created_at, id LIMIT 500', m.id);
  const lastHeard = Math.max(0, ...msgs.filter((x) => x.source === 'mic' || x.source === 'call').map((x) => x.created_at));
  const bridge = !m.ended_at && now() - lastHeard < BRIDGE_ACTIVE_MS;
  const inMeeting = new Set(rows.filter((r) => !r.removed_at).map((r) => r.agent_id));
  return {
    meeting: { id: m.id, kind: m.kind || 'google_meet', title: m.title, meet_url: isRoom(m) ? null : m.meet_url, meeting_code: isRoom(m) ? null : m.meeting_code, status: m.status, notes: m.notes || null, ended_at: m.ended_at || null },
    agents: rows.map((r) => maView(r, agents[r.agent_id], m, { bridge, voice: voiceOf(rows, r.agent_id) })),
    messages: msgs.map((x) => ({ id: x.id, kind: x.kind, agent_id: x.agent_id, agent_name: x.agent_id ? agents[x.agent_id]?.name || 'Agent' : null,
      to_agent_id: x.to_agent_id, content: x.content, model: x.model, speaker_name: x.speaker_name, source: x.source, answered_at: x.answered_at, created_at: x.created_at })),
    pending: !m.ended_at && msgs.some((x) => x.kind === 'user' && !x.answered_at),
    can_add: Object.values(agents).filter((a) => !inMeeting.has(a.id)).map((a) => {
      const why = unusable(a);
      return { id: a.id, name: a.name, type: a.type, reason: why, needs_permission: why === 'Not allowed in meetings' };
    }),
    bridge: isRoom(m) ? { available: false, listening: false, voices: !!ttsBackend(), active: false, room: true }
      : { available: !!sttBackend() && !!ttsBackend(), listening: !!sttBackend(), voices: !!ttsBackend(), active: bridge },
    bot: isRoom(m) ? null : botView(m),
    limits: isRoom(m) ? { joined_google_meet: ROOM_LIMITS, live_audio: ROOM_LIMITS }
      : { joined_google_meet: botInCall(m) ? IN_MEET : `${NOT_IN_MEET} To bring them into the call, ask the Approx Meet agent to join (it appears as "${BOT_NAME}").`, live_audio: 'Live audio works only through the audio bridge in this Approx tab (your microphone and the Meet tab you share). Approx cannot hear a Google Meet call by itself.' },
  };
}

// ---------------------------------------------------------------- model calls
/** One reply from an agent's own model setup, retried twice on a busy / failing provider. Throws on a simulator answer. */
export async function agentModel(u, a, system, text) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const out = await complete({ user: u, chat: null, text, requestedModel: await preferredModel(u.id), requestedMode: 'medium', source: 'agent',
        requestId: newId('req_'), history: [], skipMemoryCapture: true, systemExtra: `${agentSystem(a)}\n\n${system}`, signal: AbortSignal.timeout(40_000) });
      if (SIM.test(out.text)) throw new HttpError(503, 'no_real_model', 'No real model answered (development simulator).');
      if (!String(out.text || '').trim()) throw new HttpError(502, 'empty_reply', 'The model returned an empty reply.');
      return { text: String(out.text).trim(), model: out.route?.model?.name || null };
    } catch (e) {
      last = e;
      const st = e.status || e.extra?.upstream_status;
      if (!(st === 429 || st >= 500) || e.code === 'no_real_model') break;
      await new Promise((r) => setTimeout(r, retryMs() * (attempt + 1)));
    }
  }
  throw last;
}

function meetingRules(a, role, peers, m, live = false) {
  if (isRoom(m)) return roomRules(a, role, peers, m);
  return `MEETING CONTEXT\nYou are ${a.name}, taking part in the Approx meeting panel for "${m.title}" (Google Meet ${m.meeting_code}). Your role in this meeting: ${role}.\n` +
    (peers.length ? `Other Approx agents in this panel: ${peers.map((p) => `${p.name} (${p.role})`).join('; ')}. Each of you has a different role; never answer on their behalf.\n`
      : 'You are the only Approx agent in this panel.\n') +
    'HOW TO TAKE PART\n' +
    (live
      ? '- The host is running the Approx audio bridge: lines marked "(said aloud)" or "(heard in the call)" were transcribed from live speech, and your reply is spoken aloud in your own voice through the host\'s shared Approx tab, so the call hears it. Keep it short and natural to say aloud: 1–3 sentences, no lists, no symbols. You did not join Google Meet as a participant; say so only if asked. A speaker labelled Unknown Participant could not be identified from the call audio: never guess who it was.\n'
      : '- You work in a text panel beside the Google Meet call. You are not in the call: you cannot hear or speak audio and you did not join Google Meet. Mention this only when it matters (for example, if asked what was said in the call).\n') +
    '- Answer from your role, concisely. Add something new; do not repeat what another agent already said.\n' +
    '- If the latest message is not for you and you have nothing useful to add from your role, reply with exactly PASS.';
}

function roomRules(a, role, peers, m) {
  return `MEETING CONTEXT\nYou are ${a.name}, a participant in the Approx voice room "${m.title}". Your role in this meeting: ${role}.\n` +
    (peers.length ? `Other Approx agents in this room: ${peers.map((p) => `${p.name} (${p.role})`).join('; ')}. Each of you has a different role; never answer on their behalf.\n`
      : 'You are the only Approx agent in this room.\n') +
    'HOW TO TAKE PART\n' +
    '- People talk in the room by voice. Lines marked "(said in the room)" were transcribed from that person\'s own microphone; the name is their Approx account name. Lines from "User" were typed by the host.\n' +
    '- Your reply is spoken aloud in your own voice in the room. Keep it short and natural to say aloud: 1–3 sentences, no lists, no symbols. Someone may interrupt you; that is fine.\n' +
    '- Answer from your role, concisely. Add something new; do not repeat what another agent already said.\n' +
    '- If the latest message is not for you and you have nothing useful to add from your role, reply with exactly PASS.';
}

function transcriptOf(msgs, names, { directFor = null } = {}) {
  return msgs.filter((x) => !x.to_agent_id || directFor === '*' || x.to_agent_id === directFor || (x.kind === 'agent' && x.agent_id === directFor))
    .map((x) => {
      const who = x.kind === 'user'
        ? (x.source === 'mic' ? `${x.speaker_name || 'Host'} (said aloud)` : x.source === 'call' ? `${x.speaker_name || UNKNOWN_SPEAKER} (heard in the call)`
          : x.source === 'room' ? `${x.speaker_name || 'Participant'} (said in the room)`
          : x.source === 'meet_caption' ? `${x.speaker_name || UNKNOWN_SPEAKER} (Meet live caption)` : 'User')
        : x.kind === 'system' ? 'Panel' : names[x.agent_id] || 'Agent';
      return `${who}${x.to_agent_id ? ' [private]' : ''}: ${x.content}`;
    }).join('\n').slice(-16_000);
}

// ---------------------------------------------------------------- lifecycle
/** Adds agents to a meeting (new rows, or re-adds a removed one). Returns the rows. */
export async function addAgents(u, m, ids) {
  if (!Array.isArray(ids) || !ids.length) throw bad('Choose at least one agent.');
  const uniq = [...new Set(ids.map(String))];
  const rows = await meetingRows(m.id);
  const present = rows.filter((r) => !r.removed_at);
  if (present.length + uniq.filter((id) => !present.some((r) => r.agent_id === id)).length > MAX_AGENTS) throw bad(`A meeting can have at most ${MAX_AGENTS} agents.`);
  for (const id of uniq) {
    const a = await one('SELECT * FROM agents WHERE id = ? AND user_id = ?', id, u.id);
    const why = unusable(a);
    if (why === 'Agent not found') throw notFound('Agent not found');
    if (why) throw new HttpError(409, 'agent_unavailable', `${a.name}: ${why}.`);
    const old = rows.find((r) => r.agent_id === id);
    if (old && !old.removed_at) continue;
    if (old) await setMa(old.id, { removed_at: null, status: 'initializing', activity: 'Starting', error: null, initialized_at: null, lock_until: 0 });
    else await run('INSERT INTO meeting_agents (id,meeting_id,user_id,agent_id,role,status,activity,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      newId('mag_'), m.id, u.id, id, roleFor(a), 'initializing', 'Starting', tick(), now());
    await logAction(id, u.id, 'meeting.joined_panel', { meeting: m.id });
  }
  return meetingRows(m.id);
}

/** Starts one agent: a real model call that introduces it from its role. Each agent starts on its own. */
async function initAgent(u, m, ma) {
  const lock = await run('UPDATE meeting_agents SET lock_until = ? WHERE id = ? AND lock_until < ? AND removed_at IS NULL', now() + 60_000, ma.id, now());
  if (!lock.changes) return;
  const a = await one('SELECT * FROM agents WHERE id = ?', ma.agent_id);
  const why = unusable(a);
  if (why) { await setMa(ma.id, { status: 'unavailable', activity: why, error: `${a?.name || 'This agent'}: ${why}.`, lock_until: 0 }); return; }
  await setMa(ma.id, { status: 'initializing', activity: 'Starting', error: null });
  try {
    const peers = (await meetingRows(m.id)).filter((r) => r.id !== ma.id && !r.removed_at);
    const names = Object.fromEntries((await all('SELECT id, name FROM agents WHERE user_id = ?', u.id)).map((x) => [x.id, x.name]));
    const r = await agentModel(u, a, meetingRules(a, ma.role, peers.map((p) => ({ name: names[p.agent_id], role: p.role })), m),
      `The meeting is starting. Introduce yourself to the host in one short sentence: who you are and what you will do in this meeting from your role.`);
    await say(m, 'agent', r.text, { agent_id: a.id, model: r.model, answered_at: now() });
    await setMa(ma.id, { status: 'ready', activity: 'Listening', initialized_at: now(), lock_until: 0 });
  } catch (e) {
    await setMa(ma.id, { status: 'error', activity: 'Could not start', error: e.message || 'Could not start', lock_until: 0 });
  }
}

async function pickResponders(u, msg, cands, names) {
  if (msg.to_agent_id) return cands.filter((c) => c.agent_id === msg.to_agent_id);
  const shared = cands.filter((c) => !c.muted);
  const named = shared.filter((c) => namedIn(msg.content, names[c.agent_id] || ''));
  if (named.length) return named;
  if (cands.some((c) => c.muted && namedIn(msg.content, names[c.agent_id] || ''))) return [];   // only a muted agent was named
  if (EVERYONE.test(msg.content)) return shared;
  if (shared.length <= 1) return shared;
  if (msg.source) return [];                              // heard speech that names nobody: context only
  try {
    const roster = shared.map((c) => `- ${names[c.agent_id]}: ${c.role}`).join('\n');
    const out = await complete({ user: u, chat: null, requestedModel: await preferredModel(u.id), requestedMode: 'low', source: 'agent', requestId: newId('req_'), history: [], skipMemoryCapture: true,
      systemExtra: 'MEETING_ROUTER_JSON. Pick which agents should answer the user\'s message in a meeting panel, from their roles. Respond with ONLY a JSON object {"agents": [names]} — usually one agent, at most three.',
      text: `Agents:\n${roster}\n\nMessage from the user:\n${msg.content}`, signal: AbortSignal.timeout(15_000) });
    const picked = (J(String(out.text).match(/\{[\s\S]*\}/)?.[0], {}).agents || []).map((n) => String(n).toLowerCase());
    const sel = shared.filter((c) => picked.includes(String(names[c.agent_id]).toLowerCase()));
    if (sel.length) return sel.slice(0, 3);
  } catch { /* fall through */ }
  return [shared[0]];
}

/** Answers every unanswered user message, oldest first. One runner per meeting (a lease on the meeting row). */
export async function processMeeting(u, mid) {
  const t0 = Date.now();
  const lease = await run('UPDATE meetings SET panel_lock = ? WHERE id = ? AND panel_lock < ?', now() + BUDGET_MS + 15_000, mid, now());
  if (!lease.changes) return false;
  try {
    while (Date.now() - t0 < BUDGET_MS) {
      const m = await one('SELECT * FROM meetings WHERE id = ?', mid);
      if (m.ended_at) break;
      const msg = await one("SELECT * FROM meeting_messages WHERE meeting_id = ? AND kind = 'user' AND answered_at IS NULL ORDER BY created_at, id LIMIT 1", mid);
      if (!msg) break;
      const rows = await meetingRows(mid);
      const names = Object.fromEntries((await all('SELECT id, name FROM agents WHERE user_id = ?', u.id)).map((x) => [x.id, x.name]));
      const cands = rows.filter((r) => !r.removed_at && r.initialized_at && r.replies_enabled && ['ready', 'processing', 'waiting', 'responding'].includes(r.status));
      const responders = await pickResponders(u, msg, cands, names);
      if (!responders.length) {
        if (!msg.source) {
          const mutedNamed = rows.filter((r) => !r.removed_at && r.muted && namedIn(msg.content, names[r.agent_id] || '')).map((r) => names[r.agent_id]);
          const why = msg.to_agent_id ? `${names[msg.to_agent_id] || 'That agent'} is not taking replies right now.`
            : mutedNamed.length ? `${mutedNamed.join(' and ')} ${mutedNamed.length > 1 ? 'are' : 'is'} muted, so nobody answered in the shared conversation.`
              : 'No agent is taking replies right now (all are muted, turned off, or not started).';
          await say(m, 'system', why, { answered_at: now() });
        }
        await run('UPDATE meeting_messages SET answered_at = ? WHERE id = ?', now(), msg.id);
        continue;
      }
      for (const c of responders) if (c !== responders[0]) await setMa(c.id, { status: 'waiting', activity: 'Waiting its turn' });
      for (const c of rows.filter((r) => cands.includes(r) && !responders.includes(r))) await setMa(c.id, { activity: 'Listening (not needed for this message)' });
      for (const c of responders) {
        const a = await one('SELECT * FROM agents WHERE id = ?', c.agent_id);
        if (unusable(a)) { await setMa(c.id, { status: 'unavailable', activity: unusable(a), error: `${a?.name || 'Agent'}: ${unusable(a)}.` }); continue; }
        await setMa(c.id, { status: 'responding', activity: 'Responding', error: null });
        try {
          const history = await all('SELECT * FROM meeting_messages WHERE meeting_id = ? ORDER BY created_at, id', mid);
          const peers = rows.filter((r) => r.id !== c.id && !r.removed_at).map((r) => ({ name: names[r.agent_id], role: r.role }));
          const addressed = msg.to_agent_id || namedIn(msg.content, a.name);
          const ask = msg.to_agent_id ? `The user wrote to you privately. Reply to them directly as ${a.name}.`
            : msg.source ? `${msg.speaker_name || UNKNOWN_SPEAKER} just said this aloud in the ${isRoom(m) ? 'room' : 'meeting'}${addressed ? ' and addressed you by name — answer it; do not reply PASS' : ''}. Reply now as ${a.name}, from your role, in words meant to be spoken. If another agent already covered it and you have nothing new, reply PASS.`
              : `Reply now as ${a.name}, from your role, to the user's latest message.${addressed ? ' The user addressed you by name — answer it; do not reply PASS.' : ' If another agent already covered it and you have nothing new, reply PASS.'}`;
          const r = await agentModel(u, a, meetingRules(a, c.role, peers, m, !!msg.source),
            `Conversation in the meeting panel so far:\n${transcriptOf(history, names, { directFor: msg.to_agent_id ? a.id : null })}\n\n${ask}`);
          if (/^PASS\b/i.test(r.text) && !addressed) await setMa(c.id, { status: 'ready', activity: 'Listening (had nothing new to add)' });
          else {
            await say(m, 'agent', r.text.replace(/^PASS\b\s*/i, '') || r.text, { agent_id: a.id, to_agent_id: msg.to_agent_id || null, model: r.model, answered_at: now() });
            await setMa(c.id, { status: 'ready', activity: 'Listening' });
          }
        } catch (e) {
          await setMa(c.id, { status: 'error', activity: 'Reply failed', error: e.message || 'Reply failed' });
        }
      }
      await run('UPDATE meeting_messages SET answered_at = ? WHERE id = ?', now(), msg.id);
    }
  } finally {
    await run('UPDATE meetings SET panel_lock = 0 WHERE id = ?', mid);
  }
  return true;
}

// ---------------------------------------------------------------- operations
const OPS = {
  panel: async (u, m) => panelView(u, m),
  message: async (u, m, p, req) => {
    requireVerified(u);
    await rateLimit(`meet-panel-msg:${u.id}`, 300, 3600_000);
    if (m.ended_at) throw new HttpError(409, 'meeting_ended', 'This meeting has ended.');
    const b = await readJson(req);
    const content = str(b.content, 'content', { min: 1, max: 4000 });
    let to = null;
    if (b.to_agent_id) {
      const ma = await one('SELECT * FROM meeting_agents WHERE meeting_id = ? AND agent_id = ? AND removed_at IS NULL', m.id, String(b.to_agent_id));
      if (!ma) throw notFound('That agent is not in this meeting.');
      to = ma.agent_id;
    }
    await say(m, 'user', content, { to_agent_id: to });
    await processMeeting(u, m.id);
    return panelView(u, await ownMeeting(u.id, m.id));
  },
  process: async (u, m) => { if (!m.ended_at) await processMeeting(u, m.id); return panelView(u, await ownMeeting(u.id, m.id)); },
  addAgents: async (u, m, p, req) => {
    requireVerified(u);
    if (m.ended_at) throw new HttpError(409, 'meeting_ended', 'This meeting has ended.');
    const b = await readJson(req);
    await addAgents(u, m, b.agent_ids || [b.agent_id]);
    return panelView(u, m);
  },
  initialize: async (u, m, p) => {
    requireVerified(u);
    if (m.ended_at) throw new HttpError(409, 'meeting_ended', 'This meeting has ended.');
    const ma = await one('SELECT * FROM meeting_agents WHERE id = ? AND meeting_id = ?', p.maid, m.id);
    if (!ma || ma.removed_at) throw notFound('Agent not in this meeting');
    if (ma.initialized_at && ma.status === 'error') await setMa(ma.id, { lock_until: 0 });   // reconnect after an error
    await initAgent(u, m, await one('SELECT * FROM meeting_agents WHERE id = ?', ma.id));
    return panelView(u, m);
  },
  patchAgent: async (u, m, p, req) => {
    const ma = await one('SELECT * FROM meeting_agents WHERE id = ? AND meeting_id = ?', p.maid, m.id);
    if (!ma || ma.removed_at) throw notFound('Agent not in this meeting');
    const b = await readJson(req); const f = {};
    if (b.muted !== undefined) f.muted = b.muted ? 1 : 0;
    if (b.replies_enabled !== undefined) f.replies_enabled = b.replies_enabled ? 1 : 0;
    if (b.role !== undefined) f.role = str(b.role, 'role', { min: 1, max: 200 });
    if (!Object.keys(f).length) throw bad('Nothing to change.');
    await setMa(ma.id, f);
    return panelView(u, m);
  },
  removeAgent: async (u, m, p) => {
    const ma = await one('SELECT * FROM meeting_agents WHERE id = ? AND meeting_id = ?', p.maid, m.id);
    if (!ma || ma.removed_at) throw notFound('Agent not in this meeting');
    await setMa(ma.id, { removed_at: now(), status: 'unavailable', activity: 'Removed from the meeting', lock_until: 0 });
    const a = await one('SELECT name FROM agents WHERE id = ?', ma.agent_id);
    await say(m, 'system', `${a?.name || 'The agent'} was removed from the meeting.`, { answered_at: now() });
    return panelView(u, m);
  },
  end: async (u, m0) => {
    let m = m0;
    if (!m.ended_at) {
      await run("UPDATE meetings SET ended_at = ?, status = CASE WHEN status IN ('linked','assisting','paused') THEN 'ended' ELSE status END, updated_at = ? WHERE id = ?", now(), now(), m.id);
      await run("UPDATE meeting_agents SET status = 'unavailable', activity = 'Meeting ended', lock_until = 0, updated_at = ? WHERE meeting_id = ? AND removed_at IS NULL", now(), m.id);
      const msgs = await all("SELECT * FROM meeting_messages WHERE meeting_id = ? AND kind IN ('user','agent') ORDER BY created_at, id", m.id);
      const names = Object.fromEntries((await all('SELECT id, name FROM agents WHERE user_id = ?', u.id)).map((a) => [a.id, a.name]));
      if (msgs.some((x) => x.kind === 'user')) {
        try {
          const out = await complete({ user: u, chat: null, requestedModel: await preferredModel(u.id), requestedMode: 'medium', source: 'agent', requestId: newId('req_'), history: [], skipMemoryCapture: true,
            systemExtra: 'MEETING_PANEL_NOTES. Write concise meeting notes from the Approx meeting panel conversation below: a two-sentence summary, then "Decisions:" and "Action items:" as short lists (write "None" when there are none). Use only what the conversation says.',
            text: transcriptOf(msgs, names, { directFor: '*' }).slice(-20_000), signal: AbortSignal.timeout(30_000) });
          if (out.text && !SIM.test(out.text)) await run('UPDATE meetings SET notes = ? WHERE id = ?', String(out.text).slice(0, 8000), m.id);
        } catch { /* the conversation itself is saved either way */ }
      }
      m = await ownMeeting(u.id, m.id);
      await say(m, 'system', 'The meeting was ended. The conversation and notes are saved here.', { answered_at: now() });
    }
    return panelView(u, await ownMeeting(u.id, m.id));
  },
  // Audio bridge: one spoken phrase (WAV/WebM). Header x-approx-source: mic (the host's microphone; speaker = the host's
  // own profile name) or call (the Meet tab the host shared; speaker unknown — Meet mixes everyone into one stream).
  // Agents answer only when the phrase names one of them, or says "everyone"; other speech is kept as context.
  heard: async (u, m, p, req) => {
    requireVerified(u);
    await rateLimit(`meet-heard:${u.id}`, 900, 3600_000);
    if (m.ended_at) throw new HttpError(409, 'meeting_ended', 'This meeting has ended.');
    if (isRoom(m)) throw new HttpError(409, 'voice_room', 'Voice rooms hear people through the voice service, not the audio bridge.');
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!AUDIO_TYPES.has(mime)) throw new HttpError(415, 'unsupported_audio', 'Send the phrase as WAV or WebM audio.');
    const source = req.headers['x-approx-source'] === 'call' ? 'call' : 'mic';
    const audio = await readBody(req, STT_MAX_BYTES);
    if (audio.length < 1000) throw bad('The phrase is too short.');
    const rows = (await meetingRows(m.id)).filter((r) => !r.removed_at);
    const names = (await all('SELECT id, name FROM agents WHERE user_id = ?', u.id)).filter((a) => rows.some((r) => r.agent_id === a.id)).map((a) => a.name);
    const host = (await one('SELECT display_name FROM profiles WHERE user_id = ?', u.id))?.display_name?.trim() || null;
    let text;
    try { text = (await transcribe(audio, /wav/.test(mime) ? 'audio/wav' : mime, { names: [...names, host].filter(Boolean) })).text.trim(); } catch (e) {
      if (e instanceof HttpError && e.code === 'no_speech') return { heard: null, ...(await panelView(u, m)) };
      throw e;
    }
    if (!text) return { heard: null, ...(await panelView(u, m)) };
    const speaker = source === 'mic' ? (host || 'Host') : UNKNOWN_SPEAKER;
    const addressed = names.some((n) => namedIn(text, n)) || EVERYONE.test(text);
    const id = await say(m, 'user', text, { speaker_name: speaker, source, answered_at: addressed ? null : now() });
    if (addressed) await processMeeting(u, m.id);
    return { heard: { id, text, speaker, verified: source === 'mic' && !!host, source, addressed }, ...(await panelView(u, await ownMeeting(u.id, m.id))) };
  },
  // One agent message as speech in that agent's own voice: a WAV the Approx tab plays (the call hears it via the shared tab).
  speech: async (u, m, p) => {
    await rateLimit(`meet-speech:${u.id}`, 600, 3600_000);
    const msg = await one("SELECT * FROM meeting_messages WHERE id = ? AND meeting_id = ? AND kind = 'agent'", p.mmid, m.id);
    if (!msg) throw notFound('Message not found');
    const voice = voiceOf(await meetingRows(m.id), msg.agent_id);
    const s = await speak(msg.content, voice);
    return { message_id: msg.id, agent_id: msg.agent_id, voice, engine: s.engine, sample_rate: s.sampleRate, wav_b64: wavFile(s.pcm, s.sampleRate).toString('base64') };
  },
};
const ROUTES = [['get', '/panel', 'panel', 200], ['post', '/messages', 'message', 200], ['post', '/process', 'process', 200], ['post', '/agents', 'addAgents', 201],
  ['post', '/agents/:maid/initialize', 'initialize', 200], ['patch', '/agents/:maid', 'patchAgent', 200], ['delete', '/agents/:maid', 'removeAgent', 200],
  ['post', '/end', 'end', 200], ['post', '/heard', 'heard', 200], ['get', '/messages/:mmid/speech', 'speech', 200]];

export function registerMeetAgentRoutes(r) {
  for (const [verb, sub, op, code] of ROUTES) {
    r[verb](`/api/meetings/:id${sub}`, async (req, res, ctx, p) => {
      const u = requireUser(ctx);
      sendJson(res, code, await OPS[op](u, await ownMeeting(u.id, p.id), p, req));
    });
  }
}

// Shared with voice rooms (routes/voicerooms.js): same agents, conversation, routing, voices and notes.
export { say, meetingRows, voiceOf, EVERYONE };
export const endMeeting = (u, m) => OPS.end(u, m);
