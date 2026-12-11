// Google Meet Agent One (Plan B). When the meeting owner asks, and agrees to the disclosure, the Approx Meet agent
// (services/meet-agent, a browser worker on a host the owner runs) joins the Google Meet call as ONE visible participant
// named "Approx (AI agents)". It must be admitted by the host like any guest. It turns on Meet's live captions, posts a
// disclosure in the Meet chat, sends each finished caption line here (speaker = the name Meet shows), and posts the
// agents' shared replies in the Meet chat as "<Agent>: <reply>". It does not speak aloud in Meet.
//
// Presence is never assumed: the panel shows "joined Google Meet" only while the worker keeps reporting `in_call`.
//
// Configuration (server only): MEET_BOT_KEY — shared secret the worker sends in x-meet-bot-key. Without it the
// feature reports "not available" and cannot be requested.
import crypto from 'node:crypto';
import { one, all, run, now } from '../db.js';
import { readJson, sendJson, bad, notFound, HttpError } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';
import { ownMeeting, processMeeting, namedIn, say, meetingRows, EVERYONE, isRoom } from './meetagents.js';

export const BOT_NAME = 'Approx (AI agents)';
export const BOT_PRESENCE_MS = 30_000;
export const DISCLOSURE = 'Hello. Approx AI agents joined at the host’s request. They read this call’s live captions and may reply in this chat. Ask the host to remove "Approx (AI agents)" if you do not agree.';
const STATUSES = ['joining', 'waiting_admission', 'in_call', 'left', 'failed'];
const ACTIVE = ['requested', 'joining', 'waiting_admission', 'in_call', 'leave_requested'];
const env = (k) => (process.env[k] || '').trim();

export const botConfig = () => ({ key: env('MEET_BOT_KEY'), available: !!env('MEET_BOT_KEY') });
export const botInCall = (m) => m?.bot_status === 'in_call' && !m.ended_at && !!m.bot_seen_at && now() - m.bot_seen_at < BOT_PRESENCE_MS;

/** What the owner sees about the Meet agent. */
export function botView(m) {
  const cfg = botConfig();
  const stale = ['joining', 'waiting_admission', 'in_call'].includes(m.bot_status) && (!m.bot_seen_at || now() - m.bot_seen_at > BOT_PRESENCE_MS);
  return { available: cfg.available, name: BOT_NAME, status: stale ? 'not_responding' : m.bot_status || 'off', in_call: botInCall(m),
    error: m.bot_error || null, consented_at: m.bot_consent_at || null, seen_at: m.bot_seen_at || null, disclosure: DISCLOSURE,
    note: !cfg.available ? 'The Approx Meet agent is not set up on this server yet (MEET_BOT_KEY and a running meet-agent worker are needed).' : null };
}

function requireBot(req) {
  const cfg = botConfig(); const got = String(req.headers['x-meet-bot-key'] || '');
  if (!cfg.key || got.length !== cfg.key.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(cfg.key))) throw new HttpError(401, 'unauthorized', 'Meet agent key required');
}
async function botMeeting(id) {
  const m = await one("SELECT * FROM meetings WHERE id = ? AND COALESCE(kind,'google_meet') = 'google_meet'", id);
  if (!m) throw notFound('Meeting not found');
  const owner = await one("SELECT * FROM users WHERE id = ? AND status = 'active'", m.user_id);
  if (!owner) throw new HttpError(409, 'owner_unavailable', 'The meeting owner’s account is not active.');
  return { m, owner };
}
const sharedReplies = (mid, after) => all("SELECT id, agent_id, content, created_at FROM meeting_messages WHERE meeting_id = ? AND kind = 'agent' AND to_agent_id IS NULL AND created_at > ? ORDER BY created_at, id LIMIT 20", mid, after);
const withNames = async (m, rows) => {
  const names = Object.fromEntries((await all('SELECT id, name FROM agents WHERE user_id = ?', m.user_id)).map((a) => [a.id, a.name]));
  return rows.map((r) => ({ ...r, agent_name: names[r.agent_id] || 'Agent' }));
};
const cleanName = (x) => String(x || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);

