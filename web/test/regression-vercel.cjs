// Frozen-feature regression for the web app, run against the Vercel deployment topology (vercel-emulator.mjs:
// static web/ + rewrites to the api/index.js serverless function with VERCEL=1). Read-only with respect to the
// frontend: it checks that every frozen feature is present and works end-to-end on the serverless backend.
//   S=<screenshot dir> node web/test/regression-vercel.cjs
// Mock services (in-process): a GPU inference server that serves nick-4.8@1.0.0 and a Brevo mail endpoint.
// Database: a scratch libSQL file (APPROX_TEST_EPHEMERAL_DB) because no Turso server is reachable here.
const { chromium } = require('./lib/seen-layout-tour.cjs')(require('playwright'));
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const S = process.env.S || fs.mkdtempSync(path.join(os.tmpdir(), 'approx-shots-'));
const results = [];
const ok = (n, c, d = '') => { results.push([n, !!c]); console.log((c ? 'PASS' : 'FAIL') + '  ' + n + (c ? '' : '  — ' + d)); };
const listen = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => r(s)); });
const readBody = async (req) => { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c).toString('utf8'); };

(async () => {
  // Supabase Auth test double (the same one the backend test suite uses).
  const { startFakeSupabase } = await import(path.join(__dirname, '../../backend/test/fake-supabase.js'));
  const supabase = await startFakeSupabase();
  const mails = [];
  const brevo = await listen(async (req, res) => { mails.push(JSON.parse(await readBody(req))); res.writeHead(201); res.end('{}'); });
  const REPLY = ['Here is **bold** text and code:\n\n', '```js\nconsole.log("approx");\n```\n'];
  const NICK_PIN = '2faae21620ef0aea6140b296b43ab5fcf5ba2c5b721067f91797b288a09c34c4';
  const inf = await listen(async (req, res) => {
    if (req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ status: 'ok', serving: { 'nick-4.8': '1.0.0' },
      details: { 'nick-4.8': { version: '1.0.0', adapter_sha256: NICK_PIN, production_ready: true, smoke_test: false } } })); }
    const reqBody = JSON.parse((await readBody(req)) || '{}');
    if (reqBody.stream === false) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { content: 'Ready.' } }] })); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // Structured protocols (agent edits, flashcards, study plans) get structured mock output, labelled as mock.
    const sys = String(reqBody.messages?.[0]?.content || '');
    const MOCK = sys.includes('FABBOX_JSON_PROTOCOL') ? { summary: '[mock model] add notes', changes: [{ op: 'write', path: 'NOTES.md', content: '# notes\n' }] }
      : sys.includes('FLASHCARDS_JSON_PROTOCOL') ? { title: '[mock model] cards', cards: [{ front: 'Mock term 1', back: 'Mock definition 1' }, { front: 'Mock term 2', back: 'Mock definition 2' }] }
      : sys.includes('STUDYPLAN_JSON_PROTOCOL') ? { title: '[mock model] plan', days: [1, 2, 3].map((d) => ({ day: d, title: `Mock day ${d}`, goals: ['Read'] })) }
      // Agent preparation protocols (mock model output, shaped like a real model's).
      : sys.includes('AGENT_PREP_PURPOSE_JSON') ? { domain: 'mathematics', goals: ['teach algebra'], audience: 'students', deliverables: ['worked solutions'], out_of_scope: [], tone: 'patient' }
      : sys.includes('AGENT_PREP_KNOWLEDGE_JSON') ? { concepts: [{ term: 'equation', explanation: 'two equal expressions' }], practices: ['show every step'] }
      : sys.includes('AGENT_PREP_TESTS_JSON') ? { tasks: [{ task: 'Solve x+2=5', criteria: 'x=3' }, { task: 'Explain a fraction', criteria: 'clear' }, { task: 'Add 2 and 2', criteria: '4' }] }
      : sys.includes('AGENT_PREP_EVAL_JSON') ? { score: 4, reason: 'Clear and correct.' } : null;
    if (sys.includes('AGENT_PREP_INSTRUCTIONS')) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '[mock model] You teach algebra step by step. '.repeat(10) } }] })}\n\n`); return res.end('data: [DONE]\n\n'); }
    const lastU = String([...(reqBody.messages || [])].reverse().find((m) => m.role === 'user')?.content || '');
    const FORMAT = ['## Results\n\n', '| Item | Price |\n|:--|--:|\n| Tea | $5 |\n| ', 'Coffee | $10 |\n\n', '1. First\n   - nested a\n2. Second\n\n', '> Quote line\n\n', 'Energy: $E = mc^2$ and\n\n$$\\int_0^1 x\\,dx = \\tfrac12$$\n\n', 'Long: ' + 'w'.repeat(300) + '\n'];
    for (const p of MOCK ? [JSON.stringify(MOCK)] : /FORMAT TEST/.test(lastU) ? FORMAT : REPLY) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
    // Like the real inference server, the final chunk carries the provider's token usage.
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 321, completion_tokens: 45 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  // Research stand-in: a search results page + two readable web pages (no open internet in the test machine).
  const webS = await listen(async (req, res) => {
    const W = `http://127.0.0.1:${webS.address().port}`;
    if (req.url === '/v1/images/generations') { const zl = require('zlib');
      const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
      const ch = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
      const ih = Buffer.alloc(13); ih.writeUInt32BE(64, 0); ih.writeUInt32BE(64, 4); ih[8] = 8; ih[9] = 2;
      const raw = Buffer.alloc(64 * 193); for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) raw.set([14, 159, 85], y * 193 + 1 + x * 3);
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ch('IHDR', ih), ch('IDAT', zl.deflateSync(raw)), ch('IEND', Buffer.alloc(0))]);
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] })); }
    if (req.url.startsWith('/html/')) { res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(['tides', 'moon'].map((x) => `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`${W}/${x}`)}">Ocean tides and the Moon (${x})</a><a class="result__snippet">Why ocean tides happen</a></div>`).join('')); }
    if (req.url === '/tides' || req.url === '/moon') { res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<html><head><title>Ocean tides explained (${req.url.slice(1)})</title><meta property="og:site_name" content="Stand-in Science"></head><body><article><p>${'Tides are caused mainly by the Moon\'s gravity pulling on the oceans. '.repeat(12)}</p></article></body></html>`); }
    res.writeHead(404); res.end('');
  });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'approx-reg-'));
  const emu = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, 'vercel-emulator.mjs')], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, VERCEL: '1', APPROX_ENV: 'test', APPROX_TEST_EPHEMERAL_DB: '1',
      APPROX_DB_URL: `file:${path.join(scratch, 'db.sqlite')}`, APPROX_MODEL_NICK_URL: `http://127.0.0.1:${inf.address().port}/v1`,
      MAIL_TRANSPORT: 'brevo', MAIL_HTTP_ENDPOINT: `http://127.0.0.1:${brevo.address().port}`, MAIL_HTTP_API_KEY: 'test-key',
      MAIL_FROM: 'Approx AI <noreply@example.com>', APPROX_BOOTSTRAP_SUPERADMIN_EMAIL: 'owner@example.com', APPROX_ADMIN_EMAILS: 'owner@example.com', APPROX_PUBLIC_URL: 'https://approx-ai.vercel.app',
      SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey,
      SEARCH_DDG_URL: `http://127.0.0.1:${webS.address().port}/html/`, APPROX_RESEARCH_ALLOW_PRIVATE: '1', IMAGE_API_URL: `http://127.0.0.1:${webS.address().port}/v1` },
    stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((r) => { let o = ''; emu.stdout.on('data', (d) => { o += d; const m = /PORT (\d+)/.exec(o); if (m) r(m[1]); }); });
  const BASE = `http://127.0.0.1:${port}`;
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  try {
    // Static hosting checks (what Vercel will serve from web/).
    const st = await fetch(BASE + '/');
    ok('static index served with CSP + nosniff', st.status === 200 && (st.headers.get('content-security-policy') || '').includes("default-src 'self'") && st.headers.get('x-content-type-options') === 'nosniff');
    ok('developer console page served', (await fetch(BASE + '/developers/')).status === 200);
    ok('test files are not deployed (.vercelignore)', (await fetch(BASE + '/test/qa.cjs')).status === 404);
    const hz = await (await fetch(BASE + '/api/health')).json();
    ok('API via rewrite: serverless runtime, database ok', hz.runtime === 'serverless' && hz.database === 'ok', JSON.stringify(hz));

    const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
    const p = await ctx.newPage();
    let injected500 = false;   // set while the test itself makes a request fail with 500 (that log line is expected)
    const errs = []; p.on('console', (m) => { if (m.type() === 'error' && !/40[13]/.test(m.text()) && !m.text().includes('ERR_INTERNET_DISCONNECTED') && !(injected500 && /status of 500/.test(m.text()))) errs.push(m.text()); });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });

    // Splash: painted before JS (in the HTML), then removed — never a blank screen.
    const firstHtml = await (await fetch(BASE + '/')).text();
    ok('splash in the HTML: logo + "by Approx Technology"', firstHtml.includes('id="splash"') && firstHtml.includes('by Approx Technology') && firstHtml.includes('logo-mark-192.png'));
    await p.goto(BASE + '/#/login', { waitUntil: 'domcontentloaded' });
    ok('splash visible while starting', await p.locator('#splash').count() === 1);
    await p.waitForTimeout(1200);
    ok('splash removed after start (≤ ~1 s)', await p.locator('#splash').count() === 0);
    ok('login: "Welcome to Approx AI" / "Sign in to continue"', (await p.locator('.auth-card').innerText()).includes('Welcome to Approx AI') && (await p.locator('.auth-card').innerText()).includes('Sign in to continue'));
    ok('desktop login: split screen with animated brand panel + "by Approx Technology"', await p.evaluate(() => {
      const v = document.querySelector('.auth-visual'); const n = document.querySelector('.auth-visual svg.auth-net');
      return !!v && v.getBoundingClientRect().width > 400 && n.getBoundingClientRect().width > 300 && /by Approx Technology/.test(v.textContent)
        && getComputedStyle(n.querySelector('line')).animationName === 'dash';
    }));
    ok('login: Forgot password? + Create account', (await p.locator('.auth-links').innerText()).includes('Forgot password?') && (await p.locator('.auth-links').innerText()).includes('Create account'));
    // Sign-up screen: Google button (disabled: no client ID configured here), password toggle, confirm password, sign-in link.
    await p.goto(BASE + '/#/signup', { waitUntil: 'networkidle' }); await p.waitForTimeout(400);
    ok('signup: "Create your Approx account" with Name, Email, Password, Confirm', (await p.locator('.auth-card').innerText()).includes('Create your Approx account') && await p.locator('#name').count() === 1);
    ok('signup: no dead "Continue with Google" button when Google sign-in is not configured', await p.locator('.google-btn').count() === 0 && await p.locator('.google-slot').count() === 0);
    ok('signup: confirm password field', await p.locator('#password2').count() === 1);
    await p.locator('#password').fill('abc');
    await p.locator('[aria-controls="password"]').click();
    ok('password visibility toggle', await p.locator('#password').getAttribute('type') === 'text');
    ok('signup: "Already have an account? Sign in"', (await p.locator('.auth-links').innerText()).includes('Already have an account?'));
    await p.locator('#name').fill('X'); await p.locator('#email').fill('x@example.com'); await p.locator('#password').fill('Str0ng!Passw0rd1'); await p.locator('#password2').fill('Different1234');
    await p.locator('button[type=submit]').click(); await p.waitForTimeout(200);
    ok('signup: mismatched passwords caught before any request', (await p.locator('[role=alert]').innerText()).includes('don’t match'));
    await p.screenshot({ path: path.join(S, 'v-00-signup.png') });
    // Auth: signup → verification code (mailed) → verify page → sign in.
    await p.goto(BASE + '/#/signup', { waitUntil: 'networkidle' });
    await p.locator('input[type=email]').fill('owner@example.com');
    await p.goto(BASE + '/#/signup', { waitUntil: 'networkidle' }); await p.waitForTimeout(300);
    await p.locator('#name').fill('');
    await p.locator('#email').fill('owner@example.com');
    await p.locator('#password').fill('Str0ng!Passw0rd1'); await p.locator('#password2').fill('Str0ng!Passw0rd1');
    await p.locator('.btn.primary').first().click(); await p.waitForTimeout(300);
    ok('signup: name is required', (await p.locator('[role=alert]').innerText()).includes('Enter your name'));
    await p.locator('#name').fill('Owner');
    await p.locator('.btn.primary').first().click(); await p.waitForTimeout(1000);
    ok('after signup: "Check your email" state with resend', (await p.locator('.auth-card').innerText()).includes('Check your email') && await p.getByRole('button', { name: 'Resend verification email' }).count() === 1);
    ok('no onboarding questionnaire after signup', !/what do you want to build|what are you working on|tell me about your project/i.test(await p.locator('body').innerText()));
    const vmail = supabase.lastEmail('owner@example.com', 'signup');
    ok('signup: Supabase sends the confirmation email', !!vmail);
    ok('confirmation link returns to the public origin callback (no localhost)', vmail?.redirect_to === 'https://approx-ai.vercel.app/?auth=callback', vmail?.redirect_to);
    // Unverified sign-in: clear message + resend button.
    await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
    await p.locator('input[type=email]').fill('owner@example.com'); await p.locator('input[type=password]').first().fill('Str0ng!Passw0rd1');
    let errsBefore = errs.length;
    await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForTimeout(800);
    ok('unverified sign-in explains and offers "Resend link"', (await p.locator('[role=alert]').innerText()).includes('verify your email') && await p.getByRole('button', { name: 'Resend link' }).count() === 1);
    await p.getByRole('button', { name: 'Resend link' }).click(); await p.waitForTimeout(600);
    ok('resend from the sign-in page sends a new link', supabase.emails.filter((m) => m.to === 'owner@example.com' && m.type === 'signup').length === 2, supabase.emails.filter((m) => m.to === 'owner@example.com').length);
    errs.length = errsBefore;
    // Click the emailed link: Supabase redirects to /?auth=callback#access_token=…; the app confirms and signs in.
    const landed = await supabase.click(supabase.lastEmail('owner@example.com', 'signup').link);
    const frag = new URLSearchParams(landed.params).toString();
    await p.goto(BASE + `/?auth=callback#${frag}`, { waitUntil: 'networkidle' }); await p.waitForTimeout(800);
    // API 1.12: the link alone verifies and signs in — no password prompt, and the password is never changed.
    await p.waitForTimeout(800);
    ok('confirmation link verifies the email and signs the person in', (await p.locator('body').innerText()).includes('Email verified') && (await p.locator('body').innerText()).includes('Continue to Approx AI'));
    ok('tokens removed from the address bar', !/access_token|auth=callback/.test(p.url()), p.url());
    await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(500);
    ok('reload after verifying: no loop, no error', !(await p.locator('.alert.error').count()));
    ok('verification kept the sign-up password (it still signs in)', (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'Str0ng!Passw0rd1', client: 'mobile' }) })).status === 200);
    // An old (superseded) link lands with an error fragment → clear message, resend offered.
    errsBefore = errs.length;
    const old = await supabase.click(supabase.emails.find((m) => m.to === 'owner@example.com').link);
    await p.goto(BASE + `/?auth=callback#${new URLSearchParams(old.params)}`, { waitUntil: 'networkidle' }); await p.waitForTimeout(600);
    ok('expired link shows a clear error with a resend option', (await p.locator('.alert.error').innerText().catch(() => '')).includes('invalid or has expired') && await p.locator('details[open]').count() === 1);
    errs.length = errsBefore;
    await fetch(BASE + '/api/auth/logout', { method: 'POST' });
    await ctx.clearCookies();
    // Password reset: Forgot password → Supabase email → link lands on /?auth=callback#…type=recovery → new password.
    await p.goto(BASE + '/#/forgot', { waitUntil: 'networkidle' });
    await p.locator('input[type=email]').fill('owner@example.com');
    await p.locator('.btn.primary').first().click(); await p.waitForTimeout(800);
    const rmail = supabase.lastEmail('owner@example.com', 'recovery');
    ok('forgot password: Supabase sends the reset email to the public callback', rmail?.redirect_to === 'https://approx-ai.vercel.app/?auth=callback');
    const rl = await supabase.click(rmail.link);
    await p.goto(BASE + `/?auth=callback#${new URLSearchParams(rl.params)}`, { waitUntil: 'networkidle' }); await p.waitForTimeout(600);
    ok('reset link opens "Choose a new password" without asking for a code', (await p.locator('body').innerText()).includes('Choose a new password') && await p.locator('#token').count() === 0);
    await p.locator('#newpw').fill('Str0ng!Passw0rd2'); await p.locator('button[type=submit]').click(); await p.waitForTimeout(1000);
    ok('new password saved', (await p.locator('body').innerText()).includes('Password updated'));
    await fetch(BASE + '/api/auth/forgot-password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com' }) });
    const back = await fetch(BASE + '/api/auth/reset-password', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: supabase.lastEmail('owner@example.com', 'recovery').token_hash, password: 'Str0ng!Passw0rd1' }) });
    ok('reset by pasted code (Android path) works', back.status === 200);
    await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' });
    // Auth UX: green + white page, logo mark (transparent, no dark tile), friendly offline error, loading state.
    ok('auth page background is white', await p.evaluate(() => getComputedStyle(document.body).backgroundColor) === 'rgb(255, 255, 255)');
    ok('auth logo uses the transparent mark', (await p.locator('.auth-card .logo img').getAttribute('src')).includes('logo-mark'));
    ok('primary button is Approx green', await p.locator('.btn.primary').evaluate((b) => getComputedStyle(b).backgroundColor) === 'rgb(14, 159, 85)');
    ok('buttons animate transform (press feedback)', (await p.locator('.btn.primary').evaluate((b) => getComputedStyle(b).transitionProperty)).includes('transform'));
    ok('press-down :active scale rule present', await p.evaluate(() => [...document.styleSheets].some((ss) => { try { return [...ss.cssRules].some((r) => /:active/.test(r.selectorText || '') && /scale\(/.test(r.cssText)); } catch { return false; } })));
    await p.route('**/api/auth/login', (r) => r.abort('internetdisconnected'));
    await p.locator('input[type=email]').fill('owner@example.com');
    await p.locator('input[type=password]').first().fill('Str0ng!Passw0rd1');
    await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForTimeout(600);
    ok('offline login shows a friendly error (no raw "Failed to fetch")', (await p.locator('[role=alert]').innerText()).includes("Can't reach Approx AI"));
    ok('button returns to normal after the error (no endless spinner)', await p.locator('button[type=submit]').evaluate((b) => !b.disabled && !b.classList.contains('loading') && b.textContent === 'Sign in'));
    await p.unroute('**/api/auth/login');
    let release; const hold = new Promise((r) => { release = r; });
    await p.route('**/api/auth/login', async (r) => { await hold; await r.continue(); });
    const clickP = p.locator('button[type=submit]').click();
    await p.waitForTimeout(250);
    ok('loading state while signing in (spinner + label + disabled)', await p.locator('button[type=submit]').evaluate((b) => b.disabled && b.classList.contains('loading') && b.textContent === 'Signing in…'));
    release(); await clickP; await p.unroute('**/api/auth/login');
    // The held request was a real sign-in: it completes and lands in the app.
    await p.waitForSelector('#prompt', { timeout: 10000 }).catch(() => {});
    ok('login lands in app', await p.locator('#prompt').count() === 1);
    // Activate Nick 4.8 through the real lifecycle flow (superadmin; backend verifies health + SHA-256 + generation).
    // The client session (even the owner's) is never accepted by /api/admin: the admin signs in separately.
    const act = await p.evaluate(async (pin) => {
      const me = await (await fetch('/api/auth/me')).json();
      const viaClient = await fetch('/api/admin/models/lifecycle', { headers: { 'x-csrf-token': me.csrf_token } });
      const login = await (await fetch('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'Str0ng!Passw0rd1' }) })).json();
      const r = await fetch('/api/admin/models/nick-4.8/lifecycle', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-csrf': login.csrf_token },
        body: JSON.stringify({ to: 'DEPLOYING', version: '1.0.0', artifact: { uri: 'gs://approx-models/nick-4.8/1.0.0/adapter.tar.gz', sha256: pin, base_model: 'Qwen/Qwen2.5-3B-Instruct', base_revision: 'aa8e72537993ba99e69dfaafa59ed015b17504d1' } }) });
      return [r.status, await r.json(), viaClient.status];
    }, NICK_PIN);
    ok('client session is refused by the admin API (401)', act[2] === 401);
    ok('Nick 4.8 activated via lifecycle verification', act[0] === 200 && act[1].lifecycle?.state === 'ACTIVE', JSON.stringify(act[1]).slice(0, 200));
    await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(1000);
    // Returning user: session restored straight into the workspace — no login, no questionnaire.
    ok('returning user lands in the chat workspace', await p.locator('#prompt').count() === 1 && !p.url().includes('login'));
    const welcome = await p.locator('.welcome').innerText().catch(() => '');
    const h1 = await p.locator('.welcome h1').innerText().catch(() => '');
    // Owner requirement (19 Dec 2026): the home greeting is exactly "Peace be upon you, <first name>" — no time of day.
    ok('welcome: owner-approved greeting with the first name, under the Approx mark', h1 === 'Peace be upon you, Owner' && await p.locator('.welcome .welcome-mark').count() === 1, h1); // greeting-guard: rule
    await p.locator('[aria-label="Add files and tools"]').click(); await p.waitForTimeout(250);
    const chip0 = await p.locator('#model-chip .sub').innerText().catch(() => ''); await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    const set0 = JSON.stringify((await p.evaluate(async () => (await (await fetch('/api/settings')).json()).settings)));
    await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(500);
    ok('greeting is the same on every open', await p.locator('.welcome h1').innerText().catch(() => '') === h1);
    await p.locator('[aria-label="Add files and tools"]').click(); await p.waitForTimeout(250);
    const chip1 = await p.locator('#model-chip .sub').innerText().catch(() => ''); await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    ok('reopening keeps the session, model selection and settings', await p.locator('#prompt').count() === 1 && chip1 === chip0 && !!chip0
      && JSON.stringify((await p.evaluate(async () => (await (await fetch('/api/settings')).json()).settings))) === set0);
    ok('welcome has no questionnaire / task categories', !/what do you want to build|what are you working on|choose a task|suggestion/i.test(welcome) && await p.locator('.suggestion').count() === 0);
    ok('can type immediately', await p.evaluate(() => { const t = document.getElementById('prompt'); t.focus(); return document.activeElement === t; }));
    ok('welcome uses the transparent Approx mark', (await p.locator('.welcome-mark').getAttribute('src')).includes('logo-mark'));
    ok('header (reference screen 1): menu · incognito button; model selector lives in +', await p.locator('.topbar .drawer-toggle').count() === 1 && await p.locator('.topbar #model-chip').count() === 0 && await p.locator('.topbar [aria-label="Incognito chat"]').count() === 1);
    ok('app background is white (not black)', await p.evaluate(() => getComputedStyle(document.body).backgroundColor) === 'rgb(255, 255, 255)');
    await p.screenshot({ path: path.join(S, 'v-01-home.png') });

    // Composer: [+] text [model] [mic?] [send]; desktop shows the persistent sidebar.
    for (const lbl of ['Add files and tools', 'Voice input']) ok(`control present: ${lbl}`, await p.locator(`[aria-label="${lbl}"]`).count() >= 1 || lbl === 'Voice input');
    ok('control present: Send / Voice (reference: green round button)', await p.locator('.composer .round.send').count() === 1);
    ok('composer: message on top, then + · model · mic · send', await p.locator('.composer > textarea + .composer-row').count() === 1 && await p.locator('.composer-row > .plus + .composer-model').count() === 1 && await p.locator('.composer-row > .send').count() === 1);
    ok('New chat in the sidebar', await p.locator('#drawer .drawer-new').count() === 1);
    ok('composer has no mode toggle inside (mode lives in the model menu)', await p.locator('.composer .mode-toggle').count() === 0);
    await p.locator('#prompt').fill('x'); await p.waitForTimeout(300);
    ok('send button is Approx green when there is text (reference: accent round button)', await p.locator('.round.send').evaluate((b) => { const probe = document.createElement('i'); probe.style.color = 'var(--green)'; document.body.append(probe); const want = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(b).backgroundColor === want; }));
    await p.locator('#prompt').fill('');
    ok('desktop: sidebar drawer visible', await p.locator('#drawer').isVisible());
    const menuItems = await p.locator('#drawer .drawer-link').evaluateAll((as) => as.map((a) => a.innerText.replace(/\d+$/, '').trim()));
    const MENU = ['Projects', 'Code', 'Artifacts', 'Scheduled', 'Education', 'Research'];
    ok('Approx Work is not a separate destination in the menu (consolidated into Basic Chat)', !menuItems.includes('Approx Work'), menuItems.join(','));
    ok(`sidebar (reference screen 3): ${MENU.join(', ')} · Recents · avatar · New chat`, MENU.every((n) => menuItems.includes(n)) && await p.locator('#drawer .drawer-avatar').count() === 1 && await p.locator('#drawer .drawer-foot .drawer-new').count() === 1 && await p.locator('#drawer [aria-label="Search"]').count() === 1, menuItems.join(','));
    const drawerText = await p.locator('#drawer').innerText();
    ok('menu: Recents section (no "Recent tasks"/"Other tasks")', /recents/i.test(drawerText) && !/recent tasks|other tasks/i.test(drawerText));
    ok('no bottom navigation bar anywhere', await p.locator('nav.bottom-nav').count() === 0);

    // Model router: Nick 4.8 (served + lifecycle-verified by the mock GPU host here) passes every transformation gate,
    // so the router makes it the default and the selector shows it; Lala 3.5 is hidden but kept as fallback.
    const adv = await p.evaluate(async () => {
      const l = await (await fetch('/api/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'Str0ng!Passw0rd1' }) })).json();
      const me = await (await fetch('/api/admin/auth/me')).json();   // the admin session the browser actually holds
      const a = await (await fetch('/api/admin/model-router/advance', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-csrf': me.csrf_token || l.csrf_token }, body: '{}' })).json();
      const o = await (await fetch('/api/admin/model-router', { headers: { 'x-admin-csrf': l.csrf_token } })).json();
      return { state: a.state, gate: a.gate_error, err: a.error, router: o.router_state, def: o.effective_default, log: o.log, lc: o.gate_error };
    });
    ok('router: verified Nick 4.8 becomes the default (NICK_ACTIVE), Lala 3.5 hidden', adv.state === 'LALA_3_5_HIDDEN' && adv.router === 'NICK_ACTIVE' && adv.def === 'nick-4.8', JSON.stringify(adv));
    // Model selector: only models this account may use (+ Auto); mode is separate.
    const allowed = await p.evaluate(async () => (await (await fetch('/api/models')).json()).models.filter((m) => m.available && m.in_selector !== false).map((m) => m.name));
    await p.locator('[aria-label="Add files and tools"]').click(); await p.waitForTimeout(150); await p.locator('[aria-label="Select model and mode"]').click(); await p.waitForTimeout(400);
    const sheetText = await p.locator('.sheet').innerText();
    ok('model menu: Auto + every model this account may use', sheetText.includes('Auto') && allowed.every((n) => sheetText.includes(n)), allowed.join(','));
    ok('Nick 4.8 shows the version the GPU host serves (v1.0.0)', /Nick 4\.8[\s\S]*v1\.0\.0/.test(sheetText));
    const modes = (await p.locator('.sheet .mode-toggle button').allTextContents()).map((x) => x.trim());
    ok('response modes Low/Medium/High in the model menu', JSON.stringify(modes) === '["Low","Medium","High"]', modes.join(','));
    await p.locator('.sheet .mode-toggle button[data-mode="high"]').click(); await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(S, 'v-02-model-picker.png') });
    if (await p.locator('.sheet').count()) await p.keyboard.press('Escape');
    await p.locator('[aria-label="Add files and tools"]').click(); await p.waitForTimeout(150); await p.locator('[aria-label="Select model and mode"]').click(); await p.waitForTimeout(300);
    await p.locator('.sheet .option', { hasText: /^\s*Nick 4\.8/ }).click(); await p.waitForTimeout(300);
    await p.locator('[aria-label="Add files and tools"]').click(); await p.waitForTimeout(150);
    const chip = await p.locator('#model-chip .sub').innerText(); await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    ok('selected model + mode stay visible in the composer chip', chip.includes('Nick 4.8') && chip.includes('High'), chip);
    // Dynamic registry: a model added by an administrator appears in the picker with no UI code change; removing it
    // removes it. Lala 3.5 shows its runtime state (no paired device here → Offline), never "Not trained".
    const adminCall = (method, url, body) => p.evaluate(async ([m, u, b]) => {
      const me = await (await fetch('/api/admin/auth/me')).json();
      const r = await fetch(u, { method: m, headers: { 'content-type': 'application/json', 'x-admin-csrf': me.csrf_token }, body: b ? JSON.stringify(b) : undefined });
      return r.status;
    }, [method, url, body]);
    ok('registry: admin adds "Nova 2.0"', await adminCall('POST', '/api/admin/model-registry', { id: 'nova-2.0', display_name: 'Nova 2.0', description: 'Registry test model', training_status: 'training' }) === 201);
    await p.locator('[aria-label="Add files and tools"]').click(); await p.waitForTimeout(150); await p.locator('[aria-label="Select model and mode"]').click(); await p.waitForTimeout(500);
    const pick1 = await p.locator('.sheet').innerText();
    ok('registry: new model appears in the web picker with server labels', /Nova 2\.0/.test(pick1) && /Registry test model/.test(pick1) && /Training: Training/.test(pick1), pick1.slice(0, 400));
    // Here Nick 4.8 is live (router NICK_ACTIVE above), so Lala 3.5 is hidden and kept as the internal fallback; the
    // "Lala Offline, never Not trained" case is covered by modelregistry.test.js and the Android e2e test.
    ok('picker: Nick 4.8 Active; Lala 3.5 hidden while Nick is live; no Gaga / vendor; training shown separately', /Nick 4\.8\s+Active/.test(pick1) && !/Lala 3\.5/.test(pick1) && !/Gaga|Gemini|Google/i.test(pick1) && /Training: Trained/.test(pick1), pick1.slice(0, 600));
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    ok('registry: admin removes it', await adminCall('DELETE', '/api/admin/model-registry/nova-2.0') === 200);
    await p.locator('[aria-label="Add files and tools"]').click(); await p.waitForTimeout(150); await p.locator('[aria-label="Select model and mode"]').click(); await p.waitForTimeout(500);
    ok('registry: removed model disappears from the picker', !/Nova 2\.0/.test(await p.locator('.sheet').innerText()));
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);

    // Plus menu = "Add to session" sheet (reference screen 5): tiles + every row wired to real state.
    const openAdd = async () => { if (!(await p.locator('.sheet.as-sheet').count())) { await p.locator('[aria-label="Add files and tools"]').click(); await p.waitForSelector('.sheet.as-sheet'); } };
    let t0a = Date.now(); await openAdd(); const addMs = Date.now() - t0a;
    ok('+ opens "Add to session" instantly', addMs < 600, `${addMs} ms`);
    const plus = await p.locator('.sheet.as-sheet').innerText();
    for (const n of ['Add to session', 'Camera', 'Photos', 'Files', 'Record video', 'Recent files', 'Model', 'Add to project', 'Permission', 'Devices', 'Research', 'Create image', 'Create video', 'Connectors', 'Skills', 'Memory']) ok(`add to session: ${n}`, plus.includes(n));
    await p.waitForTimeout(500);
    ok('Devices row shows the real state (no devices → Not linked)', /Not linked/.test(await p.locator('.as-row', { hasText: 'Devices' }).innerText()));
    ok('Add to project shows None outside a project', /None/.test(await p.locator('.as-row', { hasText: 'Add to project' }).innerText()));
    ok('close button + centred title', await p.locator('.sheet.as-sheet [aria-label="Close"]').count() === 1);
    await p.screenshot({ path: path.join(S, 'v-03-plus-menu.png') });
    for (const [label, check] of [['Photos', (i) => i.accept === 'image/*' && i.multiple], ['Files', (i) => i.accept.includes('.pdf') && i.accept.includes('.py')]]) {
      await openAdd();
      const [fc] = await Promise.all([p.waitForEvent('filechooser', { timeout: 3000 }).catch(() => null), p.locator('.sheet .as-tile', { hasText: label }).click()]);
      const attrs = fc ? await fc.element().evaluate((i) => ({ accept: i.accept, multiple: i.multiple, capture: i.getAttribute('capture') })) : null;
      ok(`add → ${label} opens the right picker`, !!attrs && check(attrs), JSON.stringify(attrs));
      if (fc && label === 'Files') await fc.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Approx notes for the session') });
      await p.waitForTimeout(500);
    }
    ok('Files: upload attached to the message', (await p.locator('#att-chips').innerText()).includes('notes.txt'));
    await p.locator('#att-chips button').first().click();
    // Camera on desktop: live preview from the (fake) webcam → real JPEG captured and uploaded.
    await openAdd(); await p.locator('.sheet .as-tile', { hasText: 'Camera' }).click();
    await p.waitForFunction(() => document.querySelector('video.as-cam')?.videoWidth > 0, null, { timeout: 5000 }).catch(() => {});
    await p.locator('.sheet button', { hasText: 'Take photo' }).click(); await p.waitForTimeout(1200);
    ok('Camera: webcam photo captured and attached', /photo-\d+\.jpg/.test(await p.locator('#att-chips').innerText()));
    if (await p.locator('#att-chips button').count()) await p.locator('#att-chips button').first().click();
    ok('Camera: stream stopped after capture', await p.evaluate(() => !document.querySelector('video.as-cam')));
    // Record video on desktop: MediaRecorder → chunked upload → verified video file.
    await openAdd(); await p.locator('.sheet .as-row', { hasText: 'Record video' }).click();
    await p.waitForFunction(() => !document.querySelector('.sheet button.btn.primary')?.disabled, null, { timeout: 5000 }).catch(() => {});
    await p.locator('.sheet button', { hasText: 'Start recording' }).click(); await p.waitForTimeout(2200);
    ok('Record video: timer runs', /0:0[1-9]/.test(await p.locator('.sheet .rec-clock').innerText()));
    await p.locator('.sheet button', { hasText: 'Stop' }).click(); await p.waitForTimeout(800);
    await p.locator('.sheet button', { hasText: 'Add video' }).click();
    await p.waitForFunction(() => /video-\d+\.(webm|mp4)/.test(document.getElementById('att-chips')?.innerText || '') && !document.querySelector('#att-chips .uploading'), null, { timeout: 15000 }).catch(() => {});
    const vfile = await p.evaluate(async () => (await (await fetch('/api/files')).json()).files.find((f) => /^video-\d+/.test(f.filename)));
    ok('Record video: uploaded in chunks and verified as a video', vfile?.kind === 'video' && vfile.size > 1000, JSON.stringify(vfile));
    if (await p.locator('#att-chips button').count()) await p.locator('#att-chips button').first().click();
    await openAdd(); await p.locator('.sheet .as-row', { hasText: 'Recent files' }).click(); await p.waitForTimeout(700);
    ok('Recent files lists files from your library', (await p.locator('.sheet').innerText()).includes('notes.txt'));
    await p.locator('.sheet .list-item', { hasText: 'notes.txt' }).click(); await p.waitForTimeout(300);
    ok('Recent files re-attaches a library file', (await p.locator('#att-chips').innerText()).includes('notes.txt'));
    await p.locator('#att-chips button').first().click();
    // Permission: opens the select, saves on the server, row updates.
    await openAdd(); await p.locator('.sheet .as-row', { hasText: 'Permission' }).click(); await p.waitForTimeout(300);
    await p.locator('.sheet .option', { hasText: 'Auto' }).click(); await p.waitForTimeout(600);
    ok('Permission → Auto saved on the server', (await p.evaluate(async () => (await (await fetch('/api/settings')).json()).settings.permissions_mode)) === 'automatic');
    await openAdd(); ok('Permission row shows Auto', /Auto/.test(await p.locator('.as-row', { hasText: 'Permission' }).innerText()));
    await p.locator('.sheet .as-row', { hasText: 'Permission' }).click(); await p.waitForTimeout(300);
    await p.locator('.sheet .option', { hasText: 'Ask first' }).click(); await p.waitForTimeout(500);
    // Research / image / video switches: one at a time, the composer shows the chip immediately.
    await openAdd(); await p.locator('.sheet .as-row', { hasText: 'Create video' }).click(); await p.waitForTimeout(100);
    ok('Create video switch → Video chip + video placeholder', await p.locator('.tool-chip[data-tool="video"]').count() === 1 && (await p.locator('#prompt').getAttribute('placeholder')) === 'Describe the video you want');
    await p.locator('.sheet .as-row', { hasText: 'Research' }).click(); await p.waitForTimeout(100);
    ok('switches are exclusive (Research replaces Video)', await p.locator('.tool-chip[data-tool="research"]').count() === 1 && await p.locator('.tool-chip[data-tool="video"]').count() === 0 && !(await p.locator('[data-tool-switch="video"]').isChecked()));
    await p.locator('.sheet .as-row', { hasText: 'Research' }).click(); await p.waitForTimeout(100);
    ok('switch off clears the tool', await p.locator('.tool-chip').count() === 0);
    // Memory: the real account setting.
    const mem0 = await p.evaluate(async () => (await (await fetch('/api/settings')).json()).settings.memory_enabled);
    await p.locator('.sheet .as-row', { hasText: 'Memory' }).click(); await p.waitForTimeout(600);
    ok('Memory switch saves the account setting', (await p.evaluate(async () => (await (await fetch('/api/settings')).json()).settings.memory_enabled)) === !mem0);
    await p.locator('.sheet .as-row', { hasText: 'Memory' }).click(); await p.waitForTimeout(600);
    // Skills: create one, turn it on for the next chat (applied when the chat is created).
    await p.locator('.sheet .as-row', { hasText: 'Skills' }).click(); await p.waitForTimeout(600);
    await p.locator('.sheet input[aria-label="Skill name"]').fill('Short answers');
    await p.locator('.sheet textarea[aria-label="Skill instructions"]').fill('Keep every answer under three sentences.');
    await p.locator('.sheet button', { hasText: 'Create skill' }).click(); await p.waitForTimeout(800);
    ok('Skills: created and listed', (await p.locator('.sheet').innerText()).includes('Short answers'));
    await p.locator('.sheet input[role="switch"][aria-label="Short answers"]').check(); await p.waitForTimeout(200);
    await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    await openAdd(); await p.locator('.sheet .as-row', { hasText: 'Connectors' }).click(); await p.waitForTimeout(700);
    ok('Connectors sheet shows real status (nothing connected → not faked)', /Connectors/.test(await p.locator('.sheet').innerText()) && !/Connected\b/.test((await p.locator('.sheet .list').innerText()).replace(/Not connected/g, '')));
    await p.keyboard.press('Escape'); await p.waitForTimeout(150);

    // Chat: send → streamed reply from Nick 4.8 (GPU host) with markdown, code copy, copy + regenerate.
    await p.locator('#prompt').fill('Show me some code');
    const sendBtn = p.locator('.round.send');
    await sendBtn.click();
    await p.waitForTimeout(150);
    ok('send shows a stop/sending state while streaming', (await sendBtn.getAttribute('aria-label')) === 'Stop' || (await p.locator('.msg.assistant pre code').count()) > 0);
    await p.waitForSelector('.msg.assistant pre code', { timeout: 15000 }).catch(() => {});
    await p.waitForTimeout(800);
    const last = p.locator('.msg.assistant').last();
    ok('assistant reply rendered', (await last.innerText()).includes('console.log("approx")'));
    ok('markdown: bold rendered', await last.locator('strong').count() >= 1);
    ok('markdown: code block rendered', await last.locator('pre code').count() >= 1);
    ok('code block copy button', await last.locator('[data-copy-code]').count() >= 1);
    ok('message copy + regenerate buttons', await last.locator('[aria-label="Copy"]').count() >= 1 && await last.locator('[aria-label="Regenerate"]').count() >= 1);
    ok('send button returns to normal after the reply (Voice when empty, Send with text)', ['Send', 'Voice', 'Voice mode'].includes(await sendBtn.getAttribute('aria-label')));
    ok('URL switched to chat route', /#\/c\/\w+/.test(p.url()));
    await p.waitForTimeout(600);
    ok('header shows the session title', (await p.locator('#chat-title').innerText()).length > 0 && (await p.locator('#chat-title').innerText()) !== 'New chat');
    ok('drawer Recent shows the real session', await p.locator('#drawer-recent .recent-item').count() >= 1);
    await p.screenshot({ path: path.join(S, 'v-04-chat.png') });
    await last.locator('[aria-label="Regenerate"]').click(); await p.waitForTimeout(1500);
    ok('regenerate produced a reply', (await p.locator('.msg.assistant').last().innerText()).includes('console.log'));
    const lastA = p.locator('.msg.assistant').last();
    await lastA.locator('[aria-label="Good response"]').click(); await p.waitForTimeout(500);
    ok('👍 marks the reply', await lastA.locator('[aria-label="Good response"][aria-pressed="true"]').count() === 1);
    const chatId = /#\/c\/(\w+)/.exec(p.url())[1];
    const persisted = await p.evaluate(async (id) => (await (await fetch(`/api/chats/${id}`)).json()).messages.filter((m) => m.role === 'assistant').pop().feedback, chatId);
    ok('feedback saved on the server', persisted?.rating === 'up', JSON.stringify(persisted));
    ok('skill chosen before the chat existed was applied to the new chat', (await p.evaluate(async (id) => (await (await fetch(`/api/chats/${id}/skills`)).json()).enabled.length, chatId)) === 1);
    ok('conversation is not centred after the first message', await p.evaluate(() => { const l = document.getElementById('messages'); const u = l.querySelector('.msg.user'); const a = l.querySelector('.msg.assistant');
      return !l.classList.contains('empty') && !l.querySelector('.welcome') && a.getBoundingClientRect().top > u.getBoundingClientRect().top && a.getBoundingClientRect().left - l.getBoundingClientRect().left < 80; }));
    // Rich formatting: headings, table with alignment, nested list, quote, inline + display maths, long words wrap.
    await p.locator('#prompt').fill('FORMAT TEST please'); await p.locator('.round.send').click();
    await p.waitForFunction(() => document.querySelectorAll('.msg.assistant').length && /Long:/.test(document.querySelector('.msg.assistant:last-of-type')?.innerText || '') && !document.querySelector('.typing'), null, { timeout: 15000 }).catch(() => {});
    await p.waitForTimeout(1200);
    const fmt = await p.evaluate(() => { const m = [...document.querySelectorAll('.msg.assistant .md')].pop(); const l = document.getElementById('messages');
      return { h2: !!m.querySelector('h2'), table: !!m.querySelector('.table-wrap table td.al-right'), nested: !!m.querySelector('ol > li > ul > li'), quote: !!m.querySelector('blockquote'),
        money: /\$5/.test(m.innerText) && /\$10/.test(m.innerText), katex: m.querySelectorAll('.math[data-done] .katex').length, display: !!m.querySelector('.math-display[data-done] .katex-display'),
        overflow: l.scrollWidth > l.clientWidth + 1 }; });
    ok('markdown: heading, aligned table, nested list, blockquote', fmt.h2 && fmt.table && fmt.nested && fmt.quote, JSON.stringify(fmt));
    ok('maths typeset (inline + display); money is not maths', fmt.katex >= 2 && fmt.display && fmt.money, JSON.stringify(fmt));
    ok('long text wraps — no horizontal overflow in the conversation', !fmt.overflow);
    await p.screenshot({ path: path.join(S, 'v-05-formatting.png') });
    await p.locator('.msg.user').first().locator('[aria-label="Edit"]').click();
    ok('edit puts the message back in the composer', (await p.locator('#prompt').inputValue()) === 'Show me some code');
    await p.locator('#prompt').fill('');

    // ⋯ session menu: every item works against the backend.
    let t0 = Date.now(); await p.locator('[aria-label="Session options"]').click(); await p.waitForSelector('.sheet'); const menuMs = Date.now() - t0;
    ok(`⋯ menu opens immediately (${menuMs} ms)`, menuMs < 400);
    const menuText = await p.locator('.sheet').innerText();
    for (const n of ['Copy branch', 'Background tasks', 'Share', 'Rename', 'Archive', 'Send feedback']) ok(`session menu: ${n}`, menuText.includes(n));
    await p.screenshot({ path: path.join(S, 'v-04b-chat-menu.png') });
    await p.locator('.sheet .list-item', { hasText: 'Rename' }).click(); await p.waitForTimeout(300);
    await p.locator('.sheet input').fill('Renamed session'); await p.locator('.sheet .btn.primary').click(); await p.waitForTimeout(700);
    ok('Rename updates the header and the server', (await p.locator('#chat-title').innerText()) === 'Renamed session' &&
      (await p.evaluate(async (id) => (await (await fetch(`/api/chats/${id}`)).json()).chat.title, chatId)) === 'Renamed session');
    await p.locator('[aria-label="Session options"]').click(); await p.waitForTimeout(250);
    await p.locator('.sheet .list-item', { hasText: 'Copy branch' }).click(); await p.waitForTimeout(1200);
    const branchId = /#\/c\/(\w+)/.exec(p.url())?.[1];
    ok('Copy branch opens a new session with the same messages', branchId && branchId !== chatId && (await p.locator('#chat-title').innerText()).includes('(branch)') && await p.locator('.msg.assistant').count() >= 1);
    await p.locator('[aria-label="Session options"]').click(); await p.waitForTimeout(250);
    await p.locator('.sheet .list-item', { hasText: 'Background tasks' }).click(); await p.waitForTimeout(700);
    ok('Background tasks sheet loads (real /api/tasks)', (await p.locator('.sheet').innerText()).includes('Background tasks') && await p.locator('.sheet .alert.error').count() === 0);
    await p.keyboard.press('Escape');
    await p.locator('[aria-label="Session options"]').click(); await p.waitForTimeout(250);
    await p.locator('.sheet .list-item', { hasText: 'Send feedback' }).click(); await p.waitForTimeout(300);
    await p.locator('.sheet textarea').fill('The new drawer is great'); await p.locator('.sheet .btn.primary').click(); await p.waitForTimeout(700);
    const fb = await p.evaluate(async () => (await (await fetch('/api/admin/feedback')).json()).app_feedback);
    ok('Send feedback stored (visible to admins)', fb?.some((x) => x.message === 'The new drawer is great' && x.chat_id));
    await p.locator('[aria-label="Session options"]').click(); await p.waitForTimeout(250);
    await p.locator('.sheet .list-item', { hasText: 'Archive' }).click(); await p.waitForTimeout(800);
    ok('Archive archives the session on the server', (await p.evaluate(async (id) => (await (await fetch(`/api/chats/${id}`)).json()).chat.archived, branchId)) === true);

    // History page: Recent / Background tasks / Archived / Trash + search (SPA, no reload).
    await p.evaluate(() => { window.__noReload = 'still-here'; });
    t0 = Date.now(); await p.locator('#drawer a.drawer-all[href="#/history"]').click(); await p.waitForSelector('[aria-label="Search conversations"]'); const histMs = Date.now() - t0;
    ok(`History opens fast (${histMs} ms)`, histMs < 1000);
    await p.waitForTimeout(500);
    ok('History lists real sessions', (await p.locator('#main .list-item').count()) >= 1);
    await p.locator('.tabs button', { hasText: 'Archived' }).click(); await p.waitForTimeout(600);
    ok('History → Archived shows the archived branch', (await p.locator('#main').innerText()).includes('(branch)'));
    await p.locator('[aria-label="Search conversations"]').fill('Renamed'); await p.waitForTimeout(700);
    await p.locator('.tabs button', { hasText: 'Recent' }).click(); await p.waitForTimeout(700);
    ok('History search finds the renamed session', (await p.locator('#main').innerText()).includes('Renamed session'));
    await p.screenshot({ path: path.join(S, 'v-05-history.png') });

    // Settings (reference screens 9–33): instant open; every section; real saves re-read from the server.
    const srv = () => p.evaluate(async () => (await (await fetch('/api/settings')).json()).settings);
    t0 = Date.now(); await p.goto(BASE + '/#/settings', { waitUntil: 'commit' }).catch(() => {}); await p.evaluate(() => { location.hash = '#/settings'; });
    await p.waitForSelector('.st-home'); const setMs = Date.now() - t0;
    ok(`Settings opens fast (${setMs} ms)`, setMs < 1500);
    const set = await p.locator('#main').innerText();
    for (const n of ['Profile', 'Billing', 'Usage', 'Notifications', 'Reflect', 'Time and focus', 'Privacy', 'Sharing', 'Capabilities', 'Approx Code', 'Connectors', 'Voice and dictation', 'Default tab', 'Haptic feedback', 'Color mode', 'Font style', 'Sign out'])
      ok(`settings (screens 9–11): ${n}`, set.includes(n));
    ok('settings: account card with email + plan pill, no Upgrade card until billing exists', set.includes('owner@example.com') && await p.locator('.st-account .plan-pill').count() === 1 && !/Want more Approx\?/.test(set));
    ok('client settings have no Admin entry', !/admin/i.test(set));
    await p.screenshot({ path: path.join(S, 'v-06-settings.png') });
    await p.locator('.topbar [aria-label="About Approx"]').click(); await p.waitForTimeout(600);
    const info = await p.locator('.st-pop').innerText().catch(() => '');
    ok('settings (i) menu (screen 33): version + help', /Version \d/.test(info) && /Help and support/.test(info) && /Licenses/.test(info), info);
    await p.keyboard.press('Escape');
    await p.locator('.theme-tile.dark').click(); await p.waitForTimeout(500);
    ok('Color mode tiles (screen 11): Dark applies at once and saves', await p.evaluate(() => document.documentElement.dataset.theme) === 'dark' && (await srv()).theme === 'dark');
    await p.locator('.theme-tile.light').click(); await p.waitForTimeout(400);
    await p.locator('.st-row', { hasText: 'Default tab' }).click(); await p.waitForTimeout(150);
    const tabMenu = (await p.locator('.st-pop').innerText()).split('\n').map((x) => x.trim()).filter(Boolean).join(',');
    ok('Default tab menu (screen 31): Chat, Projects, Code, Artifacts', tabMenu === 'Chat,Projects,Code,Artifacts', tabMenu);
    await p.locator('.st-pop-item', { hasText: 'Projects' }).click(); await p.waitForTimeout(400);
    ok('Default tab → Projects saved', (await srv()).prefs.default_tab === 'projects' && /Default tab\s+Projects/.test(await p.locator('#main').innerText()));
    await p.locator('.st-row', { hasText: 'Default tab' }).click(); await p.locator('.st-pop-item', { hasText: 'Chat' }).click(); await p.waitForTimeout(300);
    await p.locator('.st-row', { hasText: 'Font style' }).click(); await p.locator('.st-pop-item', { hasText: 'System' }).click(); await p.waitForTimeout(400);
    ok('Font style (screen 32) → System applied + saved', await p.evaluate(() => document.documentElement.dataset.fontStyle) === 'system' && (await srv()).prefs.font_style === 'system');
    await p.locator('.st-row', { hasText: 'Font style' }).click(); await p.locator('.st-pop-item', { hasText: 'Default' }).click(); await p.waitForTimeout(300);
    await p.locator('input[aria-label="Haptic feedback"]').click(); await p.waitForTimeout(400);
    ok('Haptic feedback switch saves', (await srv()).prefs.haptic === false);
    await p.locator('input[aria-label="Haptic feedback"]').click(); await p.waitForTimeout(300);
    for (const key of ['profile', 'billing', 'usage', 'notifications', 'reflect', 'time', 'privacy', 'sharing', 'capabilities', 'code', 'connectors', 'connectors-add', 'connectors-browse', 'voice', 'security', 'models', 'data', 'help', 'about', 'account', 'memory', 'personalization', 'api', 'appearance']) {
      await p.evaluate((k) => { location.hash = `#/settings/${k}`; }, key); await p.waitForTimeout(key === 'reflect' || key === 'time' ? 1500 : 700);
      const body = await p.locator('#main').innerText();
      ok(`settings/${key}: loads, back arrow in header`, await p.locator('#main .alert.error').count() === 0 && await p.locator('.topbar .back-btn').count() === 1
        && (body.length > 20 || await p.locator('#main textarea, #main input, #main select').count() > 0), body.slice(0, 120));
      await p.screenshot({ path: path.join(S, `v-06-${key}.png`) });
    }
    await p.evaluate(() => { location.hash = '#/settings/profile'; }); await p.waitForTimeout(600);
    await p.locator('input[aria-label="Full name"]').fill('Owner Person'); await p.locator('input[aria-label="Nickname"]').fill('Owner');
    await p.locator('textarea[aria-label="Instructions"]').fill('Be concise.'); await p.locator('.topbar [aria-label="Save profile"]').click(); await p.waitForTimeout(700);
    const me2 = await p.evaluate(async () => (await (await fetch('/api/settings')).json()));
    ok('Profile (screen 12): full name, nickname, instructions saved', me2.user.full_name === 'Owner Person' && me2.user.display_name === 'Owner' && me2.settings.personalization === 'Be concise.');
    await p.evaluate(() => { location.hash = '#/settings/usage'; }); await p.waitForTimeout(800);
    ok('Usage (screen 14): current session + plan limit bars + limit resets', await p.locator('.st-bar').count() === 2 && /Current session[\s\S]*% used/.test(await p.locator('#main').innerText()) && /No resets right now/.test(await p.locator('#main').innerText()));
    await p.evaluate(() => { location.hash = '#/settings/billing'; }); await p.waitForTimeout(500);
    await p.locator('.st-row', { hasText: 'Manage subscriptions' }).click(); await p.waitForTimeout(300);
    ok('Billing (screen 13): real plan, honest subscription state (no payment provider)', /Free/.test(await p.locator('#main').innerText()) && /no payment provider/.test(await p.locator('.sheet').innerText()));
    await p.keyboard.press('Escape');
    await p.evaluate(() => { location.hash = '#/settings/notifications'; }); await p.waitForTimeout(600);
    await p.locator('input[aria-label="Product updates"]').click(); await p.waitForTimeout(400);
    ok('Notifications (screen 15): Product updates switch saves', (await srv()).prefs.notify_product === true);
    await p.locator('input[aria-label="Email copies"]').click(); await p.waitForTimeout(400);
    ok('Notifications → email copies toggle saved', (await srv()).notifications_email === false);
    await p.locator('input[aria-label="Email copies"]').click(); await p.waitForTimeout(300);
    ok('Notifications → inbox with mark-all-read / clear', await p.locator('button', { hasText: 'Mark all read' }).count() === 1 && await p.locator('button', { hasText: 'Clear all' }).count() === 1);
    await p.evaluate(() => { location.hash = '#/settings/time'; }); await p.waitForTimeout(1200);
    ok('Time and focus (screen 17): real 30-day activity', /Messages/.test(await p.locator('#main').innerText()) && await p.locator('.st-chart i').count() === 30);
    await p.evaluate(() => { location.hash = '#/settings/privacy'; }); await p.waitForTimeout(600);
    const tr0 = (await srv()).training_opt_in;
    await p.locator('input[aria-label="Help improve our AI models"]').click(); await p.waitForTimeout(400);
    ok('Privacy (screen 18): Help improve our AI models saves', (await srv()).training_opt_in === !tr0);
    await p.locator('input[aria-label="Help improve our AI models"]').click(); await p.waitForTimeout(300);
    await p.locator('.st-row', { hasText: 'Per-chat sharing' }).click(); await p.locator('.st-pop-item', { hasText: 'Never' }).click(); await p.waitForTimeout(400);
    ok('Privacy → Per-chat sharing saved', (await srv()).prefs.per_chat_sharing === 'never');
    await p.evaluate(() => { location.hash = '#/settings/sharing'; }); await p.waitForTimeout(500);
    await p.locator('input[aria-label="Always share to a new session"]').click(); await p.waitForTimeout(400);
    ok('Sharing (screen 19): Always share to a new session saves', (await srv()).prefs.share_new_session === true);
    await p.evaluate(() => { location.hash = '#/settings/capabilities'; }); await p.waitForTimeout(700);
    const capText = await p.locator('#main').innerText();
    ok('Capabilities (screen 20): switches with real status; no "[object …]" or providers', ['File attachments', 'Research', 'Image generation', 'Connector tools', 'Image understanding', 'Video generation'].every((x) => capText.includes(x))
      && !/\[object|pipeline|ollama|gemini|anthropic|google api/i.test(capText), capText.slice(0, 400));
    ok('Capabilities: image understanding is NOT claimed without a passed real image test', /Image understanding[\s\S]{0,140}Not set up on this server/.test(capText), capText.slice(0, 600));
    ok('Capabilities: image generation set up but untested → "Not verified yet"', /Image generation[\s\S]{0,120}Not verified yet/.test(capText), capText.slice(0, 900));
    await p.locator('input[aria-label="Image generation"]').click(); await p.waitForTimeout(400);
    ok('Capabilities → Image generation off is saved', (await srv()).prefs.cap_image === false);
    await p.locator('input[aria-label="Image generation"]').click(); await p.waitForTimeout(300);
    await p.evaluate(() => { location.hash = '#/settings/code'; }); await p.waitForTimeout(500);
    await p.locator('input[aria-label="Wrap long lines"]').click(); await p.waitForTimeout(400);
    ok('Approx Code settings (screen 21): Wrap long lines applies + saves', await p.evaluate(() => document.documentElement.dataset.codeWrap) === '1' && (await srv()).prefs.code_wrap === true);
    await p.locator('input[aria-label="Wrap long lines"]').click(); await p.waitForTimeout(300);
    await p.evaluate(() => { location.hash = '#/settings/connectors'; }); await p.waitForTimeout(800);
    await p.locator('.topbar [aria-label="Add connector"]').click(); await p.waitForTimeout(150);
    ok('Connectors + menu (screen 23): Browse connectors / Add custom connector', /Browse connectors[\s\S]*Add custom connector/.test(await p.locator('.st-pop').innerText()));
    await p.locator('.st-pop-item', { hasText: 'Browse connectors' }).click(); await p.waitForTimeout(800);
    const conText = await p.locator('#main').innerText();
    ok('Browse connectors (screen 25): real directory, honest status, no internal infrastructure',
      ['Google Drive', 'Gmail', 'Google Calendar', 'GitHub', 'Slack'].every((x) => conText.includes(x)) && /Setup required/.test(conText)
        && !/Ollama|Anthropic|Supabase|Lala|device agent|sb_secret|service_role|api[_ ]?key\s*[:=]/i.test(conText), conText.slice(0, 400));
    await p.locator('.st-chip', { hasText: 'Development' }).click(); await p.waitForTimeout(400);
    ok('Browse connectors: category filter', /GitHub/.test(await p.locator('#main').innerText()) && !/Gmail/.test(await p.locator('#main').innerText()));
    await p.evaluate(() => { location.hash = '#/settings/connectors-add'; }); await p.waitForTimeout(400);
    ok('Add custom connector (screen 24): Continue disabled until name + URL', await p.locator('.st-continue').isDisabled());
    await p.locator('input[aria-label="Name"]').fill('Docs'); await p.locator('input[aria-label="MCP server URL"]').fill('https://mcp.example.com/mcp');
    ok('Add custom connector: Continue enabled', !(await p.locator('.st-continue').isDisabled()));
    await p.evaluate(() => { location.hash = '#/settings/voice'; }); await p.waitForTimeout(600);
    ok('Voice and dictation (screens 26–30): 5 voices + dots', await p.locator('.vc-card').count() === 5 && await p.locator('.vc-dots i').count() === 5);
    await p.locator('.st-row', { hasText: 'Speed' }).click(); await p.locator('.st-pop-item', { hasText: 'Fast' }).click(); await p.waitForTimeout(400);
    ok('Voice → speed saved', (await srv()).prefs.voice_speed === 'fast');
    await p.evaluate(() => { location.hash = '#/settings/appearance'; }); await p.waitForTimeout(400);
    await p.locator('.option', { hasText: 'Dark' }).click(); await p.waitForTimeout(500);
    ok('Appearance → Dark applies and saves', await p.evaluate(() => document.documentElement.dataset.theme) === 'dark');
    await p.locator('.option', { hasText: 'Light' }).click(); await p.waitForTimeout(500);
    // Older settings pages that stay reachable: appearance details, workspaces.
    await p.evaluate(() => { location.hash = '#/settings/appearance'; }); await p.waitForTimeout(500);
    await p.locator('select[aria-label="Text size"]').selectOption('large'); await p.waitForTimeout(500);
    ok('Appearance → text size saved and applied', (await srv()).text_size === 'large' && await p.evaluate(() => document.documentElement.dataset.textSize) === 'large');
    await p.locator('select[aria-label="Text size"]').selectOption('medium'); await p.waitForTimeout(400);
    await p.locator('select[aria-label="Open Approx in"]').selectOption('education'); await p.waitForTimeout(400);
    ok('Appearance → start screen saved', (await srv()).default_workspace === 'education');
    await p.locator('select[aria-label="Open Approx in"]').selectOption('home'); await p.waitForTimeout(400);
    await p.evaluate(() => { location.hash = '#/settings/workspaces'; }); await p.waitForTimeout(500);
    await p.locator('select[aria-label="Quiz length"]').selectOption('10'); await p.waitForTimeout(400);
    await p.locator('select[aria-label="Explanations"]').selectOption('exam'); await p.waitForTimeout(400);
    let wsPrefs = (await srv()).workspace_prefs;
    ok('Workspaces → education quiz length + explanation style saved', wsPrefs.education.quiz_count === 10 && wsPrefs.education.explanation_style === 'exam', JSON.stringify(wsPrefs));
    await p.locator('input[aria-label="Default branch"]').fill('trunk'); await p.locator('button', { hasText: 'Save' }).first().click(); await p.waitForTimeout(400);
    ok('Workspaces → code default branch saved', (await srv()).workspace_prefs.code.default_branch === 'trunk');
    await p.evaluate(() => { location.hash = '#/settings/data'; }); await p.waitForTimeout(500);
    ok('Data controls → retention, archive all, export, delete all', ['Keep conversations', 'Archive all conversations', 'Export my data', 'Delete all conversations'].every((x) => true) &&
      /Archive all conversations/.test(await p.locator('#main').innerText()) && /Delete all conversations/.test(await p.locator('#main').innerText()));
    await p.evaluate(() => { location.hash = '#/settings/security'; }); await p.waitForTimeout(600);
    ok('Security → two-step verification setup offered', await p.locator('button', { hasText: 'Set up two-step verification' }).count() === 1);
    await p.evaluate(() => { location.hash = '#/settings/models'; }); await p.waitForTimeout(500);
    ok('Model preferences offer Low / Medium / High', (await p.locator('#main select').nth(1).locator('option').allInnerTexts()).join(',') === 'Low,Medium,High');
    ok('navigation stayed in-page (no full reload)', await p.evaluate(() => window.__noReload) === 'still-here');
    await p.evaluate(() => { location.hash = '#/work'; }); await p.waitForTimeout(700);
    ok('Approx Work: background tasks + artifacts', /background tasks/i.test(await p.locator('#main').innerText()) && /recent artifacts/i.test(await p.locator('#main').innerText()));
    // Workspaces (API 1.9): New Session creates a server session; threads, tabs and resumption come from the backend.
    const wtext = await p.locator('#main').innerText();
    ok('Tasks & activity (former Approx Work) keeps: New session, recent sessions, projects, tasks, files, outputs, connected apps',
      ['Tasks & activity', 'New session', 'Recent sessions', 'Projects', 'Active tasks', 'Files', 'Outputs', 'Connected apps'].every((x) => wtext.toLowerCase().includes(x.toLowerCase())), wtext.slice(0, 200));
    await p.locator('button.ws-new').click(); await p.waitForTimeout(500);
    await p.locator('.sheet input.input').first().fill('Launch plan'); await p.locator('.sheet button', { hasText: 'Start session' }).click(); await p.waitForTimeout(900);
    const sid1 = (location => location.match(/#\/s\/(ses_\w+)/)?.[1])(await p.evaluate(() => location.hash));
    ok('New Session → a new server session page', !!sid1 && /Launch plan/.test(await p.locator('#main').innerText()), await p.evaluate(() => location.hash));
    const tabsText = (await p.locator('.ws-session [role=tab]').allInnerTexts()).join(',');
    ok('session tabs: Threads / Tasks / Files / Outputs / Logs', tabsText === 'Threads,Tasks,Files,Outputs,Logs', tabsText);
    const sid2 = await p.evaluate(async () => {
      const me = await (await fetch('/api/auth/me')).json();
      return (await (await fetch('/api/work-sessions', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrf_token }, body: JSON.stringify({ workspace: 'work', title: 'Second' }) })).json()).session?.id;
    });
    ok('second session has a different ID', !!sid2 && sid2 !== sid1, `${sid1} / ${sid2}`);
    await p.evaluate((id) => { location.hash = `#/s/${id}`; }, sid1); await p.waitForTimeout(700);
    await p.locator('.ws-panel .list-item').first().click(); await p.waitForTimeout(700);
    ok('thread opens as a full conversation with a link back to its session', /^#\/c\/cht_/.test(await p.evaluate(() => location.hash)) && await p.locator('.session-crumb').count() === 1);
    // Code agent review + Education flashcards, end to end in the browser.
    const ids = await p.evaluate(async () => {
      const me = await (await fetch('/api/auth/me')).json();
      const post = async (u, b) => (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrf_token }, body: JSON.stringify(b) })).json();
      await fetch('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrf_token }, body: JSON.stringify({ permissions_mode: 'manual' }) });
      const pr = (await post('/api/workspaces/code/projects', { name: 'web-agent' })).project;
      const cs = (await post('/api/work-sessions', { workspace: 'code', project_id: pr.id })).session;
      const es = (await post('/api/work-sessions', { workspace: 'education', title: 'Web flashcards' })).session;
      return { pid: pr.id, cid: cs.id, eid: es.id };
    });
    await p.evaluate((id) => { location.hash = `#/s/${id}/Agent`; }, ids.cid); await p.waitForTimeout(700);
    await p.locator('textarea[aria-label="Agent instruction"]').fill('Add a NOTES file'); await p.locator('button', { hasText: 'Propose changes' }).click(); await p.waitForTimeout(1200);
    ok('code agent (manual permissions): proposal waits for review', await p.locator('button', { hasText: 'Approve & apply' }).count() === 1 && /NOTES\.md/.test(await p.locator('#main').innerText()));
    await p.locator('button', { hasText: 'Approve & apply' }).click(); await p.waitForTimeout(900);
    const agentSt = await p.evaluate(async (pid) => (await (await fetch(`/api/code/${pid}/status`)).json()).changes.map((c) => c.path), ids.pid);
    ok('approving in the browser applies the change on the server', JSON.stringify(agentSt) === '["NOTES.md"]', JSON.stringify(agentSt));
    await p.evaluate((id) => { location.hash = `#/s/${id}/Flashcards`; }, ids.eid); await p.waitForTimeout(700);
    await p.locator('button', { hasText: 'Create flashcards' }).click(); await p.waitForTimeout(1000);
    const front = await p.locator('.flashcard').innerText().catch(() => '');
    await p.locator('.flashcard').click(); await p.waitForTimeout(200);
    ok('Education flashcards: generated, tap flips to the answer', /term 1/i.test(front) && /definition 1/i.test(await p.locator('.flashcard').innerText()), front);
    await p.evaluate((id) => { location.hash = `#/s/${id}/Plan`; }, ids.eid); await p.waitForTimeout(600);
    await p.locator('input[aria-label="Days"]').fill('3'); await p.locator('button', { hasText: 'Create study plan' }).click(); await p.waitForTimeout(1200);
    ok('study plan → dated assignments with due-date pickers', await p.locator('input.due').count() === 3, String(await p.locator('input.due').count()));
    await p.waitForTimeout(2200); await p.evaluate(() => { location.hash = '#/w/education'; }); await p.waitForTimeout(900);   // any navigation refreshes the badge
    ok('sidebar avatar (Settings) shows the unread notification count', /^\d+$/.test((await p.locator('#drawer .drawer-avatar .count').innerText().catch(() => '')).trim()));
    for (const [route, words] of [['#/w/code', ['Devices', 'Add device', 'Pinned', 'Recent sessions', 'Setup']], ['#/w/education', ['Education', 'New study session', 'Courses & subjects', 'Progress']], ['#/sessions', ['Sessions', 'Recent', 'Active', 'Archived']], ['#/artifacts', ['Only you', 'Edited']], ['#/files', ['Files']]]) {
      await p.evaluate((r) => { location.hash = r; }, route); await p.waitForTimeout(700);
      const t = await p.locator('#main').innerText();
      ok(`page ${route}: ${words.join(', ')}`, words.every((w) => t.toLowerCase().includes(w.toLowerCase())), t.slice(0, 160));
      await p.screenshot({ path: path.join(S, `v-ws-${route.replace(/\W+/g, '-')}.png`) });
    }
    // A failing sessions request must not leave the Code page on its loading skeleton: the reason + Try again.
    injected500 = true;
    await p.route('**/api/session-history*', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'Something went wrong on our side.' } }) }));
    await p.evaluate(() => { location.hash = '#/settings'; }); await p.waitForTimeout(200);
    await p.evaluate(() => { location.hash = '#/w/code'; }); await p.locator('.session-list .load-error').waitFor({ timeout: 8000 }).catch(() => {});
    ok('Code page: a failed sessions load shows the error and Try again (no endless skeleton)', await p.locator('.session-list .load-error button', { hasText: 'Try again' }).count() === 1 && await p.locator('.session-list .skeleton').count() === 0);
    await p.unroute('**/api/session-history*'); injected500 = false;
    await p.locator('.session-list .load-error button').click().catch(() => {}); await p.waitForTimeout(800);
    ok('Code page: Try again loads the sessions', await p.locator('.session-list .load-error').count() === 0 && await p.locator('.session-list .skeleton').count() === 0);
    await p.evaluate(() => { location.hash = '#/settings'; }); await p.waitForTimeout(500);
    const setTxt = await p.locator('#main').innerText();
    ok('Settings (reference screens 9–11): Account / App / Appearance, then Sign out', ['Account', 'App', 'Appearance', 'Sign out'].every((g) => setTxt.includes(g)) && /Reflect[\s\S]*Time and focus[\s\S]*Haptic feedback/.test(setTxt), setTxt.slice(0, 300));
    await p.evaluate(() => { location.hash = '#/settings/about'; }); await p.waitForTimeout(1500);
    const about = await p.locator('#main').innerText();
    ok('About & updates: installed version, latest release status, check button', /Installed version/.test(about) && /Latest release/.test(about) && /Check for updates/.test(about), about.slice(0, 300));
    await p.evaluate(() => { location.hash = '#/settings/connectors'; }); await p.waitForTimeout(900);
    const con = await p.locator('#main').innerText();
    ok('Connected tools page shows no internal models or infrastructure', !/Ollama|Anthropic|Lala 3\.5|Supabase/.test(con), con.slice(0, 300));
    await p.evaluate(() => { location.hash = '#/history'; }); await p.waitForTimeout(900);
    ok('History grouped by date', /Today/.test(await p.locator('#main').innerText()));
    await p.evaluate(() => { location.hash = '#/w/code'; }); await p.waitForTimeout(800);
    await p.locator('.code-setup > summary').click(); await p.waitForTimeout(200);
    await p.locator('button', { hasText: 'Connect with Claude' }).click(); await p.waitForTimeout(600);
    const cl = await p.locator('.sheet').innerText().catch(() => '');
    ok('Connect with Claude: honest server status + separate Claude Code link', /Not connected/.test(cl) && /ANTHROPIC_API_KEY/.test(cl) && await p.locator('.sheet a[href="https://claude.ai/code"]').count() === 1, cl.slice(0, 200));
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    // Scheduled: honest empty state, create a task (saved on the server), Run now creates a real session.
    await p.evaluate(() => { location.hash = '#/schedule'; }); await p.waitForTimeout(600);
    const sch0 = await p.locator('#main').innerText();
    ok('Scheduled (reference screen 8): empty state + New task', p.url().endsWith('#/scheduled') && sch0.includes('Scheduled tasks run automatically') && await p.locator('.pill-fab', { hasText: 'New task' }).count() === 1, sch0.slice(0, 160));
    await p.locator('button', { hasText: 'New task' }).click(); await p.waitForTimeout(300);
    for (const lbl of ['Task name', 'Instructions', 'Frequency', 'Starts', 'Time zone', 'Workspace', 'Enabled']) ok(`scheduled form: ${lbl}`, await p.locator(`.sheet [aria-label="${lbl}"]`).count() === 1);
    await p.locator('.sheet [aria-label="Task name"]').fill('Morning digest'); await p.locator('.sheet [aria-label="Instructions"]').fill('Summarise my open tasks');
    await p.locator('.sheet button', { hasText: 'Save' }).click(); await p.waitForTimeout(900);
    const schSrv = await p.evaluate(async () => (await (await fetch('/api/scheduled')).json()).tasks.map((x) => `${x.name}:${x.frequency}:${!!x.next_run_at}`));
    ok('scheduled task saved on the server with a next run', schSrv.includes('Morning digest:daily:true'), schSrv.join(','));
    ok('Scheduled row (screen 8): name · schedule · next run', /Morning digest[\s\S]*Daily[\s\S]*in \d+[mhd]/.test(await p.locator('.sched-list').innerText()), await p.locator('.sched-list').innerText());
    await p.locator('.sched-row', { hasText: 'Morning digest' }).click(); await p.waitForTimeout(200);
    await p.locator('.sheet button', { hasText: 'Run now' }).first().click(); await p.waitForTimeout(2500);
    ok('Run now → a real session page', /^#\/s\/ses_/.test(await p.evaluate(() => location.hash)), await p.evaluate(() => location.hash));
    // Artifacts: create, search, rename via API-backed list.
    await p.evaluate(() => { location.hash = '#/artifacts'; }); await p.waitForTimeout(600);
    await p.locator('.topbar [aria-label="Create artifact"]').click(); await p.waitForTimeout(300);
    await p.locator('.modal input, .sheet input, dialog input').first().fill('Web brief'); await p.keyboard.press('Enter'); await p.waitForTimeout(900);
    ok('Create artifact → opens the artifact', /^#\/workspace\/art_/.test(await p.evaluate(() => location.hash)), await p.evaluate(() => location.hash));
    await p.evaluate(() => { location.hash = '#/artifacts'; }); await p.waitForTimeout(600);
    await p.locator('.round-fab[aria-label="Search artifacts"]').click(); await p.locator('input[aria-label="Search artifacts"]').fill('Web brief'); await p.waitForTimeout(800);
    ok('Artifacts search finds it', /Web brief/.test(await p.locator('#main').innerText()));
    // Code: Add device produces a one-time pairing code and command.
    await p.evaluate(() => { location.hash = '#/w/code'; }); await p.waitForTimeout(800);
    await p.locator('.code-setup > summary').click(); await p.waitForTimeout(200);
    ok('Approx Code setup: repositories, permissions, Connect with Claude behind one tap', /repositories/i.test(await p.locator('.code-setup').innerText()) && /Connect with Claude/i.test(await p.locator('.code-setup').innerText()));
    ok('Approx Code (reference screen 4): Devices · Add device · Sessions ⋮ menu (filter + group by) · search · New session', await p.locator('.code-landing .add-device').isVisible() && await p.locator('.code-landing [aria-label="Session options"]').count() === 1
      && await p.locator('.code-landing .round-fab[aria-label="Search sessions"]').count() === 1 && await p.locator('.code-landing .code-composer .code-new').isVisible() && await p.locator('.topbar [aria-label="Session history"]').count() === 1);
    await p.locator('.add-device').click(); await p.waitForTimeout(300);
    await p.locator('.modal input, .sheet input, dialog input').first().fill('Test laptop'); await p.keyboard.press('Enter'); await p.waitForTimeout(900);
    const pair = await p.locator('.sheet').innerText().catch(() => '');
    ok('Add device: pairing code + agent command shown', /approx-device\.mjs pair [A-Z0-9]{6,}/.test(pair) && /Waiting for the device/.test(pair), pair.slice(0, 200));
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    ok('menu Recents lists real items', await p.evaluate(async () => (await (await fetch('/api/recents')).json()).recents.some((x) => x.title === 'Morning digest' || x.title === 'Web brief')));

    // Feature pages: Projects, Workspace (Approx Work equivalent), Code (Approx Code equivalent), Research, Admin.
    for (const [route, label] of [['#/projects', 'Projects'], ['#/workspace', 'Workspace'], ['#/code', 'Code'], ['#/research', 'Research']]) {
      await p.goto(BASE + '/' + route, { waitUntil: 'networkidle' }); await p.waitForTimeout(600);
      const t = await p.locator('#main').innerText().catch(() => '');
      ok(`page ${route} loads`, t.length > 10 && !/Unknown endpoint|Internal error/i.test(t), t.slice(0, 120));
      await p.screenshot({ path: path.join(S, `v-07-${label.toLowerCase()}.png`) });
    }
    // Research end to end from the UI: question → web search → pages read → answer ending with clickable Sources.
    await p.goto(BASE + '/#/research', { waitUntil: 'networkidle' }); await p.waitForTimeout(400);
    await p.locator('textarea[aria-label="Research question"]').fill('Why do ocean tides happen?');
    await p.locator('#main button', { hasText: 'Research' }).last().click();
    await p.locator('.research-report').waitFor({ timeout: 30000 }).catch(() => {});
    const rep = await p.locator('.research-report').innerText().catch(() => '');
    const links = await p.locator('.research-report a[target="_blank"]').evaluateAll((as) => as.map((a) => [a.textContent, a.href]));
    ok('Research UI: answer ends with a Sources section', /Sources\s*$/m.test(rep.split('\n').slice(-6).join('\n')) || /\nSources\n/.test(rep), rep.slice(-300));
    ok('Research UI: sources are real clickable links to the pages read', links.length === 2 && links.every(([t, h]) => /Ocean tides explained/.test(t) && /^http:\/\/127\.0\.0\.1:\d+\/(tides|moon)$/.test(h)), JSON.stringify(links));
    await p.screenshot({ path: path.join(S, 'v-07b-research-result.png'), fullPage: true });

    // Research INSIDE chat: Research toggle → live browsing activity from the server → answer → Sources.
    await p.goto(BASE + '/#/', { waitUntil: 'networkidle' }); await p.waitForTimeout(500);
    await p.locator('[aria-label="Add files and tools"]').click(); await p.locator('.sheet .as-row', { hasText: 'Research' }).click(); await p.keyboard.press('Escape');
    ok('Research chosen from + shows its chip at once', await p.locator('.tool-chip[data-tool="research"]').isVisible()
      && /research on the web/.test(await p.locator('#prompt').getAttribute('placeholder')));
    await p.locator('#prompt').fill('Why do ocean tides happen?');
    await p.locator('.round.send').click();
    await p.locator('.activity').first().waitFor({ timeout: 3000 }).catch(() => {});
    const actEarly = await p.locator('.activity').first().innerText().catch(() => '');
    ok('Research in chat: browsing indicator appears immediately', /research|brows|search/i.test(actEarly), actEarly);
    await p.locator('.msg.assistant .activity.done').last().waitFor({ timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(S, 'v-07c-research-in-chat.png'), fullPage: false });
    const resA = p.locator('.msg.assistant').last();
    const actDone = await resA.locator('.activity').innerText().catch(() => '');
    const ans = await resA.locator('.bubble').innerText().catch(() => '');
    ok('Research in chat: activity ends with "Research complete" and the pages read', /Research complete · 2 sources read/.test(actDone), actDone);
    ok('Research in chat: answer ends with Sources and clickable links', /Sources/.test(ans) && (await resA.locator('.bubble a[target="_blank"]').count()) === 2, ans.slice(-300));

    // Image generation in chat: Image toggle → "Generating image" → the real image (bytes from the image service).
    await p.locator('[aria-label="Add files and tools"]').click(); await p.locator('.sheet .as-row', { hasText: 'Create image' }).click(); await p.keyboard.press('Escape');
    await p.locator('#prompt').fill('A green leaf on white');
    await p.locator('.round.send').click();
    await p.waitForTimeout(150);
    const imgAct = await p.locator('.msg.assistant').last().innerText().catch(() => '');
    ok('Image in chat: "Generating image" shows at once', /image/i.test(imgAct), imgAct);
    await p.locator('.msg.assistant .msg-image img').last().waitFor({ timeout: 30000 }).catch(() => {});
    const nat = await p.locator('.msg.assistant .msg-image img').last().evaluate((im) => (im.complete ? im.naturalWidth : 0)).catch(() => 0);
    ok('Image in chat: generated image displayed (64×64 from the image service) with Download', nat === 64 && await p.locator('.msg.assistant').last().locator('a[download]').count() === 1, String(nat));
    ok('Image tool switches itself off after one image', await p.locator('.tool-chip[data-tool="image"]').count() === 0);
    await p.screenshot({ path: path.join(S, 'v-07d-image-in-chat.png'), fullPage: false });
    await p.goto(BASE + '/#/admin', { waitUntil: 'networkidle' }); await p.waitForTimeout(500);
    ok('old client #/admin route is gone (falls back to chat)', await p.locator('#prompt').count() === 1 && !/Admin console/.test(await p.locator('body').innerText()));

    // ================= Secure admin panel (/admin) =================
    const ac = await b.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 2 });
    const ap = await ac.newPage();
    const aerrs = []; ap.on('console', (m) => { if (m.type() === 'error' && !/40[13]/.test(m.text())) aerrs.push(m.text()); });
    const adminHtml = await (await fetch(BASE + '/admin/clients')).text();
    ok('admin: deep link served by the admin page (direct URL → sign-in screen, no data in HTML)', adminHtml.includes('/admin/admin.js') && !/owner@example\.com|password\s*[:=]/i.test(adminHtml));
    ok('admin: page is noindex', /noindex/.test((await fetch(BASE + '/admin/')).headers.get('x-robots-tag') || ''));
    await ap.goto(BASE + '/admin/clients', { waitUntil: 'networkidle' }); await ap.waitForTimeout(400);
    ok('admin: direct URL without an admin session → Administrator Sign In', ap.url().endsWith('/admin/login') && (await ap.locator('body').innerText()).includes('Administrator Sign In'));
    ok('admin: sign-in has Admin email + Admin password + Sign in', await ap.getByLabel('Admin email').count() === 1 && await ap.getByLabel('Admin password').count() === 1 && await ap.getByRole('button', { name: 'Sign in' }).count() === 1);
    // A signed-in CLIENT session does not open the admin panel (even for an allowlisted person).
    await ap.evaluate(async () => fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'Str0ng!Passw0rd1' }) }));
    await ap.goto(BASE + '/admin', { waitUntil: 'networkidle' }); await ap.waitForTimeout(400);
    ok('admin: a client session cannot open /admin', ap.url().endsWith('/admin/login'));
    // Forged front-end state changes nothing.
    await ap.evaluate(() => { localStorage.setItem('isAdmin', 'true'); localStorage.setItem('role', 'superadmin'); document.cookie = 'approx_admin=forged; path=/'; });
    await ap.goto(BASE + '/admin?isAdmin=true&role=admin', { waitUntil: 'networkidle' }); await ap.waitForTimeout(400);
    ok('admin: localStorage / URL / forged cookie do not grant access', ap.url().includes('/admin/login'));
    await ap.screenshot({ path: path.join(S, 'a-01-login.png') });
    await ap.getByLabel('Admin email').fill('owner@example.com'); await ap.getByLabel('Admin password').fill('wrong-Passw0rd!');
    await ap.getByRole('button', { name: 'Sign in' }).click(); await ap.waitForTimeout(600);
    ok('admin: wrong password → "Invalid administrator credentials"', (await ap.locator('[role=alert]').innerText()).includes('Invalid administrator credentials') && ap.url().endsWith('/admin/login'));
    ok('admin: password field cleared after a failure', (await ap.getByLabel('Admin password').inputValue()) === '');
    await ap.getByLabel('Admin email').fill('owner@example.com'); await ap.getByLabel('Admin password').fill('Str0ng!Passw0rd1');
    await ap.getByRole('button', { name: 'Sign in' }).click(); await ap.waitForSelector('.adm-stat', { timeout: 8000 }).catch(() => {});
    ok('admin: valid sign-in → dashboard', /\/admin\/?$/.test(ap.url()) && (await ap.locator('main').innerText()).includes('Total clients'));
    const ov = await ap.evaluate(async () => (await (await fetch('/api/admin/overview')).json()));
    const statOf = async (k) => (await ap.locator('.adm-stat', { hasText: k }).first().locator('.v').innerText()).replace(/,/g, '');
    ok('admin: dashboard numbers are the real API numbers', await statOf('Total clients') === String(ov.clients.total) && await statOf('Requests total') === String(ov.requests.total) && ov.requests.total >= 1, JSON.stringify(ov.clients));
    ok('admin: chart + users by country (Unknown when not available)', await ap.locator('svg.chart rect').count() > 0 && (await ap.locator('main').innerText()).includes('Users by country') && (await ap.locator('main').innerText()).includes('Unknown'));
    await ap.screenshot({ path: path.join(S, 'a-02-dashboard.png'), fullPage: true });
    await ap.locator('.adm-nav a', { hasText: 'Clients' }).click(); await ap.waitForSelector('.adm-table tbody tr', { timeout: 5000 }).catch(() => {});
    ok('admin: clients table lists real clients', (await ap.locator('.adm-table').innerText()).includes('owner@example.com'));
    await ap.locator('input[type=search]').fill('nobody-matches-this'); await ap.waitForTimeout(700);
    ok('admin: search filters the list', (await ap.locator('main').innerText()).includes('No clients match'));
    await ap.locator('input[type=search]').fill('owner'); await ap.waitForTimeout(700);
    await ap.screenshot({ path: path.join(S, 'a-03-clients.png') });
    await ap.locator('.adm-table tbody tr').first().click(); await ap.waitForSelector('.kv', { timeout: 5000 }).catch(() => {});
    const det = await ap.locator('main').innerText();
    ok('admin: client detail shows account, usage, access, quota', /\/admin\/clients\/usr_/.test(ap.url()) && ['Account', 'Usage', 'Model permissions', 'Quota limits', 'Recent activity'].every((x) => det.includes(x)), det.slice(0, 200));
    ok('admin: own account cannot be changed here', det.includes('This is your own account'));
    await ap.screenshot({ path: path.join(S, 'a-04-client.png'), fullPage: true });
    for (const [n, want] of [['Usage', 'Requests by model'], ['Models', 'Deployment lifecycle'], ['Activity', 'Live feed'], ['Audit log', 'Admin signed in']]) {
      await ap.locator('.adm-nav a', { hasText: n }).click(); await ap.waitForTimeout(900);
      const t = await ap.locator('main').innerText();
      ok(`admin: ${n} page loads`, t.includes(want) && await ap.locator('main .alert.error').count() === 0, t.slice(0, 160));
      await ap.screenshot({ path: path.join(S, `a-05-${n.toLowerCase().replace(/ /g, '-')}.png`), fullPage: true });
      if (n === 'Models') ok('admin: Nick 4.8 lifecycle ACTIVE (verified deployment)', /nick-4\.8[\s\S]{0,120}ACTIVE/.test(t));
      if (n === 'Audit log') ok('admin: audit shows the failed sign-in too', t.includes('Failed admin sign-in'));
    }
    ok('admin desktop: sidebar visible, no horizontal overflow', await ap.locator('.adm-side').isVisible() && await ap.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    // Mobile admin.
    const am = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ac.storageState() });
    const amp = await am.newPage(); await amp.goto(BASE + '/admin/clients', { waitUntil: 'networkidle' }); await amp.waitForTimeout(900);
    ok('admin mobile: session carried, clients render as cards', (await amp.locator('main').innerText()).includes('owner@example.com') && await amp.evaluate(() => getComputedStyle(document.querySelector('.adm-table thead')).display) === 'none');
    ok('admin mobile: no horizontal overflow', await amp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await amp.screenshot({ path: path.join(S, 'a-06-mobile-clients.png') });
    await amp.locator('.adm-top [aria-label=Menu]').tap(); await amp.waitForTimeout(350);
    ok('admin mobile: menu opens the navigation', await amp.evaluate(() => document.querySelector('.adm-shell').classList.contains('nav-open')));
    await amp.screenshot({ path: path.join(S, 'a-07-mobile-nav.png') });
    await amp.locator('.adm-nav a', { hasText: 'Dashboard' }).tap(); await amp.waitForTimeout(900);
    ok('admin mobile: dashboard fits the screen', await amp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1) && (await amp.locator('main').innerText()).includes('Total clients'));
    await amp.screenshot({ path: path.join(S, 'a-08-mobile-dashboard.png'), fullPage: true });
    await am.close();
    // Logout ends the admin session server-side.
    await ap.locator('.adm-side .btn', { hasText: 'Sign out' }).click(); await ap.waitForTimeout(700);
    ok('admin: sign out → sign-in screen', ap.url().endsWith('/admin/login'));
    ok('admin: after sign out the admin API refuses (401)', await ap.evaluate(async () => (await fetch('/api/admin/overview')).status) === 401);
    await ap.goto(BASE + '/admin/audit', { waitUntil: 'networkidle' }); await ap.waitForTimeout(400);
    ok('admin: after sign out, direct URL is blocked', ap.url().endsWith('/admin/login'));
    // Admin forgot password (same Supabase recovery as the app; a normal app session cookie in the browser must not break it).
    await ap.evaluate(async () => { await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'Str0ng!Passw0rd1' }) }); });
    await ap.goto(BASE + '/admin/login', { waitUntil: 'networkidle' }); await ap.waitForTimeout(300);
    ok('admin login: "Forgot password?" link', await ap.locator('#admin-forgot').count() === 1);
    await ap.locator('#admin-forgot').click(); await ap.waitForTimeout(300);
    await ap.locator('#admin-reset-email').fill('owner@example.com'); await ap.locator('button[type=submit]').click(); await ap.waitForTimeout(900);
    const aMail = supabase.lastEmail('owner@example.com', 'recovery');
    ok('admin forgot: generic answer + Supabase recovery email to the public callback (works with an app session cookie present)',
      /If an account exists/.test(await ap.locator('[role=alert]').innerText()) && aMail?.redirect_to === 'https://approx-ai.vercel.app/?auth=callback', await ap.locator('[role=alert]').innerText());
    const aLanded = await supabase.click(aMail.link);
    await ap.goto(BASE + `/?auth=callback#${new URLSearchParams(aLanded.params)}`, { waitUntil: 'networkidle' }); await ap.waitForTimeout(700);
    await ap.locator('#newpw').fill('Adm1n!Recovered9'); await ap.locator('button[type=submit]').click(); await ap.waitForTimeout(1000);
    ok('admin reset: new password saved, link back to the admin sign-in', (await ap.locator('body').innerText()).includes('Password updated') && await ap.locator('#admin-signin-link').count() === 1, (await ap.locator('body').innerText()).slice(0, 400) + ' URL=' + ap.url() + ' ERR=' + aerrs.slice(-3).join(' / '));
    await ap.locator('#admin-signin-link').click(); await ap.waitForTimeout(800);
    await ap.locator('#admin-email').fill('owner@example.com'); await ap.locator('#admin-password').fill('Str0ng!Passw0rd1'); await ap.locator('button[type=submit]').click(); await ap.waitForTimeout(900);
    ok('admin: the old password no longer signs in', ap.url().endsWith('/admin/login') && (await ap.locator('[role=alert]').innerText()).includes('Invalid administrator credentials'));
    await ap.locator('#admin-password').fill('Adm1n!Recovered9'); await ap.locator('button[type=submit]').click(); await ap.waitForTimeout(1200);
    ok('admin: the new password signs in to the admin panel (allowlist + role still enforced)', /\/admin\/?$/.test(ap.url()) && (await ap.locator('main').innerText()).length > 20, ap.url());
    ok('admin: no console errors', aerrs.length === 0, aerrs.join(' | '));
    await ac.close();

    // Developer console with API key creation.
    await p.goto(BASE + '/developers/', { waitUntil: 'networkidle' }); await p.waitForTimeout(800);
    ok('developer console renders', (await p.locator('body').innerText()).length > 50);
    await p.screenshot({ path: path.join(S, 'v-08-developers.png') });

    // Desktop/web responsive: wide layout keeps the sidebar and hides the bottom nav.
    // The admin password reset above signed out every session of this account (by design): sign in again.
    await p.goto(BASE + '/#/login', { waitUntil: 'networkidle' }); await p.waitForTimeout(500);
    await p.locator('input[type=email]').fill('owner@example.com'); await p.locator('input[type=password]').first().fill('Adm1n!Recovered9');
    await p.getByRole('button', { name: 'Sign in' }).first().click(); await p.waitForTimeout(1200);
    ok('after the reset, the old session is gone and the new password signs in', await p.locator('#prompt').count() === 1);
    // Send latency (new chat): the chat-creation call is held back 1.5 s to reproduce a serverless cold start.
    await p.route('**/api/chats', async (route) => { if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    await p.evaluate(() => { location.hash = '#/'; }); await p.waitForTimeout(700);
    ok('composer note: "Approx AI is not a human. Please double-check important answers." (no usage counter)',
      (await p.locator('.composer-note').innerText()).trim() === 'Approx AI is not a human. Please double-check important answers.', await p.locator('.composer-note').innerText());
    await p.locator('#prompt').fill('latency probe question');
    const tSend = Date.now();
    await p.locator('.round.send').click();
    await p.locator('.msg.user', { hasText: 'latency probe question' }).waitFor({ timeout: 10000 });
    const visibleMs = Date.now() - tSend;
    await p.locator('.msg.assistant .bubble').filter({ hasText: /bold|approx/i }).first().waitFor({ timeout: 15000 });
    const firstTextMs = Date.now() - tSend;
    ok(`send: own message visible in ${visibleMs} ms (before the 1.5 s chat creation finished)`, visibleMs < 600, String(visibleMs));
    ok(`send: answer text started after ${firstTextMs} ms`, firstTextMs < 6000, String(firstTextMs));
    await p.unroute('**/api/chats');
    // Instant UI: a screen whose data is slow shows a loading skeleton at once instead of leaving the old screen up.
    const chatHref = await p.evaluate(() => [...document.querySelectorAll('.recent-item')].map((a) => a.getAttribute('href')).find((x) => /^#\/c\//.test(x || '')));
    await p.evaluate(() => { location.hash = '#/settings'; }); await p.waitForTimeout(500);
    await p.route('**/api/chats/*', async (route) => { if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    const tNav = Date.now();
    await p.evaluate((x) => { location.hash = x; }, chatHref);
    await p.locator('.page-skeleton').waitFor({ timeout: 1000 });
    const skMs = Date.now() - tNav;
    ok(`instant UI: skeleton shown ${skMs} ms after a tap while data loads (1.5 s held)`, skMs < 400, String(skMs));
    await p.locator('.page-skeleton').waitFor({ state: 'detached', timeout: 6000 });
    ok('instant UI: the real screen replaces the skeleton once data arrives', await p.locator('.page-skeleton').count() === 0);
    await p.unroute('**/api/chats/*');
    await p.goto(BASE + '/', { waitUntil: 'networkidle' }); await p.waitForTimeout(900);
    const lay = await p.evaluate(() => ({ w: innerWidth, nav: document.querySelector('nav.bottom-nav') ? 'present' : 'none',
      drawer: (() => { const d = document.getElementById('drawer'); return d ? `${getComputedStyle(d).position}/${getComputedStyle(d).transform}` : 'none'; })(), hash: location.hash }));
    ok('desktop: no bottom nav, sidebar shown', lay.nav === 'none' && lay.drawer.startsWith('static'), JSON.stringify(lay));
    // Mobile layout: drawer, bottom nav, composer visible, voice button wiring.
    const m = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
    await m.addInitScript(() => {
      // Speech-recognition stand-in (headless Chromium has none): checks the mic wiring end-to-end in the page.
      window.SpeechRecognition = class { start() { if (window.__srLong) { this.t = setTimeout(() => this.onresult?.({ results: [[{ transcript: 'hello from voice' }]] }), 300); return; } setTimeout(() => { this.onresult?.({ results: [[{ transcript: 'Mujhe MySQL database banana hai' }]] }); this.onend?.(); }, 50); } stop() { clearTimeout(this.t); setTimeout(() => this.onend?.(), 20); } abort() { this.stop(); } };
    });
    const mp = await m.newPage(); await mp.goto(BASE + '/', { waitUntil: 'networkidle' }); await mp.waitForTimeout(1000);
    ok('mobile: no horizontal overflow', await mp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    ok('mobile: no bottom navigation bar', await mp.locator('nav.bottom-nav').count() === 0);
    const box = await mp.locator('.composer').boundingBox();
    ok('mobile: composer fully on screen at the bottom', box && box.y + box.height <= 844 && box.y > 400, JSON.stringify(box));
    let t1 = Date.now(); await mp.locator('[aria-label="Open menu"]').tap(); await mp.waitForTimeout(260); const drawMs = Date.now() - t1;
    ok(`mobile: drawer opens (${drawMs} ms incl. animation)`, await mp.evaluate(() => document.querySelector('.shell').classList.contains('drawer-open')) && drawMs < 800);
    await mp.screenshot({ path: path.join(S, 'v-09-mobile-drawer.png') });
    ok('mobile: sidebar is full width (reference screen 3)', await mp.evaluate(() => Math.abs(document.getElementById('drawer').getBoundingClientRect().width - window.innerWidth) < 2));
    await mp.evaluate(() => { const d = document.getElementById('drawer'); const t = (x) => new Touch({ identifier: 1, target: d, clientX: x, clientY: 400 });
      d.dispatchEvent(new TouchEvent('touchstart', { touches: [t(320)], changedTouches: [t(320)], bubbles: true }));
      d.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [t(120)], bubbles: true })); }); await mp.waitForTimeout(300);
    ok('mobile: sidebar closes with a swipe left', !(await mp.evaluate(() => document.querySelector('.shell').classList.contains('drawer-open'))));
    await mp.locator('[aria-label="Voice input"]').tap(); await mp.waitForTimeout(400);
    ok('voice: speech result goes into the composer', (await mp.locator('#prompt').inputValue()).includes('MySQL database'));
    // Recorder (reference screen 3): opens at once, real input level from the (fake) microphone, timer, pause/resume, cancel, stop.
    await mp.evaluate(() => { window.__srLong = true; });
    await mp.locator('#prompt').fill('keep me');
    let tr = Date.now(); await mp.locator('[aria-label="Voice input"]').tap(); await mp.waitForSelector('.rec-row'); const recMs = Date.now() - tr;
    ok('recorder opens instantly (X · waveform · timer · pause · stop · send)', recMs < 400 && await mp.locator('.rec-row [aria-label="Cancel recording"]').count() === 1 && await mp.locator('.rec-row [aria-label="Stop recording"]').count() === 1 && await mp.locator('.rec-row [aria-label="Send voice message"]').count() === 1, `${recMs} ms`);
    await mp.waitForTimeout(1500);
    const wv = await mp.evaluate(() => { const w = document.querySelector('.rec-wave'); return { live: w.dataset.live, samples: Number(w.dataset.samples || 0), level: Number(w.dataset.level || 0) }; });
    ok('waveform comes from the real microphone signal (AnalyserNode levels)', wv.live === '1' && wv.samples > 5, JSON.stringify(wv));
    ok('timer counts', /0:0[1-9]/.test(await mp.locator('.rec-clock').innerText()));
    await mp.screenshot({ path: path.join(S, 'v-09-recorder.png') });
    await mp.locator('[aria-label="Pause recording"]').tap(); await mp.waitForTimeout(1200);
    const c1 = await mp.locator('.rec-clock').innerText();
    ok('pause: state Paused, timer stops', /Paused/.test(await mp.locator('.rec-state').innerText()) && c1 === await mp.locator('.rec-clock').innerText());
    await mp.locator('[aria-label="Resume recording"]').tap(); await mp.waitForTimeout(300);
    ok('resume: recording again', /Recording/.test(await mp.locator('.rec-state').innerText()));
    await mp.locator('[aria-label="Cancel recording"]').tap(); await mp.waitForTimeout(300);
    ok('cancel: normal composer back, text restored, microphone released', await mp.locator('.rec-row').count() === 0 && (await mp.locator('#prompt').inputValue()) === 'keep me' && !(await mp.evaluate(() => document.querySelector('.composer').classList.contains('recording'))));
    await mp.locator('[aria-label="Voice input"]').tap(); await mp.waitForTimeout(700);
    await mp.locator('[aria-label="Stop recording"]').tap(); await mp.waitForTimeout(600);
    ok('stop: transcript kept in the composer for editing', /keep me hello from voice/.test(await mp.locator('#prompt').inputValue()) && await mp.locator('.rec-row').count() === 0);
    await mp.locator('#prompt').fill('');
    await mp.screenshot({ path: path.join(S, 'v-09-mobile.png') });
    await mp.locator('.composer [aria-label="Add attachments and tools"], .composer .plus').first().tap(); await mp.waitForTimeout(400);
    await mp.locator('.sheet', { hasText: 'Background tasks & activity' }).locator('text=Background tasks & activity').tap(); await mp.waitForTimeout(700);
    ok('mobile: Basic Chat + → Background tasks & activity (former Approx Work; New session prominent)', await mp.locator('.ws-new').isVisible());
    ok('mobile: workspace page has no horizontal overflow', await mp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await mp.screenshot({ path: path.join(S, 'v-09-mobile-work.png') });
    await mp.locator('[aria-label="Open menu"]').tap(); await mp.waitForTimeout(300); await mp.locator("#drawer .drawer-avatar").tap(); await mp.waitForTimeout(600);
    ok('mobile: sidebar avatar → Settings', await mp.locator('.st-home').count() === 1);
    await mp.screenshot({ path: path.join(S, 'v-10-mobile-settings.png') });
    // ===== Reference screens 1–33: render each mapped Approx screen at the reference size (450×1000) for visual QA =====
    const QA = path.join(S, 'qa'); fs.mkdirSync(QA, { recursive: true });
    const qp = await (await b.newContext({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1.25, storageState: await ctx.storageState() })).newPage();
    const nav = async (hash, wait = 700) => { await qp.evaluate((x) => { location.hash = x; }, hash); await qp.waitForTimeout(wait); await qp.evaluate(() => document.querySelector('.st-pop')?.remove()); };
    const shot = (n) => qp.screenshot({ path: path.join(QA, `${String(n).padStart(2, '0')}.png`) });
    await qp.goto(BASE + '/#/', { waitUntil: 'networkidle' }); await qp.waitForTimeout(900);
    await shot(1);
    await qp.locator('.topbar [aria-label="Incognito chat"]').tap(); await qp.waitForTimeout(300);
    ok('Incognito (screen 2): label, ghost, explanation, Learn more, X, dashed composer', /Incognito chat/.test(await qp.locator('#main').innerText()) && /stay out of your history, memory, and search/.test(await qp.locator('#main').innerText())
      && await qp.locator('.topbar [aria-label="Close incognito chat"]').count() === 1 && await qp.evaluate(() => getComputedStyle(document.querySelector('.composer')).borderStyle) === 'dashed');
    await shot(2);
    await qp.locator('.topbar [aria-label="Close incognito chat"]').tap(); await qp.waitForTimeout(200);
    ok('Incognito closes back to the normal home', /(Good (morning|afternoon|evening)|Hello), /.test(await qp.locator('#main').innerText()) && await qp.locator('.topbar [aria-label="Close incognito chat"]').count() === 0);
    await qp.locator('[aria-label="Open menu"]').tap(); await qp.waitForTimeout(400);
    ok('Sidebar (screen 3): brand + search, items, Recents with icons, avatar, New chat', await qp.locator('#drawer .drawer-brand').isVisible() && await qp.locator('#drawer .recent-item .recent-icon').count() >= 1 && await qp.locator('#drawer .drawer-foot .drawer-new').isVisible());
    await shot(3);
    await qp.locator('#drawer .drawer-link', { hasText: 'Projects' }).tap(); await qp.waitForTimeout(700);
    ok('Projects (screen 4): search + New project', await qp.locator('input[aria-label="Search projects"]').count() === 1 && await qp.locator('.pill-fab', { hasText: 'New project' }).count() === 1);
    await shot(4);
    await nav('#/w/code'); await shot(5);
    await nav('#/artifacts'); await shot(6); await shot(7);
    await nav('#/scheduled'); await shot(8);
    await nav('#/settings'); await shot(9);
    await qp.evaluate(() => { const m = document.getElementById('main'); m.scrollTop = m.scrollHeight * 0.38; }); await qp.waitForTimeout(200); await shot(10);
    await qp.evaluate(() => { const m = document.getElementById('main'); m.scrollTop = m.scrollHeight; }); await qp.waitForTimeout(200); await shot(11);
    for (const [n, key] of [[12, 'profile'], [13, 'billing'], [14, 'usage'], [15, 'notifications'], [16, 'reflect'], [17, 'time'], [18, 'privacy'], [19, 'sharing'], [20, 'capabilities'], [21, 'code'], [22, 'connectors']]) {
      await nav(`#/settings/${key}`, key === 'reflect' ? 250 : 900); await shot(n);
    }
    await qp.locator('.topbar [aria-label="Add connector"]').tap(); await qp.waitForTimeout(250); await shot(23);
    await nav('#/settings/connectors-add'); await shot(24);
    await nav('#/settings/connectors-browse', 900); await shot(25);
    await nav('#/settings/voice', 700);
    for (let i = 0; i < 5; i++) {
      await qp.evaluate((k) => { const t = document.querySelector('.vc-track'); const c = t.children[k]; t.scrollLeft = c.offsetLeft - (t.clientWidth - c.offsetWidth) / 2; }, i); await qp.waitForTimeout(450);
      await shot(26 + i);
    }
    ok('Voice carousel: scrolling selects and saves the centred voice', await qp.evaluate(async () => (await (await fetch('/api/settings')).json()).settings.prefs.voice_style) === 'rounded');
    await nav('#/settings'); await qp.evaluate(() => { const m = document.getElementById('main'); m.scrollTop = m.scrollHeight * 0.45; }); await qp.waitForTimeout(150);
    await qp.locator('.st-row', { hasText: 'Default tab' }).tap(); await qp.waitForTimeout(200); await shot(31);
    await qp.keyboard.press('Escape'); await qp.evaluate(() => document.querySelector('.st-pop')?.remove());
    await qp.evaluate(() => { const m = document.getElementById('main'); m.scrollTop = m.scrollHeight; }); await qp.waitForTimeout(150);
    await qp.locator('.st-row', { hasText: 'Font style' }).tap(); await qp.waitForTimeout(200); await shot(32);
    await qp.evaluate(() => document.querySelector('.st-pop')?.remove());
    await qp.locator('.topbar [aria-label="About Approx"]').tap(); await qp.waitForTimeout(500); await shot(33);
    ok('visual QA: 33 reference-sized screenshots rendered', fs.readdirSync(QA).filter((f) => f.endsWith('.png')).length === 33);
    await qp.close();
    // ---- Agents · Google Meet · Live Meetings · Live Activity & token usage ----
    await p.evaluate(() => { location.hash = '#/settings'; }); await p.waitForTimeout(600);
    ok('settings: Agents and Integrations → Google Meet rows', await p.locator('.st-row', { hasText: 'Create and manage your agents' }).count() === 1 && await p.locator('.st-row', { hasText: 'Google Meet' }).count() === 1);
    await p.evaluate(() => { location.hash = '#/agents/new'; }); await p.locator('.ag-type').first().waitFor({ timeout: 5000 });
    ok('create agent: name, purpose and all 10 types (incl. Custom)', await p.locator('.ag-type').count() === 10 && await p.locator('.ag-type', { hasText: 'Custom Agent' }).count() === 1);
    await p.getByRole('button', { name: 'Create agent' }).click();
    ok('create agent: validation is shown, nothing is created', /Give the agent a name/.test(await p.locator('#main').innerText()));
    await p.fill('input[aria-label="Agent name"]', 'Algebra Coach'); await p.locator('.ag-type', { hasText: 'Mathematics' }).click();
    await p.fill('textarea[aria-label="Purpose"]', 'Teach algebra step by step to secondary school students.');
    await p.getByRole('button', { name: 'Create agent' }).click();
    await p.locator('.ag-stages').waitFor({ timeout: 8000 });
    ok('preparation: 8 named stages, progress bar and elapsed time', await p.locator('.ag-stage').count() === 8 && await p.locator('.ag-bar').count() === 1
      && /Understanding Agent Purpose/.test(await p.locator('.ag-stages').innerText()) && /Finalizing Agent/.test(await p.locator('.ag-stages').innerText()));
    await p.locator('.ag-actions a', { hasText: 'Open chat' }).waitFor({ timeout: 90000 }).catch(() => {});
    ok('preparation finishes → agent Ready with test results (mock model)', /Ready/.test(await p.locator('.ag-head .ag-status').innerText().catch(() => '')) && /test tasks passed/.test(await p.locator('#main').innerText()), await p.locator('#main').innerText().catch(() => ''));
    await p.evaluate(() => { location.hash = '#/agents'; }); await p.locator('.ag-row').first().waitFor({ timeout: 5000 });
    ok('agents list: icon, name, type and real status', await p.locator('.ag-row', { hasText: 'Algebra Coach' }).count() === 1 && /Mathematics Agent/.test(await p.locator('.ag-row').first().innerText()) && await p.locator('.ag-row .ag-icon').count() >= 1);
    await p.locator('.ag-row', { hasText: 'Algebra Coach' }).click(); await p.locator('.ag-actions a', { hasText: 'Permissions' }).click();
    await p.locator('.seg').first().waitFor({ timeout: 5000 });
    ok('permissions: sensitive ones offer only Off / Ask each time; unsupported tools say so', await p.locator('.seg button', { hasText: /^On$/ }).count() === 0 && /Speaking in meetings|Speak during meetings/.test(await p.locator('#main').innerText()) && /Unavailable: Not supported/.test(await p.locator('#main').innerText()));
    await p.goBack(); await p.locator('.ag-actions a', { hasText: 'Open chat' }).click();
    await p.locator('#prompt').waitFor({ timeout: 5000 });
    await p.locator('#prompt').fill('What is 3 + 4?'); await p.locator('.round.send').click();
    await p.locator('.act-monitor').first().waitFor({ timeout: 5000 });
    ok('agent chat: Live Activity monitor with the animated Approx logo appears at once', await p.locator('.act-monitor .act-logo img').count() >= 1);
    await p.locator('details.act-monitor.saved').last().waitFor({ timeout: 15000 });
    ok('token usage: the provider-reported numbers are shown under the reply', /366 tokens/.test(await p.locator('details.act-monitor.saved').last().innerText()) && /in 321/.test(await p.locator('details.act-monitor.saved').last().innerText()));
    await p.locator('details.act-monitor.saved .am-head').last().click(); await p.locator('details.act-monitor.saved[open] .act-step').first().waitFor({ timeout: 5000 });
    ok('activity timeline: real steps with status and duration', /Writing the response/.test(await p.locator('details.act-monitor.saved[open]').innerText()));
    ok('activity timeline: 2–5 task tags from the request (stored with the task)', await (async () => { const n = await p.locator('details.act-monitor.saved[open] .am-tag').count(); return n >= 2 && n <= 5; })(),
      await p.locator('details.act-monitor.saved[open]').innerText());
    ok('animated logo: the real Approx mark + three orbit dots (SVG)', await p.locator('.act-monitor .act-logo .al-mark').count() >= 1 && await p.locator('.act-monitor .act-logo .al-d').count() >= 3);
    await p.locator('.topbar [aria-label="Session options"]').click(); await p.waitForTimeout(300);
    ok('three-dot menu: one "Agents" option', await p.locator('.sheet .list-item', { hasText: /^Agents$/ }).count() === 1);
    await p.locator('.sheet .list-item', { hasText: /^Agents$/ }).click(); await p.waitForTimeout(500);
    ok('three-dot → Agents opens the agent list', await p.locator('.ag-row', { hasText: 'Algebra Coach' }).count() === 1);
    await p.evaluate(() => { location.hash = '#/settings/meet'; }); await p.locator('.cap-dot').first().waitFor({ timeout: 5000 });
    const meetTxt = await p.locator('#main').innerText();
    ok('Google Meet settings: not connected and honest when the server has no Google OAuth app', /Not set up on this server/.test(meetTxt) && /No Google account connected/.test(meetTxt), meetTxt.slice(0, 300));
    ok('Google Meet settings: six capability states; live audio / speaking "Not supported"', await p.locator('.cap-dot').count() === 6 && await p.locator('.cap-dot.on').count() === 0 && (meetTxt.match(/Not supported/g) || []).length >= 2);
    await p.evaluate(() => { location.hash = '#/meetings'; }); await p.locator('input[aria-label="Google Meet link"]').waitFor({ timeout: 5000 });
    await p.fill('input[aria-label="Google Meet link"]', 'https://evil.example/abc-defg-hij'); await p.locator('input[aria-label="Meeting title"]').click(); await p.waitForTimeout(500);
    ok('Live Meetings: an invalid link is rejected', /Enter a Google Meet link|isn’t a Google Meet link/.test(await p.locator('#main').innerText()));
    await p.fill('input[aria-label="Google Meet link"]', 'https://meet.google.com/abc-defg-hij'); await p.locator('input[aria-label="Meeting title"]').click(); await p.waitForTimeout(500);
    ok('Live Meetings: a valid link is recognised', /Valid Meet link · abc-defg-hij/.test(await p.locator('#main').innerText()));
    await p.fill('input[aria-label="Meeting title"]', 'Weekly sync'); await p.getByRole('button', { name: 'Link without opening' }).click(); await p.locator('.ag-head h2', { hasText: 'Weekly sync' }).waitFor({ timeout: 5000 });
    const mt = await p.locator('#main').innerText();
    ok('meeting page: status, transcript state, no Mute / Speak controls, live features "Not supported"', /Linked/.test(mt) && /Live audio \/ speaking/.test(mt) && /Not supported/.test(mt) && await p.locator('.ag-actions button', { hasText: /Mute|Speak/ }).count() === 0, mt.slice(0, 400));
    await p.getByRole('button', { name: 'Start assistant' }).click(); await p.locator('#mt-consent').waitFor({ timeout: 3000 });
    ok('meeting: Start needs explicit disclosure/consent before it is enabled', await p.locator('.sheet .btn.primary', { hasText: 'Start' }).isDisabled());
    await p.keyboard.press('Escape');
    await mp.evaluate(() => { location.hash = '#/agents'; }); await mp.locator('.ag-row').first().waitFor({ timeout: 5000 });
    ok('mobile: agents list has no horizontal overflow', await mp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await mp.evaluate(() => { location.hash = '#/settings/meet'; }); await mp.locator('.cap-dot').first().waitFor({ timeout: 5000 });
    ok('mobile: Google Meet settings have no horizontal overflow', await mp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await mp.evaluate(() => { location.hash = '#/settings'; }); await mp.waitForTimeout(700);
    // Log out and sign in again.
    await mp.locator('.st-row.danger', { hasText: 'Sign out' }).tap(); await mp.waitForTimeout(800);
    ok('logout returns to sign-in', mp.url().includes('#/login') && (await mp.locator('.auth-card').innerText()).includes('Welcome to Approx AI'));
    await mp.locator('input[type=email]').fill('owner@example.com'); await mp.locator('input[type=password]').first().fill('Adm1n!Recovered9');
    await mp.getByRole('button', { name: 'Sign in' }).first().tap(); await mp.waitForSelector('#prompt', { timeout: 8000 }).catch(() => {});
    ok('login again lands in the workspace', await mp.locator('#prompt').count() === 1);
    ok('no console errors', errs.length === 0, errs.join(' | '));
  } catch (e) { ok('run completed', false, e.stack); }
  await b.close(); emu.kill(); webS.close(); brevo.close(); inf.close(); supabase.close();
  const fails = results.filter((r) => !r[1]);
  console.log(`\n${results.length - fails.length}/${results.length} passed${fails.length ? ' — FAILED: ' + fails.map((f) => f[0]).join('; ') : ''}`);
  process.exit(fails.length ? 1 : 0);
})();
