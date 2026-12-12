import fs from 'node:fs';
// Central configuration. All secrets come from the environment — never from source.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const bool = (v, d = false) => (v === undefined ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));
const int = (v, d) => (v === undefined || v === '' ? d : Number.parseInt(v, 10));

// Software versions. Model/adapter versions are NOT listed here: they come from the model registry
// (verified release artifacts) at run time — see registry.js and GET /api/status.
// One version source for every platform: backend/config/version.json (bumped by scripts/bump-version.mjs).
const V = JSON.parse(fs.readFileSync(path.resolve(here, '../config/version.json'), 'utf8'));
export const VERSIONS = Object.freeze({
  product: V.version,
  backend: V.version,
  frontend: V.version,
  api: `v1 (${V.version})`,
  apk: `${V.version} (versionCode ${V.versionCode})`,
  version_code: V.versionCode,
  // Client contract shared by web and Android: models, status/selectable, active versions come from /api/models;
  // 1.8 adds /api/sessions (Education / Approx Code / Approx Work sessions).
  // 1.9: workspaces -> sessions -> threads -> tasks (/api/workspaces, /api/work-sessions, /api/code/:pid/*) and
  //      verify-email {password, sign_in, client} (the password is set when the code is confirmed).
  // 1.14: workspace-isolated chat history, image understanding (vision routing), connectors (OAuth + custom MCP, per-chat).
  // 1.13: dynamic model registry (admin add/edit/remove), training_status / runtime_status / router_status + labels in /api/models.
  // 1.12: verify-email signs in and changes the password only with set_password: true; Lala health states.
  // 1.11: Lala 3.5 (Ollama gateway), model router state machine + fallback, /api/releases/latest, /api/integrations.
  // 1.10: devices + device jobs, scheduled tasks/runs, /api/recents, /api/session-history, artifact sharing, Co Approx runs.
  // 1.15: chat tools — body.tool (research | image | chat), progress events (status / source / tool / image), done.content + done.attachments; GET /api/image/selftest; /api/status features.status.
  api_contract: '1.15',
  min_apk_version_code: 5,
});

// Serverless (Vercel): the filesystem is read-only except an ephemeral /tmp that is not shared between
// invocations, there is no long-running process, and a function request body is capped at 4.5 MB.
// Vercel sets VERCEL=1 only while "Automatically expose System Environment Variables" is on; its functions always run
// on AWS Lambda, which sets AWS_LAMBDA_FUNCTION_NAME, so serverless mode is detected either way.
export const PRODUCTION_ORIGIN = 'https://approx-ai.vercel.app';
const isLocalUrl = (u) => /^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(u);
function resolvePublicUrl() {
  const isProd = (env.APPROX_ENV || 'production') === 'production';
  const candidates = [env.APPROX_PUBLIC_URL, env.RENDER_EXTERNAL_URL, env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '']
    .map((u) => String(u || '').trim().replace(/\/+$/, '')).filter(Boolean);
  for (const u of candidates) {
    if (!/^https?:\/\/[^/\s]+$/i.test(u)) continue;          // origin only: no path / fragment such as "/#/login"
    if (isProd && (isLocalUrl(u) || !u.startsWith('https://'))) continue;
    return u;
  }
  return isProd ? PRODUCTION_ORIGIN : '';
}

const serverless = env.APPROX_RUNTIME === 'serverless' || (env.APPROX_RUNTIME !== 'server' && !!(env.VERCEL || env.VERCEL_REGION || env.AWS_LAMBDA_FUNCTION_NAME));
const remoteDb = !!env.APPROX_DB_URL && !env.APPROX_DB_URL.startsWith('file:');

