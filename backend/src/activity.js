// Live Activity & Token Usage Monitor — the shared event system for every kind of task (chat turns, research, files,
// image / video generation, connector tools, agent preparation, agent workflows, meeting summaries).
// Each real step of a task is one row in activity_events (persistent history, ordered by seq) and, while a client is
// listening, one `activity` stream event. Labels are short, safe descriptions of what the server is doing right now —
// never model reasoning, prompts, credentials or tokens. Token usage is recorded only as the provider reported it.
import { one, all, run, now } from './db.js';
import { newId } from './http.js';

/** Activity types and their default safe labels (the UI shows these names). */
export const ACTIVITY_TYPES = {
  thinking: 'Thinking', reasoning: 'Reasoning', searching_web: 'Searching the Web', opening_source: 'Opening Source',
  reading_source: 'Reading Source', analyzing: 'Analyzing Information', reading_files: 'Reading Files', inspecting_code: 'Inspecting Code',
  writing_code: 'Writing Code', running_tests: 'Running Tests', calculating: 'Calculating', scientific_analysis: 'Scientific Analysis',
  generating_image: 'Generating Image', generating_video: 'Generating Video', processing_voice: 'Processing Voice', connecting_tool: 'Connecting Tool',
  verifying: 'Verifying Results', completing: 'Completing Task', responding: 'Preparing Response', preparing_agent: 'Preparing Agent',
  waiting_approval: 'Waiting for Approval', meeting: 'Meeting Assistant',
};
const SAFE_KEYS = new Set(['files', 'file_count', 'sources', 'site', 'url', 'title', 'tool', 'connector', 'count', 'stage', 'agent', 'test', 'score', 'passed', 'result', 'pages', 'step', 'of', 'meeting', 'tags', 'category']);
const REDACT = /(AIza|sk-|tvly-|ghp_|xox[abp]-|ya29\.)[\w.-]{6,}/g;
function safeMeta(meta = {}) {
  const out = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (!SAFE_KEYS.has(k) || v == null) continue;
    if (typeof v === 'string') out[k] = v.replace(REDACT, '[redacted]').slice(0, 300);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.slice(0, 12).map((x) => (typeof x === 'string' ? x.replace(REDACT, '[redacted]').slice(0, 300) : typeof x === 'object' && x ? safeMeta(x) : x));
    else if (typeof v === 'object') out[k] = safeMeta(v);
  }
  return out;
}

/**
 * Normalises provider usage. Returns null when the provider did not report usage (the UI then says "Usage unavailable").
 * Accepts OpenAI-style {prompt_tokens, completion_tokens, total_tokens, prompt_tokens_details.cached_tokens} and
 * Ollama-style counts (already mapped by the provider adapter).
 */
export function normalizeUsage(u, { provider = null, model = null, durationMs = null } = {}) {
  if (!u || u.reported === false || u.simulated) return null;
  const input = Number(u.prompt_tokens ?? u.input_tokens); const output = Number(u.completion_tokens ?? u.output_tokens);
  if (!Number.isFinite(input) || !Number.isFinite(output) || (input === 0 && output === 0)) return null;
  const cached = Number(u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens);
  return { input_tokens: input, output_tokens: output, total_tokens: Number.isFinite(Number(u.total_tokens)) ? Number(u.total_tokens) : input + output,
    ...(Number.isFinite(cached) && cached > 0 ? { cached_tokens: cached } : {}), provider, model, duration_ms: durationMs, source: 'provider' };
}
/** Sums several provider-reported usages (e.g. tool planning + answer). null if none was reported. */
export function sumUsage(list) {
  const got = list.filter(Boolean);
  if (!got.length) return null;
  const s = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  for (const u of got) { s.input_tokens += u.input_tokens; s.output_tokens += u.output_tokens; s.total_tokens += u.total_tokens; if (u.cached_tokens) s.cached_tokens = (s.cached_tokens || 0) + u.cached_tokens; }
  return { ...s, provider: got.at(-1).provider, model: got.at(-1).model, duration_ms: got.reduce((n, u) => n + (u.duration_ms || 0), 0) || null, source: 'provider', parts: got.length };
}

