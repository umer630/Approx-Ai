// Video generation — a real asynchronous provider job, never a placeholder.
// Back end: the server's existing model service with a video model (Veo through the same API the image and text
// features already use). Key: VIDEO_GEN_KEY (a separate, e.g. billed, key just for video) or the server key
// (GAGA_API_KEY / GEMINI_API_KEY). Model: VIDEO_GEN_MODEL (tried first), then the built-in list. Base URL: VIDEO_GEN_URL.
// Flow: start → provider long-running operation id (stored in video_jobs) → polled by GET /api/video-jobs/:id →
// on completion the MP4 is downloaded once and stored as the person's own file (chunked, streamed with Range requests).
// The vendor is never named to users; keys never leave the server.
import { HttpError } from './http.js';

const env = (k, d = '') => (process.env[k] || d).trim();
const VIDEO_INTENT = /\b(create|generate|make|render|produce|animate)\b[^.?!\n]{0,60}\b(video|clip|animation|short film|reel)\b/i;
export const wantsVideo = (text) => VIDEO_INTENT.test(String(text || '').slice(0, 400));

export function videoBackend() {
  const key = env('VIDEO_GEN_KEY', env('GAGA_API_KEY', env('GEMINI_API_KEY')));
  if (!key) return null;
  return { url: env('VIDEO_GEN_URL', 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''), key,
    models: [...new Set([env('VIDEO_GEN_MODEL'), 'veo-3.0-fast-generate-001', 'veo-3.0-generate-001', 'veo-2.0-generate-001'].filter(Boolean))] };
}

/** Provider error text without anything that looks like a credential (for self-tests / logs, not for chat). */
export function upstreamDetail(txt) {
  let m = '';
  try { const j = JSON.parse(txt); m = j.error?.message || j.message || ''; } catch { m = String(txt || ''); }
  // The exact values of every configured secret are removed too (an upstream error can echo the key it was sent).
  for (const [k, v] of Object.entries(process.env)) if (/(KEY|TOKEN|SECRET)$/.test(k) && v && v.length >= 8) m = m.split(v).join('[redacted]');
  return m.replace(/(AIza|sk-|tvly-)[\w-]{8,}/g, '[redacted]').replace(/[\w.-]*googleapis\.com/gi, '[service]').replace(/\b(gemini|google|veo|imagen)\b/gi, 'model')
    .replace(/https?:\/\/\S+/g, '[link]').replace(/\s+/g, ' ').slice(0, 400);
}
const reason = (status, txt) => {
  const d = upstreamDetail(txt);
  if (status === 429) return /limit: 0|free tier|billing/i.test(d)
    ? 'Video generation is not included in the current plan of the server’s video service (it needs billing enabled on that account).'
    : 'The video service is at its usage limit right now (rate limit or quota). Try again later.';
  if (status === 401 || status === 403) return 'The video service refused the server credentials.';
  if (status === 404) return 'The configured video model is not available on the video service.';
  if (status === 400 && /safety|blocked|policy|prohibited/i.test(d)) return 'The video service declined this request under its content policy. Try rewording it.';
  if (status === 400 && /billing|paid|enable/i.test(d)) return 'Video generation needs billing enabled on the server’s video service account.';
  return `The video service returned HTTP ${status}.`;
};

async function call(url, opts, what) {
  let r;
  try { r = await fetch(url, { ...opts, signal: opts.signal || AbortSignal.timeout(40_000) }); }
  catch { throw new HttpError(504, 'video_generation_unreachable', `Could not reach the video service (${what}).`); }
  const txt = await r.text();
  if (!r.ok) throw new HttpError(502, 'video_generation_failed', reason(r.status, txt), { upstream_status: r.status, upstream_detail: upstreamDetail(txt) });
  return txt;
}

