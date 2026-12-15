// Approx AI independent monitor — AWS Lambda (Node.js 22, CommonJS). Runs every few minutes from EventBridge in YOUR
// AWS account, outside Vercel, so it keeps working when Approx AI is completely down. Checks DNS, TLS, the site, the
// API health (database, migrations, AI fallback), the API itself and (optionally) Supabase Auth; e-mails the
// administrator through SNS with the registry error code, severity, time, service, evidence, probable cause and action.
// One alert per incident, severity-based reminders, one recovery e-mail after 2 clean runs. State: DynamoDB.
// It reads only public endpoints; it holds no Approx AI secrets and sends no customer data.
const dns = require('node:dns').promises, tls = require('node:tls');
const { SNSClient, PublishCommand } = require('@aws-sdk/client-sns');
const { DynamoDBClient, GetItemCommand, PutItemCommand } = require('@aws-sdk/client-dynamodb');
const { CloudWatchClient, PutMetricDataCommand } = require('@aws-sdk/client-cloudwatch');

const R = {   // excerpt of monitoring/error-registry.json (kept in sync by monitoring/aws/build.mjs --check)
  /*REGISTRY*/
};
const REMIND = { Critical: [30, 120, 360], High: [120, 1440], Medium: [1440], Low: [] };   // minutes after start; last value repeats
const env = process.env, SITE = (env.SITE || 'https://approx-ai.vercel.app').replace(/\/$/, '');
let sns, ddb, cw;

async function get(url, ms = 15000, headers = {}) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers: { 'cache-control': 'no-cache', ...headers }, signal: AbortSignal.timeout(ms) });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text: text.slice(0, 200), ms: Date.now() - t0 };
  } catch (e) { return { status: 0, error: e.name === 'TimeoutError' ? `no answer within ${ms / 1000} s` : String(e.cause?.code || e.message), ms: Date.now() - t0 }; }
}
const certDays = (host) => new Promise((ok) => {
  const s = tls.connect({ host, port: 443, servername: host, timeout: 10000 }, () => { const c = s.getPeerCertificate(); s.end(); ok({ days: Math.floor((new Date(c.valid_to) - Date.now()) / 864e5), authorized: s.authorized }); });
  s.on('error', (e) => ok({ error: e.code || e.message })); s.on('timeout', () => { s.destroy(); ok({ error: 'timeout' }); });
});

/** Run every check; returns { problems: {code: evidence}, metrics }. Exported for tests. */
async function check(io = { get, certDays, resolve: (h) => dns.resolve(h) }) {
  const host = new URL(SITE).hostname, p = {}, m = {};
  try { await io.resolve(host); } catch (e) { p['APPROX-ERR-011'] = `DNS lookup of ${host} failed (${e.code || e.message})`; return { problems: p, metrics: { up: 0 } }; }
  const c = await io.certDays(host);
  if (c.error || !c.authorized) p['APPROX-ERR-010'] = `TLS handshake problem: ${c.error || 'certificate not trusted'}`;
  else if (c.days < 14) p['APPROX-ERR-010'] = `certificate expires in ${c.days} days`;
  let h = await io.get(`${SITE}/api/health`);
  if (h.status !== 200) h = await io.get(`${SITE}/api/health`);          // one retry before calling it an outage
  m.health_ms = h.ms;
  if (h.status === 0) p['APPROX-ERR-008'] = `GET /api/health: ${h.error} (2 attempts)`;
  else if (h.status >= 500 && !h.json) p['APPROX-ERR-001'] = `GET /api/health: HTTP ${h.status} ${h.text.replace(/\s+/g, ' ').trim()}`.slice(0, 220);
  else if (h.json && h.json.database && h.json.database !== 'ok') {
    const st = h.json.database_failed_stage;
    p[st === 'migrate' || st === 'schema' ? 'APPROX-ERR-009' : 'APPROX-ERR-002'] = `database "${h.json.database}"${st ? `, failed at start-up step "${st}"` : ''}${h.json.database_error ? ` (${h.json.database_error})` : ''}`;
  } else if (h.status >= 500) p['APPROX-ERR-001'] = `GET /api/health: HTTP ${h.status} ${JSON.stringify(h.json).slice(0, 160)}`;
  if (h.status === 200 && h.json) {
    if (h.json.fallback && h.json.fallback.configured && h.json.fallback.ok === false) p['APPROX-ERR-004'] = `fallback model probe failing${h.json.fallback.error ? ` (${h.json.fallback.error})` : ''}`;
    if (h.ms > 10000) p['APPROX-ERR-005'] = `health answered in ${h.ms} ms (limit 10000 ms)`;
    const a = await io.get(`${SITE}/api/maintenance`);
    if (a.status >= 500 || a.status === 0) p['APPROX-ERR-003'] = `GET /api/maintenance: ${a.status ? `HTTP ${a.status}` : a.error} while /api/health is OK`;
  }
  if (env.SUPABASE_URL) {
    const s = await io.get(`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/health`, 10000, env.SUPABASE_KEY ? { apikey: env.SUPABASE_KEY } : {});
    if (s.status !== 200) p['APPROX-ERR-006'] = `Supabase Auth health: ${s.status ? `HTTP ${s.status}` : s.error}`;
  }
  m.up = p['APPROX-ERR-001'] || p['APPROX-ERR-002'] || p['APPROX-ERR-008'] || p['APPROX-ERR-009'] ? 0 : 1;
  return { problems: p, metrics: m };
}

