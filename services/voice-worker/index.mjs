// Approx voice worker (Plan A — Approx Voice Rooms). A long-running service (not serverless) that:
//   • polls the Approx API for open voice rooms (x-voice-worker-key),
//   • joins each room on LiveKit as one visible "Approx transcriber" participant (subscribe-only) plus one participant
//     per agent (publish-only, named after the agent, speaking in that agent's own voice),
//   • listens to each person's OWN microphone track — only people who agreed to transcription — cuts phrases with a
//     voice-activity detector and posts them to the API, which transcribes them with that person's verified name and
//     routes them to the agents,
//   • speaks the agents' shared replies one at a time (floor manager), never over a person; a person speaking
//     interrupts the agent (barge-in),
//   • reports presence (which agents are in the room, who is heard, who is speaking) so the app shows the truth.
// Audio is processed phrase by phrase in memory and never stored. Configuration:
//   APPROX_API_URL (e.g. https://approx-ai.vercel.app), VOICE_WORKER_KEY, optional POLL_MS (default 3000).
import { Room, RoomEvent, AudioSource, AudioStream, AudioFrame, LocalAudioTrack, TrackPublishOptions, TrackSource, TrackKind, dispose } from '@livekit/rtc-node';
import { wavEncode, wavDecode, resample, createVad, createFloor } from './lib.mjs';

const API = (process.env.APPROX_API_URL || '').replace(/\/$/, '');
const KEY = process.env.VOICE_WORKER_KEY || '';
const POLL_MS = Number(process.env.POLL_MS || 3000);
const OUT_RATE = 48000; const IN_RATE = 16000; const FRAME = OUT_RATE / 100;   // 10 ms frames
const log = (...a) => console.log(new Date().toISOString(), ...a);
if (!API || !KEY) { console.error('Set APPROX_API_URL and VOICE_WORKER_KEY.'); process.exit(2); }

