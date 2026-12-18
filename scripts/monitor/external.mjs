// External outage monitor runner (GitHub Actions). Usage: node external.mjs <state.json>
// Checks GET /api/health from outside (3 attempts), decides with outage-state.mjs, e-mails the administrator through the
// EMERGENCY_* SMTP secrets, and writes the new state back only when the e-mail was accepted (or none was needed).
import fs from 'node:fs';
import { classify, decide, decideSignals } from './outage-state.mjs';
import { BY_CODE } from '../../backend/src/alerttemplates.js';
import { sendSms, smsConfigured, smsRecipients, maskPhone } from '../../backend/src/sms.js';
import { findReply } from './imap-ack.mjs';

const SITE = (process.env.MONITOR_SITE || 'https://approx-ai.vercel.app').replace(/\/$/, '');
const statePath = process.argv[2] || 'monitor-state.json';
// Owner-started drill (workflow_dispatch input "drill"): the real alert path against a fake site, with its own state.
// Every e-mail says plainly that it is a drill; SMS and the GitHub signal checks are skipped.
const DRILL = process.env.MONITOR_DRILL === '1';
const DRILL_NOTE = 'THIS IS A TEST DRILL started by the owner. Approx AI itself is NOT down; the monitor was pointed at a fake address on purpose to prove that alert e-mails arrive.';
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

let state = { outage: null, signals: {} };
try { state = { signals: {}, ...JSON.parse(fs.readFileSync(statePath, 'utf8')) }; } catch { /* first run */ }
const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : '';
const at = Date.now();
// Repeat alerts until someone replies (default: every 5 min, 5 alerts in all, then one [APPROX-ESCALATION] e-mail).
const escalate = process.env.MONITOR_ESCALATE === '0' ? null : {
  everyMin: Math.max(1, Number(process.env.MONITOR_REMIND_EVERY_MIN) || 5), max: Math.min(10, Math.max(2, Number(process.env.MONITOR_REMIND_MAX) || 5)) };
const { EMERGENCY_SMTP_USER: user, EMERGENCY_SMTP_PASS: pass, EMERGENCY_ALERT_TO: to } = process.env;
if (escalate && state.outage && !state.outage.acked_at && !obs.up && user && pass) {
  try {
    if (await findReply({ user, pass, incidentId: state.outage.id, since: state.outage.since, host: process.env.MONITOR_IMAP_HOST || 'imap.gmail.com',
      port: Number(process.env.MONITOR_IMAP_PORT) || 993 })) {
      state.outage = { ...state.outage, acked_at: at };
      console.log(`::notice title=Outage acknowledged::a reply to ${state.outage.id} was found; repeat alerts stop (follow-ups and recovery e-mail continue)`);
    } else console.log(`acknowledgement: no reply to ${state.outage.id} yet`);
  } catch (e) { console.log(`::warning title=Acknowledgement check::${e.message} (repeat alerts continue)`); }
}
const { state: next, email } = decide(state, obs, at, { site: SITE, runUrl, escalate });
out('up', obs.up ? '1' : '0');

