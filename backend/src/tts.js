// Text-to-speech on the server: an agent's reply as audio in that agent's own voice. Uses the server's existing model
// key (TTS_KEY, else GAGA_API_KEY / GEMINI_API_KEY) with a speech-output model (TTS_MODEL, then built-in fallbacks).
// VOICE_TTS=espeak uses the local espeak-ng binary instead (development and tests; no network). Keys never reach a client
// and the vendor is never named to users. Returns real audio or throws an HttpError with a clear reason.
import { spawn } from 'node:child_process';
import { HttpError } from './http.js';

const env = (k, d = '') => (process.env[k] || d).trim();
/** Eight distinct prebuilt voices; agents in one room or meeting get different ones, in order. */
export const VOICES = ['Kore', 'Puck', 'Charon', 'Aoede', 'Fenrir', 'Leda', 'Orus', 'Zephyr'];
const ESPEAK = { Kore: 'en-us+f3', Puck: 'en-us+m3', Charon: 'en-gb+m1', Aoede: 'en-gb+f2', Fenrir: 'en-us+m7', Leda: 'en-us+f4', Orus: 'en-gb+m4', Zephyr: 'en-us+f1' };
export const TTS_MAX_CHARS = 1500;

export function ttsBackend() {
  if (env('VOICE_TTS') === 'espeak') return { engine: 'espeak' };
  const key = env('TTS_KEY', env('GAGA_API_KEY', env('GEMINI_API_KEY')));
  if (!key) return null;
  return { engine: 'model', url: env('TTS_URL', 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''), key,
    models: [...new Set([env('TTS_MODEL'), 'gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'].filter(Boolean))] };
}

const reason = (status) => status === 429 ? 'The voice service is at its usage limit right now. Please try again in a minute.'
  : status === 401 || status === 403 ? 'The voice service refused the server credentials.'
    : status === 404 ? 'The configured voice model is not available.' : `The voice service failed (HTTP ${status}).`;

/** Speech text for a reply: markdown and symbols removed, length capped. */
export function speakable(text) {
  return String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]*)`/g, '$1').replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^\s*[-*+]\s+/gm, '').replace(/^#+\s*/gm, '').replace(/[*_~#>|]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, TTS_MAX_CHARS);
}

/** @returns {Promise<{pcm: Buffer, sampleRate: number, voice: string, engine: string}>} 16-bit mono PCM */
export async function speak(text, voice = VOICES[0], { signal } = {}) {
  const be = ttsBackend();
  if (!be) throw new HttpError(503, 'voice_unavailable', 'Agent voices are not configured on this server.');
  const say = speakable(text);
  if (!say) throw new HttpError(400, 'empty_text', 'There is nothing to say.');
  const v = VOICES.includes(voice) ? voice : VOICES[0];
  if (be.engine === 'espeak') return espeak(say, v);
  const errs = [];
  for (const model of be.models) {
    try { return await once(be, model, say, v, signal); } catch (e) {
      errs.push(e);
      if (!(e instanceof HttpError) || !/^(429|404)$/.test(String(e.extra?.upstream_status))) throw e;
    }
  }
  throw errs.find((e) => e.extra?.upstream_status === 429) || errs[errs.length - 1];
}

async function once(be, model, text, voice, signal) {
  const timeout = AbortSignal.timeout(45_000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let r;
  try {
    r = await fetch(`${be.url}/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', signal: sig,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': be.key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } }) });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new HttpError(504, 'speech_timeout', timeout.aborted ? 'The voice service took too long.' : 'Could not reach the voice service.');
  }
  const txt = await r.text();
  if (!r.ok) throw new HttpError(502, 'speech_failed', reason(r.status), { upstream_status: r.status });
  let j; try { j = JSON.parse(txt); } catch { throw new HttpError(502, 'speech_failed', 'The voice service returned an unreadable response.'); }
  const part = (j.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data || p.inline_data?.data);
  const data = part?.inlineData || part?.inline_data;
  if (!data) throw new HttpError(502, 'speech_failed', 'The voice service returned no audio.');
  const rate = Number(String(data.mimeType || data.mime_type || '').match(/rate=(\d+)/)?.[1]) || 24000;
  const pcm = Buffer.from(data.data, 'base64');
  if (pcm.length < 200) throw new HttpError(502, 'speech_failed', 'The voice service returned empty audio.');
  return { pcm, sampleRate: rate, voice, engine: 'model' };
}

function espeak(text, voice) {
  return new Promise((resolve, reject) => {
    const p = spawn('espeak-ng', ['-v', ESPEAK[voice] || 'en-us', '-s', '165', '--stdout', text]);
    const out = []; p.stdout.on('data', (d) => out.push(d));
    p.on('error', () => reject(new HttpError(503, 'voice_unavailable', 'The local voice engine (espeak-ng) is not installed.')));
    p.on('close', (code) => {
      const wav = Buffer.concat(out);
      if (code !== 0 || wav.length < 44) return reject(new HttpError(502, 'speech_failed', 'The local voice engine failed.'));
      // espeak-ng writes a WAV: find the data chunk; its sample rate is in the fmt chunk.
      const rate = wav.readUInt32LE(24); const at = wav.indexOf('data', 12);
      resolve({ pcm: wav.subarray(at + 8), sampleRate: rate, voice, engine: 'espeak' });
    });
  });
}

/** 16-bit mono PCM → WAV file bytes. */
export function wavFile(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
