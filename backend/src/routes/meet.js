// Google Meet integration + Live Meetings (Approx Work). Built on the official Meet REST API v2 with the person's own
// Google account (server-side OAuth). Capability states are reported truthfully: live audio / speaking are never
// "available" — no supported Google API offers them to a third-party agent (see docs/GOOGLE_MEET.md).
import { one, all, run, now, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, str, clientIp, HttpError } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';
import { connectorDef, oauthApp, encryptionReady, redirectUriFor } from '../connectors.js';
import { config } from '../config.js';
import { parseMeetLink, testConnection, getSpace, latestConference, participants, transcripts, transcriptEntries, recordings } from '../meet.js';
import { recordCheck, lastCheck } from '../capchecks.js';
import { complete } from '../engine.js';
import { agentSystem, logAction, preferredModel } from '../agents.js';
import { activity, normalizeUsage, providerLabel } from '../activity.js';
import { addAgents, MAX_AGENTS } from './meetagents.js';

const J = (x, d) => { try { return JSON.parse(x); } catch { return d; } };
const LIVE_AUDIO_REASON = 'Not supported: Google offers no supported API that lets a third-party agent hear meeting audio (the Meet Media API is being shut down on 15 January 2027).';
const TRANSCRIPT_REASON = {
  no_conference: 'This meeting has not taken place yet, or the connected Google account cannot see it (only the organizer\'s or a participant\'s account can).',
  not_recorded: 'No transcript: transcription was not turned on in Google Meet during this meeting. Approx cannot create one.',
  in_progress: 'Transcription is still running. Google makes the transcript available after the meeting ends.',
  processing: 'Google is still preparing the transcript. Try again in a few minutes.',
  empty: 'Google Meet returned a transcript with no entries.',
  unknown: 'No transcript has been retrieved yet. Use "Check Google Meet" to look again.',
};
const LIVE_SPEAK_REASON = 'Not supported: no supported Google API lets an agent speak in a Google Meet meeting.';

function meetingView(m, agent) {
  return { id: m.id, title: m.title, meet_url: m.meet_url, meeting_code: m.meeting_code, status: m.status, space_name: m.space_name || null,
    conference_record: m.conference_record || null, transcript_name: m.transcript_name || null, transcript_status: m.transcript_status, transcript_entries: m.transcript_entries,
    participants: J(m.participants, []), summary: m.summary || null, decisions: J(m.decisions, []), action_items: J(m.action_items, []),
    conference_start: m.conference_start || null, conference_end: m.conference_end || null,
    duration_ms: m.conference_start && m.conference_end ? m.conference_end - m.conference_start : null,
    artifact_id: m.artifact_id || null, chat_id: m.chat_id || null, consent_at: m.consent_at || null, error: m.error || null,
    agent: agent ? { id: agent.id, name: agent.name, icon: agent.icon, type: agent.type, status: agent.status } : null,
    controls: { start: ['linked', 'ended', 'failed'].includes(m.status), pause: m.status === 'assisting', resume: m.status === 'paused', stop: ['assisting', 'paused'].includes(m.status),
      summarize: m.transcript_status === 'available', mute: false, allow_speak: false },
    created_at: m.created_at, updated_at: m.updated_at, checked_at: m.checked_at || null };
}
async function ownMeeting(uid, id) {
  const m = await one("SELECT * FROM meetings WHERE id = ? AND user_id = ? AND COALESCE(kind, 'google_meet') = 'google_meet'", id, uid);
  if (!m) throw notFound('Meeting not found');
  return m;
}
const agentOf = (uid, id) => (id ? one('SELECT * FROM agents WHERE id = ? AND user_id = ?', id, uid) : null);

