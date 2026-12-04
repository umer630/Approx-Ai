// Image + video generation back ends:
//  - Cloudflare Workers AI image API — against a MOCK stand-in server that answers like the real API (no real call).
//  - The self-hosted Approx media worker protocol (claim → progress → parts → complete | fail), driven by this test
//    acting as the worker with hand-made test bytes. Real generation by the worker is verified separately (see
//    workers/media/README.md); nothing here claims a real image or video was generated.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { req, makeUser, asAdmin, close, parseSse, db, BASE } from './helpers.js';

after(close);
for (const k of ['GEMINI_API_KEY', 'GAGA_API_KEY', 'IMAGE_GEN_KEY', 'VIDEO_GEN_KEY', 'IMAGE_API_URL']) delete process.env[k];

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(3000)]);   // test bytes with a PNG signature
const MP4 = (n) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), crypto.randomBytes(n)]);        // test bytes with an MP4 'ftyp' box
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const send = async (u, chat, content, tool) => {
  const r = await req('POST', `/api/chats/${chat.id}/messages`, { token: u.token, body: { content, tool } });
  return typeof r.data === 'string' ? parseSse(r.data) : [{ event: 'error', data: r.data.error }];   // refusals before streaming come back as JSON
};
const newChat = async (u) => (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
const resetWorkers = () => db.run('UPDATE gpu_workers SET last_seen_at = 0');

test('Cloudflare Workers AI image back end (MOCK stand-in API)', async () => {
  const seen = [];
  let mode = 'ok';
  const mock = http.createServer((rq, rs) => {
    let b = ''; rq.on('data', (c) => { b += c; }); rq.on('end', () => {
      seen.push({ url: rq.url, auth: rq.headers.authorization, body: JSON.parse(b || '{}') });
      if (mode === 'quota') { rs.writeHead(429, { 'content-type': 'application/json' }); return rs.end(JSON.stringify({ success: false, errors: [{ code: 4006, message: 'you have used up your daily free allocation of 10,000 neurons' }] })); }
      rs.writeHead(200, { 'content-type': 'application/json' }); rs.end(JSON.stringify({ success: true, result: { image: PNG.toString('base64') } }));
    });
  }).listen(0);
  Object.assign(process.env, { CLOUDFLARE_ACCOUNT_ID: 'acct123', CLOUDFLARE_API_TOKEN: 'cf-test-token', CLOUDFLARE_API_URL: `http://127.0.0.1:${mock.address().port}/client/v4` });
  try {
    const u = await makeUser(); const chat = await newChat(u);
    const ev = await send(u, chat, 'Draw a green leaf', 'image');
    const img = ev.find((e) => e.event === 'image');
    assert.ok(img, JSON.stringify(ev.filter((e) => e.event !== 'delta')));
    assert.equal(seen[0].url, '/client/v4/accounts/acct123/ai/run/%40cf/black-forest-labs/flux-1-schnell');
    assert.equal(seen[0].auth, 'Bearer cf-test-token'); assert.equal(seen[0].body.steps, 4); assert.equal(seen[0].body.prompt, 'Draw a green leaf');
    const f = await req('GET', `/api/files/${img.data.file.id}/download`, { token: u.token, raw: true });
    assert.equal(f.status, 200);
    const st = await req('GET', '/api/status', { token: u.token });
    assert.equal(st.data.features.status.image_generation.provider, 'cloudflare');
    assert.doesNotMatch(JSON.stringify(st.data), /cf-test-token|acct123/);
    mode = 'quota';
    const ev2 = await send(u, chat, 'Draw a blue leaf', 'image');
    assert.match(JSON.stringify(ev2.find((e) => e.event === 'error')), /free image allowance .* used up/);
  } finally {
    for (const k of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_URL']) delete process.env[k];
    mock.close();
  }
});

async function workerKey() {
  const sa = await makeUser(); await asAdmin(sa, 'superadmin');
  return (await req('POST', '/api/developer/keys', { token: sa.token, body: { name: 'kaggle media', scopes: ['media:worker'] } })).data.secret;
}
const W = (id, kinds = ['image', 'video']) => ({ worker: { id, name: 'test worker', gpu: { name: 'Tesla T4' } }, kinds, models: { video: 'test' } });

test('media worker: video job end to end (claim, progress, parts, verified complete)', async () => {
  await resetWorkers();
  const key = await workerKey();
  const u = await makeUser(); const chat = await newChat(u);
  // No worker online and no video service: honest "not set up".
  let ev = await send(u, chat, 'A short clip of waves', 'video');
  assert.match(JSON.stringify(ev.find((e) => e.event === 'error')), /no Approx media worker is online/);
  // Only an admin key with the media:worker scope can act as a worker.
  const userKey = (await req('POST', '/api/developer/keys', { token: u.token, body: { name: 'u', scopes: ['chat'] } })).data.secret;
  assert.equal((await req('POST', '/api/v1/media-worker/claim', { token: userKey, body: W('w-user') })).status, 403);
  // Heartbeat with nothing queued.
  let c = await req('POST', '/api/v1/media-worker/claim', { token: key, body: W('w-one') });
  assert.equal(c.status, 200); assert.equal(c.data.job, null);
  // Now a video request is queued for the worker.
  ev = await send(u, chat, 'A short clip of waves', 'video');
  const v = ev.find((e) => e.event === 'video');
  assert.ok(v, JSON.stringify(ev.filter((e) => e.event !== 'delta')));
  assert.equal(v.data.job.kind, 'video_job'); assert.equal(v.data.job.provider, 'worker');
  const jobId = v.data.job.job_id;
  let j = (await req('GET', `/api/video-jobs/${jobId}`, { token: u.token })).data.job;
  assert.equal(j.stage, 'queued'); assert.equal(j.provider, 'worker'); assert.equal(j.progress, null);
  c = await req('POST', '/api/v1/media-worker/claim', { token: key, body: W('w-one') });
  assert.equal(c.data.job.id, jobId); assert.equal(c.data.job.kind, 'video'); assert.equal(c.data.job.prompt, 'A short clip of waves');
  assert.equal((await req('POST', '/api/v1/media-worker/claim', { token: key, body: W('w-two') })).data.job, null, 'a claimed job is not handed out twice');
  assert.equal((await req('POST', `/api/v1/media-worker/jobs/${jobId}/progress`, { token: key, body: { ...W('w-two'), progress: 50 } })).status, 403, 'another worker cannot report on it');
  await req('POST', `/api/v1/media-worker/jobs/${jobId}/progress`, { token: key, body: { ...W('w-one'), progress: 42, stage: 'generating' } });
  j = (await req('GET', `/api/video-jobs/${jobId}`, { token: u.token })).data.job;
  assert.equal(j.progress, 42); assert.equal(j.stage, 'generating');
  // Upload 2 MB parts; the server checks size, SHA-256 and the MP4 signature.
  const data = MP4(2 * 1024 * 1024 + 5000); const CH = c.data.job.chunk_bytes;
  const parts = [data.subarray(0, CH), data.subarray(CH)];
  for (const [i, p] of parts.entries()) {
    const r = await fetch(`${BASE}/api/v1/media-worker/jobs/${jobId}/parts/${i}`, { method: 'PUT', body: p, headers: { authorization: `Bearer ${key}`, 'x-approx-worker': 'w-one', 'content-type': 'application/octet-stream' } });
    assert.equal(r.status, 200, await r.text());
  }
  const done = (over) => req('POST', `/api/v1/media-worker/jobs/${jobId}/complete`, { token: key, body: { ...W('w-one'), parts: 2, size: data.length, sha256: sha(data), mime: 'video/mp4', ...over } });
  assert.equal((await done({ sha256: sha(Buffer.from('x')) })).status, 400, 'checksum mismatch is refused');
  assert.equal((await done({ mime: 'video/webm' })).status, 400, 'wrong file type is refused');
  const ok = await done({}); assert.equal(ok.status, 200, JSON.stringify(ok.data));
  j = (await req('GET', `/api/video-jobs/${jobId}`, { token: u.token })).data.job;
  assert.equal(j.status, 'completed'); assert.equal(j.file.kind, 'video'); assert.equal(j.progress, 100);
  // The stored file is the uploaded bytes (Range-served in parts).
  const r0 = await fetch(`${BASE}/api/files/${j.file.id}/download`, { headers: { authorization: `Bearer ${u.token}`, range: 'bytes=0-' } });
  assert.ok([200, 206].includes(r0.status));
  assert.ok((await r0.arrayBuffer()).byteLength > 0);
  // The chat message now carries the finished video, and the capability shows as working via the worker.
  const msgs = (await req('GET', `/api/chats/${chat.id}`, { token: u.token })).data.messages;
  assert.ok(msgs.some((m) => (m.attachments || []).some((a) => a.kind === 'video' && a.id === j.file.id)));
  const st = (await req('GET', '/api/status', { token: u.token })).data.features.status.video_generation;
  assert.equal(st.status, 'available'); assert.equal(st.provider, 'worker');
  // Another account cannot see the job.
  const o = await makeUser();
  assert.equal((await req('GET', `/api/video-jobs/${jobId}`, { token: o.token })).status, 404);
});

test('media worker: image job, retryable failure re-queues, final failure is shown', async () => {
  await resetWorkers();
  const key = await workerKey();
  const u = await makeUser(); const chat = await newChat(u);
  await req('POST', '/api/v1/media-worker/claim', { token: key, body: W('w-img', ['image']) });
  const ev = await send(u, chat, 'Draw a cat', 'image');
  const ij = ev.find((e) => e.event === 'image_job');
  assert.ok(ij, JSON.stringify(ev.filter((e) => e.event !== 'delta')));
  const jobId = ij.data.job.job_id;
  let c = await req('POST', '/api/v1/media-worker/claim', { token: key, body: W('w-img', ['image']) });
  assert.equal(c.data.job.id, jobId); assert.equal(c.data.job.kind, 'image');
  // Out of memory → retryable → back in the queue.
  assert.equal((await req('POST', `/api/v1/media-worker/jobs/${jobId}/fail`, { token: key, body: { ...W('w-img', ['image']), error: 'OOM', retryable: true } })).data.status, 'queued');
  c = await req('POST', '/api/v1/media-worker/claim', { token: key, body: W('w-img', ['image']) });
  assert.equal(c.data.job.id, jobId);
  const put = await fetch(`${BASE}/api/v1/media-worker/jobs/${jobId}/parts/0`, { method: 'PUT', body: PNG, headers: { authorization: `Bearer ${key}`, 'x-approx-worker': 'w-img' } });
  assert.equal(put.status, 200);
  const ok = await req('POST', `/api/v1/media-worker/jobs/${jobId}/complete`, { token: key, body: { ...W('w-img', ['image']), parts: 1, size: PNG.length, sha256: sha(PNG), mime: 'image/png' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const j = (await req('GET', `/api/video-jobs/${jobId}`, { token: u.token })).data.job;
  assert.equal(j.status, 'completed'); assert.equal(j.kind, 'image'); assert.equal(j.file.kind, 'image');
  const f = await fetch(`${BASE}/api/files/${j.file.id}/download`, { headers: { authorization: `Bearer ${u.token}` } });
  assert.equal(f.status, 200); assert.deepEqual(Buffer.from(await f.arrayBuffer()), PNG);
  // A second request fails for good: the chat shows the reason.
  const ev2 = await send(u, chat, 'Draw a dog', 'image');
  const id2 = ev2.find((e) => e.event === 'image_job').data.job.job_id;
  await req('POST', '/api/v1/media-worker/claim', { token: key, body: W('w-img', ['image']) });
  await req('POST', `/api/v1/media-worker/jobs/${id2}/fail`, { token: key, body: { ...W('w-img', ['image']), error: 'model crashed' } });
  const j2 = (await req('GET', `/api/video-jobs/${id2}`, { token: u.token })).data.job;
  assert.equal(j2.status, 'failed'); assert.match(j2.error, /model crashed/);
  // Turning image generation off in Settings stops it before anything is queued.
  assert.equal((await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { cap_image: false } } })).status, 200);
  const ev3 = await send(u, chat, 'Draw a bird', 'image');
  assert.match(JSON.stringify(ev3.find((e) => e.event === 'error') || ev3), /turned off/);
});
