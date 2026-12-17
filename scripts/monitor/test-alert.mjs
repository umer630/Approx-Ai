// One TEST alert through the real EMERGENCY_* SMTP secrets (manual workflow run with test_alert=true).
// Sends exactly one e-mail marked TEST, checks that the read-only acknowledgement login works, touches no outage state.
import fs from 'node:fs';
import { renderEmail } from '../../backend/src/alerttemplates.js';
import { findReply } from './imap-ack.mjs';

const { EMERGENCY_SMTP_USER: user, EMERGENCY_SMTP_PASS: pass, EMERGENCY_ALERT_TO: to } = process.env;
const summary = (lines) => process.env.GITHUB_STEP_SUMMARY && fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${['### Test alert', ...lines].join('\n')}\n`);
const missing = ['EMERGENCY_SMTP_USER', 'EMERGENCY_SMTP_PASS', 'EMERGENCY_ALERT_TO'].filter((k) => !process.env[k]);
if (missing.length) {
  console.log(`::error title=Test alert not sent::missing secret(s): ${missing.join(', ')}`);
  summary([`- NOT SENT: missing ${missing.join(', ')}`]); process.exit(1);
}
const list = to.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12);
const at = Date.now();
const m = renderEmail('APPROX-ERR-001', 'test', { at, startedAt: at, incidentId: `INC-TEST-${new Date(at).toISOString().slice(0, 16).replace(/\D/g, '')}`,
  source: `Approx AI external monitor (GitHub Actions)${process.env.GITHUB_RUN_ID ? ` — ${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : ''}` });
const nodemailer = (await import('nodemailer')).default;
const transport = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass: pass.replace(/\s+/g, '') } });
let sent = false;
try {
  const i = await transport.sendMail({ from: user, bcc: list, subject: `[Approx AI TEST] ${m.subject}`, text: `${m.text}\n\n— Approx AI external monitor (GitHub Actions)` });
  sent = true;
  console.log(`::notice title=Test alert accepted::SMTP accepted the test e-mail for ${list.length} recipient(s) (${String(i.response || '').slice(0, 80)}). Check the alert inbox, including Spam.`);
} catch (e) {
  console.log(`::error title=Test alert NOT sent::${e.code || ''} ${e.responseCode || ''} ${String(e.response || e.message).slice(0, 160)}`);
}
// Acknowledgement path: same login, read-only search for a subject nobody uses (finds nothing, changes nothing).
let imap = 'not checked';
try { await findReply({ user, pass, incidentId: 'INC-TEST-0000-ACKCHECK', since: at }); imap = 'login OK (read-only)'; }
catch (e) { imap = `FAILED: ${e.message}`; console.log(`::warning title=Acknowledgement login::${e.message}. Repeat alerts will still be sent, but a reply cannot stop them.`); }
summary([`- SMTP (sender ${user.replace(/^(.).*(@.*)$/, '$1***$2')}): ${sent ? 'accepted' : '**FAILED**'}`, `- Recipients: ${list.length}`, `- Acknowledgement inbox check: ${imap}`, '']);
if (!sent) process.exit(1);
