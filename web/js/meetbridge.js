// Option C — Google Meet mode with the audio bridge. The host keeps this Approx tab open and presents it in Google Meet
// with "Also share tab audio": agent replies are played here in each agent's own voice, so the call hears them.
// The tab listens through:
//   • the host's microphone (source "mic"; the speaker is the signed-in host), and, optionally,
//   • the Google Meet tab's audio, shared by the host with the browser's own picker (source "call"; Meet mixes everyone
//     into one stream, so those speakers are labelled Unknown Participant — never guessed).
// Each phrase is cut by a simple voice-activity detector, encoded as 16 kHz mono WAV and sent to the meeting API, which
// transcribes it. Nothing is recorded continuously or stored as audio. Agents are NOT participants in Google Meet.

const RATE = 16000;
const FRAME = 4096;
const MIN_SPEECH_MS = 350;      // shorter blips are ignored
const END_SILENCE_MS = 800;     // a phrase ends after this much quiet
const MAX_PHRASE_MS = 15_000;   // long monologues are cut into phrases

/** Float32 samples at `from` Hz → 16 kHz mono 16-bit WAV bytes. */
export function wavBytes(chunks, from) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const ratio = from / RATE; const out = new Int16Array(Math.floor(total / ratio));
  const all = new Float32Array(total); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio); const b = Math.min(all.length, Math.floor((i + 1) * ratio)); let s = 0;
    for (let j = a; j < b; j++) s += all[j];
    out[i] = Math.max(-1, Math.min(1, s / Math.max(1, b - a))) * 0x7fff;
  }
  const dv = new DataView(new ArrayBuffer(44 + out.length * 2));
  const w = (p, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(p + i, t.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + out.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, RATE, true); dv.setUint32(28, RATE * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, out.length * 2, true);
  for (let i = 0; i < out.length; i++) dv.setInt16(44 + i * 2, out[i], true);
  return new Uint8Array(dv.buffer);
}

/** Voice-activity detection on one stream → onPhrase(wavBytes). Returns { stop, speaking() }. */
function listen(ac, stream, { onPhrase, onLevel, gate = () => 1 }) {
  const src = ac.createMediaStreamSource(stream);
  const proc = ac.createScriptProcessor(FRAME, 1, 1);
  const mute = ac.createGain(); mute.gain.value = 0;              // keep the node running without playing the input
  src.connect(proc); proc.connect(mute); mute.connect(ac.destination);
  const frameMs = (FRAME / ac.sampleRate) * 1000;
  let floor = 0.004; let chunks = []; let voiced = 0; let quiet = 0; let active = false; const pre = [];
  proc.onaudioprocess = (e) => {
    const x = new Float32Array(e.inputBuffer.getChannelData(0));
    let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i];
    const rms = Math.sqrt(s / x.length);
    const thr = Math.max(0.012, floor * 3) * gate();
    onLevel?.(rms, rms > thr);
    if (!active) {
      floor = floor * 0.95 + Math.min(rms, 0.05) * 0.05;
      pre.push(x); if (pre.length > 3) pre.shift();
      if (rms > thr) { active = true; chunks = [...pre]; voiced = frameMs; quiet = 0; }
      return;
    }
    chunks.push(x);
    if (rms > thr) { voiced += frameMs; quiet = 0; } else quiet += frameMs;
    const len = chunks.length * frameMs;
    if (quiet >= END_SILENCE_MS || len >= MAX_PHRASE_MS) {
      const done = chunks; active = false; chunks = []; pre.length = 0;
      if (voiced >= MIN_SPEECH_MS) onPhrase(wavBytes(done, ac.sampleRate));
    }
  };
  return { stop: () => { proc.onaudioprocess = null; try { src.disconnect(); proc.disconnect(); mute.disconnect(); } catch { /* gone */ } }, speaking: () => active };
}

/**
 * The bridge. opts:
 *   send(source, wavBytes) → POST the phrase (returns the panel state);
 *   speech(messageId) → { wav_b64, voice };
 *   onState(info) → UI updates ({ status, listening:{mic,call}, speaking, heard, played, interrupted, error });
 *   media (injectable for tests; defaults to navigator.mediaDevices).
 */
