// Image generation. Two server-side back ends (keys never reach a client):
//   1. an OpenAI-compatible images API: IMAGE_API_URL (+ IMAGE_API_KEY, IMAGE_API_MODEL) → POST {url}/images/generations
//   2. otherwise the server's existing model key (GAGA_API_KEY / GEMINI_API_KEY) with an image-output model
//      (IMAGE_GEN_MODEL, default gemini-2.5-flash-image). The vendor is never named to users.
// Returns real image bytes or throws an HttpError with a clear reason — never a placeholder image.
import { HttpError } from './http.js';
import { upstreamDetail } from './videogen.js';

const env = (k, d = '') => (process.env[k] || d).trim();
const IMAGE_INTENT = /\b(create|generate|make|draw|design|paint|render|produce|illustrate)\b[^.?!\n]{0,60}\b(image|picture|photo|poster|banner|illustration|drawing|logo|icon|wallpaper|artwork|painting|sketch|thumbnail|flyer)\b|\b(image|picture|poster|banner|illustration|logo|wallpaper) of\b/i;
/** True when a message is a request to create an image (used when the person did not pick the tool explicitly). */
export const wantsImage = (text) => IMAGE_INTENT.test(String(text || '').slice(0, 400));

export function imageBackend() {
  if (env('IMAGE_API_URL')) return { kind: 'openai', url: env('IMAGE_API_URL').replace(/\/$/, ''), key: env('IMAGE_API_KEY'), model: env('IMAGE_API_MODEL', 'gpt-image-1') };
  // IMAGE_GEN_KEY: an optional separate key just for images (e.g. one whose plan includes image output).
  const key = env('IMAGE_GEN_KEY', env('GAGA_API_KEY', env('GEMINI_API_KEY')));
  // Models tried in order (IMAGE_GEN_MODEL first when set): the next one is used only when one is unavailable or out of quota.
  if (key) return { kind: 'native', url: env('IMAGE_GEN_URL', 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''), key,
    models: [...new Set([env('IMAGE_GEN_MODEL'), 'gemini-2.5-flash-image', 'gemini-2.0-flash-preview-image-generation'].filter(Boolean))] };
  return null;
}

const reason = (status, body) => {
  if (status === 429) return /limit: 0|free.tier|billing/i.test(upstreamDetail(body))
    ? 'Image generation is not included in the current plan of the server’s image service (it needs billing enabled on that account).'
    : 'The image service is at its usage limit right now (rate limit or quota). Try again later.';
  if (status === 401 || status === 403) return 'The image service refused the server credentials.';
  if (status === 404) return 'The configured image model is not available on the image service.';
  if (status === 400 && /safety|blocked|policy/i.test(body)) return 'The image service declined this request under its content policy. Try rewording it.';
  return `The image service returned HTTP ${status}.`;
};

/** → { mime, data: Buffer, note } */
export async function generateImage(prompt, { signal } = {}) {
  const be = imageBackend();
  if (!be) throw new HttpError(503, 'image_generation_not_configured', 'Image generation is not set up on this server (no image service is configured).');
  if (be.kind === 'openai') return generateOnce(be, null, prompt, signal);
  const errs = [];
  for (const model of be.models) {
    try { return await generateOnce(be, model, prompt, signal); } catch (e) {
      errs.push(e);
      if (!(e instanceof HttpError) || !/^(429|404)$/.test(String(e.extra?.upstream_status))) throw e;   // only quota / missing model moves on
    }
  }
  // Report the most useful reason: a quota limit beats "model not found" from an older fallback model.
  throw errs.find((e) => e.extra?.upstream_status === 429) || errs[errs.length - 1];
}

async function generateOnce(be, model, prompt, signal) {
  const timeout = AbortSignal.timeout(50_000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let r;
  try {
    r = be.kind === 'openai'
      ? await fetch(`${be.url}/images/generations`, { method: 'POST', signal: sig, headers: { 'content-type': 'application/json', ...(be.key ? { authorization: `Bearer ${be.key}` } : {}) },
        body: JSON.stringify({ model: be.model, prompt, n: 1, size: '1024x1024', response_format: 'b64_json' }) })
      : await fetch(`${be.url}/models/${encodeURIComponent(model)}:generateContent`, { method: 'POST', signal: sig, headers: { 'content-type': 'application/json', 'x-goog-api-key': be.key },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } }) });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new HttpError(504, 'image_generation_timeout', timeout.aborted ? 'The image took too long to generate (over 50 s). Please try again.' : 'Could not reach the image service.');
  }
  const txt = await r.text();
  if (!r.ok) throw new HttpError(502, 'image_generation_failed', reason(r.status, txt), { upstream_status: r.status, upstream_detail: upstreamDetail(txt) });
  let j; try { j = JSON.parse(txt); } catch { throw new HttpError(502, 'image_generation_failed', 'The image service returned an unreadable response.'); }
  if (be.kind === 'openai') {
    const b64 = j.data?.[0]?.b64_json;
    if (!b64) throw new HttpError(502, 'image_generation_failed', 'The image service returned no image.');
    return { mime: 'image/png', data: Buffer.from(b64, 'base64'), note: j.data?.[0]?.revised_prompt || '' };
  }
  const parts = j.candidates?.[0]?.content?.parts || [];
  const img = parts.find((p) => p.inlineData?.data || p.inline_data?.data);
  const note = parts.filter((p) => typeof p.text === 'string').map((p) => p.text).join('\n').trim();
  if (!img) {
    const why = j.candidates?.[0]?.finishReason || j.promptFeedback?.blockReason;
    throw new HttpError(502, 'image_generation_failed', why && /SAFETY|PROHIBITED|BLOCK/i.test(why) ? 'The image service declined this request under its content policy. Try rewording it.' : 'The image service returned no image for this request.');
  }
  const d = img.inlineData || img.inline_data;
  return { mime: d.mimeType || d.mime_type || 'image/png', data: Buffer.from(d.data, 'base64'), note };
}
