import { enforceRetention } from '../notify.js';
import { one, all, run, now, audit } from '../db.js';
import { readJson, sendJson, notFound, bad, forbidden, newId, startSse, HttpError, str, oneOf, clientIp } from '../http.js';
import { requireUser, requireVerified, rateLimit } from '../security.js';
import { modelsForUser, getModel, canUseModel, MODES } from '../models.js';
import { backendStatus } from '../providers/index.js';
import { modeList, DEFAULT_MODE } from '../catalog.js';
import { complete } from '../engine.js';
import { usageSummary } from '../quota.js';

async function ownChat(userId, id) {
  const c = await one('SELECT * FROM chats WHERE id = ? AND user_id = ?', id, userId);
  if (!c) throw notFound('Chat not found');
  return c;
}
function chatView(c) {
  return { id: c.id, title: c.title, model_id: c.model_id, mode: c.mode, project_id: c.project_id, session_id: c.session_id || null, archived: !!c.archived,
    deleted: !!c.deleted_at, training_eligible: !!c.training_eligible, is_fab: !!c.is_fab, created_at: c.created_at, updated_at: c.updated_at };
}
function msgView(m) {
  return { id: m.id, role: m.role, content: m.content, model_id: m.model_id, model_version: m.model_version ?? null, mode: m.mode, route_reason: m.route_reason,
    attachments: JSON.parse(m.attachments || '[]'), status: m.status, created_at: m.created_at,
    feedback: m.fb_rating || m.fb_reported ? { rating: m.fb_rating || null, reported: !!m.fb_reported } : null };
}

