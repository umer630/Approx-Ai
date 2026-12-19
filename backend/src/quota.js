// Server-authoritative quota (spec §25): 100 AI requests per rolling 60 minutes,
// usage cycle renews every 2 days (cycle anchored at account creation).
import { one, run, now } from './db.js';
import { HttpError } from './http.js';
import { config } from './config.js';

export function cycleBounds(user, t = now()) {
  const len = config.quota.cycleDays * 86400_000;
  const n = Math.floor((t - user.created_at) / len);
  const start = user.created_at + n * len;
  return { start, end: start + len };
}

/** Per-client limits set by an administrator (null = platform default). */
export async function limitsFor(user) {
  const l = await one('SELECT * FROM user_limits WHERE user_id = ?', user.id);
  let models = {}; try { models = JSON.parse(l?.model_limits || '{}'); } catch { models = {}; }
  return { window: l?.window_limit ?? config.quota.windowLimit, cycle: l?.cycle_limit ?? (config.quota.cycleLimit || null), models,
    overridden: !!l };
}

export async function usageSummary(user) {
  const t = now();
  const lim = await limitsFor(user);
  const winMs = config.quota.windowMinutes * 60_000;
  const winStart = t - winMs;
  const inWindow = await one('SELECT COUNT(*) c, MIN(created_at) first FROM usage_events WHERE user_id = ? AND created_at > ?', user.id, winStart);
  const { start, end } = cycleBounds(user, t);
  const inCycle = (await one('SELECT COUNT(*) c FROM usage_events WHERE user_id = ? AND created_at >= ?', user.id, start)).c;
  return {
    window: {
      minutes: config.quota.windowMinutes,
      limit: lim.window,
      used: inWindow.c,
      remaining: Math.max(0, lim.window - inWindow.c),
      resets_at: inWindow.first ? inWindow.first + winMs : null,
    },
    cycle: {
      days: config.quota.cycleDays,
      started_at: start,
      renews_at: end,
      used: inCycle,
      limit: lim.cycle || null,
    },
    model_limits: lim.models,
    custom_limits: lim.overridden,
    // The person's own 7-day limit (Settings → Usage); limit is null when they have not set one. No plan-wide weekly
    // limit exists, so none is reported.
    weekly: await (async () => {
      const ctl = await usageControls(user.id);
      if (ctl.weekly_limit == null) return { limit: null, used: null, resets_at: null };
      const w = await one('SELECT COUNT(*) c, MIN(created_at) first FROM usage_events WHERE user_id = ? AND created_at >= ?', user.id, t - 7 * DAY);
      return { limit: ctl.weekly_limit, used: w.c, resets_at: w.first ? w.first + 7 * DAY : null };
    })(),
  };
}

// Idempotency: a client may send Idempotency-Key with a request it might retry (network drop, app restart). Every
// model call that request makes is numbered (#1, #2…); a retry with the same key makes the same numbered calls, which
// find the first attempt's usage rows and are not counted again. The binding lives only for one HTTP request.
const BOUND = new Map();
export const IDEMPOTENCY_RE = /^[\w-]{8,100}$/;
export function bindIdempotency(requestId, key) { if (requestId && key && IDEMPOTENCY_RE.test(key)) BOUND.set(requestId, { key, n: 0 }); }
export function releaseIdempotency(requestId) { BOUND.delete(requestId); }

const DAY = 86_400_000;
export async function usageControls(userId) {
  return (await one('SELECT daily_limit, weekly_limit, bot_daily_limit FROM usage_controls WHERE user_id = ?', userId)) || { daily_limit: null, weekly_limit: null, bot_daily_limit: null };
}

