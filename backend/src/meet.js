// Google Meet REST API v2 client (official, supported API — not the Meet Media API, which Google shuts down on
// 2027-01-15, and never DOM scraping or hidden endpoints). Server side only; the access token comes from the person's
// own connected Google account (connectors.js, refreshed automatically) and is never sent to the browser.
//
// What the REST API provides: meeting spaces, conference records (a meeting that happened / is happening),
// participants, recordings and transcripts with their entries (transcript entries become available after Meet has
// generated the transcript, i.e. after the meeting or transcription ends). It does NOT provide live audio, and no
// supported Google API lets a third-party bot join a meeting as a participant that listens and speaks.
import { HttpError } from './http.js';
import { connectorAccessToken } from './connectors.js';

const API = () => (process.env.MEET_API_URL || 'https://meet.googleapis.com/v2').replace(/\/$/, '');
const CODE_RE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;

/** Validates a Google Meet link or meeting code. → { code, url } or throws 400. */
export function parseMeetLink(input) {
  const raw = String(input || '').trim();
  let code = null;
  if (CODE_RE.test(raw.toLowerCase())) code = raw.toLowerCase();
  else {
    let u; try { u = new URL(raw.includes('://') ? raw : `https://${raw}`); } catch { u = null; }
    if (u && u.hostname === 'meet.google.com' && (u.protocol === 'https:' || u.protocol === 'http:')) {
      const seg = u.pathname.replace(/^\/+|\/+$/g, '').split('/')[0]?.toLowerCase();
      if (CODE_RE.test(seg || '')) code = seg;
    }
  }
  if (!code) throw new HttpError(400, 'invalid_meet_link', 'Enter a Google Meet link like https://meet.google.com/abc-defg-hij.');
  return { code, url: `https://meet.google.com/${code}` };
}

async function call(userId, path, { params } = {}) {
  const token = await connectorAccessToken(userId, 'google-meet');
  const u = new URL(`${API()}/${path.replace(/^\//, '')}`);
  for (const [k, v] of Object.entries(params || {})) if (v != null) u.searchParams.set(k, v);
  let r;
  try { r = await fetch(u, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) }); }
  catch { throw new HttpError(503, 'meet_unreachable', 'Could not reach Google Meet.'); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new HttpError(401, 'connector_reauth_required', 'Google refused the connection. Reconnect your Google account.');
  if (r.status === 403 && /SERVICE_DISABLED|has not been used in project|is disabled/i.test(JSON.stringify(j.error || {}))) {
    const proj = /project[s/ ]+(\d{6,20})/.exec(String(j.error?.message || ''))?.[1];
    throw new HttpError(503, 'meet_api_disabled', `The Google Meet REST API is turned off in the Google Cloud project${proj ? ` ${proj}` : ''} that Approx's Google sign-in uses. An administrator must enable "Google Meet REST API" there (APIs & Services → Library), wait a few minutes, then try again. Opening meetings in Google Meet works without it.`);
  }
  if (r.status === 403) throw new HttpError(403, 'meet_forbidden', `Google Meet did not allow access${j.error?.message ? `: ${String(j.error.message).slice(0, 200)}` : ''}. Only meetings your account organised (or can see in its Workspace) are available.`);
  if (r.status === 404) throw new HttpError(404, 'meet_not_found', 'Google Meet has no such meeting for this account.');
  if (!r.ok) throw new HttpError(502, 'meet_error', `Google Meet returned HTTP ${r.status}.`);
  return j;
}
async function listAll(userId, path, key, { params = {}, max = 500 } = {}) {
  const out = []; let pageToken;
  do {
    const j = await call(userId, path, { params: { ...params, pageSize: 100, pageToken } });
    out.push(...(j[key] || []));
    pageToken = j.nextPageToken;
  } while (pageToken && out.length < max);
  return out.slice(0, max);
}

/** Cheap authenticated check: can this account call the Meet API? */
export async function testConnection(userId) { const j = await call(userId, 'conferenceRecords', { params: { pageSize: 1 } }); return { ok: true, conference_records_visible: (j.conferenceRecords || []).length }; }

export async function getSpace(userId, code) { return call(userId, `spaces/${encodeURIComponent(code)}`); }

/** The most recent conference record of a meeting code (null when the meeting has not happened yet). */
export async function latestConference(userId, code) {
  const j = await call(userId, 'conferenceRecords', { params: { filter: `space.meeting_code = "${code}"`, pageSize: 10 } });
  const recs = (j.conferenceRecords || []).sort((a, b) => String(b.startTime).localeCompare(String(a.startTime)));
  return recs[0] || null;
}
const personName = (p) => p.signedinUser?.displayName || p.anonymousUser?.displayName || p.phoneUser?.displayName || 'Participant';
export async function participants(userId, record) {
  return (await listAll(userId, `${record}/participants`, 'participants', { max: 300 })).map((p) => ({ name: p.name, display_name: personName(p),
    kind: p.signedinUser ? 'signed_in' : p.anonymousUser ? 'anonymous' : p.phoneUser ? 'phone' : 'unknown', earliest_start: p.earliestStartTime || null, latest_end: p.latestEndTime || null }));
}
export async function transcripts(userId, record) { return listAll(userId, `${record}/transcripts`, 'transcripts', { max: 20 }); }
export async function recordings(userId, record) { return listAll(userId, `${record}/recordings`, 'recordings', { max: 20 }); }
export async function transcriptEntries(userId, transcript, max = 2000) { return listAll(userId, `${transcript}/entries`, 'transcriptEntries', { max }); }
