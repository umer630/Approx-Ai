// Pure parts of the Approx voice worker (unit-tested in test/lib.test.mjs): WAV encode/decode, resampling,
// per-person voice-activity detection and the floor manager (one agent speaks at a time; people always win).

/** 16-bit mono PCM samples → WAV bytes. */
export function wavEncode(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length * 2, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length * 2, 40);
  return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length * 2)]);
}

/** WAV bytes → { pcm: Int16Array (mono), rate }. Accepts 16-bit PCM, mixes channels down. */
export function wavDecode(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV file');
  let off = 12; let fmt = null; let data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4); let size = buf.readUInt32LE(off + 4);
    if (id === 'data' && (size === 0 || size === 0xffffffff || off + 8 + size > buf.length)) size = buf.length - off - 8;   // streamed WAV
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    if (id === 'data') { data = buf.subarray(off + 8, off + 8 + size); break; }
    off += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('WAV without fmt/data');
  if (fmt.bits !== 16) throw new Error(`Unsupported WAV: ${fmt.bits}-bit`);
  const n = Math.floor(data.length / 2 / fmt.channels); const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < fmt.channels; c++) s += data.readInt16LE((i * fmt.channels + c) * 2); pcm[i] = Math.round(s / fmt.channels); }
  return { pcm, rate: fmt.rate };
}

/** Linear resampling of 16-bit mono PCM. */
export function resample(pcm, from, to) {
  if (from === to) return pcm;
  const n = Math.floor(pcm.length * to / from); const out = new Int16Array(n); const r = from / to;
  for (let i = 0; i < n; i++) { const x = i * r; const a = Math.floor(x); const b = Math.min(pcm.length - 1, a + 1); const f = x - a; out[i] = Math.round(pcm[a] * (1 - f) + pcm[b] * f); }
  return out;
}

export const rms = (pcm) => { let s = 0; for (let i = 0; i < pcm.length; i++) { const v = pcm[i] / 32768; s += v * v; } return Math.sqrt(s / Math.max(1, pcm.length)); };

/**
 * Voice-activity detector for one person's track. push(frame Int16Array at `rate`) → a phrase (Int16Array) when one
 * ends, else null. Adaptive noise floor; 300 ms pre-roll; phrases end after `endMs` of quiet or at `maxMs`.
 */
export function createVad({ rate = 16000, minSpeechMs = 300, endMs = 700, maxMs = 15000, minThr = 0.012 } = {}) {
  let floor = 0.004; let active = false; let chunks = []; let voiced = 0; let quiet = 0; let len = 0; const pre = []; let preLen = 0;
  const ms = (n) => (n / rate) * 1000;
  return {
    get speaking() { return active; },
    level: 0,
    push(frame) {
      const level = rms(frame); this.level = level; const thr = Math.max(minThr, floor * 3); const d = ms(frame.length);
      if (!active) {
        floor = floor * 0.95 + Math.min(level, 0.05) * 0.05;
        pre.push(frame); preLen += d; while (preLen > 300 && pre.length > 1) preLen -= ms(pre.shift().length);
        if (level > thr) { active = true; chunks = [...pre]; len = preLen; voiced = d; quiet = 0; }
        return null;
      }
      chunks.push(frame); len += d;
      if (level > thr) { voiced += d; quiet = 0; } else quiet += d;
      if (quiet >= endMs || len >= maxMs) {
        const done = chunks; active = false; chunks = []; pre.length = 0; preLen = 0;
        if (voiced < minSpeechMs) return null;
        const out = new Int16Array(done.reduce((n, c) => n + c.length, 0)); let o = 0; for (const c of done) { out.set(c, o); o += c.length; }
        return out;
      }
      return null;
    },
  };
}

/**
 * Floor manager for one room: agent replies are queued and spoken one at a time, never over a person who is speaking;
 * when a person starts speaking while an agent talks, the agent is interrupted (barge-in) and the rest of the queue waits.
 * play(item, signal) must resolve when the speech finished or was aborted.
 */
export function createFloor({ play, humansSpeaking, onState = () => {}, gapMs = 150 }) {
  const queue = []; let current = null; let running = false; let closed = false; const stats = { spoken: 0, interrupted: 0 };
  async function pump() {
    if (running) return; running = true;
    try {
      while (!closed && queue.length) {
        while (!closed && humansSpeaking()) await new Promise((r) => setTimeout(r, gapMs));
        if (closed) break;
        const item = queue.shift(); const ctrl = new AbortController(); current = { item, ctrl };
        onState({ speaking: item });
        try { await play(item, ctrl.signal); if (!ctrl.signal.aborted) stats.spoken++; } catch { /* a failed reply is skipped */ }
        current = null; onState({ speaking: null });
      }
    } finally { running = false; }
  }
  return {
    stats,
    get speaking() { return current?.item || null; },
    push(item) { if (!closed) { queue.push(item); pump(); } },
    /** A person started speaking: stop the agent that is talking. */
    bargeIn() { if (current && !current.ctrl.signal.aborted) { current.ctrl.abort(); stats.interrupted++; return true; } return false; },
    close() { closed = true; queue.length = 0; current?.ctrl.abort(); },
  };
}
