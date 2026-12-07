// Unit tests for the worker's pure parts: WAV round trip, resampling, voice-activity detection, floor manager + barge-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { wavEncode, wavDecode, resample, rms, createVad, createFloor } from '../lib.mjs';

const tone = (n, amp = 0.3, f = 220, rate = 16000) => Int16Array.from({ length: n }, (_, i) => Math.round(Math.sin(i / rate * 2 * Math.PI * f) * amp * 32767));
const frames = (pcm, size = 160) => { const out = []; for (let i = 0; i < pcm.length; i += size) out.push(pcm.subarray(i, i + size)); return out; };

test('WAV encode/decode round trip, stereo mixdown, streamed data size', () => {
  const pcm = tone(1600); const back = wavDecode(wavEncode(pcm, 16000));
  assert.equal(back.rate, 16000); assert.deepEqual([...back.pcm], [...pcm]);
  const st = wavEncode(Int16Array.from([100, 300, -100, -300]), 8000); st.writeUInt16LE(2, 22);   // reinterpret as 2 channels
  assert.deepEqual([...wavDecode(st).pcm], [200, -200]);
  const streamed = wavEncode(pcm, 16000); streamed.writeUInt32LE(0xffffffff, 40);
  assert.equal(wavDecode(streamed).pcm.length, 1600);
  assert.throws(() => wavDecode(Buffer.from('nope')), /Not a WAV/);
});

test('resample keeps duration and level', () => {
  const up = resample(tone(16000), 16000, 48000); assert.equal(up.length, 48000);
  assert.ok(Math.abs(rms(up) - rms(tone(16000))) < 0.01);
  assert.equal(resample(tone(24000, 0.3, 220, 24000), 24000, 48000).length, 48000);
});

test('VAD: silence → nothing; speech then quiet → one phrase with pre-roll; blips ignored; long speech is cut', () => {
  const vad = createVad();
  let got = []; const feed = (pcm) => { for (const f of frames(pcm)) { const p = vad.push(f); if (p) got.push(p); } };
  feed(new Int16Array(16000)); assert.equal(got.length, 0);
  feed(tone(16000)); assert.equal(vad.speaking, true); feed(new Int16Array(16000));
  assert.equal(got.length, 1); assert.ok(got[0].length >= 16000 && got[0].length < 16000 + 16000, String(got[0].length));
  got = []; feed(tone(1600)); feed(new Int16Array(16000)); assert.equal(got.length, 0, 'a 100 ms blip is not a phrase');
  got = []; feed(tone(16000 * 16)); assert.equal(got.length, 1, 'cut at 15 s');
});

test('floor: one at a time, in order, waits for people, barge-in aborts only the current reply', async () => {
  const played = []; let human = false; let release;
  const floor = createFloor({ humansSpeaking: () => human, gapMs: 5, play: (item, signal) => new Promise((r) => {
    played.push(item.id); if (item.id === 'long') { release = r; signal.addEventListener('abort', () => r(), { once: true }); } else setTimeout(r, 10);
  }) });
  human = true; floor.push({ id: 'a' }); await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(played, [], 'nothing spoken over a person');
  human = false; await new Promise((r) => setTimeout(r, 40)); assert.deepEqual(played, ['a']);
  floor.push({ id: 'long' }); floor.push({ id: 'b' }); await new Promise((r) => setTimeout(r, 20));
  assert.equal(floor.speaking.id, 'long');
  human = true; assert.equal(floor.bargeIn(), true); assert.equal(floor.bargeIn(), false);
  await new Promise((r) => setTimeout(r, 40)); assert.deepEqual(played, ['a', 'long'], 'next reply waits while the person talks');
  human = false; await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(played, ['a', 'long', 'b']); assert.deepEqual(floor.stats, { spoken: 2, interrupted: 1 });
  floor.close(); floor.push({ id: 'c' }); await new Promise((r) => setTimeout(r, 20)); assert.equal(played.length, 3); void release;
});
