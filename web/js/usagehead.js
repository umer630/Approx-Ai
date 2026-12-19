// Usage banner and usage ring (reference Settings / home screens). Pure: built only from GET /api/usage, which reports
// the real plan limits (backend/src/quota.js usageSummary). It picks the real limit closest to running out and names it
// as it is — the hourly plan limit, the usage-cycle limit, or the person's own 7-day limit. Nothing is estimated.

const pctOf = (used, limit) => (limit > 0 && Number.isFinite(used) ? Math.min(100, Math.round((used / limit) * 100)) : null);

export function usageHeadline(u) {
  if (!u) return null;
  const out = [];
  const w = u.window;
  if (w && w.limit > 0) {
    const hours = w.minutes % 60 === 0 ? w.minutes / 60 : null;
    out.push({ kind: 'window', name: hours === 1 ? 'hourly limit' : hours ? `${hours}-hour limit` : `${w.minutes}-minute limit`,
      used: w.used, limit: w.limit, pct: pctOf(w.used, w.limit), resets_at: w.resets_at });
  }
  const c = u.cycle;
  if (c && c.limit > 0) out.push({ kind: 'cycle', name: `${c.days}-day usage limit`, used: c.used, limit: c.limit, pct: pctOf(c.used, c.limit), resets_at: c.renews_at });
  const k = u.weekly;
  if (k && k.limit > 0) out.push({ kind: 'weekly', name: 'weekly limit', used: k.used, limit: k.limit, pct: pctOf(k.used, k.limit), resets_at: k.resets_at });
  if (!out.length) return null;
  // Highest percentage first; on a tie the longer limit (weekly > cycle > window) because it lasts longer.
  const rank = { weekly: 3, cycle: 2, window: 1 };
  out.sort((a, b) => (b.pct - a.pct) || (rank[b.kind] - rank[a.kind]));
  return out[0];
}

export function resetText(at, now = Date.now()) {
  if (!at) return '';
  const ms = at - now;
  if (ms <= 0) return 'resets now';
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `resets in ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `resets in ${h} h`;
  const d = new Date(at);
  return `resets ${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`;
}

/** Banner text, or null when usage is below the threshold. */
export function bannerText(u, threshold = 75, now = Date.now()) {
  const top = usageHeadline(u);
  if (!top || top.pct == null || top.pct < threshold) return null;
  const r = resetText(top.resets_at, now);
  return top.pct >= 100 ? `You've reached your ${top.name}${r ? `, ${r}` : ''}` : `You've used ${top.pct}% of your ${top.name}${r ? `, ${r}` : ''}`;
}
