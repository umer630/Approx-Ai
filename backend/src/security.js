// Password hashing, token generation, rate limiting, auth context resolution.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { one, run, now, securityEvent } from './db.js';
import { HttpError, unauthorized, forbidden, clientIp } from './http.js';
import { config } from './config.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const dk = await scrypt(pw.normalize('NFKC'), salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${dk.toString('base64')}`;
}
export async function verifyPassword(pw, stored) {
  const [alg, N, r, p, saltB64, hashB64] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const dk = await scrypt(pw.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length,
    { N: +N, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(dk, expected);
}
// Dummy hash so login timing does not reveal whether an account exists.
let dummyHash;
export async function burnPasswordCheck(pw) { dummyHash ||= await hashPassword('dummy-password-x'); await verifyPassword(pw, dummyHash); }

export function passwordPolicy(pw) {
  if (typeof pw !== 'string') return 'Password is required';
  if (pw.length < 10) return 'Password must be at least 10 characters';
  if (pw.length > 256) return 'Password must be at most 256 characters';
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must contain letters and numbers';
  if (/^(password|1234567890|qwertyuiop)/i.test(pw)) return 'Password is too common';
  return null;
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------- rate limiting (fixed window, persisted in SQLite so restarts don't reset it) ----------
export async function rateLimit(key, limit, windowMs) {
  const t = now();
  const row = await one('SELECT count, reset_at FROM rate_buckets WHERE key = ?', key);
  if (!row || row.reset_at <= t) {
    await run('INSERT INTO rate_buckets (key,count,reset_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET count=excluded.count, reset_at=excluded.reset_at', key, 1, t + windowMs);
    return;
  }
  if (row.count >= limit) {
    const secs = Math.ceil((row.reset_at - t) / 1000);
    const wait = secs < 90 ? `${secs} seconds` : `${Math.ceil(secs / 60)} minutes`;
    throw new HttpError(429, 'rate_limited', `Too many attempts. Please try again in ${wait}.`, { retryAfter: secs, retry_after_s: secs });
  }
  await run('UPDATE rate_buckets SET count = count + 1 WHERE key = ?', key);
}

// ---------- sessions ----------
export async function createSession(userId, req, client = 'web') {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const t = now();
  const id = 'ses_' + randomToken(12);
  await run(`INSERT INTO sessions (id,user_id,token_hash,csrf_token,client,ip,user_agent,created_at,last_seen_at,expires_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`, id, userId, sha256(token), csrf, client, clientIp(req),
  String(req.headers['user-agent'] || '').slice(0, 300), t, t, t + config.auth.sessionDays * 86400_000);
  return { id, token, csrf };
}
export async function revokeSessions(userId, exceptId = null) {
  await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id IS NOT ?', now(), userId, exceptId);
}

export function sessionCookie(token, maxAgeSec) {
  const secure = config.publicUrl.startsWith('https://') ? '; Secure' : '';
  return `approx_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/**
 * Resolve the caller. Three credential types:
 *  - web cookie session   (CSRF token required for state-changing requests)
 *  - bearer session token (Android app; not ambient, so no CSRF needed)
 *  - bearer API key apx_… (developer API; scoped)
 */
export async function resolveAuth(req) {
  const authz = String(req.headers.authorization || '');
  if (authz.startsWith('Bearer ')) {
    const tok = authz.slice(7).trim();
    if (tok.startsWith('apx_')) {
      const key = await one('SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL', sha256(tok));
      if (!key) return null;
      const user = await one("SELECT * FROM users WHERE id = ? AND status = 'active'", key.user_id);
      if (!user) return null;
      await run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now(), key.id);
      return { user, kind: 'api_key', apiKey: { ...key, scopes: JSON.parse(key.scopes) } };
    }
    return await sessionFromToken(tok, 'bearer');
  }
  const cookieTok = parseCookies(req.headers.cookie).approx_session;
  if (cookieTok) return await sessionFromToken(cookieTok, 'cookie');
  return null;
}

async function sessionFromToken(token, via) {
  const s = await one('SELECT * FROM sessions WHERE token_hash = ? AND revoked_at IS NULL', sha256(token));
  if (!s || s.expires_at < now()) return null;
  const user = await one("SELECT * FROM users WHERE id = ? AND status = 'active'", s.user_id);
  if (!user) return null;
  if (now() - s.last_seen_at > 60_000) await run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', now(), s.id);
  // Sliding expiry: a session in use is renewed once less than half of its lifetime is left, so active people are
  // never signed out mid-work; an unused session still ends after SESSION_DAYS.
  const life = config.auth.sessionDays * 86400_000;
  let renewed = null;
  if (s.expires_at - now() < life / 2) {
    const exp = now() + life;
    await run('UPDATE sessions SET expires_at = ? WHERE id = ?', exp, s.id);
    s.expires_at = exp;
    if (via === 'cookie') renewed = sessionCookie(token, Math.floor(life / 1000));
  }
  return { user, kind: via === 'cookie' ? 'cookie' : 'session_bearer', session: s, renewCookie: renewed };
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/**
 * Sign-in, sign-up and sign-out are authorised by the credentials in the request body (or end the caller's own
 * session), not by the ambient session cookie — so they must not depend on that cookie's CSRF token. A browser that
 * still holds a valid cookie but lost its in-memory token (reload while /api/auth/me failed, a second tab, a stale
 * page) would otherwise be unable to sign in or out at all. They are protected against cross-site forgery (login
 * CSRF) by the browser's own origin signals instead: a cross-site Origin or Sec-Fetch-Site is refused.
 */
export function enforceSameOrigin(req) {
  if (!UNSAFE.has(req.method)) return;
  const origin = req.headers.origin;
  const site = String(req.headers['sec-fetch-site'] || '');
  const own = (() => { try { return new URL(config.publicUrl).origin; } catch { return null; } })();
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const sameHost = (o) => { try { return new URL(o).host === host; } catch { return false; } };
  if (origin && origin !== 'null' && origin !== own && !config.corsOrigins.includes(origin) && !sameHost(origin)) {
    throw forbidden('This request came from another website and was refused.', 'origin_rejected');
  }
  if (origin === 'null' || site === 'cross-site') throw forbidden('This request came from another website and was refused.', 'origin_rejected');
}
export async function enforceCsrf(req, auth) {
  if (auth?.kind !== 'cookie' || !UNSAFE.has(req.method)) return;
  const sent = String(req.headers['x-csrf-token'] || '');
  const ok = sent.length === auth.session.csrf_token.length &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(auth.session.csrf_token));
  if (!ok) {
    await securityEvent(auth.user.id, 'csrf_rejected', 'medium', clientIp(req), { path: req.url });
    throw forbidden('CSRF token missing or invalid', 'csrf_failed');
  }
}

// Route guards ------------------------------------------------------------------
export function requireUser(ctx) {
  if (!ctx.auth) throw unauthorized();
  if (ctx.auth.kind === 'api_key') throw forbidden('API keys cannot access account endpoints', 'api_key_not_allowed');
  return ctx.auth.user;
}
export function requireVerified(user) {
  if (config.auth.requireVerifiedEmailForChat && !user.email_verified) throw forbidden('Please verify your email address first', 'email_not_verified');
}
/** Admin endpoints: only a verified ADMIN SESSION (see admin.js) counts — never a client session, token or role field. */
export function requireRole(ctx, ...roles) {
  if (!ctx.admin) throw new HttpError(401, 'admin_session_required', 'Administrator sign-in required.');
  if (!roles.includes(ctx.admin.user.role)) throw forbidden('This action needs a higher administrator role', 'insufficient_role');
  return ctx.admin.user;
}
export function requireScope(ctx, scope) {
  if (!ctx.auth) throw unauthorized('Missing API key');
  if (ctx.auth.kind === 'api_key' && !ctx.auth.apiKey.scopes.includes(scope)) throw forbidden(`API key lacks scope '${scope}'`, 'insufficient_scope');
  return ctx.auth.user;
}

// Privileged API-key scopes (training worker, artifact import): only admins may hold them, and the
// owner's role is re-checked on every call so a demoted account loses the capability immediately.
export const PRIVILEGED_SCOPES = ['training:worker', 'registry:import', 'media:worker'];
export function requirePrivileged(ctx, scope) {
  // An admin session, or a scoped API key owned by an administrator (training worker / CI artifact import).
  if (ctx.admin) return ctx.admin.user;
  if (!ctx.auth) throw unauthorized('Missing credentials');
  const u = ctx.auth.user;
  if (ctx.auth.kind !== 'api_key') throw forbidden('This operation requires an administrator session or a scoped API key', 'admin_required');
  if (!['admin', 'superadmin'].includes(u.role)) throw forbidden('This operation requires an administrator', 'admin_required');
  if (!ctx.auth.apiKey.scopes.includes(scope)) throw forbidden(`API key lacks scope '${scope}'`, 'insufficient_scope');
  return u;
}
