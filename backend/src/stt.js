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

// Models are tried in this order. gemini-2.5-* were retired by the provider (404 "no longer available to new users",
// verified 1 Jan 2027); gemini-3.5-flash-lite transcribed the self-test sentence correctly in about 1 s.
export const STT_DEFAULT_MODELS = ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];
const ATTEMPT_MS = 20_000;    // one model
const DEADLINE_MS = 45_000;   // all models together: well under the 60 s function limit, so the person gets an answer

export function sttBackend() {
  const key = env('STT_KEY', env('GAGA_API_KEY', env('GEMINI_API_KEY')));
  if (!key) return null;
  return { url: env('STT_URL', 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''), key,
    models: [...new Set([env('STT_MODEL'), ...STT_DEFAULT_MODELS].filter(Boolean))] };
}

const reason = (status, body) => {
  if (status === 429) return 'The speech service is at its usage limit right now. Please try again in a minute.';
  if (status === 401 || status === 403) return 'The speech service refused the server credentials. An administrator needs to check the speech key.';
  if (status === 404) return 'The speech model configured on the server is no longer available. An administrator needs to update it.';
  if (status === 400 && /audio|mime|format|unsupported/i.test(body)) return 'The speech service could not read this audio format. Please record again.';
  if (status === 400) return 'The speech service rejected the server\'s request (a server configuration problem, not your recording). Please try again later.';
  if (status >= 500) return 'The speech service had a temporary problem. Please retry.';
  return `The speech service failed (HTTP ${status}).`;
};

/** @returns {Promise<{text: string, model: string}>} */
export async function transcribe(audio, mime, { language = 'auto', signal, names = [] } = {}) {
  const be = sttBackend();
  if (!be) throw new HttpError(503, 'voice_unavailable', 'Voice transcription is not configured on this server.');
  if (!audio?.length) throw new HttpError(400, 'empty_audio', 'The recording is empty.');
  const deadline = Date.now() + DEADLINE_MS;
  const errs = [];
  for (const model of be.models) {
    const left = deadline - Date.now();
    if (left < 3000) break;
    try { return { ...(await once1(be, model, audio, mime, language, signal, names, Math.min(ATTEMPT_MS, left))), model }; } catch (e) {
      errs.push(e);
      const st = e instanceof HttpError ? e.extra?.upstream_status : null;
      // Every failure is logged with the provider's sanitised reason, so the real cause is never hidden again.
      console.error(JSON.stringify({ event: 'stt_failed', model, status: st ?? e.status ?? null, code: e.code || null, detail: e.extra?.upstream_detail || e.message }));
      // Another model can help with a retired model, a quota limit, a request this model rejects or a provider outage.
      // Bad credentials, no speech, a cancelled request or a timeout are not retried (no duplicate long waits).
      if (signal?.aborted || !(st === 400 || st === 404 || st === 429 || st >= 500)) throw e;
    }
  }
  throw errs.find((e) => e.extra?.upstream_status === 429) || errs[errs.length - 1]
    || new HttpError(504, 'transcription_timeout', 'Transcription took too long. Please try a shorter recording.');
}

async function once1(be, model, audio, mime, language, signal, names, ms) {
  const timeout = AbortSignal.timeout(ms);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const lang = language === 'ur' ? ' The speech is most likely Urdu; write Urdu in Urdu script.' : language === 'en' ? ' The speech is most likely English.' : '';
  const hint = names.length ? ` Names that may be spoken (spell them exactly like this when you hear them): ${names.slice(0, 20).join(', ')}.` : '';
  const instruction = `Transcribe the speech in this audio exactly as spoken, in the language spoken.${lang}${hint} Return only the transcript text, with normal punctuation, no labels, timestamps or commentary. If the audio contains no intelligible speech, return exactly ${NO_SPEECH}.`;
  let r;
  try {
    r = await fetch(`${be.url}/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', signal: sig,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': be.key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: instruction }, { inline_data: { mime_type: mime, data: Buffer.from(audio).toString('base64') } }] }],
        // No thinkingConfig: current models only run with thinking, and a budget of 0 is rejected with a bare
        // HTTP 400 "invalid argument" (the cause of the Jan 2027 voice failures).
        generationConfig: { temperature: 0, maxOutputTokens: 8192 } }) });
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
