// Video generation (async provider job → stored chunked MP4 → Range playback), video upload in chunks, per-chat skills.
// MOCK: the video service and the text model are local stand-ins with the real services' request/response shapes
// (no open internet here). Production verification is separate: /api/video/selftest against the real service.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close, parseSse, db } from './helpers.js';

const serve = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const readBody = async (rq) => { const b = []; for await (const c of rq) b.push(c); return Buffer.concat(b); };
// A 5 MB "MP4": real ftyp header, then filler — larger than one 2 MB storage chunk, so chunking and Range are exercised.
const MP4 = Buffer.alloc(5 * 1024 * 1024 + 123, 7);
Buffer.from([0, 0, 0, 0x18]).copy(MP4, 0); Buffer.from('ftypisom', 'latin1').copy(MP4, 4);
let mode = 'ok'; let polls = 0; let started = 0;
const vid = await serve(async (rq, rs) => {
  const V = `http://127.0.0.1:${vid.address().port}`;
  const body = await readBody(rq);
  rs.setHeader('content-type', 'application/json');
  assert.equal(rq.headers['x-goog-api-key'], 'video-test-key', 'the server key is sent only in a header');
  if (rq.method === 'POST' && rq.url.endsWith(':predictLongRunning')) {
    if (mode === 'limit0') { rs.statusCode = 429; return rs.end(JSON.stringify({ error: { code: 429, message: 'Quota exceeded for metric: generate_requests, limit: 0. Your free tier ... key AIzaSyFAKEFAKEFAKEFAKE' } })); }
    if (rq.url.includes('veo-3.0-fast')) { rs.statusCode = 404; return rs.end('{"error":{"message":"model not found"}}'); }   // next model is tried
    const j = JSON.parse(body); assert.match(j.instances[0].prompt, /sunrise/);
    started++; return rs.end(JSON.stringify({ name: `models/veo-3.0-generate-001/operations/op${started}` }));
  }
  if (rq.url.includes('/operations/')) {
    polls++;
    if (rq.url.endsWith('op2')) return rs.end(JSON.stringify({ name: 'x', done: true, response: { generateVideoResponse: { raiMediaFilteredReasons: ['filtered'] } } }));
    return rs.end(JSON.stringify(polls < 2 ? { name: 'x', done: false } : { name: 'x', done: true, response: { generateVideoResponse: { generatedSamples: [{ video: { uri: `${V.replace('http', 'http')}/files/v.mp4:download?alt=media` } }] } } }));
  }
  if (rq.url.startsWith('/files/')) { rs.setHeader('content-type', 'video/mp4'); return rs.end(MP4); }
  if (rq.method === 'GET' && rq.url.startsWith('/models/')) return rs.end(JSON.stringify({ name: 'm', supportedGenerationMethods: ['predictLongRunning'] }));
  rs.statusCode = 404; rs.end('{}');
});
let lastMessages = null;
const model = await serve(async (rq, rs) => {
  const b = (await readBody(rq)).toString();
  if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
  lastMessages = JSON.parse(b).messages;
  rs.setHeader('content-type', 'text/event-stream');
  rs.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '[stand-in] ok' } }] })}\n\ndata: [DONE]\n\n`);
});
Object.assign(process.env, { VIDEO_GEN_KEY: 'video-test-key', GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}` });
// downloadVideo only accepts https links from the provider; the stand-in serves http, so allow it in tests only.
process.env.VIDEO_GEN_URL = `http://127.0.0.1:${vid.address().port}`;
after(() => { vid.close(); model.close(); close(); });
const newChat = async (u) => (await req('POST', '/api/chats', { token: u.token, body: {} })).data.chat;
const poll = async (u, id) => { await db.run('UPDATE video_jobs SET checked_at = 0 WHERE id = ?', id); return (await req('GET', `/api/video-jobs/${id}`, { token: u.token })).data.job; };