export function createBridge({ send, speech, onState = () => {}, media = navigator.mediaDevices }) {
  let ac = null; const streams = []; const listeners = {}; let running = false;
  const spoken = new Set(); const queue = []; let playing = null; let pump = false; let sendChain = Promise.resolve();
  const info = { status: 'off', listening: { mic: false, call: false }, speaking: null, heard: 0, played: 0, interrupted: 0, error: null };
  const emit = () => onState({ ...info, listening: { ...info.listening } });
  const humanTalking = () => Object.values(listeners).some((l) => l.speaking());

  const phrase = (source) => (bytes) => {
    sendChain = sendChain.then(async () => {
      try { const r = await send(source, bytes); if (r?.heard) { info.heard++; emit(); } } catch (e) { info.error = e.message; emit(); }
    });
  };
  const stopPlayback = (interrupted = false) => {
    if (!playing) return;
    const p = playing; playing = null;
    try { p.src.stop(); } catch { /* ended */ }
    if (interrupted) info.interrupted++;
    info.speaking = null; emit();
  };
  // Barge-in: when the host starts talking while an agent is speaking, the agent stops.
  const level = (_rms, loud) => { if (loud && playing && listeners.mic?.speaking()) stopPlayback(true); };

  async function playNext() {
    if (pump) return; pump = true;
    try {
      while (running && queue.length) {
        while (running && humanTalking()) await new Promise((r) => setTimeout(r, 150));   // wait for a gap
        if (!running) break;
        const m = queue.shift();
        let s; try { s = await speech(m.id); } catch (e) { info.error = `${m.agent_name}: ${e.message}`; emit(); continue; }
        if (!running) break;
        const bytes = Uint8Array.from(atob(s.wav_b64), (c) => c.charCodeAt(0));
        let buf; try { buf = await ac.decodeAudioData(bytes.buffer); } catch { info.error = `${m.agent_name}: the voice audio could not be played.`; emit(); continue; }
        const src = ac.createBufferSource(); src.buffer = buf; src.connect(ac.destination);
        const ended = new Promise((r) => { src.onended = r; });
        playing = { src, id: m.id }; info.speaking = m.agent_name; emit();
        src.start(); await ended;
        if (playing?.src === src) { playing = null; info.played++; info.speaking = null; emit(); }
      }
    } finally { pump = false; }
  }

  const api = {
    get running() { return running; },
    info: () => ({ ...info }),
    /** Start listening to the microphone. withCall: also ask the browser to share the Google Meet tab's audio. */
    async start({ withCall = false, messages = [] } = {}) {
      if (running) return;
      info.error = null;
      if (!media?.getUserMedia) throw new Error('This browser cannot use a microphone here.');
      const AC = window.AudioContext || window.webkitAudioContext;
      ac = new AC(); if (ac.state === 'suspended') await ac.resume().catch(() => {});
      let mic;
      try { mic = await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
      catch (e) { ac.close().catch(() => {}); ac = null; throw new Error(e?.name === 'NotAllowedError' ? 'Microphone permission was denied.' : 'The microphone could not be opened.'); }
      streams.push(mic);
      // While an agent is speaking the mic must clearly rise above the echo-cancelled playback to count as barge-in.
      listeners.mic = listen(ac, mic, { onPhrase: phrase('mic'), onLevel: level, gate: () => (playing ? 2.5 : 1) });
      info.listening.mic = true;
      for (const m of messages) if (m.kind === 'agent') spoken.add(m.id);       // never replay the history
      running = true; info.status = 'listening'; emit();
      if (withCall) await api.addCall().catch((e) => { info.error = e.message; emit(); });
    },
    /** Share the Google Meet tab's audio (the browser asks the host which tab; nothing is captured without that choice). */
    async addCall() {
      if (!running || listeners.call) return;
      if (!media?.getDisplayMedia) throw new Error('This browser cannot share another tab’s audio.');
      const s = await media.getDisplayMedia({ video: true, audio: { echoCancellation: false, suppressLocalAudioPlayback: false }, preferCurrentTab: false, selfBrowserSurface: 'exclude', systemAudio: 'exclude' });
      s.getVideoTracks().forEach((t) => t.stop());                                // only the sound is used
      if (!s.getAudioTracks().length) { s.getTracks().forEach((t) => t.stop()); throw new Error('No audio was shared. Choose the Google Meet tab and turn on "Also share tab audio".'); }
      streams.push(s);
      listeners.call = listen(ac, new MediaStream(s.getAudioTracks()), { onPhrase: phrase('call') });
      s.getAudioTracks()[0].addEventListener('ended', () => { listeners.call?.stop(); delete listeners.call; info.listening.call = false; emit(); });
      info.listening.call = true; emit();
    },
    /** New panel state: queue agent replies (shared conversation only — private replies are never spoken into the call). */
    update(messages) {
      if (!running) return;
      for (const m of messages) {
        if (m.kind !== 'agent' || spoken.has(m.id)) continue;
        spoken.add(m.id);
        if (!m.to_agent_id) queue.push(m);
      }
      playNext();
    },
    stopSpeaking: () => { queue.length = 0; stopPlayback(true); },
    stop() {
      running = false; queue.length = 0; stopPlayback();
      for (const l of Object.values(listeners)) l.stop();
      for (const k of Object.keys(listeners)) delete listeners[k];
      for (const s of streams.splice(0)) s.getTracks().forEach((t) => t.stop());
      ac?.close().catch(() => {}); ac = null;
      info.status = 'off'; info.listening = { mic: false, call: false }; info.speaking = null; emit();
    },
  };
  return api;
}