const iso = (t) => new Date(t).toISOString();
const dur = (ms) => { const mn = Math.round(ms / 6e4); return `${Math.floor(mn / 60)} h ${mn % 60} min`; };
/** Decide which e-mails are due. state: {code: {since, id, sent:[...], clean}}. Pure; exported for tests. */
function decide(state, problems, now) {
  const next = {}, mails = [];
  for (const [code, ev] of Object.entries(problems)) {
    const r = R[code], s = state[code];
    if (!s) { const id = `INC-${new Date(now).toISOString().slice(0, 16).replace(/\D/g, '')}-${code.slice(-3)}`; next[code] = { since: now, id, sent: ['alert'], clean: 0, ev }; mails.push({ kind: 'alert', code, id, since: now, ev }); continue; }
    const mins = (now - s.since) / 6e4, steps = REMIND[r.severity]; let due = null;
    for (let i = 0; i < steps.length; i++) if (mins >= steps[i]) due = `r${i}`;
    if (steps.length && mins >= steps[steps.length - 1]) due = `r${steps.length - 1}-${Math.floor((mins - steps[steps.length - 1]) / steps[steps.length - 1])}`;
    const n = { ...s, clean: 0, ev };
    if (!s.sent.includes('alert')) { n.sent = [...s.sent, 'alert']; mails.push({ kind: 'alert', code, id: s.id, since: s.since, ev }); }
    else if (due && !s.sent.includes(due)) { n.sent = [...s.sent, due]; mails.push({ kind: 'reminder', code, id: s.id, since: s.since, ev }); }
    next[code] = n;
  }
  for (const [code, s] of Object.entries(state)) {
    if (problems[code]) continue;
    if ((s.clean || 0) + 1 >= 2) mails.push({ kind: 'recovered', code, id: s.id, since: s.since, ev: s.ev });
    else next[code] = { ...s, clean: (s.clean || 0) + 1 };
  }
  return { next, mails };
}
function render(x, now) {
  const r = R[x.code], head = x.kind === 'recovered' ? 'RECOVERED' : x.kind === 'reminder' ? `STILL ONGOING (${dur(now - x.since)})` : r.severity.toUpperCase();
  const subject = `[Approx AI ${head}] ${x.code} ${r.name}`.slice(0, 99);
  const lines = [`${x.code}: ${r.name}`, `Severity: ${r.severity}`, `Incident: ${x.id}`, `Affected service: ${r.service}`, `Detected: ${iso(x.since)}`,
    x.kind === 'recovered' ? `Recovered: ${iso(now)}\nOutage duration: ${dur(now - x.since)}\nCurrent status: healthy (2 consecutive clean checks)` : `Checked: ${iso(now)}`,
    `Evidence: ${x.ev}`, `Probable cause: ${r.cause}`, x.kind === 'recovered' ? null : `Recommended action: ${r.action}`,
    `Customer impact: ${r.severity === 'Critical' ? 'customers probably cannot use Approx AI' : 'part of Approx AI may not work for customers'}`,
    `Site: ${SITE}  Admin: ${SITE}/admin/incidents`, '', 'Sent by the independent Approx AI monitor (AWS Lambda). Nothing was switched off automatically.'];
  return { subject, message: lines.filter((l) => l !== null).join('\n') };
}

exports.check = check; exports.decide = decide; exports.render = render; exports.R = R;
exports.handler = async () => {
  sns ||= new SNSClient({}); ddb ||= new DynamoDBClient({}); cw ||= new CloudWatchClient({});
  const now = Date.now(), { problems, metrics } = await check();
  const it = await ddb.send(new GetItemCommand({ TableName: env.TABLE, Key: { pk: { S: 'state' } } }));
  const state = it.Item ? JSON.parse(it.Item.v.S) : {};
  const { next, mails } = decide(state, problems, now);
  for (const x of mails) {
    const { subject, message } = render(x, now);
    try { await sns.send(new PublishCommand({ TopicArn: env.TOPIC_ARN, Subject: subject, Message: message })); console.log('sent', x.kind, x.code); }
    catch (e) { console.error('publish failed', x.kind, x.code, e.name); if (x.kind === 'recovered') next[x.code] = state[x.code]; else if (next[x.code]) next[x.code].sent = next[x.code].sent.slice(0, -1); }   // retried next run
  }
  await ddb.send(new PutItemCommand({ TableName: env.TABLE, Item: { pk: { S: 'state' }, v: { S: JSON.stringify(next) } } }));
  await cw.send(new PutMetricDataCommand({ Namespace: 'ApproxAI/Monitor', MetricData: [
    { MetricName: 'Up', Value: metrics.up ?? 0, Unit: 'Count' }, { MetricName: 'Problems', Value: Object.keys(problems).length, Unit: 'Count' },
    ...(metrics.health_ms != null ? [{ MetricName: 'HealthLatency', Value: metrics.health_ms, Unit: 'Milliseconds' }] : [])] }));
  console.log(JSON.stringify({ problems, metrics, mails: mails.map((x) => `${x.kind}:${x.code}`) }));
  return { problems: Object.keys(problems), mails: mails.length };
};
