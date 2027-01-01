import { pluginCommand } from './plugins.js';
import { enforceRetention } from '../notify.js';
import { one, all, run, now, audit } from '../db.js';
import { readJson, sendJson, notFound, bad, forbidden, newId, startSse, HttpError, str, oneOf, clientIp } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';
import { modelsForUser, getModel, canUseModel, MODES } from '../models.js';
import { backendStatus } from '../providers/index.js';
import { modeList, DEFAULT_MODE } from '../catalog.js';
import { complete } from '../engine.js';
import { maybeSummarize } from '../contextsummary.js';
import { markdownToDocx } from '../docxexport.js';
import { markdownToPdf, markdownToHtml, markdownToText, markdownTablesToXlsx, sendFile, zip } from '../docexport.js';
const CHAT_FORMATS = ['md', 'json', 'docx', 'pdf', 'html', 'txt', 'xlsx', 'zip'];
import { afterResponse } from '../maintenance.js';
import { usageSummary } from '../quota.js';
import crypto from 'node:crypto';
import * as storage from '../storage.js';
import { runResearch } from '../research.js';
import { generateImage, imageBackend, wantsImage } from '../imagegen.js';
import { videoBackend, startVideo, checkVideo, downloadVideo, probeVideoModel } from '../videogen.js';
import { recordCheck, claimCheck } from '../capchecks.js';
import { mediaRoute, onlineWorkers, jobProgressView } from '../mediaworker.js';
import { runChatTools } from '../chattools.js';
import { proposeWorkspaceAction } from '../workspaceactions.js';
import { readPrefs } from '../prefs.js';
import { activity, bridge, normalizeUsage, providerLabel } from '../activity.js';
import { describeTask } from '../taskcontext.js';
import { agentSystem, logAction } from '../agents.js';
import { running } from './agents.js';
import { QUESTION_PROTOCOL, extractQuestion, answerText, readAnswer, questionView } from '../questions.js';

async function ownChat(userId, id) {
  const c = await one('SELECT * FROM chats WHERE id = ? AND user_id = ?', id, userId);
  if (!c) throw notFound('Chat not found');
  return c;
}
function chatView(c) {
  return { id: c.id, title: c.title, model_id: c.model_id, mode: c.mode, project_id: c.project_id, session_id: c.session_id || null, archived: !!c.archived,
    deleted: !!c.deleted_at, training_eligible: !!c.training_eligible, is_fab: !!c.is_fab, temporary: !!c.temporary, agent_id: c.agent_id || null, created_at: c.created_at, updated_at: c.updated_at };
}
function msgView(m) {
  return { id: m.id, role: m.role, content: m.content, model_id: m.model_id, model_version: m.model_version ?? null, mode: m.mode, route_reason: m.route_reason,
    attachments: JSON.parse(m.attachments || '[]'), status: m.status, created_at: m.created_at, usage: m.usage ? JSON.parse(m.usage) : null,
    feedback: m.fb_rating || m.fb_reported ? { rating: m.fb_rating || null, reported: !!m.fb_reported } : null };
}

