// Speech-to-text on the server. The recording is sent with the server's existing model key (GAGA_API_KEY /
// GEMINI_API_KEY, or STT_KEY) to a model with audio input (STT_MODEL, then built-in fallbacks). Keys never reach a client
// and the vendor is never named to users. Returns the real transcript or throws an HttpError with a clear reason —
// never invented text.
import { HttpError } from './http.js';
import { upstreamDetail } from './videogen.js';

const env = (k, d = '') => (process.env[k] || d).trim();
export const STT_MAX_BYTES = 3_500_000;   // under the 4.5 MB serverless request limit (~100 s of 16 kHz mono WAV)
export const AUDIO_TYPES = new Set(['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/flac', 'audio/x-m4a']);
const NO_SPEECH = '[[NO_SPEECH]]';

export function sttBackend() {
  const key = env('STT_KEY', env('GAGA_API_KEY', env('GEMINI_API_KEY')));
  if (!key) return null;
  return { url: env('STT_URL', 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''), key,
    models: [...new Set([env('STT_MODEL'), 'gemini-flash-lite-latest', 'gemini-2.5-flash'].filter(Boolean))] };
}

const reason = (status, body) => {
  if (status === 429) return 'The speech service is at its usage limit right now. Please try again in a minute.';
  if (status === 401 || status === 403) return 'The speech service refused the server credentials.';
  if (status === 404) return 'The configured speech model is not available.';
  if (status === 400 && /audio|mime|format|unsupported/i.test(body)) return 'The speech service could not read this audio format.';
  return `The speech service failed (HTTP ${status}).`;
};

/** @returns {Promise<{text: string}>} */
export async function transcribe(audio, mime, { language = 'auto', signal, names = [] } = {}) {
  const be = sttBackend();
  if (!be) throw new HttpError(503, 'voice_unavailable', 'Voice transcription is not configured on this server.');
  if (!audio?.length) throw new HttpError(400, 'empty_audio', 'The recording is empty.');
  const errs = [];
  for (const model of be.models) {
    try { return await once(be, model, audio, mime, language, signal, names); } catch (e) {
      errs.push(e);
      if (!(e instanceof HttpError) || !/^(429|404)$/.test(String(e.extra?.upstream_status))) throw e;
    }
  }
  throw errs.find((e) => e.extra?.upstream_status === 429) || errs[errs.length - 1];
}

// Models that reject a thinking budget of 0 (they must think) are remembered and asked without it from then on.
const mustThink = new Set();

async function once(be, model, audio, mime, language, signal, names = []) {
  try { return await once1(be, model, audio, mime, language, signal, names, !mustThink.has(model)); } catch (e) {
    if (!mustThink.has(model) && e instanceof HttpError && e.extra?.upstream_status === 400 && /thinking/i.test(String(e.extra?.upstream_detail || ''))) {
      mustThink.add(model);
      return once1(be, model, audio, mime, language, signal, names, false);
    }
    throw e;
  }
}

async function once1(be, model, audio, mime, language, signal, names, noThinking) {
  const timeout = AbortSignal.timeout(45_000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const lang = language === 'ur' ? ' The speech is most likely Urdu; write Urdu in Urdu script.' : language === 'en' ? ' The speech is most likely English.' : '';
  const hint = names.length ? ` Names that may be spoken (spell them exactly like this when you hear them): ${names.slice(0, 20).join(', ')}.` : '';
  const instruction = `Transcribe the speech in this audio exactly as spoken, in the language spoken.${lang}${hint} Return only the transcript text, with normal punctuation, no labels, timestamps or commentary. If the audio contains no intelligible speech, return exactly ${NO_SPEECH}.`;
  let r;
  try {
    r = await fetch(`${be.url}/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', signal: sig,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': be.key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: instruction }, { inline_data: { mime_type: mime, data: Buffer.from(audio).toString('base64') } }] }],
        // Transcription needs no reasoning: with thinking off the answer starts at once (a large part of the wait).
        generationConfig: { temperature: 0, maxOutputTokens: 8192, ...(noThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}) } }) });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new HttpError(504, 'transcription_timeout', timeout.aborted ? 'Transcription took too long. Please try a shorter recording.' : 'Could not reach the speech service.');
  }
  const txt = await r.text();
  if (!r.ok) throw new HttpError(502, 'transcription_failed', reason(r.status, txt), { upstream_status: r.status, upstream_detail: upstreamDetail(txt) });
  let j; try { j = JSON.parse(txt); } catch { throw new HttpError(502, 'transcription_failed', 'The speech service returned an unreadable response.'); }
  const text = (j.candidates?.[0]?.content?.parts || []).filter((p) => typeof p.text === 'string').map((p) => p.text).join('').trim();
  if (!text || text.includes(NO_SPEECH)) throw new HttpError(422, 'no_speech', 'No speech was detected in the recording. Please try again closer to the microphone.');
  return { text: text.slice(0, 20_000) };
}
