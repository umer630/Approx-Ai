// Media worker API (see mediaworker.js): claim → progress → upload parts → complete | fail. Every call also counts as
// the worker's heartbeat. Auth: administrator API key with scope 'media:worker' (Authorization: Bearer <key>).
import crypto from 'node:crypto';
import { one, run, now, audit } from '../db.js';
import { readJson, readBody, sendJson, notFound, bad, forbidden, HttpError, str, clientIp, newId } from '../http.js';
import { requirePrivileged } from '../security.js';
import * as storage from '../storage.js';
import { recordCheck } from '../capchecks.js';
import { setJobAttachment } from './chat.js';
import { CHUNK, CLAIM_STALE_MS, QUEUE_LIMIT_MS } from '../mediaworker.js';

const MAX_PARTS = { image: 4, video: 40 };   // ≤ 8 MB image, ≤ 80 MB video
const MIME = { image: ['image/png', 'image/jpeg', 'image/webp'], video: ['video/mp4', 'video/webm'] };
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };
/** The bytes really are the declared media type (never trust the worker's label alone). */
function sniff(buf, mime) {
  const b = buf.subarray(0, 16);
  if (mime === 'image/png') return b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG';
  if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8;
  if (mime === 'image/webp') return b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';
  if (mime === 'video/mp4') return b.toString('latin1', 4, 8) === 'ftyp';
  if (mime === 'video/webm') return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
  return false;
}

async function touch(ctx, b) {
  const w = b.worker || {};
  const id = str(w.id, 'worker.id', { min: 4, max: 80 });
  if (!/^[A-Za-z0-9._:-]+$/.test(id)) throw bad('worker.id has invalid characters');
  const media = (Array.isArray(b.kinds) ? b.kinds : []).filter((k) => k === 'image' || k === 'video');
  const runtime = JSON.stringify({ ...(w.runtime && typeof w.runtime === 'object' ? w.runtime : {}), media, models: b.models && typeof b.models === 'object' ? b.models : {} }).slice(0, 4000);
  const gpu = JSON.stringify(w.gpu && typeof w.gpu === 'object' ? w.gpu : {}).slice(0, 4000);
  await run(`INSERT INTO gpu_workers (id, name, api_key_id, gpu, runtime, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, api_key_id = excluded.api_key_id, gpu = excluded.gpu, runtime = excluded.runtime, last_seen_at = excluded.last_seen_at`,
  id, String(w.name || '').slice(0, 80), ctx.auth?.apiKey?.id ?? null, gpu, runtime, now(), now());
  return { id, media };
}
async function ownJob(p, workerId) {
  const j = await one("SELECT * FROM video_jobs WHERE id = ? AND provider = 'worker'", p.id);
  if (!j) throw notFound('Job not found');
  if (j.worker_id !== workerId) throw forbidden('This job is not claimed by this worker', 'wrong_worker');
  return j;
}
const opts = (j) => { try { return JSON.parse(j.options || '{}'); } catch { return {}; } };