/**
 * A task's activity recorder.  const act = activity({ userId, taskId, conversationId, agentId, emit })
 *   const step = await act.start('searching_web', 'Searching the web', { count: 3 })
 *   await act.end(step, 'completed', { sources: [...] })        // or act.fail(step, 'reason')
 * Starting a step does not end the previous one automatically unless `exclusive` is set (parallel steps are allowed).
 */
export function activity({ userId, taskId, conversationId = null, agentId = null, emit = null }) {
  let seq = 0; const open = new Map(); let context = null;
  const send = (row) => { try { emit?.('activity', view(row)); } catch { /* client gone */ } };
  const api = {
    taskId,
    /** What the task is about ({ category, tags }): stored on its first step, so live and saved timelines show it. */
    setContext(c) { context = c ? { category: c.category, tags: c.tags } : null; },
    async start(type, label, meta = {}, { provider = null, model = null } = {}) {
      if (seq === 0 && context) meta = { ...context, ...meta };
      const row = { id: newId('act_'), task_id: taskId, seq: ++seq, user_id: userId, conversation_id: conversationId, agent_id: agentId,
        activity_type: ACTIVITY_TYPES[type] ? type : 'thinking', activity_label: String(label || ACTIVITY_TYPES[type] || 'Working').slice(0, 120),
        status: 'running', started_at: now(), completed_at: null, duration_ms: null, provider, model, token_usage: null, safe_metadata: safeMeta(meta), error: null };
      open.set(row.id, row);
      await run(`INSERT INTO activity_events (id,task_id,seq,user_id,conversation_id,agent_id,activity_type,activity_label,status,started_at,provider,model,safe_metadata)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, row.id, taskId, row.seq, userId, conversationId, agentId, row.activity_type, row.activity_label, 'running', row.started_at,
      provider, model, JSON.stringify(row.safe_metadata)).catch(() => {});
      send(row);
      return row.id;
    },
    async end(id, status = 'completed', meta = {}, { usage = null, error = null, label = null, provider, model } = {}) {
      const row = open.get(id); if (!row) return;
      open.delete(id);
      Object.assign(row, { status, completed_at: now(), error: error ? String(error).replace(REDACT, '[redacted]').slice(0, 300) : null,
        safe_metadata: { ...row.safe_metadata, ...safeMeta(meta) }, token_usage: usage || null, ...(label ? { activity_label: String(label).slice(0, 120) } : {}),
        ...(provider !== undefined ? { provider } : {}), ...(model !== undefined ? { model } : {}) });
      row.duration_ms = row.completed_at - row.started_at;
      await run('UPDATE activity_events SET status = ?, completed_at = ?, duration_ms = ?, safe_metadata = ?, token_usage = ?, error = ?, activity_label = ?, provider = ?, model = ? WHERE id = ?',
        row.status, row.completed_at, row.duration_ms, JSON.stringify(row.safe_metadata), row.token_usage ? JSON.stringify(row.token_usage) : null, row.error,
        row.activity_label, row.provider, row.model, id).catch(() => {});
      send(row);
    },
    fail(id, error, meta) { return api.end(id, 'failed', meta, { error }); },
    /** Ends every still-open step (task finished, failed or was cancelled). */
    async closeAll(status = 'completed', error = null) { for (const id of [...open.keys()]) await api.end(id, status, {}, { error }); },
    isOpen: (id) => open.has(id),
  };
  return api;
}

export function view(r) {
  const parse = (x, d) => { if (x == null) return d; if (typeof x !== 'string') return x; try { return JSON.parse(x); } catch { return d; } };
  return { id: r.id, task_id: r.task_id, seq: r.seq, conversation_id: r.conversation_id || null, agent_id: r.agent_id || null, activity_type: r.activity_type,
    activity_label: r.activity_label, status: r.status, started_at: r.started_at, completed_at: r.completed_at || null, duration_ms: r.duration_ms ?? null,
    provider: r.provider || null, model: r.model || null, token_usage: parse(r.token_usage, null), safe_metadata: parse(r.safe_metadata, {}), error: r.error || null };
}

export async function taskActivity(userId, taskId, afterSeq = 0) {
  return (await all('SELECT * FROM activity_events WHERE user_id = ? AND task_id = ? AND seq > ? ORDER BY seq', userId, taskId, afterSeq)).map(view);
}
export async function recentActivity(userId, { since = 0, limit = 100 } = {}) {
  return (await all('SELECT * FROM activity_events WHERE user_id = ? AND (started_at > ? OR completed_at > ?) ORDER BY started_at DESC, seq DESC LIMIT ?', userId, since, since, limit)).map(view);
}
export async function hasRunning(userId, taskId) { return !!(await one("SELECT 1 x FROM activity_events WHERE user_id = ? AND task_id = ? AND status = 'running'", userId, taskId)); }

/** Neutral, user-facing provider label (vendor names are never shown). */
export function providerLabel(model) {
  const fam = String(model?.family || model?.id || '').toLowerCase();
  if (/lala|ollama/.test(fam)) return 'Approx Local';
  if (/gaga/.test(fam)) return 'Approx Cloud';
  if (/fab/.test(fam)) return 'Approx FAB';
  return 'Approx Inference';
}

/**
 * Maps the existing progress events of a turn (status / source / tool) onto activity steps, so every pipeline that
 * already reports real progress feeds the monitor without changes. Returns a function (event, data) plus flush().
 * Writes are queued so the stored order always matches the order of events.
 */
export function bridge(act) {
  let q = Promise.resolve();
  const steps = {}; const sources = new Map(); const tools = new Map();
  const startOnce = async (key, type, label, meta) => { if (!steps[key] || !act.isOpen(steps[key])) steps[key] = await act.start(type, label, meta); return steps[key]; };
  const endKey = async (key, status = 'completed', meta = {}, opts = {}) => { if (steps[key] && act.isOpen(steps[key])) await act.end(steps[key], status, meta, opts); };
  const handle = async (event, d = {}) => {
    if (event === 'status') {
      const st = d.stage;
      if (st === 'searching') return startOnce('search', 'searching_web', 'Searching the web');
      if (st === 'found') return endKey('search', 'completed', { count: d.count }, { label: d.label });
      if (st === 'reading') return startOnce('read', 'reading_source', d.label?.replace(/^Opening/, 'Reading') || 'Reading sources');
      if (st === 'tools') return startOnce('tools', 'connecting_tool', d.label || 'Connecting tools');
      if (st === 'writing') {
        await endKey('read'); await endKey('tools');
        return startOnce('respond', 'analyzing', d.label || 'Preparing your response');
      }
      if (st === 'image') return startOnce('image', 'generating_image', d.label || 'Generating image');
      if (st === 'video') return startOnce('video', 'generating_video', d.label || 'Generating video');
      if (st === 'complete') { await endKey('search'); await endKey('read'); return endKey('respond', 'completed', { pages: d.pages_read }); }
      return null;
    }
    if (event === 'source') {
      const key = d.request_url || d.url;
      if (d.state === 'opening') { sources.set(key, await act.start('opening_source', `Opening ${d.site || 'source'}`, { site: d.site, url: d.url, title: d.title })); return null; }
      const id = sources.get(key); if (!id) return null;
      return d.state === 'read' ? act.end(id, 'completed', { url: d.url, title: d.title, site: d.site }, { label: `Read ${d.site || 'source'}` })
        : act.fail(id, d.error || 'Could not open this page', { url: d.url, site: d.site });
    }
    if (event === 'tool') {
      if (d.state === 'running') { tools.set(d.id, await act.start('connecting_tool', d.label || `Running ${d.tool}`, { tool: d.tool, connector: d.connector })); return null; }
      const id = tools.get(d.id);
      if (!id) { const x = await act.start('connecting_tool', d.label || 'Connector', { tool: d.tool, connector: d.connector }); return act.end(x, d.state === 'completed' ? 'completed' : 'failed', {}, { error: d.state === 'failed' ? d.label : null }); }
      return act.end(id, d.state === 'completed' ? 'completed' : 'failed', {}, { error: d.state === 'failed' ? d.label : null, label: d.label });
    }
    if (event === 'image') return endKey('image', 'completed', { file_count: 1 });
    if (event === 'video') return endKey('video', 'completed', { result: 'Video job started' }, { label: 'Video generation started' });
    return null;
  };
  const fn = (event, data) => { q = q.then(() => handle(event, data)).catch(() => {}); return q; };
  fn.flush = () => q;
  fn.steps = steps;
  fn.queue = (f) => { q = q.then(f).catch(() => {}); return q; };
  return fn;
}