export const config = {
  env: env.APPROX_ENV || 'production',
  serverless,
  port: int(env.PORT, 8080),
  host: env.HOST || '0.0.0.0',
  // Prefer an explicit APPROX_PUBLIC_URL; otherwise auto-detect the host's injected external URL
  // (Render sets RENDER_EXTERNAL_URL) so free deployments need no manual public-URL configuration.
  // Public origin of the web app, used for links in emails (verify / reset / confirm-email). Never derived from the
  // request's Host header (that would allow host-header injection into password-reset links). Order:
  //   APPROX_PUBLIC_URL → platform-provided URL (Render / Vercel system variables) → in production: the product's
  //   production origin → in development: http://localhost:<port>. A localhost value is ignored in production.
  publicUrl: resolvePublicUrl(),
  // On serverless this directory is scratch space only (/tmp); persistent data must live in the database.
  dataDir: env.APPROX_DATA_DIR || (serverless ? '/tmp/approx-data' : path.resolve(here, '../../data')),
  webDir: path.resolve(here, '../../web'),
  buildId: env.APPROX_BUILD_ID || (env.VERCEL_GIT_COMMIT_SHA ? env.VERCEL_GIT_COMMIT_SHA.slice(0, 12) : 'local'),
  // Vercel's edge sets X-Forwarded-For itself (client-supplied values are not passed through), so it is trusted there by default.
  trustProxy: bool(env.APPROX_TRUST_PROXY, serverless),
  // CORS: explicit allow-list only (comma separated). Same-origin web app needs none.
  corsOrigins: (env.APPROX_CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),

  // Quota (spec §25): 100 AI requests per rolling 60 minutes; usage cycle renews every 2 days.
  quota: {
    windowMinutes: int(env.QUOTA_WINDOW_MINUTES, 60),
    windowLimit: int(env.QUOTA_WINDOW_LIMIT, 100),
    cycleDays: int(env.QUOTA_CYCLE_DAYS, 2),
    cycleLimit: int(env.QUOTA_CYCLE_LIMIT, 0), // 0 = no extra per-cycle cap (only window limit)
  },

  // Google Sign-In: OAuth client ID(s) from Google Cloud Console (public values, comma separated).
  // GOOGLE_JWKS_URL may only be overridden outside production (tests use a local key server).
  google: {
    clientIds: String(env.GOOGLE_CLIENT_ID || '').split(',').map((s) => s.trim()).filter(Boolean),
    jwksUrl: (env.APPROX_ENV || 'production') !== 'production' && env.GOOGLE_JWKS_URL ? env.GOOGLE_JWKS_URL : 'https://www.googleapis.com/oauth2/v3/certs',
  },

  // GitHub Sign-In: its own GitHub OAuth App (separate from the GitHub connector), callback
  // <public url>/api/auth/github/callback, scopes read:user user:email. The endpoint overrides are for tests only.
  githubSignin: {
    clientId: String(env.GITHUB_SIGNIN_CLIENT_ID || '').trim(),
    clientSecret: String(env.GITHUB_SIGNIN_CLIENT_SECRET || '').trim(),
    authorizeUrl: (env.APPROX_ENV || 'production') !== 'production' && env.GITHUB_SIGNIN_AUTHORIZE_URL ? env.GITHUB_SIGNIN_AUTHORIZE_URL : 'https://github.com/login/oauth/authorize',
    tokenUrl: (env.APPROX_ENV || 'production') !== 'production' && env.GITHUB_SIGNIN_TOKEN_URL ? env.GITHUB_SIGNIN_TOKEN_URL : 'https://github.com/login/oauth/access_token',
    apiUrl: (env.APPROX_ENV || 'production') !== 'production' && env.GITHUB_SIGNIN_API_URL ? env.GITHUB_SIGNIN_API_URL : 'https://api.github.com',
  },

  auth: {
    sessionDays: int(env.SESSION_DAYS, 14),
    maxFailedLogins: int(env.MAX_FAILED_LOGINS, 8),
    lockMinutes: int(env.LOCK_MINUTES, 15),
    requireVerifiedEmailForChat: bool(env.REQUIRE_VERIFIED_EMAIL, true),
  },

  files: {
    // Vercel rejects function request bodies over 4.5 MB before the app sees them, so cap below that there.
    maxBytes: Math.min(int(env.MAX_UPLOAD_BYTES, 10 * 1024 * 1024), serverless ? 4 * 1024 * 1024 : Infinity),
    clamdscan: env.CLAMDSCAN_PATH || '', // optional external AV
    // fs: data/uploads on a persistent disk · db: bytes in the database (needed on serverless)
    storage: ['fs', 'db'].includes(env.APPROX_FILE_STORAGE) ? env.APPROX_FILE_STORAGE : (serverless || remoteDb ? 'db' : 'fs'),
  },

  // Optional, phone-friendly first-admin setup: once THIS email address is verified (ownership proven by the
  // verification link) and no superadmin exists yet, that account is promoted to superadmin (audited, one time).
  bootstrapSuperadminEmail: (env.APPROX_BOOTSTRAP_SUPERADMIN_EMAIL || '').trim().toLowerCase(),

  mail: {
    transport: env.MAIL_TRANSPORT || 'outbox', // outbox | smtp (e.g. Gmail + App Password) | http (Resend-compatible JSON) | brevo
    // SMTP (MAIL_TRANSPORT=smtp). Defaults are Gmail's implicit-TLS endpoint. The username defaults to the
    // superadmin bootstrap address; the password (a Gmail App Password) is only ever read from the environment.
    smtp: {
      host: env.MAIL_SMTP_HOST || 'smtp.gmail.com',
      port: int(env.MAIL_SMTP_PORT, 465),
      secure: bool(env.MAIL_SMTP_SECURE, true),
      user: (env.MAIL_SMTP_USER || env.APPROX_BOOTSTRAP_SUPERADMIN_EMAIL || '').trim(),
      // Google shows App Passwords as four groups of four letters; the spaces are not part of the password.
      // Surrounding quotes pasted into the Vercel field are not part of it either.
      pass: (env.MAIL_SMTP_PASS || '').replace(/\s+/g, '').replace(/^(["'])(.*)\1$/, '$2'),
      // Non-secret facts for diagnosing a rejected sign-in (never the value itself).
      userSource: env.MAIL_SMTP_USER ? 'MAIL_SMTP_USER' : env.APPROX_BOOTSTRAP_SUPERADMIN_EMAIL ? 'APPROX_BOOTSTRAP_SUPERADMIN_EMAIL' : 'unset',
      passRaw: { set: !!env.MAIL_SMTP_PASS, had_spaces: /\s/.test(env.MAIL_SMTP_PASS || ''), had_quotes: /^\s*["'].*["']\s*$/.test(env.MAIL_SMTP_PASS || '') },
    },
    httpEndpoint: env.MAIL_HTTP_ENDPOINT || '', // e.g. a transactional mail provider API
    httpApiKey: env.MAIL_HTTP_API_KEY || '',
    // Gmail only sends as the authenticated account, so with SMTP the default sender is that account.
    from: env.MAIL_FROM || (env.MAIL_TRANSPORT === 'smtp' && (env.MAIL_SMTP_USER || env.APPROX_BOOTSTRAP_SUPERADMIN_EMAIL)
      ? `Approx AI <${(env.MAIL_SMTP_USER || env.APPROX_BOOTSTRAP_SUPERADMIN_EMAIL).trim()}>` : 'Approx AI <no-reply@approx.invalid>'),
  },

  // Supabase Auth: the authoritative identity provider (sign-up, email verification, password, reset). The URL and the
  // PUBLISHABLE key are public values; SUPABASE_SECRET_KEY (optional, server-only) is used solely to delete the auth
  // user when an account is deleted — never exposed to the web app or the APK.
  supabase: {
    // Read on use (not at import) so the values always reflect the process environment.
    get url() { return (env.SUPABASE_URL || '').trim().replace(/\/+$/, ''); },
    get publishableKey() { return (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || '').trim(); },
    get secretKey() { return (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim(); },
    // Where Supabase sends people after they click a confirmation / reset link. Must be listed under
    // Authentication → URL Configuration → Redirect URLs in the Supabase dashboard.
    get callbackUrl() { return `${config.publicUrl || `http://localhost:${int(env.PORT, 8080)}`}/?auth=callback`; },
  },

  // Dev simulator provider — NEVER a real model. Only for local development / automated tests.
  devProvider: bool(env.APPROX_DEV_PROVIDER, false),

  // Model registry: versioned, verified release artifacts produced by the training pipeline.
  //   <modelsDir>/<model-id>/versions/<x.y.z>/{adapter/, release.json, metadata.json, SHA256SUMS, …}
  //   <modelsDir>/active.json   ← which version of each model is live (shared with the inference server)
  registry: {
    // Where the live model version comes from:
    //   local     (default on a persistent server) — this backend's registry dir + active.json, shared with the
    //             inference server through a volume; imports/activations happen here.
    //   inference (default on serverless) — the inference server is the source of truth: the backend asks its
    //             /health which verified (and SHA-pinned) version it serves. Activation is done on the GPU host.
    source: ['local', 'inference'].includes(env.APPROX_REGISTRY_SOURCE) ? env.APPROX_REGISTRY_SOURCE : (serverless ? 'inference' : 'local'),
    dir: path.resolve(env.APPROX_MODELS_DIR || path.join(env.APPROX_DATA_DIR || path.resolve(here, '../../data'), 'models')),
    // off (default): a superadmin activates versions explicitly.
    // production: the newest verified release with production_ready=true is activated automatically.
    // validated: the newest verified, validated release is activated automatically (even if not production-ready).
    autoActivate: ['off', 'production', 'validated'].includes(env.APPROX_AUTO_ACTIVATE) ? env.APPROX_AUTO_ACTIVATE : 'off',
    // Smoke-test artifacts (tiny random models from the CPU test pipeline) can only ever be used outside production.
    allowSmoke: bool(env.APPROX_ALLOW_SMOKE_MODELS, false) && (env.APPROX_ENV || 'production') !== 'production',
    scanSeconds: int(env.APPROX_REGISTRY_SCAN_SECONDS, 60),
    maxArtifactBytes: int(env.APPROX_MAX_ARTIFACT_BYTES, 3 * 1024 * 1024 * 1024),
    // Optional HMAC key shared with the training pipeline: when set, releases must carry a valid SIGNATURE.
    signingKey: env.APPROX_RELEASE_SIGNING_KEY || '',
    // Optional: our inference server's admin endpoint, told to reload right after an activation.
    inferenceAdminUrl: (env.APPROX_INFERENCE_ADMIN_URL || '').replace(/\/$/, ''),
    inferenceAdminKey: env.APPROX_INFERENCE_ADMIN_KEY || '',
  },

  search: {
    endpoint: env.SEARCH_API_ENDPOINT || '', // optional web search backend
    apiKey: env.SEARCH_API_KEY || '',
  },
};

export const isProd = () => config.env === 'production';
