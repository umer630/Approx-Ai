// Voice input: POST the recorded audio (raw bytes, Content-Type audio/…) → { text }. The text goes into the composer;
// nothing is sent to a chat until the person sends it.
import { readBody, sendJson, HttpError } from '../http.js';
import { requireUser, rateLimit } from '../security.js';
import { transcribe, sttBackend, STT_MAX_BYTES, AUDIO_TYPES } from '../stt.js';
import { readPrefs } from '../prefs.js';
import { one } from '../db.js';
import fs from 'node:fs';

// Self-test of the REAL speech model: a bundled speech recording of a known sentence goes through exactly the same
// transcribe() path as a person's recording. Only the transcript and a match score come back — never keys or provider
// error details. At most 6 runs an hour across all instances; the last result is reused for 10 minutes.
export const SELFTEST_SENTENCE = 'Please summarise the quarterly report for the board meeting on Thursday.';
const words = (t) => String(t).toLowerCase().replace(/summari[sz]e/g, 'summarise').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
/** Share of the expected words that appear in the transcript in the same order (longest common subsequence). */
export function wordMatch(expected, got) {
  const a = words(expected), b = words(got);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return a.length ? dp[a.length][b.length] / a.length : 0;
}
let lastSelftest = null;

export function registerVoiceRoutes(r) {
  r.get('/api/voice/status', async (req, res, ctx) => {
    requireUser(ctx);
    sendJson(res, 200, { transcription: sttBackend() ? 'available' : 'unavailable', max_bytes: STT_MAX_BYTES });
  });
  r.get('/api/voice/selftest', async (req, res) => {
    if (!sttBackend()) return sendJson(res, 200, { status: 'unavailable', reason: 'Voice transcription is not configured on this server.' });
    if (lastSelftest && Date.now() - lastSelftest.checked_at < 600_000) return sendJson(res, 200, { ...lastSelftest, cached: true });
    await rateLimit('stt-selftest:global', 6, 3_600_000);
    const audio = fs.readFileSync(new URL('../../config/voice-selftest.wav', import.meta.url));
    const t0 = Date.now(); let out;
    try {
      const { text } = await transcribe(audio, 'audio/wav', { language: 'en' });
      const score = wordMatch(SELFTEST_SENTENCE, text);
      out = { status: score >= 0.8 ? 'pass' : 'fail', expected: SELFTEST_SENTENCE, transcript: text.slice(0, 300), word_match: Math.round(score * 100) / 100 };
    } catch (e) {
      out = { status: 'fail', expected: SELFTEST_SENTENCE, error: e instanceof HttpError ? { code: e.code, message: e.message } : { code: 'error', message: 'The speech self-test failed.' } };
    }
    lastSelftest = { ...out, audio_seconds: Math.round(((audio.length - 44) / 32000) * 10) / 10, latency_ms: Date.now() - t0, checked_at: Date.now() };
    sendJson(res, 200, lastSelftest);
  });
  r.post('/api/voice/transcribe', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!AUDIO_TYPES.has(mime)) throw new HttpError(415, 'unsupported_audio', 'Send the recording as WAV, WebM, OGG, MP4/M4A, MP3, AAC or FLAC audio.');
    await rateLimit(`stt:${u.id}`, 600, 3_600_000);   // a long recording arrives as several short pieces
    const audio = await readBody(req, STT_MAX_BYTES);
    if (audio.length < 1000) throw new HttpError(400, 'empty_audio', 'The recording is too short. Hold the microphone a little longer.');
    let language = 'auto';
    try { language = readPrefs((await one('SELECT prefs FROM settings WHERE user_id = ?', u.id))?.prefs).voice_language || 'auto'; } catch { /* default */ }
    const t0 = Date.now();
    const out = await transcribe(audio, mime === 'audio/x-wav' || mime === 'audio/wave' ? 'audio/wav' : mime === 'audio/x-m4a' ? 'audio/mp4' : mime, { language });
    sendJson(res, 200, { text: out.text, duration_ms: Date.now() - t0 });
  });
}