export function registerChatRoutes(r) {
  // Video jobs: the app follows a running job here; each check also advances it (provider status → stored video).
  r.get('/api/video-jobs/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    let j = await one('SELECT * FROM video_jobs WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!j) throw notFound('Video job not found');
    j = await advanceVideoJob(j);
    if (j.status === 'completed' && !j.file && j.file_id) {
      const f = await one('SELECT id, filename, size, mime FROM files WHERE id = ? AND user_id = ?', j.file_id, u.id);
      if (f) j.file = { ...f, kind: j.kind || 'video', generated: true, job_id: j.id };
    }
    sendJson(res, 200, { job: jobView(j) });
  });
  // Free availability check (no generation is started — a video costs real money on a paid plan).
  r.get('/api/video/selftest', async (req, res) => {
    if (!videoBackend()) {
      const w = await onlineWorkers('video');
      if (w.length) { const done = await one("SELECT COUNT(*) n FROM video_jobs WHERE kind = 'video' AND provider = 'worker' AND status = 'completed'"); return sendJson(res, 200, { ok: true, provider: 'worker', workers_online: w.length, generation_verified: (done?.n || 0) > 0 }); }
      await recordCheck('video_generation', false, { error: 'video_generation_not_configured' }); return sendJson(res, 200, { ok: false, error: 'video_generation_not_configured' });
    }
    const c = await claimCheck('video_probe', 6 * 3600_000);
    if (!c.claimed) return sendJson(res, 200, { cached: true, ...(c.last?.detail || {}), ok: c.last?.ok ?? false });
    await rateLimit('video-selftest', 6, 3_600_000);
    const v = await probeVideoModel();
    const done = await one("SELECT COUNT(*) n FROM video_jobs WHERE status = 'completed'");
    const failed = await one("SELECT error, updated_at FROM video_jobs WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 1");
    const value = { ...v, generation_verified: (done?.n || 0) > 0, completed_jobs: done?.n || 0, last_failure: failed?.error || null };
    await recordCheck('video_probe', v.ok, value);
    sendJson(res, 200, value);
  });

  r.get('/api/models', async (req, res, ctx) => {
    await (await import('./modelrouter.js')).maybeTick();
    const u = requireUser(ctx);
    sendJson(res, 200, {
      models: (await modelsForUser(u)).map((m) => ({ ...m, backend: backendStatus(m) })),
      modes: MODES,
      mode_details: modeList(),
      default_mode: DEFAULT_MODE,
      router: { id: 'auto', name: 'Master Router (Auto)' },
    });
  });

  r.get('/api/usage', async (req, res, ctx) => sendJson(res, 200, await usageSummary(requireUser(ctx))));

  // History: search, archived, trash, project filter.
  r.get('/api/chats', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    await enforceRetention(u.id);
    const q = (url.searchParams.get('q') || '').slice(0, 200);
    const view = url.searchParams.get('view') || 'active'; // active | archived | trash
    const project = url.searchParams.get('project_id');
    const where = ['c.user_id = ?', 'c.temporary = 0'];   // temporary chats are never listed
    const args = [u.id];
    if (view === 'trash') where.push('c.deleted_at IS NOT NULL');
    else { where.push('c.deleted_at IS NULL'); where.push(`c.archived = ${view === 'archived' ? 1 : 0}`); }
    if (project) { where.push('c.project_id = ?'); args.push(project); }
    // Workspace isolation (enforced here, not in the UI): the Chat history holds only Chat conversations. Threads of an
    // Approx Code / Education / Approx Work session belong to that session and are listed only with ?session_id=
    // (ownership checked) — never mixed into Chat.
    const sessionId = url.searchParams.get('session_id');
    if (sessionId) {
      if (!await one('SELECT id FROM work_sessions WHERE id = ? AND user_id = ?', sessionId, u.id)) throw notFound('Session not found');
      where.push('c.session_id = ?'); args.push(sessionId);
    } else where.push('c.session_id IS NULL');
    // Advanced search filters: ?model=<id>, ?days=<1..3650> (updated within), ?in=titles (titles only, fast).
    const modelF = url.searchParams.get('model');
    if (modelF) { where.push('c.model_id = ?'); args.push(modelF.slice(0, 80)); }
    const days = parseInt(url.searchParams.get('days') || '', 10);
    if (days > 0) { where.push('c.updated_at >= ?'); args.push(now() - Math.min(days, 3650) * 86_400_000); }
    if (q && url.searchParams.get('in') === 'titles') {
      where.push('c.title LIKE ? ESCAPE \'\\\'');
      args.push('%' + q.replace(/[\\%_]/g, (x) => '\\' + x) + '%');
    } else if (q) {
      where.push('(c.title LIKE ? ESCAPE \'\\\' OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id AND m.user_id = c.user_id AND m.content LIKE ? ESCAPE \'\\\'))');
      const like = '%' + q.replace(/[\\%_]/g, (x) => '\\' + x) + '%';
      args.push(like, like);
    }
    // Pagination: ?limit=1..200 (default 200) and ?before=<updated_at of the last row> for the next page.
    const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') || '200', 10) || 200));
    const before = parseInt(url.searchParams.get('before') || '', 10);
    if (before) { where.push('c.updated_at < ?'); args.push(before); }
    // Recents filter (reference "Recents" menu): ?filter=pinned | working | needs_input. Archived is ?view=archived.
    // Working: an answer is being written (a user turn still 'pending', last 15 min) or a background task is running.
    // Needs input: a confirmation card or tool approval is waiting (same 1-hour window as /api/tool-approvals), or a
    // background task waits for approval. All computed from existing rows; nothing is stored for the filter.
    const ts = now();
    const WORKING = `(EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id AND m.user_id = c.user_id AND m.role = 'user' AND m.status = 'pending' AND m.created_at > ${ts - 15 * 60_000})
      OR EXISTS (SELECT 1 FROM chat_tasks t WHERE t.chat_id = c.id AND t.user_id = c.user_id AND t.status = 'running'))`;
    const NEEDS = `(EXISTS (SELECT 1 FROM tool_approvals a WHERE a.chat_id = c.id AND a.user_id = c.user_id AND a.status = 'pending' AND a.created_at > ${ts - 60 * 60_000})
      OR EXISTS (SELECT 1 FROM chat_tasks t WHERE t.chat_id = c.id AND t.user_id = c.user_id AND t.status = 'waiting_approval'))`;
    const pins = (readPrefs((await one('SELECT prefs FROM settings WHERE user_id = ?', u.id))?.prefs).pinned_chats || []).filter((x) => typeof x === 'string').slice(0, 200);
    const filter = url.searchParams.get('filter');
    if (filter) oneOf(filter, 'filter', ['all', 'pinned', 'working', 'needs_input']);
    if (filter === 'pinned') { if (!pins.length) return sendJson(res, 200, { chats: [], has_more: false }); where.push(`c.id IN (${pins.map(() => '?').join(',')})`); args.push(...pins); }
    if (filter === 'working') where.push(WORKING);
    if (filter === 'needs_input') where.push(NEEDS);
    const rows = await all(`SELECT c.*, ${WORKING} AS is_working, ${NEEDS} AS needs_input FROM chats c WHERE ${where.join(' AND ')} ORDER BY c.updated_at DESC LIMIT ${limit + 1}`, ...args);
    sendJson(res, 200, { chats: rows.slice(0, limit).map((c) => ({ ...chatView(c), pinned: pins.includes(c.id),
      state: c.needs_input ? 'needs_input' : c.is_working ? 'working' : null })), has_more: rows.length > limit });
  });

  r.post('/api/chats', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    const s = await one('SELECT * FROM settings WHERE user_id = ?', u.id);
    const modelId = b.model && b.model !== 'auto' ? b.model : (s.default_model || 'nick-4.8');
    const m = await getModel(modelId);
    if (!m || !await canUseModel(u, m)) throw forbidden('Model not available for this account', 'model_access_denied');
    const mode = oneOf(b.mode, 'mode', MODES, s.default_mode);
    if (b.project_id && !await one('SELECT id FROM projects WHERE id = ? AND user_id = ?', b.project_id, u.id)) throw notFound('Project not found');
    const isFab = m.family === 'fab' ? 1 : 0;
    const temporary = b.temporary === true ? 1 : 0;
    const eligible = !isFab && !temporary && s.training_opt_in && m.history_training_allowed ? 1 : 0;
    // Temporary chats older than 24 hours are purged whenever a new chat starts (they are never listed anywhere).
    await run('DELETE FROM chats WHERE user_id = ? AND temporary = 1 AND updated_at < ?', u.id, now() - 86_400_000);
    const id = newId('cht_');
    await run('INSERT INTO chats (id,user_id,project_id,title,model_id,mode,training_eligible,is_fab,temporary,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, u.id, temporary ? null : (b.project_id || null), str(b.title, 'title', { max: 120, required: false }) || 'New chat', m.id, mode, eligible, isFab, temporary, now(), now());
    sendJson(res, 201, { chat: chatView(await ownChat(u.id, id)) });
  });

  r.get('/api/chats/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const c = await ownChat(u.id, p.id);
    const msgs = await all(`SELECT m.*, f.rating fb_rating, f.reported fb_reported FROM messages m
      LEFT JOIN message_feedback f ON f.message_id = m.id AND f.user_id = m.user_id
      WHERE m.chat_id = ? AND m.user_id = ? AND m.status NOT LIKE 'replaced:%' ORDER BY m.created_at`, c.id, u.id);
    const qs = await all('SELECT * FROM chat_questions WHERE chat_id = ? AND user_id = ? ORDER BY created_at', c.id, u.id);
    sendJson(res, 200, { chat: chatView(c), messages: msgs.map(msgView), questions: qs.map(questionView) });
  });

  // Feedback on an assistant reply: 👍 / 👎 (rating up|down|null to clear) and/or report with a reason.
  r.post('/api/chats/:id/messages/:mid/feedback', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const c = await ownChat(u.id, p.id);
    const m = await one("SELECT id FROM messages WHERE id = ? AND chat_id = ? AND user_id = ? AND role = 'assistant'", p.mid, c.id, u.id);
    if (!m) throw notFound('Message not found');
    const b = await readJson(req);
    const rating = b.rating === null || b.rating === undefined ? null : oneOf(b.rating, 'rating', ['up', 'down']);
    const reported = b.report === true ? 1 : 0;
    const reason = reported ? oneOf(b.reason, 'reason', ['harmful', 'incorrect', 'unhelpful', 'other'], 'other') : null;
    const comment = str(b.comment, 'comment', { max: 1000, required: false }) || null;
    await run(`INSERT INTO message_feedback (message_id,user_id,rating,reported,reason,comment,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(message_id) DO UPDATE SET rating = excluded.rating, reported = MAX(reported, excluded.reported),
        reason = COALESCE(excluded.reason, reason), comment = COALESCE(excluded.comment, comment), updated_at = excluded.updated_at`,
    m.id, u.id, rating, reported, reason, comment, now(), now());
    if (reported) await audit(u.id, u.id, 'chat.response_reported', m.id, clientIp(req), { reason });
    const f = await one('SELECT rating, reported FROM message_feedback WHERE message_id = ?', m.id);
    sendJson(res, 200, { feedback: { rating: f.rating || null, reported: !!f.reported } });
  });

  // Export a conversation (owner only): Markdown, JSON, Word, PDF, HTML, text, Excel (its tables) or a ZIP of all of them.
  r.get('/api/chats/:id/export', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const c = await ownChat(u.id, p.id);
    const msgs = await all("SELECT role, content, model_id, mode, created_at FROM messages WHERE chat_id = ? AND user_id = ? AND role != 'system' AND status NOT LIKE 'replaced:%' ORDER BY created_at", c.id, u.id);
    const fmt = CHAT_FORMATS.includes(url.searchParams.get('format')) ? url.searchParams.get('format') : 'md';
    const safe = (c.title || 'conversation').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'conversation';
    const title = c.title || 'Conversation';
    const json = () => JSON.stringify({ title: c.title, exported_at: new Date().toISOString(), messages: msgs }, null, 2);
    const md = [`# ${title}`, '', `_Exported from Approx AI on ${new Date().toISOString().slice(0, 10)}_`, '']
      .concat(msgs.flatMap((m) => [`## ${m.role === 'user' ? 'You' : `Approx AI${m.model_id ? ` (${m.model_id})` : ''}`}`, '', m.content, ''])).join('\n');
    const body = md.split('\n').slice(4).join('\n');   // without the title lines (PDF / HTML / TXT print the title themselves)
    const sub = `Exported from Approx AI on ${new Date().toISOString().slice(0, 10)}`;
    const make = {
      md: () => md, json, docx: () => markdownToDocx({ title, markdown: md }),
      pdf: () => markdownToPdf({ title, markdown: body, subtitle: sub }), html: () => markdownToHtml({ title, markdown: `_${sub}_\n\n${body}` }),
      txt: () => markdownToText({ title, markdown: `${sub}\n\n${body}` }),
      xlsx: () => { const x = markdownTablesToXlsx(md, { title: 'Tables' }); if (!x) throw bad('This conversation has no tables to put in a spreadsheet', 'no_tables'); return x; },
    };
    if (['pdf', 'xlsx', 'zip'].includes(fmt)) await rateLimit(`export:${u.id}`, 120, 3600_000);   // the heavier conversions
    if (fmt === 'zip') {
      const files = ['md', 'pdf', 'docx', 'html', 'txt', 'json'].map((e) => ({ name: `${safe}.${e}`, data: make[e]() }));
      return sendFile(res, zip(files), `${safe}.zip`, 'zip');
    }
    return sendFile(res, make[fmt](), `${safe}.${fmt}`, fmt);
  });

  r.patch('/api/chats/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const c = await ownChat(u.id, p.id);
    const b = await readJson(req);
    if (b.title !== undefined) await run('UPDATE chats SET title = ? WHERE id = ?', str(b.title, 'title', { min: 1, max: 120 }), c.id);
    if (b.archived !== undefined) await run('UPDATE chats SET archived = ? WHERE id = ?', b.archived ? 1 : 0, c.id);
    if (b.restore === true) await run('UPDATE chats SET deleted_at = NULL WHERE id = ?', c.id);
    if (b.training_eligible !== undefined) {
      if (b.training_eligible && c.is_fab) throw forbidden('FAB conversations can never be used for training', 'fab_training_forbidden');
      const m = await getModel(c.model_id);
      if (b.training_eligible && !m?.history_training_allowed) throw forbidden('This model does not use history training');
      await run('UPDATE chats SET training_eligible = ? WHERE id = ?', b.training_eligible ? 1 : 0, c.id);
    }
    if (b.project_id !== undefined) {
      if (b.project_id && !await one('SELECT id FROM projects WHERE id = ? AND user_id = ?', b.project_id, u.id)) throw notFound('Project not found');
      await run('UPDATE chats SET project_id = ? WHERE id = ?', b.project_id || null, c.id);
    }
    sendJson(res, 200, { chat: chatView(await ownChat(u.id, c.id)) });
  });

  r.delete('/api/chats/:id', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const c = await ownChat(u.id, p.id);
    if (url.searchParams.get('purge') === '1' || c.deleted_at) {
      await run('DELETE FROM chats WHERE id = ? AND user_id = ?', c.id, u.id);
      await audit(u.id, u.id, 'chat.purged', c.id, clientIp(req));
      return sendJson(res, 200, { status: 'purged' });
    }
    await run('UPDATE chats SET deleted_at = ? WHERE id = ?', now(), c.id);
    sendJson(res, 200, { status: 'trashed' });
  });

  // Send a message; response is an SSE stream: route → delta* → done | error
  r.post('/api/chats/:id/messages', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await rateLimit(`chat-burst:${u.id}`, 20, 60_000);
    const c = await ownChat(u.id, p.id);
    if (c.deleted_at) throw bad('Chat is in trash; restore it first');
    const b = await readJson(req, 512 * 1024);
    const t0q = now();
    await streamTurn({ req, res, ctx, user: u, chat: c, text: b.content, model: b.model ?? c.model_id, mode: b.mode ?? c.mode, attachments: b.attachments || [],
      approvalId: typeof b.approval_id === 'string' ? b.approval_id : null, timezone: validTz(b.timezone), wsCards: b.ws_cards === true, askCards: b.ask_cards === true,
      // A message typed in the composer while an AI question card is open answers it in free form: the card closes.
      hooks: { done: () => run("UPDATE chat_questions SET status = 'dismissed', answered_at = ? WHERE chat_id = ? AND user_id = ? AND kind = 'ai' AND status = 'pending' AND created_at < ?", now(), c.id, u.id, t0q) },
      tool: b.tool === undefined || b.tool === null ? null : oneOf(b.tool, 'tool', ['research', 'image', 'video', 'chat']) });
  });

  // Interactive question card: the person's answer (options, own words, or Skip) goes back to the model as the next user
  // message, and the model continues. The status flips once (pending → answered/skipped), so a double tap cannot answer twice.
  r.post('/api/chats/:id/questions/:qid/answer', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await rateLimit(`chat-burst:${u.id}`, 20, 60_000);
    const c = await ownChat(u.id, p.id);
    if (c.deleted_at) throw bad('Chat is in trash; restore it first');
    const row = await one("SELECT * FROM chat_questions WHERE id = ? AND chat_id = ? AND user_id = ? AND kind = 'ai'", p.qid, c.id, u.id);
    if (!row) throw notFound('Question not found');
    const q = questionView(row);
    if (q.status !== 'pending') throw new HttpError(409, 'question_closed', 'This question was already answered.');
    const b = await readJson(req, 64 * 1024);
    const ans = readAnswer(q, b);
    const status = ans.skip ? 'skipped' : 'answered';
    const claim = await run("UPDATE chat_questions SET status = ?, answer = ?, answered_at = ? WHERE id = ? AND status = 'pending'", status, JSON.stringify(ans), now(), q.id);
    if (!claim.changes) throw new HttpError(409, 'question_closed', 'This question was already answered.');
    await streamTurn({ req, res, ctx, user: u, chat: c, text: answerText(q, ans), model: b.model ?? c.model_id, mode: b.mode ?? c.mode, attachments: [],
      timezone: validTz(b.timezone), wsCards: false, askCards: true,
      hooks: {
        start: (mid) => run('UPDATE chat_questions SET answer_message_id = ? WHERE id = ?', mid, q.id),
        // No reply started: the question opens again, so the person can answer it once more.
        failed: (streamed) => streamed ? null : run("UPDATE chat_questions SET status = 'pending', answer = NULL, answered_at = NULL, answer_message_id = NULL WHERE id = ?", q.id),
      } });
  });

  // Hand Raise: the person raises a question; it is stored with a status (raised → answered; pending if the answer broke off).
  r.post('/api/chats/:id/hand-raise', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    requireVerified(u);
    await rateLimit(`chat-burst:${u.id}`, 20, 60_000);
    const c = await ownChat(u.id, p.id);
    if (c.deleted_at) throw bad('Chat is in trash; restore it first');
    const b = await readJson(req, 64 * 1024);
    const question = typeof b.question === 'string' ? b.question.trim() : '';
    if (question.length < 2) throw bad('Write your question first');
    if (question.length > 4000) throw bad('Question is too long (max 4,000 characters)');
    const qid = newId('q_');
    await streamTurn({ req, res, ctx, user: u, chat: c, text: `[Hand raised] ${question}`, model: b.model ?? c.model_id, mode: b.mode ?? c.mode, attachments: [],
      timezone: validTz(b.timezone), wsCards: false, askCards: b.ask_cards === true,
      hooks: {
        start: (mid) => run("INSERT INTO chat_questions (id,chat_id,user_id,kind,message_id,question,status,created_at) VALUES (?,?,?,'hand',?,?,'raised',?)", qid, c.id, u.id, mid, question, now()),
        done: (aid) => run("UPDATE chat_questions SET status = 'answered', answer_message_id = ?, answered_at = ? WHERE id = ?", aid, now(), qid),
        // No reply at all: the message was rolled back, so the raised question goes too (the app offers Retry).
        failed: (streamed) => streamed ? run("UPDATE chat_questions SET status = 'pending' WHERE id = ?", qid) : run('DELETE FROM chat_questions WHERE id = ?', qid),
      } });
  });

  // Regenerate the last assistant reply.
  r.post('/api/chats/:id/regenerate', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    requireVerified(u);
    const c = await ownChat(u.id, p.id);
    const b = await readJson(req);
    const lastUser = await one("SELECT * FROM messages WHERE chat_id = ? AND user_id = ? AND role = 'user' ORDER BY created_at DESC LIMIT 1", c.id, u.id);
    if (!lastUser) throw bad('Nothing to regenerate');
    const replace = await replaceFrom(c.id, u.id, lastUser.created_at);
    try {
      await streamTurn({ req, res, ctx, user: u, chat: c, text: lastUser.content, model: b.model ?? c.model_id, mode: b.mode ?? c.mode, replace,
        attachments: JSON.parse(lastUser.attachments).map((a) => a.id), tool: b.tool === undefined || b.tool === null ? null : oneOf(b.tool, 'tool', ['research', 'image', 'video', 'chat']) });
    } catch (e) { await replace.rollback(); throw e; }
  });

  // Edit one of your own messages and re-run the conversation from there (the replies after it are replaced).
  r.post('/api/chats/:id/messages/:mid/edit', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    requireVerified(u);
    const c = await ownChat(u.id, p.id);
    const b = await readJson(req);
    const text = String(b.content ?? '').trim();
    if (!text) throw bad('The edited message is empty');
    if (text.length > 100_000) throw bad('The edited message is too long');
    const m = await one("SELECT * FROM messages WHERE id = ? AND chat_id = ? AND user_id = ? AND role = 'user'", p.mid, c.id, u.id);
    if (!m) throw notFound('Message not found');
    const replace = await replaceFrom(c.id, u.id, m.created_at);
    try {
      await streamTurn({ req, res, ctx, user: u, chat: c, text, model: b.model ?? c.model_id, mode: b.mode ?? c.mode, replace,
        attachments: JSON.parse(m.attachments || '[]').map((a) => a.id), tool: b.tool === undefined || b.tool === null ? null : oneOf(b.tool, 'tool', ['research', 'image', 'video', 'chat']) });
    } catch (e) { await replace.rollback(); throw e; }
  });
}