export function registerMeetBotRoutes(r) {
  r.get('/api/meetings/:id/bot', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const m = await ownMeeting(u.id, p.id);
    if (isRoom(m)) throw notFound('Meeting not found');
    sendJson(res, 200, botView(m));
  });

  // The owner asks the Meet agent to join (with explicit consent to the disclosure) or to leave.
  r.post('/api/meetings/:id/bot', async (req, res, ctx, p) => {
    const u = requireUser(ctx); requireVerified(u);
    await rateLimit(`meet-bot:${u.id}`, 60, 3600_000);
    const m = await ownMeeting(u.id, p.id);
    if (isRoom(m)) throw notFound('Meeting not found');
    const b = await readJson(req);
    if (b.action === 'leave') {
      if (ACTIVE.includes(m.bot_status)) await run("UPDATE meetings SET bot_status = 'leave_requested', updated_at = ? WHERE id = ?", now(), m.id);
      return sendJson(res, 200, botView(await one('SELECT * FROM meetings WHERE id = ?', m.id)));
    }
    if (b.action !== 'join') throw bad('action must be join or leave');
    const cfg = botConfig();
    if (!cfg.available) throw new HttpError(503, 'meet_agent_unavailable', 'The Approx Meet agent is not set up on this server yet.');
    if (m.ended_at) throw new HttpError(409, 'meeting_ended', 'This meeting has ended.');
    if (!/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/.test(m.meet_url || '')) throw bad('This meeting has no Google Meet link.');
    if (!(await meetingRows(m.id)).some((x) => !x.removed_at)) throw bad('Add at least one agent to the meeting first.');
    if (b.consent !== true) throw new HttpError(400, 'consent_required', 'Agree that the Approx Meet agent will join as a visible participant, read the call’s live captions and reply in the Meet chat, and that you will tell the other participants.');
    if (!['requested', 'joining', 'waiting_admission', 'in_call'].includes(m.bot_status)) {
      await run("UPDATE meetings SET bot_status = 'requested', bot_error = NULL, bot_consent_at = ?, bot_requested_at = ?, bot_seen_at = NULL, updated_at = ? WHERE id = ?", now(), now(), now(), m.id);
    }
    sendJson(res, 202, botView(await one('SELECT * FROM meetings WHERE id = ?', m.id)));
  });

  // ---------------------------------------------------------------- Meet agent worker API (x-meet-bot-key)
  r.get('/api/meet-bot/jobs', async (req, res) => {
    requireBot(req);
    await (await import('../healthstatus.js')).workerSeen('meet_agent');     // Admin → API Health: "Running" from real polls
    const rows = await all(`SELECT * FROM meetings WHERE COALESCE(kind,'google_meet') = 'google_meet' AND bot_status IN ('requested','joining','waiting_admission','in_call','leave_requested')
      AND bot_requested_at > ? ORDER BY bot_requested_at LIMIT 20`, now() - 12 * 3600_000);
    sendJson(res, 200, { name: BOT_NAME, disclosure: DISCLOSURE, jobs: await Promise.all(rows.map(async (m) => {
      const agents = await withNames(m, (await meetingRows(m.id)).filter((x) => !x.removed_at).map((x) => ({ agent_id: x.agent_id })));
      return { id: m.id, title: m.title, meet_url: m.meet_url, action: m.ended_at || m.bot_status === 'leave_requested' ? 'leave' : 'join', status: m.bot_status, agents: agents.map((a) => a.agent_name) };
    })) });
  });

  r.post('/api/meet-bot/meetings/:id/status', async (req, res, ctx, p) => {
    requireBot(req); const { m } = await botMeeting(p.id);
    const b = await readJson(req); const st = String(b.status || '');
    if (!STATUSES.includes(st)) throw bad(`status must be one of ${STATUSES.join(', ')}`);
    const leave = !!m.ended_at || m.bot_status === 'leave_requested' || (!ACTIVE.includes(m.bot_status) && st !== 'left' && st !== 'failed');
    // A leave request stays in force until the worker reports it has left.
    const next = st === 'left' || st === 'failed' ? st : leave ? m.bot_status : st;
    await run('UPDATE meetings SET bot_status = ?, bot_seen_at = ?, bot_error = ?, updated_at = ? WHERE id = ?',
      next, now(), st === 'failed' ? String(b.error || 'The Meet agent could not join.').slice(0, 300) : null, now(), m.id);
    if (st === 'in_call' && m.bot_status !== 'in_call' && !leave) await say(m, 'system', `${BOT_NAME} joined the Google Meet call. Agents now read its live captions and reply in the Meet chat.`, { answered_at: now() });
    if ((st === 'left' || st === 'failed') && ['in_call', 'leave_requested'].includes(m.bot_status)) await say(m, 'system', `${BOT_NAME} left the Google Meet call.`, { answered_at: now() });
    sendJson(res, 200, { ok: true, leave });
  });

  // One finished caption line from Meet's live captions. Accepted only while the agent is reported in the call.
  r.post('/api/meet-bot/meetings/:id/captions', async (req, res, ctx, p) => {
    requireBot(req); const { m, owner } = await botMeeting(p.id);
    if (m.ended_at || !botInCall(m)) throw new HttpError(409, 'not_in_call', 'The Meet agent is not in this call.');
    const b = await readJson(req);
    const text = String(b.text || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
    if (!text) throw bad('text is required');
    const speaker = cleanName(b.speaker) || 'Unknown Participant';
    const since = (await one('SELECT MAX(created_at) t FROM meeting_messages WHERE meeting_id = ?', m.id))?.t || 0;
    const rows = (await meetingRows(m.id)).filter((x) => !x.removed_at);
    const names = (await all('SELECT id, name FROM agents WHERE user_id = ?', m.user_id)).filter((a) => rows.some((x) => x.agent_id === a.id)).map((a) => a.name);
    const addressed = names.some((n) => namedIn(text, n)) || EVERYONE.test(text);
    const id = await say(m, 'user', text, { speaker_name: speaker, source: 'meet_caption', answered_at: addressed ? null : now() });
    if (addressed) await processMeeting(owner, m.id);
    sendJson(res, 200, { heard: { id, text, speaker, addressed }, replies: await withNames(m, await sharedReplies(m.id, since)) });
  });

  // Shared agent replies since a time (typed questions in the panel are answered there; the worker posts them in Meet chat).
  r.get('/api/meet-bot/meetings/:id/replies', async (req, res, ctx, p) => {
    requireBot(req); const { m } = await botMeeting(p.id);
    const after = Number(new URL(req.url, 'http://x').searchParams.get('after') || 0);
    sendJson(res, 200, { now: now(), replies: await withNames(m, await sharedReplies(m.id, after)) });
  });
}