export function registerChatRoutes(r) {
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
    const where = ['c.user_id = ?'];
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
    if (q) {
      where.push('(c.title LIKE ? ESCAPE \'\\\' OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id AND m.user_id = c.user_id AND m.content LIKE ? ESCAPE \'\\\'))');
      const like = '%' + q.replace(/[\\%_]/g, (x) => '\\' + x) + '%';
      args.push(like, like);
    }
    // Pagination: ?limit=1..200 (default 200) and ?before=<updated_at of the last row> for the next page.
    const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') || '200', 10) || 200));
    const before = parseInt(url.searchParams.get('before') || '', 10);
    if (before) { where.push('c.updated_at < ?'); args.push(before); }
    const rows = await all(`SELECT c.* FROM chats c WHERE ${where.join(' AND ')} ORDER BY c.updated_at DESC LIMIT ${limit + 1}`, ...args);
    sendJson(res, 200, { chats: rows.slice(0, limit).map(chatView), has_more: rows.length > limit });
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
    const eligible = !isFab && s.training_opt_in && m.history_training_allowed ? 1 : 0;
    const id = newId('cht_');
    await run('INSERT INTO chats (id,user_id,project_id,title,model_id,mode,training_eligible,is_fab,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, u.id, b.project_id || null, str(b.title, 'title', { max: 120, required: false }) || 'New chat', m.id, mode, eligible, isFab, now(), now());
    sendJson(res, 201, { chat: chatView(await ownChat(u.id, id)) });
  });

  r.get('/api/chats/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const c = await ownChat(u.id, p.id);
    const msgs = await all(`SELECT m.*, f.rating fb_rating, f.reported fb_reported FROM messages m
      LEFT JOIN message_feedback f ON f.message_id = m.id AND f.user_id = m.user_id
      WHERE m.chat_id = ? AND m.user_id = ? ORDER BY m.created_at`, c.id, u.id);
    sendJson(res, 200, { chat: chatView(c), messages: msgs.map(msgView) });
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

  // Export a conversation (owner only) as Markdown or JSON.
  r.get('/api/chats/:id/export', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const c = await ownChat(u.id, p.id);
    const msgs = await all("SELECT role, content, model_id, mode, created_at FROM messages WHERE chat_id = ? AND user_id = ? AND role != 'system' ORDER BY created_at", c.id, u.id);
    const fmt = url.searchParams.get('format') === 'json' ? 'json' : 'md';
    const safe = (c.title || 'conversation').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'conversation';
    if (fmt === 'json') {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(safe)}.json"`);
      return sendJson(res, 200, { title: c.title, exported_at: new Date().toISOString(), messages: msgs });
    }
    const md = [`# ${c.title || 'Conversation'}`, '', `_Exported from Approx AI on ${new Date().toISOString().slice(0, 10)}_`, '']
      .concat(msgs.flatMap((m) => [`## ${m.role === 'user' ? 'You' : `Approx AI${m.model_id ? ` (${m.model_id})` : ''}`}`, '', m.content, ''])).join('\n');
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="${encodeURIComponent(safe)}.md"`, 'Cache-Control': 'no-store' });
    res.end(md);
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
    await streamTurn({ req, res, ctx, user: u, chat: c, text: b.content, model: b.model ?? c.model_id, mode: b.mode ?? c.mode, attachments: b.attachments || [] });
  });

  // Regenerate the last assistant reply.
  r.post('/api/chats/:id/regenerate', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    requireVerified(u);
    const c = await ownChat(u.id, p.id);
    const b = await readJson(req);
    const lastUser = await one("SELECT * FROM messages WHERE chat_id = ? AND user_id = ? AND role = 'user' ORDER BY created_at DESC LIMIT 1", c.id, u.id);
    if (!lastUser) throw bad('Nothing to regenerate');
    await run("DELETE FROM messages WHERE chat_id = ? AND user_id = ? AND created_at >= ?", c.id, u.id, lastUser.created_at);
    await streamTurn({ req, res, ctx, user: u, chat: c, text: lastUser.content, model: b.model ?? c.model_id, mode: b.mode ?? c.mode,
      attachments: JSON.parse(lastUser.attachments).map((a) => a.id) });
  });
}

async function streamTurn({ req, res, ctx, user, chat, text, model, mode, attachments }) {
  const t0 = now();
  const userMsgId = newId('msg_');
  const asstId = newId('msg_');
  let sse = null;
  let routeInfo = null;
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); }); // client went away → stop upstream generation
  // The question is saved right away, so History shows it at once (not only after the whole answer). If no answer
  // starts at all, it is rolled back (the client shows the error with Retry, and a retry must not duplicate it).
  // status 'pending': visible in History, not yet part of the model's conversation context (no duplicate prompt).
  await run("INSERT INTO messages (id,chat_id,user_id,role,content,attachments,status,created_at) VALUES (?,?,?,?,?,?,'pending',?)",
    userMsgId, chat.id, user.id, 'user', text, '[]', t0);
  await run('UPDATE chats SET updated_at = ? WHERE id = ?', t0, chat.id);
  let streamed = '';
  try {
    const result = await complete({
      signal: abort.signal,
      user, chat, text, requestedModel: model, requestedMode: mode, attachments, source: 'chat', requestId: ctx.requestId,
      onRoute: async (r) => {
        if (chat.is_fab !== (r.model.family === 'fab' ? 1 : 0) && r.model.family === 'fab') {
          await run('UPDATE chats SET is_fab = 1, training_eligible = 0 WHERE id = ?', chat.id); // FAB taints chat: never trainable
        }
        routeInfo = r;
      },
      onDelta: (d) => {
        if (!sse) {
          sse = startSse(res);
          sse.send('route', { model_id: routeInfo.model.id, model_name: routeInfo.model.name, model_version: routeInfo.version, mode: routeInfo.mode, reason: routeInfo.reason, task: routeInfo.task.primary, request_id: ctx.requestId });
        }
        streamed += d;
        sse.send('delta', { text: d });
      },
    });
    const t = now();
    await run("UPDATE messages SET attachments = ?, status = 'complete' WHERE id = ?", JSON.stringify(result.attachments || []), userMsgId);
    await run('INSERT INTO messages (id,chat_id,user_id,role,content,model_id,model_version,mode,route_reason,status,tokens_in,tokens_out,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      asstId, chat.id, user.id, 'assistant', result.text, result.route.model.id, result.route.version, result.route.mode, result.route.reason,
      result.refused ? 'refused' : 'complete', result.usage.prompt_tokens || 0, result.usage.completion_tokens || 0, Math.max(t, t0 + 1));
    const title = chat.title === 'New chat' ? text.replace(/\s+/g, ' ').trim().slice(0, 60) || 'New chat' : chat.title;
    await run('UPDATE chats SET updated_at = ?, title = ?, model_id = ?, mode = ? WHERE id = ?', t, title, result.route.model.id, result.route.mode, chat.id);
    if (!sse) { sse = startSse(res); }
    sse.send('done', { user_message_id: userMsgId, message_id: asstId, title, refused: result.refused, memory_saved: result.memorySaved, usage: await usageSummary(user) });
    sse.end();
  } catch (e) {
    if (!sse) {   // nothing streamed yet → roll the question back, normal JSON error response
      await run('DELETE FROM messages WHERE id = ?', userMsgId).catch(() => {});
      throw e;
    }
    await run("UPDATE messages SET status = 'complete' WHERE id = ?", userMsgId).catch(() => {});
    // Interrupted after part of the answer: keep what the person already saw, marked as interrupted.
    if (streamed) await run('INSERT INTO messages (id,chat_id,user_id,role,content,model_id,model_version,mode,route_reason,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      asstId, chat.id, user.id, 'assistant', streamed, routeInfo?.model.id || null, routeInfo?.version || null, routeInfo?.mode || null, routeInfo?.reason || null, 'interrupted', Math.max(now(), t0 + 1)).catch(() => {});
    const err = e instanceof HttpError ? { code: e.code, message: e.message } : { code: 'internal_error', message: 'The response was interrupted' };
    if (!(e instanceof HttpError)) console.error(e);
    sse.send('error', err);
    sse.end();
  }
}
