// The recording waveform must follow the REAL microphone level, not a canned animation.
// Chromium's fake capture device plays a WAV file as the microphone: run once with silence and once with a tone that
// is quiet, then loud. The bar heights drawn on the canvas are measured from its pixels.
//   node web/test/voice-wave-e2e.cjs            (writes the two WAVs itself)
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const path = require('path');
const fs = require('fs');
const os = require('os');

const S = process.env.S || fs.mkdtempSync(path.join(os.tmpdir(), 'approx-wave-'));
const results = [];
const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };

function wav(file, seconds, amp) {           // 16 kHz mono; amp(t) in 0..1 for a 440 Hz tone
  const rate = 16000, n = rate * seconds, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp(i / rate) * 30000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + i * 2);
  fs.writeFileSync(file, b);
}

(async () => {
  const silent = path.join(S, 'silence.wav'), tone = path.join(S, 'quiet-then-loud.wav');
  wav(silent, 30, () => 0);
  wav(tone, 30, (t) => ((t % 6) < 3 ? 0.02 : 0.9));   // 3 s quiet, 3 s loud, repeating
  process.env.APPROX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-wave-db-'));
  process.env.APPROX_ENV = 'test'; process.env.APPROX_DEV_PROVIDER = '1';
  process.env.STT_URL = 'http://127.0.0.1:9/v1beta'; process.env.STT_KEY = 'unused'; process.env.STT_MODEL = 'unused';
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  process.env.SUPABASE_URL = supabase.url; process.env.SUPABASE_PUBLISHABLE_KEY = supabase.publishableKey; process.env.SUPABASE_SECRET_KEY = supabase.secretKey;
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `wave_${Date.now()}@example.com`, password = 'WaveTest42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, name: 'Wave Tester' }) });
  supabase.confirm(email);

  async function record(file, label, ms, during) {
    const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${file}`] });
    const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, permissions: ['microphone'] });
    const p = await ctx.newPage();
    await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
    await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
    await p.getByRole('button', { name: 'Sign in' }).first().click();
    await p.waitForSelector('#prompt', { timeout: 15000 });
    await p.locator('.composer .mic').click();
    await p.waitForSelector('.rec-row', { timeout: 5000 });
    // Sample: the analyser RMS the page computed, and the tallest bar drawn in the newest 20 % of the canvas.
    const samples = [];
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      await p.waitForTimeout(250);
      samples.push(await p.evaluate(() => {
        const c = document.querySelector('.rec-wave'); const g = c.getContext('2d');
        const x0 = Math.floor(c.width * 0.8); const d = g.getImageData(x0, 0, c.width - x0, c.height).data;
        let top = c.height, bot = -1;
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width - x0; x++) if (d[(y * (c.width - x0) + x) * 4 + 3] > 200) { top = Math.min(top, y); bot = Math.max(bot, y); }
        return { t: performance.now(), rms: Number(c.dataset.level || 0), bar: bot < 0 ? 0 : (bot - top + 1) / c.height, live: c.dataset.live, state: document.querySelector('.rec-state').textContent, clock: document.querySelector('.rec-clock').textContent };
      }));
      if (during) await during(p, samples);
    }
    await p.screenshot({ path: path.join(S, `wave-${label}.png`), clip: await p.locator('.composer').boundingBox() });
    await p.locator('.rec-row .rec-cancel').click();
    await browser.close();
    return samples;
  }

  const sil = await record(silent, 'silence', 4000);
  ok('silence: meter is reading the microphone', sil.at(-1).live === '1', JSON.stringify(sil.at(-1)));
  ok('silence: bars stay flat (no fake motion)', Math.max(...sil.slice(4).map((s) => s.bar)) < 0.2, JSON.stringify(sil.map((s) => s.bar.toFixed(2))));

  let pausedBars = null;
  const ton = await record(tone, 'tone', 13000, async (p, s) => {
    if (s.length === 36) await p.locator('.rec-row .rec-pause').click();          // ~9 s: pause
    if (s.length === 44) { pausedBars = s.slice(37, 44); await p.locator('.rec-row .rec-pause').click(); }   // resume
  });
  const quiet = ton.filter((s) => s.rms > 0 && s.rms < 0.05), loud = ton.filter((s) => s.rms > 0.2);
  ok('tone: quiet and loud input both measured', quiet.length > 3 && loud.length > 3, `quiet ${quiet.length}, loud ${loud.length}`);
  const avg = (a) => a.reduce((x, s) => x + s.bar, 0) / a.length;
  ok('tone: bars are tall when the input is loud and short when quiet', avg(loud) > 0.6 && avg(quiet) < 0.35 && avg(loud) > avg(quiet) * 2,
    `loud ${avg(loud).toFixed(2)} quiet ${avg(quiet).toFixed(2)}`);
  ok('pause: state says Paused and the clock stops', pausedBars && pausedBars.every((s) => s.state === 'Paused') && new Set(pausedBars.map((s) => s.clock)).size === 1,
    JSON.stringify(pausedBars && pausedBars.map((s) => [s.state, s.clock])));
  ok('resume: recording continues', ton.at(-1).state === 'Recording', ton.at(-1).state);
  console.log(`screenshots: ${S}`);
  const failed = results.filter((r) => !r[1]).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