// Edit / regenerate: the messages being replaced are hidden first (status 'replaced:<old status>', so they leave the
// model's context and History), deleted only once the new answer has started, and restored unchanged if no answer
// starts at all (rate limit, capability off, provider error…). Nothing is lost when a regeneration fails.
async function replaceFrom(chatId, userId, fromCreatedAt) {
  await run("UPDATE messages SET status = 'replaced:' || status WHERE chat_id = ? AND user_id = ? AND created_at >= ? AND status NOT LIKE 'replaced:%'", chatId, userId, fromCreatedAt);
  let settled = false;
  return {
    async commit() {
      if (settled) return; settled = true;
      await run("DELETE FROM messages WHERE chat_id = ? AND user_id = ? AND status LIKE 'replaced:%'", chatId, userId);
    },
    async rollback() {
      if (settled) return; settled = true;
      await run("UPDATE messages SET status = substr(status, 10) WHERE chat_id = ? AND user_id = ? AND status LIKE 'replaced:%'", chatId, userId);
    },
  };
}

/** A time zone the client reported (Intl / Java id), only when the runtime knows it. */
function validTz(z) { if (typeof z !== 'string' || z.length > 64) return null; try { new Intl.DateTimeFormat('en', { timeZone: z }); return z; } catch { return null; } }
async function streamTurn({ req, res, ctx, user, chat, text, model, mode, attachments, tool = null, approvalId = null, replace = null, timezone = null, wsCards = false, askCards = false, hooks = null }) {
  const t0 = now();
  const userMsgId = newId('msg_');
  const asstId = newId('msg_');
  let sse = null;
  let routeInfo = null;
  let routeSent = false;
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); }); // client went away → stop upstream generation
  // Settings → Capabilities switches are enforced here (not only hidden in the app).
  const caps = readPrefs((await one('SELECT prefs FROM settings WHERE user_id = ?', user.id))?.prefs);
  if (tool === 'research' && !caps.cap_research) throw new HttpError(403, 'capability_off', 'Research is turned off in Settings → Capabilities.');
  if (tool === 'image' && !caps.cap_image) throw new HttpError(403, 'capability_off', 'Image generation is turned off in Settings → Capabilities.');
  if (tool === 'video' && !caps.cap_video) throw new HttpError(403, 'capability_off', 'Video generation is turned off in Settings → Capabilities.');
  // Agent chat: the agent's own instructions, knowledge and permissions apply (checked here, on every message).
  const agent = chat.agent_id ? await one('SELECT * FROM agents WHERE id = ? AND user_id = ?', chat.agent_id, user.id) : null;
  let agentPerms = null;
  if (chat.agent_id) {
    if (!agent) throw notFound('This agent was deleted');
    if (agent.disabled) throw new HttpError(403, 'agent_disabled', `${agent.name} is disabled. Enable it in Settings → Agents.`);
    if (!['ready', 'needs_attention'].includes(agent.status)) throw new HttpError(409, 'agent_not_ready', `${agent.name} is still being prepared.`);
    agentPerms = JSON.parse(agent.permissions || '{}');
    const deny = async (what, perm) => { await logAction(agent.id, user.id, `denied.${perm}`, { what }, 'denied'); throw new HttpError(403, 'agent_permission_denied', `${agent.name} is not allowed to ${what}. Change this in Settings → Agents → Permissions.`); };
    if (attachments?.length && agentPerms.files !== 'on') await deny('read attached files', 'files');
    if (tool === 'research' && agentPerms.web_research !== 'on') await deny('research the web', 'web_research');
    if ((tool === 'image' || tool === 'video') && agentPerms.image_generation !== 'on') await deny('generate images or videos', 'image_generation');
    if (!tool && agent.type === 'research' && agentPerms.web_research === 'on' && caps.cap_research) tool = 'research';
  }
  // The question is saved right away, so History shows it at once (not only after the whole answer). If no answer
  // starts at all, it is rolled back (the client shows the error with Retry, and a retry must not duplicate it).
  // status 'pending': visible in History, not yet part of the model's conversation context (no duplicate prompt).
  await run("INSERT INTO messages (id,chat_id,user_id,role,content,attachments,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)",
    userMsgId, chat.id, user.id, 'user', text, '[]', t0);
  await run('UPDATE chats SET updated_at = ? WHERE id = ?', t0, chat.id);
  await hooks?.start?.(userMsgId);
  let streamed = '';
  // Progress events (status / source / tool / image) are sent the moment the server starts each real step.
  // Activity events never open the stream themselves (errors before the first real event stay plain JSON); they are
  // held until the stream starts, then flushed in order right after the first real event.
  const heldActivity = [];
  const rawEmit = (event, data) => {
    if (event === 'activity' && !sse) { heldActivity.push(data); return; }
    const first = !sse;
    if (!sse) sse = startSse(res);
    sse.send(event, data);
    if (first) for (const a of heldActivity.splice(0)) sse.send('activity', a);
  };
  // Live Activity: every real step of this turn is stored (task_id = the reply's id) and streamed as `activity`.
  const act = activity({ userId: user.id, taskId: asstId, conversationId: chat.id, agentId: agent?.id || null, emit: rawEmit });
  const steps = bridge(act);
  const emit = (event, data) => { rawEmit(event, data); steps(event, data); };
  running.set(asstId, { userId: user.id, abort });
  let thinkStep = null; let writeStep = null;
  const sendRoute = () => {
    if (routeSent || !routeInfo) return;
    routeSent = true;
    emit('route', { model_id: routeInfo.model.id, model_name: routeInfo.model.name, model_version: routeInfo.version, mode: routeInfo.mode, reason: routeInfo.reason, task: routeInfo.task?.primary, request_id: ctx.requestId, task_id: asstId, agent_id: agent?.id || null });
  };
  const onRoute = async (r) => {
    if (chat.is_fab !== (r.model.family === 'fab' ? 1 : 0) && r.model.family === 'fab') {
      await run('UPDATE chats SET is_fab = 1, training_eligible = 0 WHERE id = ?', chat.id); // FAB taints chat: never trainable
    }
    routeInfo = r;
  };
  const onDelta = (d) => {
    sendRoute(); streamed += d; rawEmit('delta', { text: d });
    if (!writeStep) { writeStep = 'pending'; steps.queue(async () => { if (thinkStep) await act.end(thinkStep, 'completed'); for (const k of Object.keys(steps.steps)) if (k === 'respond') await act.end(steps.steps[k], 'completed'); writeStep = await act.start(taskCtx.respond[0], taskCtx.respond[1], {}, { model: routeInfo?.model?.name, provider: providerLabel(routeInfo?.model) }); }); }
  };
  const turnStart = Date.now();
  const kind = tool === 'research' ? 'research' : tool === 'video' ? 'video' : (tool === 'image' || (!tool && caps.cap_image && !attachments?.length && wantsImage(text))) ? 'image' : 'chat';
  // Context-aware step names and 2–5 keyword tags, from the request itself (text, files, tool); stored with the first step.
  const taskCtx = describeTask(text, { kind, attachments: attachments || [] });
  act.setContext(taskCtx);
  try {
    let result;
    let asstAttachments = [];
    if (kind === 'image') {
      result = await imageTurn({ user, chat, text, emit, signal: abort.signal, messageId: asstId });
      asstAttachments = result.images;
    } else if (kind === 'video') {
      result = await videoTurn({ user, chat, text, emit, messageId: asstId });
      asstAttachments = result.images;
    } else if (kind === 'research') {
      emit('status', { stage: 'browsing', label: 'Browsing the web' });
      const r = await runResearch({ user, chat, query: text, model, mode, requestId: ctx.requestId, signal: abort.signal, onRoute, onDelta,
        onStage: (stage, info) => emit(stage === 'source' ? 'source' : 'status', stage === 'source' ? info : { stage, ...info }) });
      emit('status', { stage: 'complete', label: 'Research complete', pages_read: r.sources.length, pages_failed: r.failed.length });
      result = { text: r.report, route: routeInfo, usage: r.usage || { prompt_tokens: 0, completion_tokens: 0 }, refused: false, attachments: r.userAttachments || [], memorySaved: null,
        research: { sources: r.sources, failed: r.failed } };
    } else {
      // Agent approval gate: connected-account tools are sensitive — an agent with "ask" needs an explicit approval.
      let allowTools = !!caps.cap_connector_tools && (!agent || agentPerms.connectors !== 'off');
      if (agent && allowTools && (await one('SELECT COUNT(*) n FROM chat_connectors WHERE chat_id = ? AND user_id = ?', chat.id, user.id)).n > 0) {
        const ok = approvalId ? await run("UPDATE agent_actions SET status = 'used', decided_at = ? WHERE id = ? AND user_id = ? AND agent_id = ? AND status = 'approved'", now(), approvalId, user.id, agent.id) : { changes: 0 };
        if (!ok.changes) {
          const aid = await logAction(agent.id, user.id, 'use_connectors', { request: text.slice(0, 300), chat_id: chat.id }, 'pending_approval');
          const st = await act.start('waiting_approval', 'Waiting for your approval to use connected accounts');
          await act.end(st, 'completed', { result: 'Approval requested' });
          emit('approval', { approval_id: aid, agent_id: agent.id, agent_name: agent.name, action: 'use_connectors', label: `${agent.name} wants to use your connected accounts for this request.` });
          allowTools = false;
          throw Object.assign(new HttpError(403, 'approval_required', `${agent.name} needs your approval to use your connected accounts. Approve it, then send again.`), { approval_id: aid });
        }
      }
      await steps.queue(async () => {
        if (attachments?.length) { const f = await act.start('reading_files', `Reading ${attachments.length} file${attachments.length === 1 ? '' : 's'}`, { file_count: attachments.length }); await act.end(f, 'completed'); }
        thinkStep = await act.start(taskCtx.first[0], taskCtx.first[1]);
      });
      // Connector tools enabled for this chat run first (real calls with the person's own credentials).
      const tools = !allowTools ? { calls: [], context: '' } : await runChatTools({ userId: user.id, chatId: chat.id, text, emit,
        ask: async (prompt) => (await complete({ user, chat: null, text: prompt, requestedModel: model, requestedMode: 'low', source: 'tool-planner', requestId: ctx.requestId, history: [], skipMemoryCapture: true, signal: abort.signal })).text });
      // Workspace actions (create a project, a thread, a schedule…): proposed as a card, done only after Confirm.
      const wsNote = wsCards && kind === 'chat' && !chat.temporary && !agent ? await proposeWorkspaceAction({ user, chat, text, emit, timezone,
        ask: async (prompt) => (await complete({ user, chat: null, text: prompt, requestedModel: model, requestedMode: 'low', source: 'workspace-planner', requestId: ctx.requestId, history: [], skipMemoryCapture: true, signal: abort.signal })).text }).catch(() => '') : '';
      if (tools.calls.length || tools.context) emit('status', { stage: 'writing', label: 'Writing the answer' });
      // A /command from an enabled plugin: its prompt template guides this one answer (shown as a status, never hidden).
      const cmd = await pluginCommand(user.id, text);
      if (cmd) emit('status', { stage: 'command', label: `Running /${cmd.name} from ${cmd.plugin}` });
      const cmdSystem = cmd ? `The person ran the plugin command /${cmd.name} (from the plugin "${cmd.plugin}"). Follow these command instructions for this answer only:\n${cmd.prompt}${cmd.input ? '' : '\n(The person gave no extra input.)'}` : '';
      result = await complete({ signal: abort.signal, user, chat, text, requestedModel: model, requestedMode: mode, attachments, source: 'chat', requestId: ctx.requestId,
        systemExtra: [agent ? agentSystem(agent) : '', cmdSystem, tools.context || '', wsNote, askCards && !agent ? QUESTION_PROTOCOL : ''].filter(Boolean).join('\n\n') || undefined, onRoute, onDelta,
        onSkills: (sk) => { if (sk.loaded.length) emit('status', { stage: 'skills', label: `Using skill${sk.loaded.length > 1 ? 's' : ''}: ${sk.loaded.join(', ')}`, skills: sk.loaded }); }, skipMemoryCapture: !!chat.temporary || !!agent });   // temporary chats and agents never write memory
      if (tools.calls.length) result.tool_calls = tools.calls.map(({ connector, tool: tl, ok }) => ({ connector, tool: tl, ok }));
      // Interactive question card: the block is taken out of the saved reply and stored as its own record.
      if (askCards && !agent && !result.refused) { const x = extractQuestion(result.text); result.text = x.text; result.question = x.question; }
    }
    const t = now();
    await run("UPDATE messages SET attachments = ?, status = 'complete' WHERE id = ?", JSON.stringify(result.attachments || []), userMsgId);
    const r2 = result.route || routeInfo;
    // Token usage exactly as the provider reported it (null → "Usage unavailable"; never estimated).
    const tokenUsage = normalizeUsage(result.usage, { provider: r2?.model ? providerLabel(r2.model) : null, model: r2?.model?.name || null, durationMs: Date.now() - turnStart });
    await steps.flush();
    await steps.queue(async () => {
      if (writeStep && writeStep !== 'pending') await act.end(writeStep, 'completed', {}, { usage: tokenUsage, provider: tokenUsage?.provider, model: tokenUsage?.model });
      await act.closeAll('completed');
    });
    await run('INSERT INTO messages (id,chat_id,user_id,role,content,attachments,model_id,model_version,mode,route_reason,status,tokens_in,tokens_out,usage,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      asstId, chat.id, user.id, 'assistant', result.text, JSON.stringify(asstAttachments), r2?.model?.id || null, r2?.version || null, r2?.mode || null, r2?.reason || null,
      result.refused ? 'refused' : 'complete', tokenUsage?.input_tokens || 0, tokenUsage?.output_tokens || 0,
      JSON.stringify(tokenUsage || { unavailable: true, model: r2?.model?.name || null, provider: r2?.model ? providerLabel(r2.model) : null, duration_ms: Date.now() - turnStart }), Math.max(t, t0 + 1));
    let question = null;
    if (result.question) {
      const qid = newId('q_');
      await run("INSERT INTO chat_questions (id,chat_id,user_id,kind,message_id,question,options,multi,optional,status,created_at) VALUES (?,?,?,'ai',?,?,?,?,?,'pending',?)",
        qid, chat.id, user.id, asstId, result.question.question, JSON.stringify(result.question.options), result.question.multi ? 1 : 0, result.question.optional ? 1 : 0, now());
      question = questionView(await one('SELECT * FROM chat_questions WHERE id = ?', qid));
      emit('question', question);
    }
    await hooks?.done?.(asstId);
    if (agent) await logAction(agent.id, user.id, 'chat.task', { chat_id: chat.id, message_id: asstId, kind, tokens: tokenUsage?.total_tokens ?? null });
    const title = chat.title === 'New chat' ? text.replace(/\s+/g, ' ').trim().slice(0, 60) || 'New chat' : chat.title;
    await run('UPDATE chats SET updated_at = ?, title = ?, model_id = COALESCE(?, model_id), mode = COALESCE(?, mode) WHERE id = ?', t, title, r2?.model?.id || null, r2?.mode || null, chat.id);
    if (replace) await replace.commit();
    emit('done', { user_message_id: userMsgId, message_id: asstId, title, refused: result.refused, memory_saved: result.memorySaved, usage: await usageSummary(user),
      kind, content: result.text, attachments: asstAttachments, tool_calls: result.tool_calls || [], task_id: asstId, question,
      token_usage: tokenUsage, token_usage_status: tokenUsage ? 'reported' : 'unavailable' });
    sse.end();
    // After the answer is sent: summarise older turns that no longer fit the context budget (real model call, counted in usage).
    if (kind === 'chat' && !result.refused && !chat.temporary && !agent && r2?.model?.id) {
      afterResponse(maybeSummarize({ user, chatId: chat.id, modelId: r2.model.id, mode: r2.mode }));
    }
  } catch (e) {
    if (!streamed) await run('DELETE FROM messages WHERE id = ?', userMsgId).catch(() => {});   // no answer started → roll the question back
    try { await hooks?.failed?.(!!streamed); } catch { /* best effort */ }
    if (replace) await (streamed ? replace.commit() : replace.rollback()).catch(() => {});   // edit/regenerate: keep the old turn unless a new answer started
    if (!sse) throw e;   // nothing sent yet → normal JSON error response
    if (streamed) {
      await run("UPDATE messages SET status = 'complete' WHERE id = ?", userMsgId).catch(() => {});
      // Interrupted after part of the answer: keep what the person already saw, marked as interrupted.
      await run('INSERT INTO messages (id,chat_id,user_id,role,content,model_id,model_version,mode,route_reason,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        asstId, chat.id, user.id, 'assistant', streamed, routeInfo?.model.id || null, routeInfo?.version || null, routeInfo?.mode || null, routeInfo?.reason || null, 'interrupted', Math.max(now(), t0 + 1)).catch(() => {});
    }
    const err = e instanceof HttpError ? { code: e.code, message: e.message, ...(e.approval_id ? { approval_id: e.approval_id } : {}) } : { code: 'internal_error', message: 'The response was interrupted' };
    if (!(e instanceof HttpError)) console.error(e);
    await steps.flush();
    await act.closeAll(abort.signal.aborted ? 'cancelled' : e.code === 'approval_required' ? 'completed' : 'failed', abort.signal.aborted ? 'Stopped' : err.message).catch(() => {});
    if (agent && e.code !== 'approval_required') await logAction(agent.id, user.id, 'chat.task', { chat_id: chat.id, error: err.message }, 'failed').catch(() => {});
    sse.send('error', err);
    sse.end();
  } finally {
    running.delete(asstId);
  }
}

