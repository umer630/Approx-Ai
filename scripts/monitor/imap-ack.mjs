// Acknowledgement check for the external monitor: has anyone REPLIED to the outage alert?
// Read-only IMAP (EXAMINE, never STORE/EXPUNGE): logs in with the same Gmail app password the alerts are sent with,
// searches INBOX for a message whose subject carries the incident ID and that is a reply (has an In-Reply-To header).
// Opening an e-mail cannot be detected reliably (images blocked, Gmail proxy), so a reply is the "seen" signal.
import tls from 'node:tls';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const imapDate = (t) => { const d = new Date(t); return `${d.getUTCDate()}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`; };
const q = (s) => `"${String(s).replace(/[\\"]/g, (c) => `\\${c}`)}"`;

/** Resolves true when a reply to the incident exists, false when none; rejects on connection or login failure. */
export function findReply({ user, pass, incidentId, since, host = 'imap.gmail.com', port = 993, timeoutMs = 20_000, connectOpts = {} }) {
  if (!/^INC-[0-9A-Z-]{4,40}$/.test(String(incidentId))) return Promise.reject(new Error('bad incident id'));
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port, servername: host, ...connectOpts });
    const cmds = [
      `LOGIN ${q(user)} ${q(String(pass).replace(/\s+/g, ''))}`,
      'EXAMINE INBOX',
      `SEARCH SINCE ${imapDate(since - 86_400_000)} SUBJECT ${q(incidentId)} HEADER In-Reply-To ""`,
      'LOGOUT',
    ];
    let buf = '', step = -1, found = null, done = false;
    const finish = (err, v) => { if (done) return; done = true; clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve(v); };
    const timer = setTimeout(() => finish(new Error('IMAP timeout')), timeoutMs);
    const next = () => { step += 1; if (step < cmds.length) sock.write(`a${step} ${cmds[step]}\r\n`); };
    sock.setEncoding('utf8');
    sock.on('error', (e) => finish(e));
    sock.on('close', () => finish(found === null ? new Error('IMAP closed early') : null, found));
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (step === -1 && line.startsWith('* OK')) { next(); continue; }
        if (/^\* SEARCH\b/.test(line)) found = line.replace(/^\* SEARCH/, '').trim().split(/\s+/).filter(Boolean).length > 0;
        const m = line.match(/^a(\d+) (OK|NO|BAD)\b/);
        if (!m || Number(m[1]) !== step) continue;
        if (m[2] !== 'OK' && step < 3) return finish(new Error(`IMAP ${['login', 'open inbox', 'search'][step]} refused`));
        if (step === 3) return finish(null, !!found);
        next();
      }
    });
  });
}