test('video: chat starts a real provider job, polling stores the MP4 in chunks, Range playback returns the exact bytes', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const ev = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'A sunrise over the sea', tool: 'video' } })).data);
  assert.equal(ev[0].event, 'status'); assert.equal(ev[0].data.stage, 'video');
  const job = ev.find((e) => e.event === 'video')?.data.job;
  assert.ok(job?.job_id, JSON.stringify(ev.map((e) => e.event)));
  assert.equal(job.status, 'running');
  const done = ev.find((e) => e.event === 'done').data;
  assert.equal(done.attachments[0].job_id, job.job_id, 'the reply carries the job so the app can follow it after a reload');
  const row = await db.one('SELECT * FROM video_jobs WHERE id = ?', job.job_id);
  assert.equal(row.model, 'veo-3.0-generate-001', 'a missing model (404) moves on to the next one');
  // Not polled more than once per 5 s per job (several tabs): an immediate check does not call the provider.
  const p0 = polls; await req('GET', `/api/video-jobs/${job.job_id}`, { token: u.token }); assert.equal(polls, p0);
  assert.equal((await poll(u, job.job_id)).status, 'running');
  const fin = await poll(u, job.job_id);
  assert.equal(fin.status, 'completed', JSON.stringify(fin));
  assert.equal(fin.file.size, MP4.length);
  // Someone else cannot see the job.
  const other = await makeUser();
  assert.equal((await req('GET', `/api/video-jobs/${job.job_id}`, { token: other.token })).status, 404);
  // The message now holds the stored video (reload shows the player, not the job).
  const saved = (await req('GET', `/api/chats/${c.id}`, { token: u.token })).data.messages.at(-1);
  assert.equal(saved.attachments[0].kind, 'video'); assert.equal(saved.attachments[0].id, fin.file.id);
  // Range download, chunk by chunk, reassembles the exact bytes.
  const parts = []; let start = 0;
  while (start < MP4.length) {
    const r = await req('GET', `/api/files/${fin.file.id}/download`, { token: u.token, headers: { range: `bytes=${start}-` } });
    assert.equal(r.status, 206); assert.match(r.headers.get('content-range'), new RegExp(`^bytes ${start}-\\d+/${MP4.length}$`));
    const b = Buffer.from(typeof r.data === 'string' ? r.data : await r.data.arrayBuffer?.() || r.data, typeof r.data === 'string' ? 'latin1' : undefined);
    parts.push(b); start += b.length; assert.ok(b.length <= 2 * 1024 * 1024);
  }
  assert.ok(Buffer.concat(parts).equals(MP4), 'exact bytes');
  assert.equal((await req('GET', `/api/files/${fin.file.id}/download`, { token: u.token, headers: { range: `bytes=${MP4.length + 5}-` } })).status, 416);
  // Video capability becomes Available only now — after a real video was made.
  const st = (await req('GET', '/api/status', { token: u.token })).data.features.status;
  assert.equal(st.video_generation.status, 'available');
  // Deleting removes every stored chunk.
  const key = (await db.one('SELECT storage_key FROM files WHERE id = ?', fin.file.id)).storage_key;
  assert.equal((await req('DELETE', `/api/files/${fin.file.id}`, { token: u.token })).status, 200);
  const left = await db.one("SELECT COUNT(*) n FROM file_blobs WHERE key LIKE ?", `${key}%`).catch(() => ({ n: 0 }));
  assert.equal(left?.n || 0, 0);
});

test('video: a filtered result fails the job with a clear message; "limit: 0" says billing is needed; keys never leak', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const ev = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'A sunrise in the mountains', tool: 'video' } })).data);
  const job = ev.find((e) => e.event === 'video').data.job;
  const j = await poll(u, job.job_id);
  assert.equal(j.status, 'failed'); assert.match(j.error, /content policy/);
  mode = 'limit0';
  const ev2 = parseSse((await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'A sunrise', tool: 'video' } })).data);
  mode = 'ok';
  const err = ev2.find((e) => e.event === 'error').data;
  assert.equal(err.code, 'video_generation_failed'); assert.match(err.message, /billing/);
  assert.doesNotMatch(JSON.stringify(ev2), /AIza|video-test-key|veo|google/i);
  const t = (await req('GET', '/api/video/selftest')).data;
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.equal(started, 2, 'the self-test never starts a (paid) generation');
});

