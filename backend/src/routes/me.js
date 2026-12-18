// Workspace endpoints used by the Approx app shell: chat branching, app feedback, background tasks, usage details and
// the signed-in person's own account activity. Every query is scoped to the caller (user_id = the session's user).
import { one, all, run, now, tx, audit } from '../db.js';
import { readJson, sendJson, bad, notFound, newId, str, clientIp, HttpError } from '../http.js';
import { requireUser, rateLimit } from '../security.js';
import { usageSummary, usageControls } from '../quota.js';
import { parseSkillMd, toSkillMd, MAX_BODY } from '../skills.js';
import { securityHeaders } from '../http.js';

const FEEDBACK_CATEGORIES = ['bug', 'idea', 'model_quality', 'billing', 'other'];

export function registerMeRoutes(r) {
  // ---- Skills: the person's own named instruction sets, switched on per chat ----
  const skillView = (x) => ({ id: x.id, name: x.name, description: x.description, instructions: x.instructions, auto: !!x.auto, plugin_id: x.plugin_id || null, created_at: x.created_at, updated_at: x.updated_at });
  r.get('/api/skills', async (req, res, ctx) => {
    const u = requireUser(ctx);
    sendJson(res, 200, { skills: (await all('SELECT * FROM skills WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100', u.id)).map(skillView) });
  });
  r.post('/api/skills', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await rateLimit(`skills:${u.id}`, 60, 3_600_000);
    const b = await readJson(req);
    const n = await one('SELECT COUNT(*) n FROM skills WHERE user_id = ?', u.id);
    if ((n?.n || 0) >= 100) throw bad('You can keep up to 100 skills.');
    const id = newId('skl_'); const t = now();
    await run('INSERT INTO skills (id,user_id,name,description,instructions,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', id, u.id,
      str(b.name, 'name', { min: 1, max: 60 }).trim(), String(b.description ?? '').slice(0, 200).trim(), str(b.instructions, 'instructions', { min: 3, max: MAX_BODY }).trim(), t, t);
    sendJson(res, 201, { skill: skillView(await one('SELECT * FROM skills WHERE id = ?', id)) });
  });
  // SKILL.md import / export and editing (name, description, instructions, "use automatically when relevant").
  r.post('/api/skills/import', async (req, res, ctx) => {
    const u = requireUser(ctx);
    await rateLimit(`skills:${u.id}`, 60, 3_600_000);
    const b = await readJson(req, 256 * 1024);
    let sk; try { sk = parseSkillMd(b.skill_md); } catch (e) { throw bad(e.message, 'invalid_skill_md'); }
    const n = await one('SELECT COUNT(*) n FROM skills WHERE user_id = ?', u.id);
    if ((n?.n || 0) >= 100) throw bad('You can keep up to 100 skills.');
    const id = newId('skl_'); const t = now();
    await run('INSERT INTO skills (id,user_id,name,description,instructions,auto,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)', id, u.id, sk.name, sk.description, sk.instructions, b.auto === false ? 0 : 1, t, t);
    sendJson(res, 201, { skill: skillView(await one('SELECT * FROM skills WHERE id = ?', id)) });
  });
  r.get('/api/skills/:id/export', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const x = await one('SELECT * FROM skills WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!x) throw notFound('Skill not found');
    const body = Buffer.from(toSkillMd(x), 'utf8');
    securityHeaders(res);
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="SKILL.md"', 'Content-Length': body.length, 'Cache-Control': 'private, no-store' });
    res.end(body);
  });
  r.patch('/api/skills/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx); const b = await readJson(req, 256 * 1024);
    const x = await one('SELECT * FROM skills WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!x) throw notFound('Skill not found');
    if (x.plugin_id) throw new HttpError(409, 'plugin_skill', 'This skill comes from a plugin. Manage it in Settings → Plugins.');
    const name = b.name !== undefined ? str(b.name, 'name', { min: 1, max: 60 }).trim() : x.name;
    const description = b.description !== undefined ? String(b.description).slice(0, 300).trim() : x.description;
    const instructions = b.instructions !== undefined ? str(b.instructions, 'instructions', { min: 3, max: MAX_BODY }).trim() : x.instructions;
    const auto = b.auto !== undefined ? (b.auto ? 1 : 0) : x.auto;
    if (auto && !description) throw bad('Add a description first: it decides when the skill is used automatically.');
    await run('UPDATE skills SET name = ?, description = ?, instructions = ?, auto = ?, updated_at = ? WHERE id = ?', name, description, instructions, auto, now(), x.id);
    sendJson(res, 200, { skill: skillView(await one('SELECT * FROM skills WHERE id = ?', x.id)) });
  });
  r.delete('/api/skills/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const x = await one('SELECT id, plugin_id FROM skills WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!x) throw notFound('Skill not found');
    if (x.plugin_id) throw new HttpError(409, 'plugin_skill', 'This skill comes from a plugin. Disable or remove the plugin in Settings → Plugins.');
    await run('DELETE FROM chat_skills WHERE skill_id = ? AND user_id = ?', p.id, u.id);
    await run('DELETE FROM skills WHERE id = ? AND user_id = ?', p.id, u.id);
    sendJson(res, 200, { ok: true });
  });
  const ownChat = async (uid, id) => { const c = await one('SELECT id FROM chats WHERE id = ? AND user_id = ?', String(id), uid); if (!c) throw notFound('Chat not found'); return c; };
  r.get('/api/chats/:id/skills', async (req, res, ctx, p) => {
    const u = requireUser(ctx); await ownChat(u.id, p.id);
    sendJson(res, 200, { enabled: (await all('SELECT skill_id FROM chat_skills WHERE chat_id = ? AND user_id = ?', p.id, u.id)).map((x) => x.skill_id) });
  });
  r.put('/api/chats/:id/skills', async (req, res, ctx, p) => {
    const u = requireUser(ctx); await ownChat(u.id, p.id);
    const b = await readJson(req);
    const want = [...new Set((Array.isArray(b.enabled) ? b.enabled : []).map(String))].slice(0, 10);
    const mine = new Set((await all('SELECT id FROM skills WHERE user_id = ?', u.id)).map((x) => x.id));
    const unknown = want.filter((k) => !mine.has(k));
    if (unknown.length) throw notFound('Skill not found');
    await run('DELETE FROM chat_skills WHERE chat_id = ? AND user_id = ?', p.id, u.id);
    for (const k of want) await run('INSERT INTO chat_skills (chat_id, user_id, skill_id, created_at) VALUES (?,?,?,?)', p.id, u.id, k, now());
    sendJson(res, 200, { enabled: want });
  });

  // Copy branch: a new conversation with the same settings and the messages up to (and including) a given message.
  r.post('/api/chats/:id/branch', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const c = await one('SELECT * FROM chats WHERE id = ? AND user_id = ? AND deleted_at IS NULL', p.id, u.id);
    if (!c) throw notFound('Chat not found');
    const b = await readJson(req);
    let msgs = await all('SELECT * FROM messages WHERE chat_id = ? AND user_id = ? ORDER BY created_at, id', c.id, u.id);
    if (b.through_message_id) {
      const i = msgs.findIndex((m) => m.id === b.through_message_id);
      if (i < 0) throw notFound('Message not found in this chat');
      msgs = msgs.slice(0, i + 1);
    }
    const id = newId('cht_'); const t = now();
    const title = `${c.title}`.slice(0, 110) + ' (branch)';
    await tx(async () => {
      await run('INSERT INTO chats (id,user_id,project_id,title,model_id,mode,training_eligible,is_fab,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id, u.id, c.project_id, title, c.model_id, c.mode, c.training_eligible, c.is_fab, t, t);
      let k = 0;
      for (const m of msgs) {
        await run(`INSERT INTO messages (id,chat_id,user_id,role,content,model_id,model_version,mode,route_reason,attachments,status,tokens_in,tokens_out,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, newId('msg_'), id, u.id, m.role, m.content, m.model_id, m.model_version, m.mode, m.route_reason,
        m.attachments, m.status, m.tokens_in, m.tokens_out, t + (k++));
      }
    });
    await audit(u.id, u.id, 'chat.branch', id, clientIp(req), { from: c.id, messages: msgs.length });
    const n = await one('SELECT * FROM chats WHERE id = ?', id);
    sendJson(res, 201, { chat: { id: n.id, title: n.title, model_id: n.model_id, mode: n.mode, project_id: n.project_id, archived: false, deleted: false,
      is_fab: !!n.is_fab, created_at: n.created_at, updated_at: n.updated_at }, copied_messages: msgs.length });
  });

  // General product feedback (separate from the per-message 👍/👎).
  r.post('/api/feedback', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    const category = FEEDBACK_CATEGORIES.includes(b.category) ? b.category : 'other';
    const message = str(b.message, 'message', { min: 3, max: 4000 });
    let chatId = null;
    if (b.chat_id) {
      if (!await one('SELECT id FROM chats WHERE id = ? AND user_id = ?', b.chat_id, u.id)) throw notFound('Chat not found');
      chatId = b.chat_id;
    }
    const id = newId('fbk_');
    await run('INSERT INTO app_feedback (id,user_id,category,message,chat_id,user_agent,created_at) VALUES (?,?,?,?,?,?,?)',
      id, u.id, category, message, chatId, String(req.headers['user-agent'] || '').slice(0, 200), now());
    await audit(u.id, u.id, 'feedback.sent', id, clientIp(req), { category });
    sendJson(res, 201, { id, status: 'received' });
  });

  // Background tasks the person can see: Approx Code agent proposals (pending / applied / rejected) and, for
  // administrators, GPU compute jobs. There is no other server-side background work for users.
  r.get('/api/tasks', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const proposals = await all(`SELECT cp.id, cp.project_id, cp.summary, cp.status, cp.created_at, cp.decided_at, p.name project_name
      FROM code_proposals cp JOIN projects p ON p.id = cp.project_id WHERE cp.user_id = ? ORDER BY cp.created_at DESC LIMIT 50`, u.id);
    const tasks = proposals.map((x) => ({ id: x.id, kind: 'code_proposal', title: x.summary, project_id: x.project_id, project_name: x.project_name,
      status: x.status === 'pending' ? 'waiting_for_review' : x.status, created_at: x.created_at, finished_at: x.decided_at }));
    if (['admin', 'superadmin'].includes(u.role)) {
      const jobs = await all('SELECT id, kind, models, status, phase, created_at, finished_at FROM gpu_jobs ORDER BY created_at DESC LIMIT 30');
      for (const j of jobs) {
        let models = j.models; try { models = JSON.parse(j.models).join(', '); } catch { /* plain text */ }
        tasks.push({ id: j.id, kind: 'gpu_job', title: `${j.kind} · ${models}`, status: j.status, phase: j.phase, created_at: j.created_at, finished_at: j.finished_at });
      }
    }
    tasks.sort((a, b) => b.created_at - a.created_at);
    sendJson(res, 200, { tasks, running: tasks.filter((t) => ['waiting_for_review', 'queued', 'running', 'pending'].includes(t.status)).length });
  });

  // Usage details for the Usage page: per-model requests and tokens in the current cycle, and the last 14 days.
  r.get('/api/usage/details', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const summary = await usageSummary(u);
    const since = summary.cycle.started_at;
    const byModel = await all('SELECT model_id, COUNT(*) requests FROM usage_events WHERE user_id = ? AND created_at >= ? GROUP BY model_id ORDER BY requests DESC', u.id, since);
    const tokens = await one("SELECT COALESCE(SUM(tokens_in),0) tokens_in, COALESCE(SUM(tokens_out),0) tokens_out FROM messages WHERE user_id = ? AND role = 'assistant' AND created_at >= ?", u.id, since);
    const day = 86_400_000; const start = Math.floor((now() - 13 * day) / day) * day;
    const daily = await all('SELECT CAST(created_at / 86400000 AS INTEGER) d, COUNT(*) n FROM usage_events WHERE user_id = ? AND created_at >= ? GROUP BY d', u.id, start);
    const counts = Object.fromEntries(daily.map((x) => [x.d, x.n]));
    const days = Array.from({ length: 14 }, (_, i) => { const d = Math.floor(start / day) + i; return { date: new Date(d * day).toISOString().slice(0, 10), requests: counts[d] || 0 }; });
    const totals = await one('SELECT COUNT(*) requests FROM usage_events WHERE user_id = ?', u.id);
    const t = now(); const dayStart = Math.floor(t / day) * day; const weekStart = t - 7 * day;
    const periods = await one('SELECT SUM(created_at >= ?) today, SUM(created_at >= ?) week FROM usage_events WHERE user_id = ?', dayStart, weekStart, u.id);
    // Where each request came from: Approx AI itself, or Approx Bot through a Helper link (source approx-bot:<capability>).
    const bySource = await all(`SELECT CASE WHEN source LIKE 'approx-bot:%' THEN 'approx-bot' ELSE 'approx-ai' END app, COUNT(*) requests
      FROM usage_events WHERE user_id = ? AND created_at >= ? GROUP BY app ORDER BY requests DESC`, u.id, since);
    // The model that actually answered (differs from the one asked for when a fallback served the request).
    const byServed = await all(`SELECT COALESCE(served_model_id, model_id) model_id, COUNT(*) requests, COALESCE(SUM(tokens_in),0) tokens_in, COALESCE(SUM(tokens_out),0) tokens_out
      FROM usage_events WHERE user_id = ? AND created_at >= ? GROUP BY 1 ORDER BY requests DESC`, u.id, since);
    const byStatus = await all('SELECT COALESCE(status, \'ok\') status, COUNT(*) requests FROM usage_events WHERE user_id = ? AND created_at >= ? GROUP BY 1', u.id, since);
    const byChat = await all(`SELECT e.chat_id, c.title, COUNT(*) requests, COALESCE(SUM(e.tokens_in),0) tokens_in, COALESCE(SUM(e.tokens_out),0) tokens_out, MAX(e.created_at) last_at
      FROM usage_events e JOIN chats c ON c.id = e.chat_id AND c.user_id = e.user_id AND c.deleted_at IS NULL
      WHERE e.user_id = ? AND e.created_at >= ? GROUP BY e.chat_id ORDER BY requests DESC LIMIT 10`, u.id, since);
    // Requests Approx made on the person's behalf around an answer (also counted above): summaries of older turns, tool planning.
    const bg = await one("SELECT SUM(source = 'context-summary') context_summaries, SUM(source = 'tool-planner') tool_planning FROM usage_events WHERE user_id = ? AND created_at >= ?", u.id, since);
    const controls = await usageControls(u.id);
    sendJson(res, 200, { ...summary, background: { context_summaries: Number(bg?.context_summaries) || 0, tool_planning: Number(bg?.tool_planning) || 0 }, by_model: byModel, tokens, daily: days, all_time_requests: totals.requests,
      periods: { today: periods.today || 0, last_7_days: periods.week || 0 }, by_source: bySource, by_served_model: byServed, by_status: byStatus,
      by_session: byChat, controls,
      cost: { available: false, note: 'Cost is not shown: Approx has no model prices and no provider billing data connected, so any figure would be a guess.' },
      credits: { available: false, note: 'No credits or promotional balance exist on this account.' },
      token_note: 'Token counts are recorded by model backends that report them; requests are always counted.' });
  });

  // Spending controls: the person's own caps on requests per day, per 7 days, and per day for Approx Bot Helpers.
  // null means no cap of their own (the plan's limits still apply). A cap stops new requests with 429 spending_limit_reached.
  r.get('/api/usage/controls', async (req, res, ctx) => sendJson(res, 200, { controls: await usageControls(requireUser(ctx).id) }));
  r.put('/api/usage/controls', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    const cap = (k) => {
      const v = b[k];
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 100000) throw bad(`${k} must be a whole number from 1 to 100000, or null`);
      return n;
    };
    const c = { daily_limit: cap('daily_limit'), weekly_limit: cap('weekly_limit'), bot_daily_limit: cap('bot_daily_limit') };
    await run(`INSERT INTO usage_controls (user_id, daily_limit, weekly_limit, bot_daily_limit, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET daily_limit = excluded.daily_limit, weekly_limit = excluded.weekly_limit, bot_daily_limit = excluded.bot_daily_limit, updated_at = excluded.updated_at`,
      u.id, c.daily_limit, c.weekly_limit, c.bot_daily_limit, now());
    await audit(u.id, u.id, 'usage.controls_changed', null, clientIp(req), c);
    sendJson(res, 200, { controls: c });
  });

  // Time and focus (Settings): when the person works with Approx — last 30 days of their own messages.
  r.get('/api/me/activity', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const tz = Math.max(-840, Math.min(840, Number(url.searchParams.get('tz')) || 0));   // minutes east of UTC
    const day = 86_400_000; const since = now() - 30 * day;
    const rows = await all("SELECT created_at FROM messages WHERE user_id = ? AND role = 'user' AND created_at >= ?", u.id, since);
    const local = rows.map((r) => r.created_at + tz * 60_000);
    const byDay = {}; const byHour = Array(24).fill(0);
    for (const t of local) { const d = new Date(t).toISOString().slice(0, 10); byDay[d] = (byDay[d] || 0) + 1; byHour[new Date(t).getUTCHours()]++; }
    const days = Array.from({ length: 30 }, (_, i) => { const d = new Date(now() + tz * 60_000 - (29 - i) * day).toISOString().slice(0, 10); return { date: d, messages: byDay[d] || 0 }; });
    let streak = 0; for (let i = days.length - 1; i >= 0 && days[i].messages > 0; i--) streak++;
    const active = days.filter((d) => d.messages > 0).length;
    const busiest = byHour.some((n) => n) ? byHour.indexOf(Math.max(...byHour)) : null;
    sendJson(res, 200, { total: rows.length, active_days: active, streak, busiest_hour: busiest, per_active_day: active ? Math.round(rows.length / active) : 0, days, hours: byHour });
  });

  // ---- Reflect (Settings): a short written reflection on the person's own conversations in a period ----
  // Root cause of the old "no themes" failures: the model ran in Low mode (384 output tokens) with a bare prompt, so
  // longer JSON answers were cut off and failed to parse. It now runs in High mode with an explicit JSON protocol, the
  // output is checked, and every reflection is saved so it can be reopened (GET), read aloud in the app and deleted.
  const SPAN = { week: 7, month: 30, year: 365 };
  const refView = (x, full = true) => ({ id: x.id, range: x.range, period_start: x.period_start, period_end: x.period_end, headline: x.headline,
    chats_considered: x.chats_considered, created_at: x.created_at, ...(full ? { paragraphs: JSON.parse(x.body), themes: JSON.parse(x.themes || '[]') } : {}) });
  async function writeReflection(u, range, ctx) {
    const end = now(); const start = end - SPAN[range] * 86_400_000;
    const chats = await all(`SELECT c.title, (SELECT substr(m.content, 1, 160) FROM messages m WHERE m.chat_id = c.id AND m.role = 'user' ORDER BY m.created_at LIMIT 1) first
      FROM chats c WHERE c.user_id = ? AND c.deleted_at IS NULL AND c.temporary = 0 AND c.updated_at >= ? ORDER BY c.updated_at DESC LIMIT 60`, u.id, start);
    if (chats.length < 2) return { empty: true, chats_considered: chats.length };
    await rateLimit(`reflect:${u.id}`, 10, 3_600_000);
    const list = chats.map((c, i) => `${i + 1}. ${c.title}${c.first && c.first !== c.title ? ` — ${c.first.replace(/\s+/g, ' ')}` : ''}`).join('\n');
    const { complete } = await import('../engine.js');
    const protocol = 'REFLECT_JSON_PROTOCOL. You write a short, warm, honest reflection for a person about their own recent conversations with Approx. ' +
      'Respond with ONLY a JSON object, no code fences: {"headline": string (one sentence, at most 16 words), "paragraphs": [2 to 4 strings, each 2 to 4 sentences, ' +
      'second person], "themes": [{"title": string (2 to 5 words), "summary": string (one sentence)}] (3 to 5 themes)}. Use ONLY what the list shows; never invent ' +
      'events, feelings or facts. Write in the language most of the conversations use.';
    let parsed = null; let text = '';
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      text = '';
      const r2 = await complete({ user: u, chat: null, source: 'reflect', requestId: ctx.requestId, history: [], skipMemoryCapture: true, requestedModel: 'auto',
        requestedMode: 'high', systemExtra: protocol, onDelta: (d) => { text += d; },
        text: `My conversations from the past ${range}:\n${list}\n\nWrite the reflection as the JSON object described.` });
      const out = String(r2.text ?? text).replace(/```(?:json)?/gi, '');
      try {
        const j = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
        const paragraphs = (Array.isArray(j.paragraphs) ? j.paragraphs : []).map((x) => String(x || '').trim().slice(0, 1200)).filter(Boolean).slice(0, 5);
        const headline = String(j.headline || '').trim().slice(0, 200);
        const themes = (Array.isArray(j.themes) ? j.themes : []).slice(0, 6).map((t) => ({ title: String(t?.title || '').slice(0, 80), summary: String(t?.summary || '').slice(0, 400) })).filter((t) => t.title);
        if (headline && paragraphs.length) parsed = { headline, paragraphs, themes };
      } catch { /* try once more, then report the failure */ }
    }
    if (!parsed) throw new HttpError(502, 'reflect_failed', 'Approx could not write a reflection right now. Try again in a minute.');
    return { ...parsed, chats_considered: chats.length, period_start: start, period_end: end };
  }
  const rangeOf = (v) => (SPAN[v] ? v : 'month');

  r.get('/api/reflections', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const rows = await all('SELECT * FROM reflections WHERE user_id = ? ORDER BY created_at DESC LIMIT 50', u.id);
    sendJson(res, 200, { reflections: rows.map((x) => refView(x, false)) });
  });
  r.post('/api/reflections', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(req);
    const range = rangeOf(b.range);
    const w = await writeReflection(u, range, ctx);
    if (w.empty) return sendJson(res, 200, { reflection: null, chats_considered: w.chats_considered, note: 'Not enough conversations in this period yet — Reflect needs at least two.' });
    const id = newId('rfl_'); const at = now();
    await run('INSERT INTO reflections (id,user_id,range,period_start,period_end,headline,body,themes,chats_considered,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      id, u.id, range, w.period_start, w.period_end, w.headline, JSON.stringify(w.paragraphs), JSON.stringify(w.themes), w.chats_considered, at);
    sendJson(res, 201, { reflection: refView(await one('SELECT * FROM reflections WHERE id = ?', id)) });
  });
  r.get('/api/reflections/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const x = await one('SELECT * FROM reflections WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!x) throw notFound('Reflection not found');
    sendJson(res, 200, { reflection: refView(x) });
  });
  r.delete('/api/reflections/:id', async (req, res, ctx, p) => {
    const u = requireUser(ctx);
    const x = await one('SELECT id FROM reflections WHERE id = ? AND user_id = ?', p.id, u.id);
    if (!x) throw notFound('Reflection not found');
    await run('DELETE FROM reflections WHERE id = ? AND user_id = ?', p.id, u.id);
    sendJson(res, 200, { ok: true });
  });
  // Older clients: themes only (now written by the same checked generator; not saved).
  r.get('/api/reflect', async (req, res, ctx, p, url) => {
    const u = requireUser(ctx);
    const range = rangeOf(url.searchParams.get('range'));
    const w = await writeReflection(u, range, ctx);
    if (w.empty) return sendJson(res, 200, { range, themes: [], chats_considered: w.chats_considered, note: 'Not enough conversations in this period yet.' });
    sendJson(res, 200, { range, themes: w.themes, chats_considered: w.chats_considered, generated_at: Date.now() });
  });

  // The person's own account activity (sign-ins, password/email changes…). No IP addresses or internal details.
  r.get('/api/account/activity', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const rows = await all("SELECT action, created_at FROM audit_logs WHERE user_id = ? AND actor IN (?, 'anonymous') ORDER BY id DESC LIMIT 50", u.id, u.id);
    const stats = await one(`SELECT (SELECT COUNT(*) FROM chats WHERE user_id = ? AND deleted_at IS NULL AND temporary = 0) chats,
      (SELECT COUNT(*) FROM messages WHERE user_id = ? AND role = 'user') messages,
      (SELECT COUNT(*) FROM projects WHERE user_id = ?) projects, (SELECT COUNT(*) FROM files WHERE user_id = ?) files`, u.id, u.id, u.id, u.id);
    sendJson(res, 200, { activity: rows, stats });
  });

  void bad;
}