export function registerMediaWorkerRoutes(r) {
  // Heartbeat + claim the oldest waiting job this worker can make (or re-claim one whose worker went silent).
  r.post('/api/v1/media-worker/claim', async (req, res, ctx) => {
    requirePrivileged(ctx, 'media:worker');
    const b = await readJson(req);
    const w = await touch(ctx, b);
    if (b.claim === false || !w.media.length) return sendJson(res, 200, { worker_id: w.id, job: null });
    const t = now();
    // Jobs nobody finished in time are failed honestly instead of waiting forever.
    for (const old of await (await import('../db.js')).all("SELECT * FROM video_jobs WHERE provider = 'worker' AND status = 'running' AND created_at < ? LIMIT 20", t - QUEUE_LIMIT_MS)) {
      const msg = 'No media worker finished this job within 30 minutes.';
      await run("UPDATE video_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'running'", msg, t, old.id);
      await setJobAttachment(old, { kind: `${old.kind || 'video'}_job`, job_id: old.id, status: 'failed', error: msg, generated: true });
    }
    const q = await one(`SELECT * FROM video_jobs WHERE provider = 'worker' AND status = 'running' AND kind IN (${w.media.map(() => '?').join(',')})
        AND (stage = 'queued' OR (claimed_at < ? AND attempts < 3)) ORDER BY created_at LIMIT 1`, ...w.media, t - CLAIM_STALE_MS);
    if (!q) return sendJson(res, 200, { worker_id: w.id, job: null });
    const key = crypto.randomBytes(16).toString('hex');
    const claimed = await run(`UPDATE video_jobs SET stage = 'claimed', worker_id = ?, claimed_at = ?, attempts = attempts + 1, progress = 0, updated_at = ?, options = ?
        WHERE id = ? AND status = 'running' AND (stage = 'queued' OR claimed_at = ?)`, w.id, t, t, JSON.stringify({ ...opts(q), upload_key: key }), q.id, q.claimed_at ?? -1);
    if (!claimed.changes) return sendJson(res, 200, { worker_id: w.id, job: null });   // another worker got it first
    const o = opts(q);
    sendJson(res, 200, { worker_id: w.id, job: { id: q.id, kind: q.kind, prompt: q.prompt, aspect: o.aspect || (q.kind === 'video' ? '16:9' : '1:1'), chunk_bytes: CHUNK, max_parts: MAX_PARTS[q.kind] } });
  });

  r.post('/api/v1/media-worker/jobs/:id/progress', async (req, res, ctx, p) => {
    requirePrivileged(ctx, 'media:worker');
    const b = await readJson(req);
    const w = await touch(ctx, b);
    const j = await ownJob(p, w.id);
    if (j.status !== 'running') return sendJson(res, 200, { cancelled: true, status: j.status });
    const pr = Math.max(0, Math.min(99, Math.round(Number(b.progress) || 0)));
    const stage = ['loading', 'generating', 'encoding', 'uploading'].includes(b.stage) ? b.stage : 'generating';
    await run('UPDATE video_jobs SET progress = ?, stage = ?, claimed_at = ?, updated_at = ? WHERE id = ?', pr, stage, now(), now(), j.id);
    sendJson(res, 200, { cancelled: false });
  });

  // One part of the result (≤ 2 MB each, so every request stays under serverless body limits).
  r.put('/api/v1/media-worker/jobs/:id/parts/:n', async (req, res, ctx, p) => {
    requirePrivileged(ctx, 'media:worker');
    const j = await ownJob(p, String(req.headers['x-approx-worker'] || ''));
    if (j.status !== 'running') throw new HttpError(409, 'job_not_active', `Job is ${j.status}`);
    const n = Number(p.n);
    if (!Number.isInteger(n) || n < 0 || n >= MAX_PARTS[j.kind]) throw bad('Invalid part number');
    const buf = await readBody(req, CHUNK);
    if (!buf.length) throw bad('Empty part');
    await storage.put('uploads', `${opts(j).upload_key}.p${n}`, buf);
    await run("UPDATE video_jobs SET stage = 'uploading', claimed_at = ?, updated_at = ? WHERE id = ?", now(), now(), j.id);
    sendJson(res, 200, { ok: true, part: n, bytes: buf.length });
  });

  // All parts are up: the server checks size, checksum and file type, stores the file and attaches it to the chat.
  r.post('/api/v1/media-worker/jobs/:id/complete', async (req, res, ctx, p) => {
    requirePrivileged(ctx, 'media:worker');
    const b = await readJson(req);
    const w = await touch(ctx, b);
    const j = await ownJob(p, w.id);
    if (j.status !== 'running') throw new HttpError(409, 'job_not_active', `Job is ${j.status}`);
    const kind = j.kind || 'video';
    const mime = String(b.mime || '');
    if (!MIME[kind].includes(mime)) throw bad(`mime must be one of ${MIME[kind].join(', ')}`);
    const parts = Number(b.parts);
    if (!Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS[kind]) throw bad('Invalid parts count');
    const key = opts(j).upload_key;
    const bufs = [];
    for (let i = 0; i < parts; i++) { const x = await storage.get('uploads', `${key}.p${i}`); if (!x) throw bad(`Part ${i} is missing`); bufs.push(x); }
    for (let i = 0; i < parts - 1; i++) if (bufs[i].length !== CHUNK) throw bad(`Part ${i} must be exactly ${CHUNK} bytes`);
    const data = Buffer.concat(bufs);
    const sha = crypto.createHash('sha256').update(data).digest('hex');
    if (Number(b.size) !== data.length || String(b.sha256 || '').toLowerCase() !== sha) throw bad('Size or SHA-256 does not match the uploaded parts');
    if (!sniff(data, mime)) throw bad(`The uploaded file is not a valid ${mime}`);
    if (data.length < (kind === 'video' ? 1000 : 100)) throw bad('The uploaded file is too small to be real media');
    let storageKey = key; let detail = `generated-chunked:${CHUNK}`;
    if (kind === 'image') {   // images are stored whole, like every other image file
      storageKey = crypto.randomBytes(16).toString('hex'); detail = 'generated';
      await storage.put('uploads', storageKey, data);
      for (let i = 0; i < parts; i++) await storage.del('uploads', `${key}.p${i}`);
    }
    const fid = newId('fil_');
    const filename = `approx-${kind}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${EXT[mime]}`;
    const chat = j.chat_id ? await one('SELECT project_id FROM chats WHERE id = ?', j.chat_id) : null;
    await run(`INSERT INTO files (id,user_id,project_id,session_id,filename,mime,kind,size,sha256,storage_key,scan_status,scan_detail,extracted_text,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, fid, j.user_id, chat?.project_id || null, null, filename, mime, kind, data.length, sha, storageKey, 'clean', detail, null, now());
    const fin = await run("UPDATE video_jobs SET status = 'completed', file_id = ?, progress = 100, stage = 'done', updated_at = ? WHERE id = ? AND status = 'running'", fid, now(), j.id);
    if (!fin.changes) throw new HttpError(409, 'job_not_active', 'The job was finished or cancelled meanwhile');
    const att = { id: fid, filename, kind, size: data.length, mime, generated: true, job_id: j.id };
    await setJobAttachment(j, att);
    // Real evidence: a real file of this kind was made by the worker and stored.
    await recordCheck(`${kind}_generation`, true, { provider: 'worker', worker: w.id, bytes: data.length, elapsed_ms: now() - j.created_at, model: String(b.model || '').slice(0, 120) });
    await audit(j.user_id, `worker:${w.id}`, 'media.generated', j.id, clientIp(req), { kind, bytes: data.length });
    sendJson(res, 200, { ok: true, file_id: fid });
  });

  r.post('/api/v1/media-worker/jobs/:id/fail', async (req, res, ctx, p) => {
    requirePrivileged(ctx, 'media:worker');
    const b = await readJson(req);
    const w = await touch(ctx, b);
    const j = await ownJob(p, w.id);
    if (j.status !== 'running') return sendJson(res, 200, { status: j.status });
    const msg = String(b.error || 'The media worker could not create this.').replace(/\s+/g, ' ').slice(0, 300);
    const retry = !!b.retryable && j.attempts < 3;
    if (retry) {
      await run("UPDATE video_jobs SET stage = 'queued', worker_id = NULL, claimed_at = NULL, progress = NULL, updated_at = ? WHERE id = ?", now(), j.id);
      return sendJson(res, 200, { status: 'queued' });
    }
    await run("UPDATE video_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", msg, now(), j.id);
    await setJobAttachment(j, { kind: `${j.kind || 'video'}_job`, job_id: j.id, status: 'failed', error: msg, generated: true });
    if (!/content policy|declined|filtered/i.test(msg)) await recordCheck(`${j.kind || 'video'}_generation`, false, { provider: 'worker', error: 'worker_failed', message: msg });
    sendJson(res, 200, { status: 'failed' });
  });
}