async function call(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const r = await fetch(API + path, { method, headers: { 'x-voice-worker-key': KEY, ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? (raw ? body : JSON.stringify(body)) : undefined, signal: AbortSignal.timeout(90_000) });
  if (r.headers.get('content-type')?.includes('audio/')) { if (!r.ok) throw new Error(`HTTP ${r.status}`); return Buffer.from(await r.arrayBuffer()); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error?.message || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return j;
}

class RoomSession {
  constructor(info) { this.id = info.id; this.title = info.title; this.consented = new Set(info.consented); this.agentKey = ''; this.agents = new Map();
    this.vads = new Map(); this.seen = new Set(); this.sendChain = Promise.resolve(); this.closed = false; this.lastReply = -1; this.speaking = null; }

  async start(info) {
    const tk = await call(`/api/voice-worker/rooms/${this.id}/tokens`, { method: 'POST' });
    this.url = tk.url;
    this.listener = new Room();
    this.listener.on(RoomEvent.TrackSubscribed, (track, _pub, p) => { if (track.kind === TrackKind.KIND_AUDIO && p.identity.startsWith('u:')) this.listen(track, p.identity); });
    this.listener.on(RoomEvent.Disconnected, () => { if (!this.closed) { log(this.id, 'listener disconnected; will rejoin'); this.broken = true; } });
    await this.listener.connect(tk.url, tk.listener.token, { autoSubscribe: true, dynacast: false });
    this.floor = createFloor({ play: (item, signal) => this.play(item, signal), humansSpeaking: () => [...this.vads.values()].some((v) => v.speaking),
      onState: ({ speaking }) => { this.speaking = speaking ? `agent:${speaking.agent_id}` : ''; this.report().catch(() => {}); } });
    await this.syncAgents(info, tk);
    // Everything said before the worker joined stays unspoken.
    const r = await call(`/api/voice-worker/rooms/${this.id}/replies?after=0`); for (const x of r.replies) this.seen.add(x.id);
    this.lastReply = r.replies.at(-1)?.created_at || 0;
    log(this.id, `joined "${this.title}" with`, [...this.agents.values()].map((a) => a.name).join(', '));
  }

  async syncAgents(info, tk) {
    const key = info.agents.map((a) => a.agent_id).join(',');
    if (key === this.agentKey) return;
    tk ||= await call(`/api/voice-worker/rooms/${this.id}/tokens`, { method: 'POST' });
    const want = new Map(tk.agents.map((a) => [a.agent_id, a]));
    for (const [id, a] of this.agents) if (!want.has(id)) { await a.room.disconnect().catch(() => {}); this.agents.delete(id); }
    for (const [id, a] of want) {
      if (this.agents.has(id)) continue;
      const room = new Room(); await room.connect(tk.url, a.token, { autoSubscribe: false, dynacast: false });
      const source = new AudioSource(OUT_RATE, 1, 1000);
      const track = LocalAudioTrack.createAudioTrack(`${a.name} voice`, source);
      await room.localParticipant.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
      this.agents.set(id, { ...a, room, source, track });
    }
    this.agentKey = key;
  }

  listen(track, identity) {
    if (this.vads.has(identity)) return;
    const vad = createVad({ rate: IN_RATE }); this.vads.set(identity, vad);
    const stream = new AudioStream(track, { sampleRate: IN_RATE, numChannels: 1 });
    (async () => {
      for await (const frame of stream) {
        if (this.closed) break;
        const phrase = vad.push(frame.data);
        if (vad.speaking && this.floor.speaking) { if (this.floor.bargeIn()) log(this.id, `${identity} interrupted ${this.speaking}`); }
        if (phrase && this.consented.has(identity)) this.send(identity, phrase);
      }
    })().catch((e) => log(this.id, 'track ended', identity, e.message)).finally(() => this.vads.delete(identity));
  }

  send(identity, phrase) {
    this.sendChain = this.sendChain.then(async () => {
      try {
        const r = await call(`/api/voice-worker/rooms/${this.id}/heard`, { method: 'POST', raw: true, body: wavEncode(phrase, IN_RATE), headers: { 'content-type': 'audio/wav', 'x-approx-speaker': identity } });
        if (r.heard) log(this.id, `${r.heard.speaker}: ${r.heard.text}${r.heard.addressed ? ' (addressed)' : ''}`);
        this.queueReplies(r.replies || []);
      } catch (e) { log(this.id, 'heard failed:', e.message); }
    });
  }

  queueReplies(replies) {
    for (const x of replies) {
      this.lastReply = Math.max(this.lastReply, x.created_at || 0);
      if (this.seen.has(x.id)) continue; this.seen.add(x.id);
      if (this.agents.has(x.agent_id)) this.floor.push(x);
    }
  }

  async play(item, signal) {
    const a = this.agents.get(item.agent_id); if (!a) return;
    const wav = await call(`/api/voice-worker/rooms/${this.id}/messages/${item.id}/speech`);
    if (signal.aborted) return;
    const { pcm, rate } = wavDecode(wav); const out = resample(pcm, rate, OUT_RATE);
    const stop = () => a.source.clearQueue(); signal.addEventListener('abort', stop, { once: true });
    try {
      for (let i = 0; i < out.length && !signal.aborted; i += FRAME) {
        const chunk = new Int16Array(FRAME); chunk.set(out.subarray(i, Math.min(out.length, i + FRAME)));
        await a.source.captureFrame(new AudioFrame(chunk, OUT_RATE, 1, FRAME));
      }
      if (!signal.aborted) await Promise.race([a.source.waitForPlayout(), new Promise((r) => signal.addEventListener('abort', r, { once: true }))]);
    } finally { signal.removeEventListener('abort', stop); }
  }

  async report() {
    if (this.closed) return;
    const people = [...this.listener.remoteParticipants.values()].map((p) => p.identity).filter((x) => x.startsWith('u:'));
    const r = await call(`/api/voice-worker/rooms/${this.id}/presence`, { method: 'POST',
      body: { agents: [...this.agents.values()].map((a) => a.identity), people, speaking: this.speaking || '' } });
    if (r.ended) await this.stop();
  }

  async tick(info) {
    this.consented = new Set(info.consented); this.title = info.title;
    await this.syncAgents(info);
    const r = await call(`/api/voice-worker/rooms/${this.id}/replies?after=${this.lastReply}`);   // typed questions answered in the host's panel
    this.queueReplies(r.replies);
    await this.report();
  }

  async stop() {
    if (this.closed) return; this.closed = true;
    this.floor?.close();
    for (const a of this.agents.values()) await a.room.disconnect().catch(() => {});
    await this.listener?.disconnect().catch(() => {});
    log(this.id, 'left');
  }
}

/** Plain-language reason for a failed poll (shown in the log and by --check). */
export function explain(e) {
  if (e.status === 401) return 'The server rejected VOICE_WORKER_KEY (or the server has no VOICE_WORKER_KEY yet). Use exactly the same value as on Vercel.';
  if (e.status === 503 && /maintenance/i.test(e.message)) return 'Approx is in Maintenance Mode; the worker will connect when it ends.';
  if (e.status === 503) return `The server says voice rooms are not available yet: ${e.message}`;
  if (e.status) return `HTTP ${e.status}: ${e.message}`;
  return `Cannot reach ${API} (${e.cause?.code || e.name || 'network error'}). Check APPROX_API_URL and the internet connection.`;
}

const sessions = new Map(); let stopping = false;
async function loop() {
  while (!stopping) {
    try {
      const { rooms } = await call('/api/voice-worker/rooms');
      const open = new Map(rooms.map((x) => [x.id, x]));
      for (const [id, s] of sessions) if (!open.has(id) || s.closed || s.broken) { await s.stop(); sessions.delete(id); }
      for (const [id, info] of open) {
        if (!info.agents.length) continue;                 // agents join once the host's panel has started them
        let s = sessions.get(id);
        if (!s) { s = new RoomSession(info); sessions.set(id, s); try { await s.start(info); } catch (e) { log(id, 'join failed:', e.message); await s.stop(); sessions.delete(id); continue; } }
        await s.tick(info).catch((e) => log(id, 'tick failed:', e.message));
      }
    } catch (e) { log('poll failed:', explain(e)); }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
async function shutdown() { stopping = true; for (const s of sessions.values()) await s.stop(); await dispose(); process.exit(0); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
if (process.argv.includes('--check')) {
  // One poll, a plain answer, an exit code (0 = ready). Joins nothing.
  try { const { rooms } = await call('/api/voice-worker/rooms'); console.log(`OK: ${API} accepted this worker's key. Open voice rooms right now: ${rooms.length}.`); await dispose(); process.exit(0); }
  catch (e) { console.log(`NOT READY: ${explain(e)}`); await dispose().catch(() => {}); process.exit(1); }
}
log(`Approx voice worker → ${API}`);
loop();
