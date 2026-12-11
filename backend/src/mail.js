// Outbound mail. 'outbox' stores messages in the database (development / until a provider is
// configured). 'smtp' sends through an SMTP server (Gmail + App Password by default) with Nodemailer.
// 'http' posts JSON to a transactional mail provider; 'brevo' uses Brevo's API.
import nodemailer from 'nodemailer';
import { run, now } from './db.js';
import { newId } from './http.js';
import { config } from './config.js';

export async function sendMail(to, subject, body) {
  return (await sendMailDetailed(to, subject, body)).status;
}

/**
 * Sends one message and returns what the provider said: { status: 'sent' | 'stored' | 'failed_…', messageId, response }.
 * 'sent' means the provider ACCEPTED the message (SMTP 250 / HTTP 2xx) — it is not proof of delivery to the inbox.
 * `response` is the provider's short reply or error text (never credentials).
 */
export async function sendMailDetailed(to, subject, body) {
  const id = newId('mail_');
  let status = 'stored'; let messageId = null; let response = null;
  if (config.mail.transport === 'smtp') {
    ({ status, messageId, response } = await sendSmtp(to, subject, body));
  } else if (config.mail.transport === 'brevo' && config.mail.httpApiKey) {
    // Brevo (free plan; can send from a single verified sender address — no domain of your own needed).
    const m = /^\s*(?:"?([^"<]*?)"?\s*)?<?([^<>\s]+@[^<>\s]+)>?\s*$/.exec(config.mail.from) || [];
    try {
      const r = await fetch(config.mail.httpEndpoint || 'https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'api-key': config.mail.httpApiKey },
        body: JSON.stringify({ sender: { email: m[2], name: (m[1] || 'Approx AI').trim() }, to: [{ email: to }], subject, textContent: body }),
        signal: AbortSignal.timeout(10_000),
      });
      status = r.ok ? 'sent' : `failed_${r.status}`;
      const j = await r.json().catch(() => null);
      messageId = j?.messageId || null; response = r.ok ? null : String(j?.message || j?.code || r.statusText || '').slice(0, 200);
    } catch (e) { status = 'failed_network'; response = e.name; }
  } else if (config.mail.transport === 'http' && config.mail.httpEndpoint && config.mail.httpApiKey) {
    try {
      const r = await fetch(config.mail.httpEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.mail.httpApiKey}` },
        body: JSON.stringify({ from: config.mail.from, to: [to], subject, text: body }),
        signal: AbortSignal.timeout(10_000),
      });
      status = r.ok ? 'sent' : `failed_${r.status}`;
      const j = await r.json().catch(() => null);
      messageId = j?.id || null; response = r.ok ? null : String(j?.message || j?.name || r.statusText || '').slice(0, 200);
    } catch (e) { status = 'failed_network'; response = e.name; }
  }
  await run('INSERT INTO mail_outbox (id,to_email,subject,body,status,created_at) VALUES (?,?,?,?,?,?)', id, to, subject, body, status, now());
  if (config.env === 'development' && status === 'stored') console.log(`[mail:outbox] to=${to} subject="${subject}"\n${body}\n`);
  return { status, messageId, response };
}

/** True when the selected transport has what it needs to actually deliver mail. */
export function mailConfigured() {
  const m = config.mail;
  if (m.transport === 'smtp') return !!(m.smtp.host && m.smtp.user && m.smtp.pass);
  if (m.transport === 'brevo') return !!m.httpApiKey;
  if (m.transport === 'http') return !!(m.httpEndpoint && m.httpApiKey);
  return false;
}

/**
 * Checks that the configured provider would accept our sign-in, WITHOUT sending any message.
 * SMTP: connects and authenticates (Nodemailer verify). HTTP providers cannot be checked without sending.
 * Returns { transport, checked, ok, code, response } — never credentials.
 */
export async function verifyMailProvider() {
  const m = config.mail;
  if (m.transport !== 'smtp') return { transport: m.transport, checked: false, ok: mailConfigured() ? null : false, code: mailConfigured() ? 'not_checkable_without_sending' : 'not_configured', response: null };
  const s = m.smtp;
  // What the server is using, described without revealing it: a Gmail App Password is exactly 16 letters.
  const [u, d] = s.user.split('@');
  const shape = { host: s.host, port: s.port, user: d ? `${u.slice(0, 1)}***@${d}` : (s.user ? '***' : null), user_source: s.userSource,
    pass_set: s.passRaw?.set ?? !!s.pass, pass_length: s.pass.length, pass_looks_like_app_password: /^[a-z]{16}$/i.test(s.pass),
    pass_had_spaces: !!s.passRaw?.had_spaces, pass_had_quotes: !!s.passRaw?.had_quotes };
  const res = await verifySmtp(s);
  return { ...res, config: shape };
}

async function verifySmtp(s) {
  if (!s.user || !s.pass) return { transport: 'smtp', checked: true, ok: false, code: 'not_configured', response: 'SMTP user or password is not set on the server' };
  const t = nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: { user: s.user, pass: s.pass },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });
  try { await t.verify(); return { transport: 'smtp', checked: true, ok: true, code: 'auth_ok', response: null }; }
  catch (e) {
    return { transport: 'smtp', checked: true, ok: false, code: String(e.responseCode || e.code || 'error').slice(0, 20),
      response: String(e.response || e.message || '').replace(/\s+/g, ' ').replace(/[^\s@]+@[^\s@]+/g, '[address]').slice(0, 200) };
  } finally { t.close(); }
}

// One short-lived connection per message (no pool): serverless instances are frozen between requests, so a
// pooled socket would be dead on the next invocation. Timeouts keep a slow SMTP server inside the function limit.
async function sendSmtp(to, subject, body) {
  const s = config.mail.smtp;
  if (!s.user || !s.pass) {
    console.error('[mail] MAIL_TRANSPORT=smtp but MAIL_SMTP_USER/APPROX_BOOTSTRAP_SUPERADMIN_EMAIL or MAIL_SMTP_PASS is not set');
    return { status: 'failed_not_configured', messageId: null, response: 'SMTP user or password is not set on the server' };
  }
  const transporter = nodemailer.createTransport({
    host: s.host, port: s.port, secure: s.secure, auth: { user: s.user, pass: s.pass },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
  });
  try {
    const info = await transporter.sendMail({ from: config.mail.from, to, subject, text: body });
    if (info.rejected?.length) return { status: 'failed_smtp_rejected', messageId: info.messageId || null, response: String(info.response || 'recipient rejected').slice(0, 200) };
    return { status: 'sent', messageId: info.messageId || null, response: String(info.response || '').slice(0, 200) };
  } catch (e) {
    // Log the SMTP code/response only — never the credentials (Nodemailer does not include them in errors).
    console.error(`[mail] SMTP send failed: ${e.code || 'error'} ${e.responseCode || ''} ${String(e.response || e.message || '').slice(0, 200)}`);
    return { status: `failed_smtp_${e.responseCode || e.code || 'error'}`.slice(0, 40), messageId: null, response: String(e.response || e.message || e.code || '').replace(/\s+/g, ' ').slice(0, 200) };
  } finally {
    transporter.close();
  }
}

/** Absolute link into the web app for emails. Production never yields localhost (see config.publicUrl). */
export function appLink(path) {
  const base = config.publicUrl || (config.env !== 'production' ? `http://localhost:${config.port}` : '');
  if (!base) throw new Error('No public URL configured for email links');
  return base + path;
}