/** Atomically check and record one AI request. Throws 429 when over quota. Returns the usage row id. */
export async function consumeQuota(user, { source, modelId, mode, requestId, chatId = null }) {
  const b = BOUND.get(requestId);
  const idem = b ? `${b.key}#${++b.n}` : null;
  if (idem) {
    const prev = await one('SELECT id, status FROM usage_events WHERE user_id = ? AND idem_key = ?', user.id, idem);
    // A retry after a server or provider failure runs again on the row that was already counted. Any other repeat
    // (still running, finished, or stopped by the client) is refused, so a reused key can never buy free requests.
    if (prev && prev.status === 'failed') { await run("UPDATE usage_events SET status = 'started' WHERE id = ?", prev.id); return prev.id; }
    if (prev) throw new HttpError(409, 'duplicate_request', 'This request was already sent. Send it again as a new message.');
  }
  const u = await usageSummary(user);
  if (u.window.used >= u.window.limit) {
    throw new HttpError(429, 'quota_exceeded', `Quota reached: ${u.window.limit} AI requests per ${u.window.minutes} minutes.`,
      { retryAfter: Math.max(1, Math.ceil(((u.window.resets_at || now()) - now()) / 1000)), usage: u });
  }
  if (u.cycle.limit && u.cycle.used >= u.cycle.limit) {
    throw new HttpError(429, 'cycle_quota_exceeded', 'Usage cycle limit reached; it renews automatically.',
      { retryAfter: Math.ceil((u.cycle.renews_at - now()) / 1000), usage: u });
  }
  const modelLimit = u.model_limits?.[modelId];
  if (modelLimit != null) {
    const used = (await one('SELECT COUNT(*) c FROM usage_events WHERE user_id = ? AND model_id = ? AND created_at >= ?', user.id, modelId, u.cycle.started_at)).c;
    if (used >= modelLimit) {
      throw new HttpError(429, 'model_quota_exceeded', `You have used this model's limit for the current usage cycle (${modelLimit} requests).`,
        { retryAfter: Math.ceil((u.cycle.renews_at - now()) / 1000), usage: u });
    }
  }
  // The person's own spending controls (Settings → Usage).
  const ctl = await usageControls(user.id);
  if (ctl.daily_limit != null || ctl.weekly_limit != null || ctl.bot_daily_limit != null) {
    const t = now();
    const count = async (since, botOnly) => (await one(`SELECT COUNT(*) c FROM usage_events WHERE user_id = ? AND created_at >= ?${botOnly ? " AND source LIKE 'approx-bot:%'" : ''}`, user.id, since)).c;
    const startOfDay = Math.floor(t / DAY) * DAY;
    if (ctl.daily_limit != null && await count(startOfDay) >= ctl.daily_limit) {
      throw new HttpError(429, 'spending_limit_reached', `You reached your own daily limit of ${ctl.daily_limit} AI requests. Change it in Settings → Usage.`, { retryAfter: Math.ceil((startOfDay + DAY - t) / 1000) });
    }
    if (ctl.weekly_limit != null && await count(t - 7 * DAY) >= ctl.weekly_limit) {
      throw new HttpError(429, 'spending_limit_reached', `You reached your own limit of ${ctl.weekly_limit} AI requests in 7 days. Change it in Settings → Usage.`);
    }
    if (ctl.bot_daily_limit != null && String(source).startsWith('approx-bot:') && await count(startOfDay, true) >= ctl.bot_daily_limit) {
      throw new HttpError(429, 'spending_limit_reached', `Approx Bot reached the daily limit of ${ctl.bot_daily_limit} requests you set.`, { retryAfter: Math.ceil((startOfDay + DAY - t) / 1000) });
    }
  }
  const r = await run('INSERT INTO usage_events (user_id,source,model_id,mode,request_id,created_at,idem_key,chat_id,status) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING',
    user.id, source, modelId, mode, requestId, now(), idem, chatId, 'started');
  if (!r.changes && idem) return (await one('SELECT id FROM usage_events WHERE user_id = ? AND idem_key = ?', user.id, idem))?.id ?? null;
  return r.lastInsertRowid != null ? Number(r.lastInsertRowid) : null;
}

/** What actually answered: the served model (a fallback may answer), the provider's token counts, and the outcome. */
export async function recordUsageResult(id, { servedModelId, usage, status }) {
  if (id == null) return;
  const tin = Number.isFinite(usage?.prompt_tokens) && !usage?.simulated && usage?.reported !== false ? usage.prompt_tokens : null;
  const tout = Number.isFinite(usage?.completion_tokens) && !usage?.simulated && usage?.reported !== false ? usage.completion_tokens : null;
  await run('UPDATE usage_events SET served_model_id = ?, tokens_in = ?, tokens_out = ?, status = ? WHERE id = ?', servedModelId || null, tin, tout, status, id).catch(() => {});
}