/** Starts a generation. → { operation, model } */
export async function startVideo(prompt, { aspect = '16:9' } = {}) {
  const be = videoBackend();
  if (!be) throw new HttpError(503, 'video_generation_not_configured', 'Video generation is not set up on this server (no video service is configured).');
  const errs = [];
  for (const model of be.models) {
    try {
      const txt = await call(`${be.url}/models/${encodeURIComponent(model)}:predictLongRunning`, { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': be.key },
        body: JSON.stringify({ instances: [{ prompt: String(prompt).slice(0, 2000) }], parameters: { aspectRatio: aspect === '9:16' ? '9:16' : '16:9' } }) }, 'start');
      const j = JSON.parse(txt);
      if (!j.name) throw new HttpError(502, 'video_generation_failed', 'The video service did not return a job id.');
      return { operation: j.name, model };
    } catch (e) {
      errs.push(e);
      if (!(e instanceof HttpError) || e.extra?.upstream_status !== 404) throw e;   // only a missing model moves on to the next one
    }
  }
  throw errs[errs.length - 1];
}

/** → { done: false } | { done: true, uri } | { done: true, error } */
export async function checkVideo(operation) {
  const be = videoBackend();
  if (!be) throw new HttpError(503, 'video_generation_not_configured', 'Video generation is not set up on this server.');
  if (!/^[\w./-]{5,300}$/.test(operation)) throw new HttpError(400, 'bad_request', 'Invalid operation');
  const j = JSON.parse(await call(`${be.url}/${operation}`, { headers: { 'x-goog-api-key': be.key } }, 'status'));
  if (!j.done) return { done: false };
  if (j.error) return { done: true, error: /safety|policy|blocked/i.test(j.error.message || '') ? 'The video service declined this request under its content policy.' : `The video service could not create this video${j.error.message ? `: ${upstreamDetail(JSON.stringify({ error: j.error }))}` : '.'}` };
  const resp = j.response?.generateVideoResponse || j.response || {};
  const sample = (resp.generatedSamples || resp.generated_samples || resp.videos || [])[0];
  const uri = sample?.video?.uri || sample?.uri;
  if (!uri) {
    const filtered = resp.raiMediaFilteredReasons || resp.rai_media_filtered_reasons;
    return { done: true, error: filtered?.length ? 'The video service filtered this result under its content policy. Try rewording the request.' : 'The video service finished without returning a video.' };
  }
  return { done: true, uri };
}

/** Downloads the finished video (≤ 60 MB). → Buffer */
export async function downloadVideo(uri) {
  const be = videoBackend();
  let u; try { u = new URL(uri); } catch { throw new HttpError(502, 'video_generation_failed', 'The video service returned an invalid link.'); }
  const base = new URL(be.url);
  // Only the configured service's own host gets the server key (never a third-party link); https only outside tests.
  if (u.host !== base.host || (u.protocol !== 'https:' && !(process.env.APPROX_ENV === 'test' && u.protocol === base.protocol))) throw new HttpError(502, 'video_generation_failed', 'The video service returned an unsafe link.');
  let r;
  try { r = await fetch(u, { headers: { 'x-goog-api-key': be.key }, redirect: 'follow', signal: AbortSignal.timeout(45_000) }); }
  catch { throw new HttpError(504, 'video_generation_unreachable', 'Could not download the finished video.'); }
  if (!r.ok) throw new HttpError(502, 'video_generation_failed', `Downloading the finished video failed (HTTP ${r.status}).`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > 60 * 1024 * 1024) throw new HttpError(502, 'video_generation_failed', 'The finished video is too large to store.');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 1000) throw new HttpError(502, 'video_generation_failed', 'The video service returned an empty video.');
  return buf;
}

/** Free availability check (no generation): is the video model listed for the server key? */
export async function probeVideoModel() {
  const be = videoBackend();
  if (!be) return { ok: false, error: 'video_generation_not_configured' };
  for (const model of be.models) {
    try {
      const j = JSON.parse(await call(`${be.url}/models/${encodeURIComponent(model)}`, { headers: { 'x-goog-api-key': be.key } }, 'model'));
      return { ok: true, model_listed: true, methods: j.supportedGenerationMethods || [] };
    } catch (e) { if (e.extra?.upstream_status !== 404) return { ok: false, error: e.code, message: e.message, upstream_status: e.extra?.upstream_status, upstream_detail: e.extra?.upstream_detail }; }
  }
  return { ok: false, error: 'video_model_not_listed', message: 'No video model is available to the server key.' };
}
