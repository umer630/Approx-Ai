// Approx Bot launch: what the Approx AI app needs to announce Approx Bot and link to its downloads.
//
// Approx Bot is a separate product. Nothing here touches its database, accounts or files: Approx AI only shows links
// that the owner configures in the server environment:
//   APPROX_BOT_LANDING_URL            external landing page (optional; without it the in-app page #/approx-bot is used)
//   APPROX_BOT_ANDROID_DOWNLOAD_URL   the APK download         APPROX_BOT_WINDOWS_DOWNLOAD_URL   the Windows installer
//   APPROX_BOT_{ANDROID,WINDOWS}_VERSION / _SIZE_BYTES / _SHA256   optional details shown next to each download
//   APPROX_BOT_ANNOUNCEMENT_ID        id of the current launch popup (change it for a future major release)
// A URL that is missing or not plain https is reported as not available: no placeholder or invented link is ever shown.
import { all, run } from '../db.js';
import { readJson, sendJson, HttpError } from '../http.js';
import { requireUser, requireRole, rateLimit } from '../security.js';

export const BOT_EVENTS = ['popup_impression', 'popup_get', 'popup_explore', 'popup_later', 'popup_close', 'nav_click', 'home_click', 'promo_get', 'promo_hide', 'landing_view', 'download_click', 'download_missing'];
const PLATFORMS = ['', 'android', 'windows'];

/** A configured link, only when it is an absolute https URL without credentials. */
export function safeUrl(raw) {
  const v = String(raw || '').trim();
  if (!v) return { url: null, problem: null };
  let u; try { u = new URL(v); } catch { return { url: null, problem: 'not a valid URL' }; }
  if (u.protocol !== 'https:') return { url: null, problem: 'must start with https://' };
  if (u.username || u.password) return { url: null, problem: 'must not contain a user name or password' };
  return { url: u.toString(), problem: null };
}
const clean = (v, re, max) => { const s = String(v || '').trim(); return s && s.length <= max && re.test(s) ? s : null; };

function download(platform, env = process.env) {
  const P = platform.toUpperCase();
  const { url, problem } = safeUrl(env[`APPROX_BOT_${P}_DOWNLOAD_URL`]);
  const size = Number(env[`APPROX_BOT_${P}_SIZE_BYTES`]);
  return {
    platform,
    available: !!url,
    url,
    version: clean(env[`APPROX_BOT_${P}_VERSION`], /^[\w.+ -]+$/, 40),
    size_bytes: Number.isFinite(size) && size > 0 ? Math.round(size) : null,
    sha256: clean(env[`APPROX_BOT_${P}_SHA256`], /^[a-f0-9]{64}$/i, 64)?.toLowerCase() || null,
    ...(problem ? { config_problem: `APPROX_BOT_${P}_DOWNLOAD_URL ${problem}` } : {}),
  };
}

export function botInfo(env = process.env) {
  const landing = safeUrl(env.APPROX_BOT_LANDING_URL);
  const announcement = clean(env.APPROX_BOT_ANNOUNCEMENT_ID, /^[\w-]{1,64}$/, 64) || 'approx-bot-coming-soon-1';
  return {
    name: 'Approx Bot',
    landing_url: landing.url,                  // null: the app opens its own page, #/approx-bot
    ...(landing.problem ? { landing_problem: `APPROX_BOT_LANDING_URL ${landing.problem}` } : {}),
    announcement: { id: announcement },
    downloads: { android: download('android', env), windows: download('windows', env) },
  };
}

const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

export function registerApproxBotRoutes(r) {
  // Public: only links the owner configured, no secrets and nothing about the person.
  r.get('/api/approx-bot', async (req, res) => {
    const info = botInfo();
    // Problems in the configuration are for administrators, not for every visitor.
    delete info.landing_problem; for (const d of Object.values(info.downloads)) delete d.config_problem;
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 200, info);
  });

  // Impressions and clicks, counted per day. Signed-in only (so the numbers are not open to anyone on the internet),
  // but the person is not recorded: only the day, the event and the platform.
  r.post('/api/approx-bot/events', async (req, res, ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(req, 4096);
    const event = String(body?.event || '');
    const platform = String(body?.platform || '');
    if (!BOT_EVENTS.includes(event)) throw new HttpError(400, 'invalid_request', `event must be one of: ${BOT_EVENTS.join(', ')}`);
    if (!PLATFORMS.includes(platform)) throw new HttpError(400, 'invalid_request', 'platform must be android, windows or empty');
    await rateLimit(`botev:${u.id}`, 60, 3600_000);
    await run(`INSERT INTO approx_bot_events (day, event, platform, count) VALUES (?, ?, ?, 1)
      ON CONFLICT(day, event, platform) DO UPDATE SET count = count + 1`, day(), event, platform);
    sendJson(res, 200, { ok: true });
  });

  // Administrators: the last 30 days of counts and whether the links are configured (problems named, values not).
  r.get('/api/admin/approx-bot', async (req, res, ctx) => {
    requireRole(ctx, 'admin', 'superadmin');
    const since = day(Date.now() - 29 * 86400_000);
    const rows = await all('SELECT day, event, platform, count FROM approx_bot_events WHERE day >= ? ORDER BY day, event, platform', since);
    const totals = {};
    for (const x of rows) { const k = x.platform ? `${x.event}:${x.platform}` : x.event; totals[k] = (totals[k] || 0) + x.count; }
    sendJson(res, 200, { config: botInfo(), since, totals, days: rows });
  });
}
