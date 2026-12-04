// Voice input: POST the recorded audio (raw bytes, Content-Type audio/…) → { text }. The text goes into the composer;
// nothing is sent to a chat until the person sends it.
import { readBody, sendJson, HttpError } from '../http.js';
import { requireUser, rateLimit } from '../security.js';
import { transcribe, sttBackend, STT_MAX_BYTES, AUDIO_TYPES } from '../stt.js';
import { readPrefs } from '../prefs.js';
import { one } from '../db.js';

export function registerVoiceRoutes(r) {
  r.get('/api/voice/status', async (req, res, ctx) => {
    requireUser(ctx);
    sendJson(res, 200, { transcription: sttBackend() ? 'available' : 'unavailable', max_bytes: STT_MAX_BYTES });
  });
  r.post('/api/voice/transcribe', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!AUDIO_TYPES.has(mime)) throw new HttpError(415, 'unsupported_audio', 'Send the recording as WAV, WebM, OGG, MP4/M4A, MP3, AAC or FLAC audio.');
    await rateLimit(`stt:${u.id}`, 120, 3_600_000);
    const audio = await readBody(req, STT_MAX_BYTES);
    if (audio.length < 1000) throw new HttpError(400, 'empty_audio', 'The recording is too short. Hold the microphone a little longer.');
    let language = 'auto';
    try { language = readPrefs((await one('SELECT prefs FROM settings WHERE user_id = ?', u.id))?.prefs).voice_language || 'auto'; } catch { /* default */ }
    const t0 = Date.now();
    const out = await transcribe(audio, mime === 'audio/x-wav' || mime === 'audio/wave' ? 'audio/wav' : mime === 'audio/x-m4a' ? 'audio/mp4' : mime, { language });
    sendJson(res, 200, { text: out.text, duration_ms: Date.now() - t0 });
  });
}
