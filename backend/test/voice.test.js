// Voice transcription endpoint. The speech provider is a local stand-in (isolated test): it checks the request Approx
// sends (audio bytes, MIME type, server key) and returns canned answers, so every outcome path is exercised.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { req, makeUser, close } from './helpers.js';

const seen = [];
let answer = () => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: 'Good morning, this is a test.' }] } }] } });
const fake = http.createServer(async (q, s) => {
  const chunks = []; for await (const c of q) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  seen.push({ url: q.url, key: q.headers['x-goog-api-key'], body });
  const a = answer(q.url);
  s.writeHead(a.status, { 'content-type': 'application/json' }); s.end(JSON.stringify(a.body));
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.STT_URL = `http://127.0.0.1:${fake.address().port}/v1beta`;
process.env.STT_KEY = 'stt-test-key-not-real';
process.env.STT_MODEL = 'audio-model-a';
after(() => { fake.close(); close(); delete process.env.STT_URL; delete process.env.STT_KEY; delete process.env.STT_MODEL; });

const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4000, 7)]);
const send = (token, body = wav, type = 'audio/wav') => req('POST', '/api/voice/transcribe', { token, raw: true, body, headers: { 'content-type': type } });

test('transcribes a recording: the audio and MIME type reach the speech model with the server key; the text comes back', async () => {
  const u = await makeUser(); seen.length = 0;
  const r = await send(u.token);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.text, 'Good morning, this is a test.');
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /\/models\/audio-model-a:generateContent$/);
  assert.equal(seen[0].key, 'stt-test-key-not-real');
  const audio = seen[0].body.contents[0].parts.find((p) => p.inline_data);
  assert.equal(audio.inline_data.mime_type, 'audio/wav');
  assert.deepEqual(Buffer.from(audio.inline_data.data, 'base64'), wav, 'the exact recording is sent');
  assert.ok(!JSON.stringify(r.data).includes('stt-test-key'), 'the key never reaches the client');
});

test('no thinking budget is sent: current models reject thinkingBudget 0 with a bare HTTP 400 (Jan 2027 root cause)', async () => {
  const u = await makeUser(); seen.length = 0;
  const r = await send(u.token);
  assert.equal(r.status, 200);
  assert.equal(seen[0].body.generationConfig.thinkingConfig, undefined);
  assert.equal(seen[0].body.generationConfig.temperature, 0);
});

test('the exact production failure: a bare 400 "invalid argument" from one model falls through to the next; the person gets the transcript', async () => {
  const u = await makeUser(); seen.length = 0;
  const prev = answer;
  answer = (url) => url.includes('audio-model-a') ? { status: 400, body: { error: { code: 400, message: 'Request contains an invalid argument.', status: 'INVALID_ARGUMENT' } } }
    : { status: 200, body: { candidates: [{ content: { parts: [{ text: 'Recovered on the next model.' }] } }] } };
  try {
    const r = await send(u.token);
    assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.text, 'Recovered on the next model.');
    assert.match(seen[1].url, /\/models\/gemini-3\.5-flash-lite:generateContent$/, 'current default model, not a retired 2.5 model');
  } finally { answer = prev; }
});

test('every model failing: a specific reason, never a generic "HTTP 400"; a retired model says so; bad credentials are not retried', async () => {
  const u = await makeUser(); const prev = answer;
  try {
    answer = () => ({ status: 400, body: { error: { message: 'Request contains an invalid argument.' } } });
    seen.length = 0; let r = await send(u.token);
    assert.equal(r.status, 502); assert.doesNotMatch(r.data.error.message, /HTTP 400/);
    assert.match(r.data.error.message, /configuration problem, not your recording/);
    assert.equal(seen.length, 3, 'each configured model is asked exactly once (no retry loop)');
    answer = () => ({ status: 404, body: { error: { message: 'This model is no longer available to new users.' } } });
    r = await send(u.token); assert.match(r.data.error.message, /no longer available/);
    answer = () => ({ status: 403, body: { error: { message: 'denied' } } });
    seen.length = 0; r = await send(u.token);
    assert.equal(r.status, 502); assert.equal(seen.length, 1, 'bad credentials: no pointless retries');
  } finally { answer = prev; }
});

