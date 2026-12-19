// Google Meet pages in a real browser against a local stand-in Google OAuth + Meet REST API:
// "Not set up" honesty → Connect (consent → callback) → Test connection → Open Live Meetings → link a meeting →
// date/duration, participants, transcript with speakers, a question answered from it → a meeting that has not
// happened explains why there is no transcript → Disconnect.
// MOCK: Google is a local stand-in; this verifies Approx's flow, not Google.
//   S=<screenshot dir> node web/test/meet-e2e.cjs
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const http = require('http'); const path = require('path'); const fs = require('fs'); const os = require('os');
const results = []; const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const S = process.env.S || os.tmpdir();
(async () => {
  let BASE = ''; const revoked = [];
  const g = http.createServer(async (rq, rs) => {
    let b = ''; for await (const c of rq) b += c;
    const u = new URL(rq.url, 'http://x'); rs.setHeader('content-type', 'application/json');
    if (u.pathname === '/authorize') { rs.writeHead(302, { location: `${BASE}/api/connectors/oauth/callback?code=c1&state=${encodeURIComponent(u.searchParams.get('state'))}` }); return rs.end(); }
    if (u.pathname === '/token') return rs.end(JSON.stringify({ access_token: 'ya29.e2e', refresh_token: '1//r', expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/meetings.space.readonly' }));
    if (u.pathname === '/userinfo') return rs.end('{"email":"meet.person@example.com"}');
    if (u.pathname === '/revoke') { revoked.push(1); return rs.end('{}'); }
    if (rq.headers.authorization !== 'Bearer ya29.e2e') { rs.statusCode = 401; return rs.end('{}'); }
    const p = u.pathname.replace(/^\/v2\//, '');
    if (p.startsWith('spaces/')) return rs.end(JSON.stringify({ name: 'spaces/S1', meetingCode: p.slice(7) }));
    if (p === 'conferenceRecords') return rs.end(JSON.stringify({ conferenceRecords: (u.searchParams.get('filter') || '').includes('abc-defg-hij') ? [{ name: 'conferenceRecords/CR1', startTime: '2026-12-01T10:00:00Z', endTime: '2026-12-01T10:45:00Z' }] : [] }));
    if (p === 'conferenceRecords/CR1/participants') return rs.end(JSON.stringify({ participants: [{ name: 'conferenceRecords/CR1/participants/P1', signedinUser: { displayName: 'Sara' } }, { name: 'conferenceRecords/CR1/participants/P2', signedinUser: { displayName: 'Omar' } }] }));
    if (p === 'conferenceRecords/CR1/transcripts') return rs.end(JSON.stringify({ transcripts: [{ name: 'conferenceRecords/CR1/transcripts/T1', state: 'FILE_GENERATED' }] }));
    if (p === 'conferenceRecords/CR1/transcripts/T1/entries') return rs.end(JSON.stringify({ transcriptEntries: [{ participant: 'conferenceRecords/CR1/participants/P1', text: 'We launch on Friday.' }, { participant: 'conferenceRecords/CR1/participants/P2', text: 'I will write the release notes.' }] }));
    rs.statusCode = 404; rs.end('{}');
  });
  await new Promise((r) => g.listen(0, '127.0.0.1', r));
  const G = `http://127.0.0.1:${g.address().port}`;
  // A stand-in model so the Q&A has a real generation path (the dev simulator is not accepted for meetings).
  const model = http.createServer(async (rq, rs) => { let b = ''; for await (const c of rq) b += c;
    if (rq.url.endsWith('/models')) { rs.setHeader('content-type', 'application/json'); return rs.end('{"data":[]}'); }
    rs.setHeader('content-type', 'text/event-stream'); rs.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '[stand-in model] Omar writes the release notes.' } }] })}\n\ndata: [DONE]\n\n`); });
  await new Promise((r) => model.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { APPROX_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'approx-mt-')), APPROX_ENV: 'test', APPROX_DEV_PROVIDER: '1', APPROX_CONNECTOR_KEY: 'test-key-123456789',
    GAGA_API_KEY: 'test-only', GAGA_API_URL: `http://127.0.0.1:${model.address().port}`,
    GOOGLE_OAUTH_AUTHORIZE_URL: `${G}/authorize`, GOOGLE_OAUTH_TOKEN_URL: `${G}/token`, GOOGLE_OAUTH_TEST_URL: `${G}/userinfo`, GOOGLE_OAUTH_REVOKE_URL: `${G}/revoke`, MEET_API_URL: `${G}/v2` });
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  Object.assign(process.env, { SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey, SUPABASE_SECRET_KEY: supabase.secretKey });
  const { createServer } = await import(path.join(__dirname, '../../backend/src/server.js'));
  const app = createServer(); await new Promise((r) => app.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${app.address().port}`;
  const email = `mt_${Date.now()}@example.com`, password = 'Meeting42x';
  await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); supabase.confirm(email);
  const browser = await chromium.launch(); const p = await (await browser.newContext({ viewport: { width: 1180, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
  await p.locator('input[type=email]').fill(email); await p.locator('input[type=password]').first().fill(password);
  await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForSelector('#prompt');

  // 1. Without Google client credentials the page says exactly what is missing and offers no Connect button.
  await p.goto(BASE + '/#/settings/meet'); await p.waitForSelector('.alert.warn');
  const t1 = await p.locator('#main').innerText();
  ok('no credentials → "Not set up" names the missing variables', /Not set up on this server/.test(t1) && /GOOGLE_CLIENT_ID \/ GOOGLE_CLIENT_SECRET/.test(t1));
  ok('no fake Connect button without credentials', !(await p.locator('button', { hasText: 'Connect Google account' }).count()));
  // 2. With credentials (server restart not needed: read per request).
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'gid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'gsecret' });
  await p.reload(); await p.waitForSelector('button:has-text("Connect Google account")');
  ok('credentials present → Connect offered, status Not connected', /No Google account connected/.test(await p.locator('#main').innerText()));
  await p.locator('button', { hasText: 'Connect Google account' }).click();
  await p.waitForURL(/connected=google-meet/); await p.goto(BASE + '/#/settings/meet'); await p.waitForSelector('button:has-text("Test connection")');
  ok('consent → callback → connected account shown', /meet\.person@example\.com/.test(await p.locator('#main').innerText()));
  await p.locator('button', { hasText: 'Test connection' }).click(); await p.waitForSelector('.alert.ok');
  ok('test connection uses a real Meet API call', /Test passed/.test(await p.locator('.alert.ok').innerText()));
  await p.screenshot({ path: path.join(S, 'mt-1-settings.png') });
  await p.locator('a', { hasText: 'Open Live Meetings' }).click(); await p.waitForURL(/#\/meetings$/);
  ok('"Open Live Meetings" opens the meetings page', true);
  // 3. Link a meeting → details.
  const csrf = await p.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrf_token);
  const mk = (url, title) => p.evaluate(async ([u, t, c]) => (await (await fetch('/api/meetings', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': c }, body: JSON.stringify({ url: u, title: t }) })).json()).meeting, [url, title, csrf]);
  const m = await mk('https://meet.google.com/abc-defg-hij', 'Launch sync');
  await p.goto(`${BASE}/#/meetings/${m.id}`); await p.waitForSelector('button:has-text("Check Google Meet")');
  await p.locator('button', { hasText: 'Check Google Meet' }).click(); await p.waitForSelector('text=45 min');
  ok('date and duration from the conference record', /45 min/.test(await p.locator('#main').innerText()));
  ok('participants listed', /Sara, Omar/.test(await p.locator('#main').innerText()));
  await p.locator('button', { hasText: 'Show transcript' }).click(); await p.waitForSelector('.mt-tx-line');
  const tx = await p.locator('.mt-tx').innerText();
  ok('transcript with speakers', /Sara: We launch on Friday\./.test(tx) && /Omar: I will write the release notes\./.test(tx), tx);
  await p.locator('.mt-ask input').fill('Who writes the release notes?'); await p.locator('.mt-ask button', { hasText: 'Ask' }).click();
  await p.waitForSelector('.mt-ask .card, .mt-ask .alert');
  ok('question answered from the transcript', /Answered from 2 transcript entries/.test(await p.locator('.mt-ask').innerText()), await p.locator('.mt-ask').innerText());
  await p.screenshot({ path: path.join(S, 'mt-2-meeting.png'), fullPage: true });
  // 4. A meeting that has not happened.
  const m2 = await mk('https://meet.google.com/xyz-abcd-efg', 'Next week');
  await p.goto(`${BASE}/#/meetings/${m2.id}`); await p.waitForSelector('button:has-text("Show transcript")');
  await p.locator('button', { hasText: 'Show transcript' }).click(); await p.waitForSelector('.mt-tx button:has-text("Check again")');
  ok('no transcript → honest reason, nothing invented', /not taken place yet/.test(await p.locator('.mt-tx').innerText()));
  // 5. Disconnect.
  await p.goto(BASE + '/#/settings/meet'); await p.waitForSelector('button:has-text("Disconnect")');
  await p.locator('button', { hasText: 'Disconnect' }).first().click(); await p.locator('.sheet button', { hasText: 'Disconnect' }).click();
  await p.waitForSelector('text=No Google account connected');
  ok('disconnect revokes at Google and clears the account', revoked.length === 1);
  await p.setViewportSize({ width: 412, height: 860 }); await p.goto(`${BASE}/#/meetings/${m.id}`); await p.waitForSelector('.mt-ask');
  ok('phone: no horizontal overflow', await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); app.close(); g.close(); model.close(); supabase.close();
  const f = results.filter((r) => !r[1]).length; console.log(`\n${results.length - f}/${results.length} passed`); process.exit(f ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