test('video upload: chunked upload is verified (size, magic bytes) and plays back; non-video bytes are rejected', async () => {
  const u = await makeUser();
  const s = (await req('POST', '/api/files/video-uploads', { token: u.token, body: { filename: 'clip.mp4', size: MP4.length } })).data;
  assert.equal(s.chunks, 3);
  for (let i = 0; i < s.chunks; i++) {
    const r = await req('PUT', `/api/files/${s.id}/chunks/${i}`, { token: u.token, raw: true, body: MP4.subarray(i * s.chunk_size, (i + 1) * s.chunk_size), headers: { 'content-type': 'application/octet-stream' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  assert.equal((await req('PUT', `/api/files/${s.id}/chunks/0`, { token: u.token, raw: true, body: Buffer.alloc(10), headers: { 'content-type': 'application/octet-stream' } })).status, 400, 'wrong chunk size');
  const done = await req('POST', `/api/files/${s.id}/complete`, { token: u.token, body: {} });
  assert.equal(done.status, 200, JSON.stringify(done.data)); assert.equal(done.data.file.kind, 'video');
  const r = await req('GET', `/api/files/${s.id}/download`, { token: u.token, headers: { range: 'bytes=0-99' } });
  assert.equal(r.status, 206); assert.equal(r.headers.get('content-type'), 'video/mp4');
  // A "video" that is really something else is deleted.
  const bad = (await req('POST', '/api/files/video-uploads', { token: u.token, body: { filename: 'x.mp4', size: 1000 } })).data;
  await req('PUT', `/api/files/${bad.id}/chunks/0`, { token: u.token, raw: true, body: Buffer.alloc(1000, 65), headers: { 'content-type': 'application/octet-stream' } });
  assert.equal((await req('POST', `/api/files/${bad.id}/complete`, { token: u.token, body: {} })).status, 415);
  assert.equal(await db.one('SELECT id FROM files WHERE id = ?', bad.id), undefined);
  assert.equal((await req('POST', '/api/files/video-uploads', { token: u.token, body: { filename: 'x.exe', size: 1000 } })).status, 415);
  assert.equal((await req('POST', '/api/files/video-uploads', { token: u.token, body: { filename: 'big.mp4', size: 80 * 1024 * 1024 } })).status, 413);
});

test('skills: created per person, switched on per chat, followed by the model; other people cannot use them', async () => {
  const u = await makeUser(); const c = await newChat(u);
  const k = (await req('POST', '/api/skills', { token: u.token, body: { name: 'Pirate voice', instructions: 'Always answer like a friendly pirate.' } })).data.skill;
  assert.ok(k.id);
  assert.equal((await req('PUT', `/api/chats/${c.id}/skills`, { token: u.token, body: { enabled: [k.id] } })).status, 200);
  assert.deepEqual((await req('GET', `/api/chats/${c.id}/skills`, { token: u.token })).data.enabled, [k.id]);
  await req('POST', `/api/chats/${c.id}/messages`, { token: u.token, body: { content: 'Hello' } });
  const sys = lastMessages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  assert.match(sys, /Pirate voice[\s\S]*friendly pirate/);
  const other = await makeUser(); const c2 = await newChat(other);
  const r = await req('PUT', `/api/chats/${c2.id}/skills`, { token: other.token, body: { enabled: [k.id] } });
  assert.ok(r.status === 400 || r.status === 404 || (r.status === 200 && r.data.enabled.length === 0), JSON.stringify(r));
  assert.equal((await req('DELETE', `/api/skills/${k.id}`, { token: u.token })).status, 200);
  assert.deepEqual((await req('GET', `/api/chats/${c.id}/skills`, { token: u.token })).data.enabled, []);
});
