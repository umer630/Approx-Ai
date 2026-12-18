// Pure helpers for links a person adds to a message (no DOM), shared by the web app and its tests.

/** Valid source link: an absolute http(s) URL with no user name or password. */
export function sourceUrl(raw) {
  const v = String(raw || '').trim();
  let u; try { u = new URL(/^[a-z][\w+.-]*:/i.test(v) ? v : `https://${v}`); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || !u.hostname.includes('.')) return null;
  return u.toString();
}
