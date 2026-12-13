// External outage monitor runner (GitHub Actions). Usage: node external.mjs <state.json>
// Checks GET /api/health from outside (3 attempts), decides with outage-state.mjs, e-mails the administrator through the
// EMERGENCY_* SMTP secrets, and writes the new state back only when the e-mail was accepted (or none was needed).
import fs from 'node:fs';
import { classify, decide } from './outage-state.mjs';

const SITE = (process.env.MONITOR_SITE || 'https://approx-ai.vercel.app').replace(/\/$/, '');
const statePath = process.argv[2] || 'monitor-state.json';
const out = (k, v) => process.env.GITHUB_OUTPUT && fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);

async function probe() {
  try {
    const r = await fetch(`${SITE}/api/health`, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(20_000) });
    let body = null; try { body = await r.json(); } catch { body = null; }
    return { http: r.status, body };
  } catch (e) { return { http: 0, body: null, error: e.name === 'TimeoutError' ? 'timeout after 20 s' : (e.cause?.code || e.message) }; }
}

let obs;
for (let i = 1; i <= 3; i++) {
  obs = classify(await probe());
  console.log(`attempt ${i}: ${obs.up ? 'up' : `DOWN — ${obs.service}: ${obs.reason}`}`);
  if (obs.up || i === 3) break;
  await new Promise((r) => setTimeout(r, i * 15_000));
}

let state = { outage: null };
try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { /* first run */ }
const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : '';
const { state: next, email } = decide(state, obs, Date.now(), { site: SITE, runUrl });
out('up', obs.up ? '1' : '0');

let commit = true;
if (email) {
  const { EMERGENCY_SMTP_USER: user, EMERGENCY_SMTP_PASS: pass, EMERGENCY_ALERT_TO: to } = process.env;
  if (!user || !pass || !to) {
    console.log(`::warning title=External monitor::${email.kind} e-mail due but EMERGENCY_SMTP_USER / EMERGENCY_SMTP_PASS / EMERGENCY_ALERT_TO are not set`);
    commit = false;                                       // retried once the secrets exist
  } else {
    const nm = (await import('nodemailer')).default;
    const t = nm.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass: pass.replace(/\s+/g, '') } });
    const list = to.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12);
    let sent = false;
    for (let a = 1; a <= 3 && !sent; a++) {
      try {
        const i = await t.sendMail({ from: user, bcc: list, subject: email.subject, text: email.text });
        console.log(`::notice title=${email.kind} e-mail::accepted by SMTP for ${list.length} recipient(s) (${i.messageId}); inbox delivery not confirmed`);
        sent = true;
      } catch (e) {
        console.log(`::warning title=${email.kind} e-mail::attempt ${a} failed (${e.code || e.responseCode || 'error'})`);
        if (a < 3) await new Promise((r) => setTimeout(r, a * 5000));
      }
    }
    commit = sent;
  }
}
// A failed send keeps the outage (and its start time) but un-marks that stage, so the next run retries it. A failed
// recovery e-mail keeps the outage open, so the recovery is announced on the next clean run.
const saved = commit ? next : (email && email.kind !== 'recovered' && next.outage) ? { outage: { ...next.outage, sent: next.outage.sent.filter((s) => s !== email.stage) } } : state;
fs.writeFileSync(statePath, JSON.stringify(saved));
console.log(`state: ${JSON.stringify(saved)}`);
if (!obs.up) { console.log(`::error title=Approx AI down::${obs.service}: ${obs.reason}`); process.exitCode = 1; }