/** Image or video made by the self-hosted media worker: queued here, picked up by the worker, followed by the app. */
async function workerTurn({ user, chat, text, emit, messageId, kind }) {
  const id = newId(kind === 'image' ? 'img_' : 'vid_'); const t = now();
  await run(`INSERT INTO video_jobs (id,user_id,chat_id,message_id,prompt,model,operation,status,created_at,updated_at,checked_at,kind,provider,stage,progress,options)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, user.id, chat.id, messageId, text.slice(0, 2000), null, null, 'running', t, t, t, kind, 'worker', 'queued', null, '{}');
  const att = { kind: `${kind}_job`, job_id: id, status: 'running', generated: true, started_at: t, provider: 'worker' };
  emit(kind === 'image' ? 'image_job' : 'video', { job: att });
  emit('status', { stage: kind, label: kind === 'image' ? 'Image queued on the Approx media worker' : 'Video queued on the Approx media worker' });
  const what = kind === 'image' ? 'image' : 'video';
  return { text: `Your ${what} is being made by the Approx media worker. Progress shows below${kind === 'video' ? '; a short video usually takes a few minutes on a free GPU' : ''}, and it appears here when it is ready.`,
    route: null, usage: { prompt_tokens: 0, completion_tokens: 0 }, refused: false, attachments: [], memorySaved: null, images: [att] };
}
/** Video request: starts a real provider job; the reply carries the job, which the app follows until the video is ready. */
async function videoTurn({ user, chat, text, emit, messageId }) {
  const route = await mediaRoute('video');
  if (!route) throw new HttpError(503, 'video_generation_not_configured', 'Video generation is not set up on this server: no video service is configured and no Approx media worker is online.');
  await rateLimit(`videogen:${user.id}`, 10, 86_400_000);
  if (route.provider === 'worker') return workerTurn({ user, chat, text, emit, messageId, kind: 'video' });
  emit('status', { stage: 'video', label: 'Starting video generation' });
  let started;
  try { started = await startVideo(text); }   // provider refusals (plan, quota, policy) surface here, before anything is saved
  catch (e) { if (e.extra?.upstream_status && e.extra.upstream_status !== 400) await recordCheck('video_generation', false, { error: e.code, message: e.message, upstream_status: e.extra.upstream_status, upstream_detail: e.extra.upstream_detail }); throw e; }
  const { operation, model } = started;
  const id = newId('vid_'); const t = now();
  await run('INSERT INTO video_jobs (id,user_id,chat_id,message_id,prompt,model,operation,status,created_at,updated_at,checked_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    id, user.id, chat.id, messageId, text.slice(0, 2000), model, operation, 'running', t, t, t);
  const att = { kind: 'video_job', job_id: id, status: 'running', generated: true, started_at: t };
  emit('video', { job: att });
  emit('status', { stage: 'video', label: 'Generating video — usually 1–3 minutes' });
  return { text: 'Your video is being generated. It usually takes one to three minutes and will appear here when it is ready — you can leave this chat meanwhile.',
    route: null, usage: { prompt_tokens: 0, completion_tokens: 0 }, refused: false, attachments: [], memorySaved: null, images: [att] };
}
const VIDEO_CHUNK = 2 * 1024 * 1024;
/** Advances a running job: asks the provider (at most every 5 s per job), stores a finished video, records failures. */
export async function advanceVideoJob(job) {
  if (job.status !== 'running') return job;
  const t = now();
  // One poller at a time per job (several open tabs / devices): claim the check atomically.
  const claim = await run('UPDATE video_jobs SET checked_at = ? WHERE id = ? AND status = ? AND checked_at < ?', t, job.id, 'running', t - 5000);
  if (!claim?.changes) return job;
  const fail = async (msg) => {
    await run("UPDATE video_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", msg, now(), job.id);
    await setJobAttachment(job, { kind: `${job.kind || 'video'}_job`, job_id: job.id, status: 'failed', error: msg, generated: true });
    if (!/content policy|declined|filtered/i.test(msg)) await recordCheck(`${job.kind || 'video'}_generation`, false, { provider: job.provider || 'native', error: 'generation_failed', message: msg });
    return { ...job, status: 'failed', error: msg };
  };
  if (job.provider === 'worker') {
    if (t - job.created_at > 30 * 60_000) return fail(job.stage === 'queued' ? 'No Approx media worker picked this up within 30 minutes (the worker is offline).' : 'The media worker did not finish within 30 minutes.');
    return job;   // the worker reports progress and uploads the result itself
  }
  if (t - job.created_at > 30 * 60_000) return fail('The video took too long and was stopped (over 30 minutes).');
  let st;
  try { st = await checkVideo(job.operation); } catch (e) {
    if (e instanceof HttpError && e.status < 500) return fail(e.message);
    return job;   // temporary: try again on the next check
  }
  if (!st.done) return job;
  if (st.error) return fail(st.error);
  let data;
  try { data = await downloadVideo(st.uri); } catch (e) { return fail(e.message); }
  const key = crypto.randomBytes(16).toString('hex');
  const parts = Math.ceil(data.length / VIDEO_CHUNK);
  for (let i = 0; i < parts; i++) await storage.put('uploads', `${key}.p${i}`, data.subarray(i * VIDEO_CHUNK, (i + 1) * VIDEO_CHUNK));
  const fid = newId('fil_');
  const filename = `approx-video-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.mp4`;
  await run(`INSERT INTO files (id,user_id,project_id,session_id,filename,mime,kind,size,sha256,storage_key,scan_status,scan_detail,extracted_text,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, fid, job.user_id, null, null, filename, 'video/mp4', 'video', data.length,
  crypto.createHash('sha256').update(data).digest('hex'), key, 'clean', `generated-chunked:${VIDEO_CHUNK}`, null, now());
  await run("UPDATE video_jobs SET status = 'completed', file_id = ?, updated_at = ? WHERE id = ?", fid, now(), job.id);
  const att = { id: fid, filename, kind: 'video', size: data.length, mime: 'video/mp4', generated: true, job_id: job.id };
  await setJobAttachment(job, att);
  await recordCheck('video_generation', true, { provider: 'native', bytes: data.length, elapsed_ms: now() - job.created_at });   // real evidence: a video was made
  return { ...job, status: 'completed', file_id: fid, file: att };
}
export async function setJobAttachment(job, att) {
  if (!job.message_id) return;
  const m = await one('SELECT attachments FROM messages WHERE id = ? AND user_id = ?', job.message_id, job.user_id);
  if (!m) return;
  let list = []; try { list = JSON.parse(m.attachments || '[]'); } catch { list = []; }
  const i = list.findIndex((a) => a.job_id === job.id);
  if (i >= 0) list[i] = att; else list.push(att);
  await run('UPDATE messages SET attachments = ? WHERE id = ?', JSON.stringify(list), job.message_id);
}
const jobView = (j) => ({ id: j.id, status: j.status, error: j.error || null, created_at: j.created_at, updated_at: j.updated_at, file: j.file || null, file_id: j.file_id || null, ...jobProgressView(j) });

/** Image request: real generation, stored as the person's own file and attached to the reply. */
async function imageTurn({ user, chat, text, emit, signal, messageId }) {
  const route = await mediaRoute('image');
  if (!route) throw new HttpError(503, 'image_generation_not_configured', 'Image generation is not set up on this server: no image service is configured and no Approx media worker is online.');
  await rateLimit(`imagegen:${user.id}`, 30, 86_400_000);
  if (route.provider === 'worker') return workerTurn({ user, chat, text, emit, messageId, kind: 'image' });
  emit('status', { stage: 'image', label: 'Generating image' });
  const t0 = Date.now();
  const img = await generateImage(text, { signal });
  emit('status', { stage: 'saving', label: 'Saving image' });
  const key = crypto.randomBytes(16).toString('hex');
  await storage.put('uploads', key, img.data);
  const id = newId('fil_');
  const ext = img.mime === 'image/jpeg' ? 'jpg' : img.mime === 'image/webp' ? 'webp' : 'png';
  const filename = `approx-image-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`;
  await run(`INSERT INTO files (id,user_id,project_id,session_id,filename,mime,kind,size,sha256,storage_key,scan_status,scan_detail,extracted_text,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, user.id, chat.project_id || null, null, filename, img.mime, 'image', img.data.length,
  crypto.createHash('sha256').update(img.data).digest('hex'), key, 'clean', 'generated', null, now());
  const att = { id, filename, kind: 'image', size: img.data.length, mime: img.mime, generated: true };
  emit('image', { file: att, ms: Date.now() - t0 });
  const note = img.note ? img.note.slice(0, 2000) : '';
  return { text: note || 'Here is the image you asked for.', route: null, usage: { prompt_tokens: 0, completion_tokens: 0 }, refused: false, attachments: [], memorySaved: null, images: [att] };
}
