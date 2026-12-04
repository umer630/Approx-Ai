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
