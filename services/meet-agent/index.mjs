// Approx Google Meet Agent One (Plan B). Runs on a machine the meeting owner controls, with a Chromium profile signed in
// to a Google account they chose for the agent (run `npm run login` once and sign in yourself; the agent never sees a
// password). It polls the Approx server for meetings whose owner asked it to join (and consented), then for each:
//   opens the Meet link → names itself "Approx (AI agents)" when Meet asks → turns off microphone and camera →
//   "Ask to join" / "Join now" → waits to be admitted by the host → turns on live captions → posts the disclosure in the
//   Meet chat → sends each finished caption line (speaker as Meet shows it) to the server → posts the agents' shared
//   replies in the Meet chat as "<Agent>: <reply>" → leaves when asked, when the meeting ends, or when removed.
// It reports its real state (joining / waiting_admission / in_call / left / failed) every few seconds; the Approx panel
// shows "joined Google Meet" only while those reports keep coming. It does not speak aloud in Meet.
//
// Environment:
//   APPROX_URL        the Approx server (https://approx-ai.vercel.app)
//   MEET_BOT_KEY      the same secret as the server's MEET_BOT_KEY
//   MEET_PROFILE_DIR  Chromium profile directory (default ./profile)
//   MEET_HEADLESS=1   run without a window (Google Meet may refuse headless browsers; a window is the default)
//   MEET_SELECTORS    JSON overrides for page selectors (see lib.mjs) if Google changes Meet's page
//   MEET_ADMIT_TIMEOUT_MS  how long to wait for the host to admit the agent (default 10 minutes)
//   MEET_ROUTE_TO     TESTS ONLY: serve meet.google.com pages from this local origin (a stub Meet page)
import path from 'node:path';
import { chromium } from 'playwright';
import { selectors, parseCaption, createCaptionTracker, chatLines, backoff } from './lib.mjs';