test('no speech → 422 no_speech (no invented text); provider errors → clear message, no key leak', async () => {
  const u = await makeUser();
  answer = () => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: '[[NO_SPEECH]]' }] } }] } });
  let r = await send(u.token);
  assert.equal(r.status, 422); assert.equal(r.data.error.code, 'no_speech');
  answer = () => ({ status: 200, body: { candidates: [] } });
  r = await send(u.token);
  assert.equal(r.status, 422, 'an empty answer is not a transcript');
  answer = () => ({ status: 403, body: { error: { message: 'API key stt-test-key-not-real invalid' } } });
  r = await send(u.token);
  assert.equal(r.status, 502); assert.equal(r.data.error.code, 'transcription_failed');
  assert.ok(!JSON.stringify(r.data).includes('stt-test-key'), 'the key never reaches the client');
});

test('a model at its quota limit falls back to the next model', async () => {
  const u = await makeUser(); seen.length = 0;
  answer = (url) => url.includes('audio-model-a') ? { status: 429, body: { error: { message: 'quota' } } }
    : { status: 200, body: { candidates: [{ content: { parts: [{ text: 'Second model heard this.' }] } }] } };
  const r = await send(u.token);
  assert.equal(r.status, 200); assert.equal(r.data.text, 'Second model heard this.');
  assert.equal(seen.length, 2);
});

test('input checks: sign-in required, audio types only, not empty, size limit', async () => {
  const u = await makeUser();
  assert.equal((await send(null)).status, 401);
  assert.equal((await send(u.token, wav, 'application/json')).status, 415);
  assert.equal((await send(u.token, Buffer.alloc(200))).status, 400, 'a near-empty recording is refused');
  assert.equal((await send(u.token, Buffer.alloc(3_600_000))).status, 413);
});

test('status reports whether transcription is configured; without a key the endpoint says so (503), never fakes text', async () => {
  const u = await makeUser();
  assert.equal((await req('GET', '/api/voice/status', { token: u.token })).data.transcription, 'available');
  const saved = { STT_KEY: process.env.STT_KEY, GAGA: process.env.GAGA_API_KEY, GEM: process.env.GEMINI_API_KEY };
  delete process.env.STT_KEY; delete process.env.GAGA_API_KEY; delete process.env.GEMINI_API_KEY;
  try {
    assert.equal((await req('GET', '/api/voice/status', { token: u.token })).data.transcription, 'unavailable');
    const r = await send(u.token);
    assert.equal(r.status, 503); assert.equal(r.data.error.code, 'voice_unavailable');
  } finally {
    process.env.STT_KEY = saved.STT_KEY;
    if (saved.GAGA) process.env.GAGA_API_KEY = saved.GAGA; if (saved.GEM) process.env.GEMINI_API_KEY = saved.GEM;
  }
});

test('speech self-test: the bundled recording goes through transcribe(); pass needs the known sentence; no auth, no secrets', async () => {
  const { wordMatch, SELFTEST_SENTENCE } = await import('../src/routes/voice.js');
  assert.equal(wordMatch(SELFTEST_SENTENCE, 'Please summarize the quarterly report for the board meeting on Thursday'), 1);
  assert.ok(wordMatch(SELFTEST_SENTENCE, 'Hello there') < 0.2);
  seen.length = 0;
  answer = () => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: 'Please summarize the quarterly report for the board meeting on Thursday.' }] } }] } });
  const r = await req('GET', '/api/voice/selftest');
  assert.equal(r.status, 200); assert.equal(r.data.status, 'pass', JSON.stringify(r.data)); assert.ok(r.data.audio_seconds > 3);
  const sent = Buffer.from(seen[0].body.contents[0].parts.find((p) => p.inline_data).inline_data.data, 'base64');
  assert.equal(sent.slice(0, 4).toString(), 'RIFF'); assert.equal(sent.readUInt32LE(24), 16000);
  assert.ok(!JSON.stringify(r.data).includes('stt-test-key'));
  assert.equal((await req('GET', '/api/voice/selftest')).data.cached, true, 'reused for 10 minutes');
});