// Secondary signals through the GitHub API (read-only, GITHUB_TOKEN): failed production deployment, failing scheduled jobs.
async function gh(path) {
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, { signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
  if (!r.ok) throw new Error(`GitHub API ${path.split('?')[0]} HTTP ${r.status}`);
  return r.json();
}
const found = {};
if (!DRILL && process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY) {
  try {
    // Vercel reports each deployment as a commit status ("Vercel – approx-ai") on the production branch head.
    const branch = process.env.MONITOR_PROD_BRANCH || 'ccr-b9e70091-57vl48', ctxName = process.env.MONITOR_VERCEL_CONTEXT || 'Vercel – approx-ai';
    const st = ((await gh(`/commits/${encodeURIComponent(branch)}/status`)).statuses || []).find((x) => x.context === ctxName);
    if (st && ['failure', 'error'].includes(st.state)) found['APPROX-ERR-007'] = `"${ctxName}" is "${st.state}" on ${branch} (${st.description || 'no description'}) since ${st.updated_at}`;
    console.log(`deployment (${ctxName}): ${st ? `${st.state} — ${st.description}` : 'no status'}`);
  } catch (e) { console.log(`::warning title=Deployment check::${e.message}`); }
  for (const wf of String(process.env.MONITOR_JOB_WORKFLOWS || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    try {
      const runs = (await gh(`/actions/workflows/${encodeURIComponent(wf)}/runs?status=completed&per_page=3`)).workflow_runs || [];
      if (runs.length === 3 && runs.every((r) => r.conclusion === 'failure')) found['APPROX-ERR-013'] = `${found['APPROX-ERR-013'] ? `${found['APPROX-ERR-013']}; ` : ''}${wf}: last 3 runs failed (latest ${runs[0].html_url})`;
      console.log(`job ${wf}: ${runs.map((r) => r.conclusion).join(',') || 'no runs'}`);
    } catch (e) { console.log(`::warning title=Job check::${e.message}`); }
  }
}
const sig = decideSignals(state.signals || {}, found, at, { site: SITE, runUrl });

// ---------------------------------------------------------------- delivery (SMTP e-mail; optional one-way SMS)
let transport = null;
async function sendEmail(m) {
  if (!user || !pass || !to) {
    console.log(`::warning title=External monitor::${m.kind} e-mail (${m.code}) due but EMERGENCY_SMTP_USER / EMERGENCY_SMTP_PASS / EMERGENCY_ALERT_TO are not set`);
    return false;                                       // retried once the secrets exist
  }
  transport ||= (await import('nodemailer')).default.createTransport(process.env.MONITOR_SMTP_TEST_PORT
    ? { host: '127.0.0.1', port: Number(process.env.MONITOR_SMTP_TEST_PORT), secure: false, ignoreTLS: true, auth: { user, pass } }   // local mock SMTP for tests only
    : { host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass: pass.replace(/\s+/g, '') } });
  const list = [...to.split(','), ...(m.kind === 'escalation' ? String(process.env.EMERGENCY_ESCALATE_TO || '').split(',') : [])]
    .map((s) => s.trim()).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).slice(0, 12);
  for (let a = 1; a <= 3; a++) {
    try {
      const i = await transport.sendMail({ from: user, bcc: list, subject: DRILL ? `[DRILL - not a real outage] ${m.subject}` : m.subject, text: DRILL ? `${DRILL_NOTE}\n\n${m.text}` : m.text });
      console.log(`::notice title=${m.kind} e-mail ${m.code}::accepted by SMTP for ${list.length} recipient(s) (${i.messageId}; ${String(i.response || '').slice(0, 80)}); inbox delivery not confirmed`);
      return true;
    } catch (e) {
      console.log(`::warning title=${m.kind} e-mail::attempt ${a} failed (${e.code || e.responseCode || 'error'})`);
      if (a < 3) await new Promise((r) => setTimeout(r, a * 5000));
    }
  }
  return false;
}
async function maybeSms(m) {
  if (DRILL || m.kind === 'followup' || !BY_CODE[m.code]?.sms_default || !smsConfigured()) return;
  for (const n of smsRecipients()) {
    const r = await sendSms(n, m.sms);
    console.log(`SMS ${m.kind} ${m.code} → ${maskPhone(n)}: ${r.status}${r.messageId ? ` (${r.messageId})` : ''}${r.response ? ` ${r.response}` : ''}`);
  }
}

let commit = true;
if (email) { commit = await sendEmail(email); if (commit) await maybeSms(email); }
// A failed send keeps the outage (and its start time) but un-marks that stage, so the next run retries it. A failed
// recovery e-mail keeps the outage open, so the recovery is announced on the next clean run.
const saved = commit ? next : (email && email.kind !== 'recovered' && next.outage) ? { outage: { ...next.outage, sent: next.outage.sent.filter((s) => s !== email.stage) } } : { outage: state.outage };
saved.signals = { ...sig.signals };
for (const m of sig.emails) {
  if (await sendEmail(m)) { await maybeSms(m); continue; }
  if (m.kind === 'alert') delete saved.signals[m.code];  // not announced: treat as new next run
  else saved.signals[m.code] = state.signals[m.code];    // recovery not announced: keep it open
}
fs.writeFileSync(statePath, JSON.stringify(saved));
console.log(`state: ${JSON.stringify(saved)}`);
// Alert-channel status on EVERY run, so a green run can never be mistaken for "alerts would arrive": without the three
// EMERGENCY_* secrets an outage is detected but no e-mail can be sent (GitHub's failed-run notice is then the only alert).
const emailReady = !!(user && pass && to);
out('email_configured', emailReady ? '1' : '0');
if (!emailReady) console.log('::warning title=Alert e-mail NOT configured::Outages are detected but no alert e-mail can be sent until EMERGENCY_SMTP_USER, EMERGENCY_SMTP_PASS and EMERGENCY_ALERT_TO are set as repository secrets.');
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '### External monitor',
    `- Site: ${obs.up ? 'UP' : `DOWN (${obs.service}: ${obs.reason})`}`,
    `- Alert e-mail: ${emailReady ? 'configured (EMERGENCY_* secrets present)' : '**NOT CONFIGURED**: no alert e-mail can be sent'}`,
    `- One-way SMS: ${smsConfigured() ? 'configured' : 'off'}`,
    `- E-mail due this run: ${email ? `${email.kind} ${email.code} (${commit ? 'accepted by SMTP' : 'NOT sent'})` : 'none'}`,
    '',
  ].join('\n'));
}
if (!obs.up) { console.log(`::error title=Approx AI down::${obs.service}: ${obs.reason}${emailReady ? '' : ' (no alert e-mail: EMERGENCY_* secrets missing)'}`); process.exitCode = 1; }
