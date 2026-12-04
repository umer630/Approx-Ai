// Self-hosted media generation: the Approx media worker (workers/media/approx_media_worker.py) runs open-source image
// and video models on a GPU the owner controls (a free Kaggle or Colab GPU, or their own PC) and PULLS jobs from this
// server over HTTPS — it needs no public address and no tunnel. It authenticates with an administrator's API key that
// has the 'media:worker' scope (created in the app; no server secret to add). A worker is "online" while it has
// called in within the last two minutes; only then are jobs routed to it. Nothing here produces media by itself.
import { one, all, run, now } from './db.js';
import { imageBackend } from './imagegen.js';
import { videoBackend } from './videogen.js';

export const WORKER_ONLINE_MS = 120_000;
export const CLAIM_STALE_MS = 15 * 60_000;      // a claimed job with no word from its worker for this long is re-queued
export const QUEUE_LIMIT_MS = 30 * 60_000;      // a job nobody finishes within this is failed with a clear reason
export const CHUNK = 2 * 1024 * 1024;           // upload/storage part size (same as provider videos)

const kindsOf = (w) => { try { return JSON.parse(w.runtime || '{}').media || []; } catch { return []; } };

/** Media workers that called in recently, optionally only those that make `kind` (image | video). */
export async function onlineWorkers(kind) {
  const rows = await all('SELECT * FROM gpu_workers WHERE last_seen_at > ?', now() - WORKER_ONLINE_MS).catch(() => []);
  return rows.filter((w) => kindsOf(w).length && (!kind || kindsOf(w).includes(kind)));
}

/** Which back end makes this kind of media right now: { provider: 'openai'|'cloudflare'|'worker'|'native' } or null. */
export async function mediaRoute(kind) {
  if (kind === 'image') {
    const be = imageBackend();
    if (be && (be.kind === 'openai' || be.kind === 'cloudflare')) return { provider: be.kind };
    if ((await onlineWorkers('image')).length) return { provider: 'worker' };
    return be ? { provider: be.kind } : null;
  }
  if ((await onlineWorkers('video')).length) return { provider: 'worker' };
  return videoBackend() ? { provider: 'native' } : null;
}

export const jobProgressView = (j) => ({ kind: j.kind || 'video', provider: j.provider || 'native', progress: j.progress ?? null, stage: j.stage || null });
