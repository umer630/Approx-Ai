// Voice input end to end in a real browser (Chromium). The microphone is Chromium's fake capture device playing a
// speech recording (VOICE_WAV, made with a speech synthesiser), so the real recording path runs: getUserMedia →
// MediaRecorder → 16 kHz WAV → POST /api/voice/transcribe → text in the composer.
// The speech MODEL is a local stand-in (isolated test): it validates the audio it receives (a real WAV, 16 kHz mono,
// with sound, long enough) and answers with a fixed sentence. A real speech-model test is separate (production).
//   VOICE_WAV=<speech.wav> S=<screenshot dir> node web/test/voice-e2e.cjs
const { chromium } = require('playwright');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const S = process.env.S || fs.mkdtempSync(path.join(os.tmpdir(), 'approx-voice-'));
const WAV = process.env.VOICE_WAV;
const results = [];
const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };

(async () => {
  if (!WAV || !fs.existsSync(WAV)) { console.error('VOICE_WAV must point to a speech recording'); process.exit(2); }
  // Speech-model stand-in: checks the audio the app really recorded.
  const got = []; let failNext = 0;
  const stt = http.createServer(async (q, s) => {
    const c = []; for await (const x of q) c.push(x);
    const body = JSON.parse(Buffer.concat(c).toString());
    const part = body.contents[0].parts.find((p) => p.inline_data);
    const a = Buffer.from(part.inline_data.data, 'base64');
    const info = { mime: part.inline_data.mime_type, riff: a.slice(0, 4).toString() === 'RIFF' && a.slice(8, 12).toString() === 'WAVE',
      rate: a.readUInt32LE(24), channels: a.readUInt16LE(22), seconds: (a.length - 44) / 32000, peak: 0 };
    for (let i = 44; i + 1 < a.length; i += 2) info.peak = Math.max(info.peak, Math.abs(a.readInt16LE(i)));
    got.push(info);
    if (failNext > 0) { failNext--; s.writeHead(500, { 'content-type': 'application/json' }); return s.end('{"error":{"message":"temporary failure"}}'); }
    s.writeHead(200, { 'content-type': 'application/json' });
    s.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Please summarise the quarterly report.' }] } }] }));
  });
  await new Promise((r) => stt.listen(0, '127.0.0.1', r));
  process.env.APPROX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-voice-db-'));
  process.env.APPROX_ENV = 'test'; process.env.APPROX_DEV_PROVIDER = '1';
  process.env.STT_URL = `http://127.0.0.1:${stt.address().port}/v1beta`; process.env.STT_KEY = 'stand-in-key'; process.env.STT_MODEL = 'stand-in';
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  process.env.SUPABASE_URL = supabase.url; process.env.SUPABASE_PUBLISHABLE_KEY = supabase.publishableKey; process.env.SUPABASE_SECRET_KEY = supabase.secretKey;
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `voice_${Date.now()}@example.com`, password = 'VoiceTest42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, name: 'Voice Tester' }) });
  supabase.confirm(email);

  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`, '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, permissions: ['microphone'] });
  // Track every microphone stream so the test can check they are all released.
  await ctx.addInitScript(() => {
    window.__tracks = [];
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => { const st = await orig(c); window.__tracks.push(...st.getTracks()); return st; };
  });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
  await p.getByRole('button', { name: 'Sign in' }).first().click();
  await p.waitForSelector('#prompt', { timeout: 15000 });
  const ta = p.locator('#prompt');
  const live = () => p.evaluate(() => window.__tracks.filter((t) => t.readyState === 'live').length);

  // 1. Centre microphone: record → stop → transcript in the composer, editable, not sent.
  await p.locator('.composer .mic').click();
  await p.waitForSelector('.rec-row', { timeout: 5000 });
  ok('microphone: the recorder appears with a timer', await p.locator('.rec-row .rec-clock').isVisible());
  await p.waitForTimeout(3500);
  ok('microphone: the waveform shows the real input level', Number(await p.locator('.rec-wave').getAttribute('data-samples') || 0) > 5, await p.locator('.rec-wave').getAttribute('data-samples'));
  await p.screenshot({ path: path.join(S, 'voice-recording.png') });
  await p.locator('.rec-row .rec-stop').click();
  await p.waitForFunction(() => document.getElementById('prompt').value.length > 0, null, { timeout: 15000 }).catch(() => {});
  ok('microphone: the transcript appears in the composer', (await ta.inputValue()) === 'Please summarise the quarterly report.', await ta.inputValue());
  const a1 = got.at(-1) || {};
  ok('the server received a real WAV recording (16 kHz mono, with sound, > 2 s)', a1.riff && a1.rate === 16000 && a1.channels === 1 && a1.peak > 1000 && a1.seconds > 2, JSON.stringify(a1));
  ok('nothing was sent automatically', await p.locator('article.msg.user').count() === 0);
  ok('the microphone is released after stopping', await live() === 0, `${await live()} live track(s)`);
  await p.screenshot({ path: path.join(S, 'voice-transcribed.png') });

  // 2. Plus menu → Voice: text typed earlier is kept, the transcript follows it.
  await ta.fill('Note:');
  await p.locator('.composer .plus').click();
  await p.getByRole('button', { name: 'Voice', exact: true }).click();
  await p.waitForSelector('.rec-row', { timeout: 5000 }); await p.waitForTimeout(2500);
  await p.locator('.rec-row .rec-stop').click();
  await p.waitForFunction(() => document.getElementById('prompt').value.length > 6, null, { timeout: 15000 }).catch(() => {});
  ok('Plus menu → Voice: transcript added after the existing text', (await ta.inputValue()) === 'Note: Please summarise the quarterly report.', await ta.inputValue());

  // 3. Failure → clear error + Retry (the same recording) → text.
  await ta.fill(''); failNext = 1; const before = got.length;
  await p.locator('.composer .mic').click(); await p.waitForTimeout(2500);
  await p.locator('.rec-row .rec-stop').click();
  await p.waitForSelector('.rec-row.error', { timeout: 15000 }).catch(() => {});
  ok('failed transcription: an error with Retry and Record again', await p.locator('.rec-row.error').count() === 1 && await p.locator('.rec-retry').isVisible() && await p.locator('.rec-again').isVisible(),
    await p.locator('.rec-state').innerText().catch(() => ''));
  ok('failed transcription: no text invented', (await ta.inputValue()) === '');
  await p.screenshot({ path: path.join(S, 'voice-error.png') });
  await p.locator('.rec-retry').click();
  await p.waitForFunction(() => document.getElementById('prompt').value.length > 0, null, { timeout: 15000 }).catch(() => {});
  ok('Retry transcribes the same recording', (await ta.inputValue()) === 'Please summarise the quarterly report.' && got.length === before + 2);

  // 4. Cancel restores the earlier text; nothing is uploaded.
  await ta.fill('keep me'); const n4 = got.length;
  await p.locator('.composer .mic').click(); await p.waitForTimeout(1500);
  await p.locator('.rec-row .rec-cancel').click(); await p.waitForTimeout(800);
  ok('Cancel restores the earlier text and uploads nothing', (await ta.inputValue()) === 'keep me' && got.length === n4);
  ok('the microphone is released after cancelling', await live() === 0);

  // 5. Send while recording: transcribe first, then send that text (never an empty message).
  await ta.fill(''); await p.locator('.composer .mic').click(); await p.waitForTimeout(2500);
  await p.locator('.rec-row .rec-send').click();
  await p.waitForSelector('article.msg.user', { timeout: 20000 }).catch(() => {});
  ok('Send while recording: the transcript is sent as the message', (await p.locator('article.msg.user').first().innerText().catch(() => '')).includes('Please summarise the quarterly report.'));
  ok('no console errors', errs.length === 0, errs.join(' | '));

  // 6. Microphone permission denied: a clear message, no recorder left open.
  const b2 = await chromium.launch();
  const c2 = await b2.newContext({ viewport: { width: 412, height: 860 } });
  const p2 = await c2.newPage();
  // The person blocked the microphone: headless Chromium cannot show or deny a real prompt, so getUserMedia throws exactly
  // what browsers throw on "Block" (DOMException NotAllowedError).
  await c2.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); }; });
  await p2.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p2.locator('input[type=email]').fill(email); await p2.locator('input[type=password]').first().fill(password);
  await p2.getByRole('button', { name: 'Sign in' }).first().click(); await p2.waitForSelector('#prompt', { timeout: 15000 });
  const denied = await p2.evaluate(async () => { try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); return 'granted'; } catch (e) { return e.name; } });
  console.log('  (browser reports a denied microphone as: ' + denied + ')');
  await p2.locator('.composer .mic').click(); await p2.waitForTimeout(2500);
  const toastText = await p2.locator('.toast').allInnerTexts().catch(() => []);
  ok('permission denied: explains how to allow the microphone, recorder closed', toastText.join(' ').includes('Microphone access was blocked') && await p2.locator('.rec-row').count() === 0, toastText.join(' | '));
  await b2.close();

  await browser.close(); app.close(); stt.close();
  const failed = results.filter(([, c]) => !c).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