const APPROX = (process.env.APPROX_URL || '').replace(/\/$/, '');
const KEY = process.env.MEET_BOT_KEY || '';
const PROFILE = path.resolve(process.env.MEET_PROFILE_DIR || './profile');
const ADMIT_MS = Number(process.env.MEET_ADMIT_TIMEOUT_MS || 600_000);
const POLL_MS = Number(process.env.MEET_POLL_MS || 4000);
const S = selectors();
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(p, { method = 'GET', body } = {}) {
  const r = await fetch(APPROX + p, { method, headers: { 'x-meet-bot-key': KEY, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j?.error?.message || j?.message || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return j;
}

let context = null;
async function browser() {
  if (context) return context;
  context = await chromium.launchPersistentContext(PROFILE, {
    headless: process.env.MEET_HEADLESS === '1', viewport: { width: 1280, height: 800 },
    args: ['--use-fake-ui-for-media-stream', '--disable-blink-features=AutomationControlled'], permissions: ['microphone', 'camera'],
  });
  if (process.env.MEET_ROUTE_TO) {
    const to = process.env.MEET_ROUTE_TO.replace(/\/$/, '');
    await context.route('https://meet.google.com/**', async (route) => { const u = new URL(route.request().url()); route.fulfill({ response: await route.fetch({ url: to + u.pathname + u.search }) }); });
  }
  context.on('close', () => { context = null; });
  return context;
}

class MeetSession {
  constructor(job, disclosure, name) {
    this.job = job; this.disclosure = disclosure; this.name = name; this.id = job.id;
    this.page = null; this.state = 'joining'; this.stop = false; this.posted = new Set(); this.after = Date.now();
    this.tracker = createCaptionTracker();
  }
  async report(status, error) {
    try { const r = await api(`/api/meet-bot/meetings/${this.id}/status`, { method: 'POST', body: { status, error } }); if (r.leave) this.stop = true; return r; }
    catch (e) { log(this.id, 'status report failed:', e.message); return {}; }
  }
  async visible(sel, timeout = 0) {
    if (!timeout) return this.page.locator(sel).first().isVisible().catch(() => false);
    try { await this.page.locator(sel).first().waitFor({ state: 'visible', timeout }); return true; } catch { return false; }
  }
  async click(sel) { if (await this.visible(sel, 1500)) await this.page.locator(sel).first().click().catch(() => {}); }

  async run() {
    const ctx = await browser();
    this.page = await ctx.newPage();
    await this.report('joining');
    await this.page.goto(this.job.meet_url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    // Guest name prompt (when the profile is not signed in) — the agent always identifies itself.
    if (await this.visible(S.nameInput, 8000)) await this.page.locator(S.nameInput).first().fill(this.name);
    await this.click(S.micOff); await this.click(S.camOff);
    if (!(await this.visible(S.join, 20_000))) throw new Error('Google Meet did not offer a way to join (check the link, or that the agent’s Google account may join this meeting).');
    await this.page.locator(S.join).first().click();
    this.state = 'waiting_admission'; await this.report('waiting_admission');
    const until = Date.now() + ADMIT_MS;
    while (!(await this.visible(S.inCall, 3000))) {
      if (this.stop) return;
      if (await this.visible(S.denied)) throw new Error('The host did not admit the Approx Meet agent.');
      if (Date.now() > until) throw new Error('Nobody admitted the Approx Meet agent in time.');
      await this.report('waiting_admission');
    }
    this.state = 'in_call'; await this.report('in_call'); log(this.id, 'in call');
    await this.click(S.captionsOn);
    await this.chat(this.disclosure);
    await this.loop();
  }

  async chat(text) {
    if (!(await this.visible(S.chatInput, 500))) { await this.click(S.chatOpen); await this.visible(S.chatInput, 5000); }
    const box = this.page.locator(S.chatInput).first();
    await box.fill(text); await box.press('Enter');
  }
  async postReplies(replies) {
    for (const r of replies || []) {
      if (this.posted.has(r.id)) continue;
      this.posted.add(r.id); this.after = Math.max(this.after, r.created_at || 0);
      for (const line of chatLines(r.agent_name, r.content)) await this.chat(line);
    }
  }
  async captionBlocks() {
    return this.page.evaluate((sel) => {
      const region = document.querySelector(sel); if (!region) return [];
      window.__approxSeq = window.__approxSeq || 0;
      return [...region.children].map((el) => { if (!el.dataset.approxId) el.dataset.approxId = String(++window.__approxSeq); return { id: el.dataset.approxId, block: el.innerText }; });
    }, S.captionsRegion).catch(() => []);
  }

  async loop() {
    let lastBeat = 0; let lastReplies = Date.now();
    while (!this.stop) {
      if (!(await this.visible(S.inCall, 200))) { log(this.id, 'no longer in the call'); break; }
      const blocks = (await this.captionBlocks()).map((b) => ({ id: b.id, ...(parseCaption(b.block) || {}) })).filter((b) => b.text);
      for (const line of this.tracker.update(blocks)) {
        try { const r = await api(`/api/meet-bot/meetings/${this.id}/captions`, { method: 'POST', body: line }); await this.postReplies(r.replies); }
        catch (e) { log(this.id, 'caption send failed:', e.message); }
      }
      if (Date.now() - lastReplies > 3000) {      // replies to questions typed in the Approx panel
        lastReplies = Date.now();
        try { await this.postReplies((await api(`/api/meet-bot/meetings/${this.id}/replies?after=${this.after}`)).replies); } catch (e) { log(this.id, 'replies poll failed:', e.message); }
      }
      if (Date.now() - lastBeat > 8000) { lastBeat = Date.now(); await this.report('in_call'); }
      await sleep(500);
    }
    await this.leave();
  }
  async leave() {
    if (this.page && !this.page.isClosed()) { await this.click(S.leave); await this.page.close().catch(() => {}); }
    await this.report('left'); log(this.id, 'left');
  }
}

const sessions = new Map();
const attempts = new Map();
async function tick() {
  const { jobs = [], disclosure, name } = await api('/api/meet-bot/jobs');
  for (const job of jobs) {
    const s = sessions.get(job.id);
    if (job.action === 'leave') { if (s) s.stop = true; else await api(`/api/meet-bot/meetings/${job.id}/status`, { method: 'POST', body: { status: 'left' } }).catch(() => {}); continue; }
    if (s) continue;
    const n = attempts.get(job.id) || 0;
    const session = new MeetSession(job, disclosure, name); sessions.set(job.id, session);
    session.run().then(() => attempts.delete(job.id), async (e) => {
      log(job.id, 'failed:', e.message); attempts.set(job.id, n + 1);
      if (session.page && !session.page.isClosed()) await session.page.close().catch(() => {});
      await session.report('failed', e.message);
    }).finally(() => sessions.delete(job.id));
  }
}

async function main() {
  if (process.argv.includes('--login')) {
    // One-time sign-in: opens a window on the Google sign-in page; the owner signs in to the agent's account themselves.
    const ctx = await browser(); const p = await ctx.newPage(); await p.goto('https://accounts.google.com/');
    log('Sign in to the Google account the agent should use, then close the window.');
    await new Promise((r) => ctx.on('close', r)); return;
  }
  if (!APPROX || !KEY) { console.error('Set APPROX_URL and MEET_BOT_KEY.'); process.exit(1); }
  log('Approx Meet agent polling', APPROX);
  let fails = 0; let running = true;
  const shutdown = async () => { running = false; for (const s of sessions.values()) s.stop = true; await sleep(1500); await context?.close().catch(() => {}); process.exit(0); };
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
  while (running) {
    try { await tick(); fails = 0; await sleep(POLL_MS); }
    catch (e) { fails++; log('server unreachable:', e.message); await sleep(backoff(fails)); }
  }
}
main();
