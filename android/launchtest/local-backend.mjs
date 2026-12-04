// Local Approx backend for the emulator session test (CI only — never shipped, never used by the app in production).
// The real server + real database; Supabase Auth is the repository's test double (backend/test/fake-supabase.js), so a
// real account can be created and confirmed without email. The emulator reaches it at http://10.0.2.2:<port>.
//   node local-backend.mjs <port> <state-dir>
// Writes <state-dir>/account.json ({ email, password }) once the account is ready.
// Failure switch for the startup tests: write "503" or "hang" to <state-dir>/mode (anything else = normal).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const port = Number(process.argv[2] || 8787);
const state = path.resolve(process.argv[3] || 'local-backend-state');
fs.mkdirSync(path.join(state, 'data'), { recursive: true });
process.env.APPROX_DATA_DIR = path.join(state, 'data');
process.env.APPROX_ENV = 'test';
process.env.APPROX_DEV_PROVIDER = '1';

// Speech-model stand-in for the voice test: it checks the audio the app really recorded on the emulator microphone
// (a WAV, 16 kHz mono, with sound) and logs what it got to <state-dir>/stt.jsonl. Only recordings that contain sound
// get the fixed sentence back; silence gets [[NO_SPEECH]] (the real server then answers 422 no_speech).
const stt = http.createServer(async (q, s) => {
  const c = []; for await (const x of q) c.push(x);
  let info = {};
  try {
    const part = JSON.parse(Buffer.concat(c).toString()).contents[0].parts.find((p) => p.inline_data);
    const a = Buffer.from(part.inline_data.data, 'base64');
    info = { mime: part.inline_data.mime_type, riff: a.slice(0, 4).toString() === 'RIFF' && a.slice(8, 12).toString() === 'WAVE',
      rate: a.readUInt32LE(24), channels: a.readUInt16LE(22), seconds: (a.length - 44) / 32000, peak: 0 };
    for (let i = 44; i + 1 < a.length; i += 2) info.peak = Math.max(info.peak, Math.abs(a.readInt16LE(i)));
  } catch (e) { info = { error: String(e) }; }
  fs.appendFileSync(path.join(state, 'stt.jsonl'), JSON.stringify(info) + '\n');
  const heard = info.riff && info.peak > 1000;
  s.writeHead(200, { 'content-type': 'application/json' });
  s.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: heard ? 'Please summarise the quarterly report.' : '[[NO_SPEECH]]' }] } }] }));
});
await new Promise((r) => stt.listen(0, '127.0.0.1', r));
process.env.STT_URL = `http://127.0.0.1:${stt.address().port}/v1beta`;
process.env.STT_KEY = 'stand-in-not-a-key';
process.env.STT_MODEL = 'stand-in';

const backend = new URL('../../backend/', import.meta.url);
const { startFakeSupabase } = await import(new URL('test/fake-supabase.js', backend));
const supabase = await startFakeSupabase();
process.env.SUPABASE_URL = supabase.url;
process.env.SUPABASE_PUBLISHABLE_KEY = supabase.publishableKey;
process.env.SUPABASE_SECRET_KEY = supabase.secretKey;
const { createServer } = await import(new URL('src/server.js', backend));

const app = createServer();
const handle = app.listeners('request')[0];
const mode = () => { try { return fs.readFileSync(path.join(state, 'mode'), 'utf8').trim(); } catch { return ''; } };
const server = http.createServer((req, res) => {
  const m = mode();
  console.log(new Date().toISOString(), m || 'ok', req.method, req.url);
  if (m === '503') { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'unavailable', message: 'Service unavailable' } })); return; }
  if (m === 'hang') return;   // accept the connection and never answer
  handle(req, res);
});
await new Promise((r) => server.listen(port, '0.0.0.0', r));

// A real, confirmed account (sign-up → Supabase confirmation → sign-in works).
const email = `launchtest_${Date.now()}@example.com`, password = 'Launchtest42';
const base = `http://127.0.0.1:${port}`;
const su = await fetch(base + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, name: 'Launch Test' }) });
if (su.status !== 202) { console.error('signup failed', su.status, await su.text()); process.exit(1); }
supabase.confirm(email);
const li = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, client: 'mobile' }) });
if (li.status !== 200) { console.error('login check failed', li.status, await li.text()); process.exit(1); }
fs.writeFileSync(path.join(state, 'account.json'), JSON.stringify({ email, password }));
console.log(`local backend ready on :${port} with a confirmed account`);
