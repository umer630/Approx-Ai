// One-way SMS alerts for the emergency alert system. Outbound only: no inbound webhooks, no replies, no commands.
//
// Off unless configured. Provider: Twilio Programmable Messaging (REST, HTTP Basic auth). Configuration lives in
// environment variables only (never in the database or the frontend):
//   SMS_PROVIDER=twilio
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN          — from the Twilio console (secret: the auth token)
//   TWILIO_FROM  or  TWILIO_MESSAGING_SERVICE_SID   — the sending number / alphanumeric sender, or a messaging service
//   ALERT_SMS_TO                                    — comma-separated E.164 numbers of administrators (+923001234567)
// "Accepted" means Twilio accepted the message (HTTP 201 + a message SID). It is not handset delivery.

let fetchImpl = (...a) => fetch(...a);
/** Tests only: replace the HTTP client. */
export function __setSmsFetch(f) { fetchImpl = f || ((...a) => fetch(...a)); }

const E164 = /^\+[1-9]\d{7,14}$/;
export function smsRecipients(env = process.env) {
  return String(env.ALERT_SMS_TO || '').split(',').map((s) => s.trim()).filter((s) => E164.test(s)).slice(0, 12);
}
export function smsConfigured(env = process.env) {
  return env.SMS_PROVIDER === 'twilio' && !!env.TWILIO_ACCOUNT_SID && !!env.TWILIO_AUTH_TOKEN
    && !!(env.TWILIO_FROM || env.TWILIO_MESSAGING_SERVICE_SID) && smsRecipients(env).length > 0;
}
/** Masked number for logs and the admin page: +92•••••4567. */
export const maskPhone = (n) => String(n).replace(/^(\+\d{2})\d+(\d{4})$/, '$1•••••$2');

/** Send one SMS. Returns { status: 'sent'|'failed_http'|'failed_error'|'not_configured', messageId?, response? }. */
export async function sendSms(to, text, env = process.env) {
  if (!smsConfigured(env)) return { status: 'not_configured' };
  if (!E164.test(to)) return { status: 'failed_error', response: 'invalid number' };
  const body = new URLSearchParams({ To: to, Body: String(text).slice(0, 320) });
  if (env.TWILIO_MESSAGING_SERVICE_SID) body.set('MessagingServiceSid', env.TWILIO_MESSAGING_SERVICE_SID);
  else body.set('From', env.TWILIO_FROM);
  try {
    const r = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messages.json`, {
      method: 'POST', body, signal: AbortSignal.timeout(10_000),
      headers: { authorization: 'Basic ' + Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 201 && j.sid) return { status: 'sent', messageId: j.sid, response: `accepted (${j.status || 'queued'})` };
    return { status: 'failed_http', response: `HTTP ${r.status}${j.code ? ` code ${j.code}` : ''}${j.message ? `: ${String(j.message).slice(0, 160)}` : ''}` };
  } catch (e) {
    return { status: 'failed_error', response: String(e?.message || e).slice(0, 160) };
  }
}