/** Pulls what Google Meet has for this meeting: conference record, participants, transcript state. */
async function syncMeeting(u, m) {
  const fields = { checked_at: now(), error: null };
  try {
    const rec = await latestConference(u.id, m.meeting_code);
    if (rec) {
      fields.conference_record = rec.name;
      fields.conference_start = rec.startTime ? Date.parse(rec.startTime) : null; fields.conference_end = rec.endTime ? Date.parse(rec.endTime) : null;
      fields.participants = JSON.stringify(await participants(u.id, rec.name).catch(() => []));
      const ts = await transcripts(u.id, rec.name).catch(() => []);
      const done = ts.find((t) => t.state === 'FILE_GENERATED') || ts.find((t) => t.state === 'ENDED');
      const live = ts.find((t) => t.state === 'STARTED');
      if (done) {
        fields.transcript_name = done.name;
        const n = (await transcriptEntries(u.id, done.name, 2000).catch(() => [])).length;
        fields.transcript_entries = n; fields.transcript_status = n ? 'available' : 'empty';
      } else fields.transcript_status = live ? 'in_progress' : ts.length ? 'processing' : 'not_recorded';
      if (rec.endTime && ['assisting', 'paused', 'linked'].includes(m.status)) fields.status = 'ended';
    } else fields.transcript_status = 'no_conference';
  } catch (e) { fields.error = e.message; if (e.code === 'connector_reauth_required' || e.code === 'not_connected') throw e; }
  const cols = Object.keys(fields);
  await run(`UPDATE meetings SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...cols.map((c) => fields[c]), now(), m.id);
  return one('SELECT * FROM meetings WHERE id = ?', m.id);
}

export function registerMeetRoutes(r) {
  // Settings → Integrations → Google Meet
  r.get('/api/meet/status', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const def = connectorDef('google-meet'); const app = oauthApp(def);
    const acc = await one('SELECT status, account_label, scopes, created_at, expires_at FROM connector_accounts WHERE user_id = ? AND connector_id = ?', u.id, 'google-meet');
    const test = await lastCheck(`meet:${u.id}`);
    const linked = (await one("SELECT COUNT(*) n FROM meetings WHERE user_id = ? AND COALESCE(kind, 'google_meet') = 'google_meet'", u.id)).n;
    const tx = (await one("SELECT COUNT(*) n FROM meetings WHERE user_id = ? AND transcript_status = 'available' AND COALESCE(kind, 'google_meet') = 'google_meet'", u.id)).n;
    const connected = acc?.status === 'connected';
    const testOk = connected && !!test?.ok && (!acc || test.checked_at >= acc.created_at);
    sendJson(res, 200, {
      configured: !!app && encryptionReady(), missing: [!app ? 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET' : null, !encryptionReady() ? 'APPROX_CONNECTOR_KEY' : null].filter(Boolean),
      redirect_uri: redirectUriFor(def, config.publicUrl), scopes: def.scopes,
      account: acc ? { status: acc.status, email: acc.account_label, scopes: String(acc.scopes || '').split(/\s+/).filter(Boolean), connected_at: acc.created_at } : null,
      last_test: test ? { ok: !!test.ok, at: test.checked_at, detail: test.detail || null } : null,
      capabilities: {
        google_account_connected: { available: connected, note: connected ? acc.account_label : acc?.status === 'expired' ? 'Connection expired — reconnect' : 'Not connected' },
        meeting_linked: { available: linked > 0, note: `${linked} meeting${linked === 1 ? '' : 's'} linked` },
        meeting_assistant_available: { available: testOk, note: testOk ? 'Meet API test passed: details, participants and transcripts after the meeting' : connected ? 'Run Test Connection' : 'Connect a Google account first' },
        transcript_available: { available: tx > 0, note: tx ? `${tx} meeting${tx === 1 ? '' : 's'} with a transcript` : 'No transcript retrieved yet (Meet transcription must be on during the meeting)' },
        live_audio_available: { available: false, note: LIVE_AUDIO_REASON },
        live_speaking_available: { available: false, note: LIVE_SPEAK_REASON },
      },
    });
  });
  r.post('/api/meet/test', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await rateLimit(`meet-test:${u.id}`, 20, 3600_000);
    try {
      const t = await testConnection(u.id);
      await recordCheck(`meet:${u.id}`, true, t);
      sendJson(res, 200, { ok: true, ...t });
    } catch (e) {
      await recordCheck(`meet:${u.id}`, false, { error: e.code, message: e.message });
      if (e instanceof HttpError && e.code === 'not_connected') throw e;
      sendJson(res, 200, { ok: false, error: e.code || 'meet_error', message: e.message });
    }
  });

  // Live Meetings (Approx Work)
  r.get('/api/meetings', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const rows = await all("SELECT * FROM meetings WHERE user_id = ? AND COALESCE(kind, 'google_meet') = 'google_meet' ORDER BY created_at DESC LIMIT 100", u.id);
    const agents = Object.fromEntries((await all('SELECT * FROM agents WHERE user_id = ?', u.id)).map((a) => [a.id, a]));
    sendJson(res, 200, { meetings: rows.map((m) => meetingView(m, agents[m.agent_id])) });
  });
  r.post('/api/meetings/validate', async (req, res, ctx) => {
    requireUser(ctx);
    const b = await readJson(req);
    sendJson(res, 200, parseMeetLink(b.url));
  });
  r.post('/api/meetings', async (req, res, ctx) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await rateLimit(`meet-link:${u.id}`, 60, 3600_000);
    const b = await readJson(req);
    const { code, url } = parseMeetLink(b.url);
    // Several agents for the meeting panel (agent_ids, in the order chosen); the first is also the meeting's agent.
    const many = Array.isArray(b.agent_ids) ? [...new Set(b.agent_ids.map(String))] : null;
    if (many && many.length > MAX_AGENTS) throw bad(`A meeting can have at most ${MAX_AGENTS} agents.`);
    if (many?.length && !b.agent_id) b.agent_id = many[0];
    const agent = b.agent_id ? await agentOf(u.id, b.agent_id) : null;
    if (b.agent_id && !agent) throw notFound('Agent not found');
    if (agent && J(agent.permissions, {}).meetings === 'off') throw new HttpError(403, 'agent_permission_denied', `${agent.name} is not allowed to assist with meetings. Change this in Settings → Agents → Permissions.`);
    const title = b.title ? str(b.title, 'title', { min: 1, max: 120 }) : `Meeting ${code}`;
    const id = newId('mtg_'); const t = now();
    let space = null; let note = null;
    if ((await one("SELECT 1 x FROM connector_accounts WHERE user_id = ? AND connector_id = 'google-meet' AND status = 'connected'", u.id))) {
      try { space = await getSpace(u.id, code); } catch (e) { note = e.message; }
    } else note = 'Connect your Google account to read this meeting from Google Meet.';
    await run('INSERT INTO meetings (id,user_id,agent_id,meet_url,meeting_code,title,space_name,status,error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, u.id, agent?.id || null, url, code, title, space?.name || null, 'linked', note, t, t);
    if (agent) await logAction(agent.id, u.id, 'meeting.linked', { meeting: id, code });
    if (many?.length) {
      try { await addAgents(u, await one('SELECT * FROM meetings WHERE id = ?', id), many); } catch (e) { await run('DELETE FROM meetings WHERE id = ?', id); throw e; }
    }
    sendJson(res, 201, { meeting: meetingView(await one('SELECT * FROM meetings WHERE id = ?', id), agent) });
  });
  r.get('/api/meetings/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const m = await ownMeeting(u.id, p.id);
    sendJson(res, 200, { meeting: meetingView(m, await agentOf(u.id, m.agent_id)) });
  });
  r.patch('/api/meetings/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const m = await ownMeeting(u.id, p.id);
    const b = await readJson(req);
    if (b.agent_id !== undefined) {
      const agent = b.agent_id ? await agentOf(u.id, b.agent_id) : null;
      if (b.agent_id && !agent) throw notFound('Agent not found');
      if (agent && J(agent.permissions, {}).meetings === 'off') throw new HttpError(403, 'agent_permission_denied', `${agent.name} is not allowed to assist with meetings.`);
      await run('UPDATE meetings SET agent_id = ?, updated_at = ? WHERE id = ?', agent?.id || null, now(), m.id);
    }
    if (b.title !== undefined) await run('UPDATE meetings SET title = ?, updated_at = ? WHERE id = ?', str(b.title, 'title', { min: 1, max: 120 }), now(), m.id);
    const m2 = await one('SELECT * FROM meetings WHERE id = ?', m.id);
    sendJson(res, 200, { meeting: meetingView(m2, await agentOf(u.id, m2.agent_id)) });
  });
  r.delete('/api/meetings/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const m = await ownMeeting(u.id, p.id);
    await run('DELETE FROM meetings WHERE id = ? AND user_id = ?', m.id, u.id);
    await run('DELETE FROM activity_events WHERE task_id = ? AND user_id = ?', m.id, u.id);
    sendJson(res, 200, { status: 'deleted' });
  });
  // Reads the meeting from Google Meet (conference record, participants, transcript state).
  r.post('/api/meetings/:id/sync', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await rateLimit(`meet-sync:${u.id}`, 240, 3600_000);
    const m = await ownMeeting(u.id, p.id);
    const m2 = await syncMeeting(u, m);
    sendJson(res, 200, { meeting: meetingView(m2, await agentOf(u.id, m2.agent_id)) });
  });
  // Meeting assistant controls. Start needs the person's confirmation that participants are told an AI assistant
  // will process the meeting's transcript. Mute / speak are not offered: no supported API provides them.
  r.post('/api/meetings/:id/assistant', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const m = await ownMeeting(u.id, p.id);
    const b = await readJson(req);
    const action = String(b.action || '');
    const agent = await agentOf(u.id, m.agent_id);
    const next = { start: 'assisting', pause: 'paused', resume: 'assisting', stop: 'ended' }[action];
    if (!next) throw bad('action must be start, pause, resume or stop');
    if (['mute', 'speak'].includes(action)) throw new HttpError(400, 'not_supported', LIVE_SPEAK_REASON);
    if (action === 'start') {
      if (!b.consent) throw new HttpError(400, 'consent_required', 'Confirm that everyone in the meeting is told an AI assistant will process the meeting transcript.');
      if (!(await one("SELECT 1 x FROM connector_accounts WHERE user_id = ? AND connector_id = 'google-meet' AND status = 'connected'", u.id))) throw new HttpError(409, 'not_connected', 'Connect your Google account in Settings → Integrations → Google Meet first.');
      if (agent && J(agent.permissions, {}).meetings === 'off') throw new HttpError(403, 'agent_permission_denied', `${agent.name} is not allowed to assist with meetings.`);
      await run('UPDATE meetings SET consent_at = ? WHERE id = ?', now(), m.id);
      if (agent) await logAction(agent.id, u.id, 'meeting.assist', { meeting: m.id, approved_by_user: true });   // the click is the explicit approval
    }
    const ok = { start: ['linked', 'ended', 'failed', 'summarized'], pause: ['assisting'], resume: ['paused'], stop: ['assisting', 'paused'] }[action];
    if (!ok.includes(m.status)) throw new HttpError(409, 'invalid_state', `The assistant cannot ${action} while the meeting is ${m.status}.`);
    await run('UPDATE meetings SET status = ?, updated_at = ? WHERE id = ?', next, now(), m.id);
    await audit(u.id, u.id, `meeting.assistant.${action}`, m.id, clientIp(req));
    let m2 = await one('SELECT * FROM meetings WHERE id = ?', m.id);
    if (action === 'start' || action === 'stop') m2 = await syncMeeting(u, m2).catch(() => m2);
    sendJson(res, 200, { meeting: meetingView(m2, agent) });
  });
  // After the meeting: transcript → summary, decisions, action items → saved in Approx Work + the agent's chat.
  r.post('/api/meetings/:id/summarize', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await rateLimit(`meet-sum:${u.id}`, 30, 3600_000);
    let m = await ownMeeting(u.id, p.id);
    if (m.transcript_status !== 'available') m = await syncMeeting(u, m);
    if (m.transcript_status !== 'available' || !m.transcript_name) throw new HttpError(409, 'transcript_unavailable', 'Google Meet has no transcript for this meeting yet. Transcription must be turned on in the meeting; transcripts appear a few minutes after it ends.');
    const agent = await agentOf(u.id, m.agent_id);
    const act = activity({ userId: u.id, taskId: m.id, agentId: agent?.id || null });
    const s1 = await act.start('reading_files', 'Reading the meeting transcript', { meeting: m.title });
    const people = Object.fromEntries(J(m.participants, []).map((x) => [x.name, x.display_name]));
    const entries = await transcriptEntries(u.id, m.transcript_name, 2000);
    const lines = entries.map((e) => `${people[e.participant] || 'Participant'}: ${e.text}`);
    await act.end(s1, 'completed', { count: entries.length });
    if (!lines.length) { await act.closeAll('failed', 'Empty transcript'); throw new HttpError(409, 'transcript_unavailable', 'The transcript has no entries.'); }
    const s2 = await act.start('analyzing', 'Summarizing the meeting');
    const t0 = Date.now();
    const out = await complete({ user: u, chat: null, requestedModel: await preferredModel(u.id), text: `MEETING: ${m.title}\nTRANSCRIPT:\n${lines.join('\n').slice(-60_000)}`, requestedMode: 'medium', source: 'meeting', requestId: newId('req_'),
      history: [], skipMemoryCapture: true,
      systemExtra: `${agent ? `${agentSystem(agent)}\n\n` : ''}MEETING_SUMMARY_JSON. Summarise ONLY what the transcript says. Respond with ONLY a JSON object: {"summary": string (markdown, 5-12 sentences), "decisions": [string], "action_items": [{"owner": string, "task": string, "due": string}]}. Use "" for unknown owner/due.` });
    const usage = normalizeUsage(out.usage, { provider: providerLabel(out.route?.model), model: out.route?.model?.name, durationMs: Date.now() - t0 });
    let j;
    try { const mm = String(out.text).match(/\{[\s\S]*\}/); j = JSON.parse(mm ? mm[0] : out.text); }
    catch { await act.fail(s2, 'The model did not return a usable summary'); throw new HttpError(502, 'summary_failed', 'The model did not return a usable meeting summary. Try again.'); }
    await act.end(s2, 'completed', {}, { usage, provider: usage?.provider, model: usage?.model });
    const summary = String(j.summary || '').slice(0, 8000); const decisions = (j.decisions || []).map(String).slice(0, 30);
    const items = (j.action_items || []).filter((x) => x && x.task).slice(0, 50).map((x) => ({ owner: String(x.owner || '').slice(0, 80), task: String(x.task).slice(0, 300), due: String(x.due || '').slice(0, 40) }));
    const s3 = await act.start('completing', 'Saving the meeting report in Approx Work');
    const report = `# ${m.title}\n\n${m.meet_url}${agent ? ` · Assistant: ${agent.name}` : ''}\n\n## Summary\n\n${summary}\n\n## Decisions\n\n${decisions.map((d) => `- ${d}`).join('\n') || '- None recorded'}\n\n## Action items\n\n${items.map((x) => `- [ ] ${x.task}${x.owner ? ` — ${x.owner}` : ''}${x.due ? ` (due ${x.due})` : ''}`).join('\n') || '- None recorded'}\n\n_Transcript: ${m.transcript_name} (${entries.length} entries, from Google Meet)._\n`;
    const aid = m.artifact_id || newId('art_'); const t = now();
    if (!m.artifact_id) {
      await run("INSERT INTO artifacts (id,user_id,project_id,chat_id,title,kind,language,created_at,updated_at) VALUES (?,?,?,?,?,'markdown','meeting-report',?,?)", aid, u.id, null, null, `Meeting: ${m.title}`.slice(0, 150), t, t);
      await run('INSERT INTO artifact_versions (artifact_id,version,content,note,created_at) VALUES (?,?,?,?,?)', aid, 1, report, 'meeting report', t);
    } else {
      const v = ((await one('SELECT MAX(version) v FROM artifact_versions WHERE artifact_id = ?', aid))?.v || 0) + 1;
      await run('INSERT INTO artifact_versions (artifact_id,version,content,note,created_at) VALUES (?,?,?,?,?)', aid, v, report, 'meeting report (regenerated)', t);
      await run('UPDATE artifacts SET current_version = ?, updated_at = ? WHERE id = ?', v, t, aid);
    }
    // Continue with the same agent: the report goes into the agent's chat (or a new chat without an agent).
    let chatId = agent?.chat_id || m.chat_id;
    if (!chatId) {
      chatId = newId('chat_');
      const dm = (await one('SELECT default_model FROM settings WHERE user_id = ?', u.id))?.default_model || 'nick-4.8';
      await run('INSERT INTO chats (id,user_id,title,model_id,mode,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', chatId, u.id, `Meeting: ${m.title}`.slice(0, 80), dm, 'medium', t, t);
    }
    await run("INSERT INTO messages (id,chat_id,user_id,role,content,attachments,status,created_at) VALUES (?,?,?,'user',?,'[]','complete',?)", newId('msg_'), chatId, u.id, `Summarise the meeting “${m.title}”.`, t);
    await run("INSERT INTO messages (id,chat_id,user_id,role,content,attachments,model_id,status,usage,created_at) VALUES (?,?,?,'assistant',?,'[]',?,'complete',?,?)", newId('msg_'), chatId, u.id, report,
      out.route?.model?.id || null, JSON.stringify(usage || { unavailable: true }), t + 1);
    await run('UPDATE chats SET updated_at = ? WHERE id = ?', t + 1, chatId);
    await run("UPDATE meetings SET summary = ?, decisions = ?, action_items = ?, artifact_id = ?, chat_id = ?, status = 'summarized', updated_at = ? WHERE id = ?",
      summary, JSON.stringify(decisions), JSON.stringify(items), aid, chatId, now(), m.id);
    await act.end(s3, 'completed', { result: 'Saved' });
    if (agent) await logAction(agent.id, u.id, 'meeting.summarized', { meeting: m.id, artifact: aid, entries: entries.length });
    const m2 = await one('SELECT * FROM meetings WHERE id = ?', m.id);
    sendJson(res, 200, { meeting: meetingView(m2, agent), token_usage: usage, task_id: m.id });
  });
  // The transcript itself, with speakers resolved from the meeting's participants. Only what Google Meet returned.
  r.get('/api/meetings/:id/transcript', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    await rateLimit(`meet-tx:${u.id}`, 120, 3600_000);
    let m = await ownMeeting(u.id, p.id);
    if (m.transcript_status !== 'available' || !m.transcript_name) m = await syncMeeting(u, m);
    if (m.transcript_status !== 'available' || !m.transcript_name) {
      return sendJson(res, 200, { available: false, transcript_status: m.transcript_status, entries: [], reason: TRANSCRIPT_REASON[m.transcript_status] || TRANSCRIPT_REASON.unknown });
    }
    const people = Object.fromEntries(J(m.participants, []).map((x) => [x.name, x.display_name]));
    const entries = (await transcriptEntries(u.id, m.transcript_name, 2000)).map((e) => ({ speaker: people[e.participant] || 'Participant', text: e.text, start: e.startTime || null, end: e.endTime || null, language: e.languageCode || null }));
    sendJson(res, 200, { available: true, transcript_status: 'available', entries, speakers: [...new Set(entries.map((e) => e.speaker))] });
  });
  // Questions about one meeting, answered only from its retrieved transcript.
  r.post('/api/meetings/:id/ask', async (req, res, ctx, p) => {
    const u = requireUser(ctx); requireVerified(u);
    await rateLimit(`meet-ask:${u.id}`, 60, 3600_000);
    const b = await readJson(req);
    const question = str(b.question, 'question', { min: 2, max: 1000 }).trim();
    let m = await ownMeeting(u.id, p.id);
    if (m.transcript_status !== 'available' || !m.transcript_name) m = await syncMeeting(u, m);
    if (m.transcript_status !== 'available' || !m.transcript_name) throw new HttpError(409, 'transcript_unavailable', TRANSCRIPT_REASON[m.transcript_status] || TRANSCRIPT_REASON.unknown);
    const people = Object.fromEntries(J(m.participants, []).map((x) => [x.name, x.display_name]));
    const lines = (await transcriptEntries(u.id, m.transcript_name, 2000)).map((e) => `${people[e.participant] || 'Participant'}: ${e.text}`);
    if (!lines.length) throw new HttpError(409, 'transcript_unavailable', 'The transcript has no entries.');
    const act = activity({ userId: u.id, taskId: newId('mqa_') });
    const st = await act.start('analyzing', 'Answering from the meeting transcript', { meeting: m.title });
    const t0 = Date.now();
    const out = await complete({ user: u, chat: null, requestedModel: await preferredModel(u.id), requestedMode: 'medium', source: 'meeting', requestId: newId('req_'), history: [], skipMemoryCapture: true,
      text: `QUESTION: ${question}`,
      systemExtra: `Answer the question about the meeting "${m.title}" using ONLY this transcript retrieved from Google Meet. Name the speaker when it matters. If the transcript does not answer it, say so plainly — do not guess.\n\nTRANSCRIPT:\n${lines.join('\n').slice(-60_000)}` });
    const usage = normalizeUsage(out.usage, { provider: providerLabel(out.route?.model), model: out.route?.model?.name, durationMs: Date.now() - t0 });
    await act.end(st, 'completed', {}, { usage });
    sendJson(res, 200, { answer: out.text, entries_used: lines.length, token_usage: usage });
  });
  r.get('/api/meetings/:id/artifacts', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const m = await ownMeeting(u.id, p.id);
    if (!m.conference_record) return sendJson(res, 200, { transcripts: [], recordings: [] });
    const [ts, rs] = await Promise.all([transcripts(u.id, m.conference_record).catch(() => []), recordings(u.id, m.conference_record).catch(() => [])]);
    sendJson(res, 200, { transcripts: ts.map((t) => ({ name: t.name, state: t.state, start: t.startTime || null, end: t.endTime || null, doc: t.docsDestination?.exportUri || null })),
      recordings: rs.map((x) => ({ name: x.name, state: x.state, start: x.startTime || null, end: x.endTime || null, file: x.driveDestination?.exportUri || null })) });
  });
}
