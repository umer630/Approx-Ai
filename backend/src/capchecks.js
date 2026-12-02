// Last real end-to-end check per capability (stored so every serverless instance shows the same truth).
import { one, run } from './db.js';

export async function recordCheck(id, ok, detail = {}) {
  await run('INSERT INTO capability_checks (id, ok, detail, checked_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET ok = excluded.ok, detail = excluded.detail, checked_at = excluded.checked_at',
    id, ok ? 1 : 0, JSON.stringify(detail).slice(0, 4000), Date.now());
}
export async function lastCheck(id) {
  const r = await one('SELECT ok, detail, checked_at FROM capability_checks WHERE id = ?', id).catch(() => null);
  if (!r) return null;
  let detail = null; try { detail = JSON.parse(r.detail || 'null'); } catch { detail = null; }
  return { ok: !!r.ok, detail, checked_at: r.checked_at };
}
/** Claim the right to run a check (at most once per `everyMs` across all instances). */
export async function claimCheck(id, everyMs, retryFailedMs = 15 * 60_000) {
  const last = await lastCheck(id);
  const wait = last && !last.ok && last.detail?.state !== 'running' ? Math.min(everyMs, retryFailedMs) : everyMs;
  if (last && Date.now() - last.checked_at < wait) return { claimed: false, last };
  // Mark "in progress" by bumping the timestamp first, keeping the previous verdict until the new one is recorded.
  await run('INSERT INTO capability_checks (id, ok, detail, checked_at) VALUES (?,0,?,?) ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at',
    id, JSON.stringify({ state: 'running' }), Date.now());
  return { claimed: true, last };
}
/** available | error | not_verified, from the last check (fresh within maxAgeMs). */
export function statusFrom(check, maxAgeMs = 24 * 3600_000) {
  if (!check || check.detail?.state === 'running' && check.ok === false && !check.detail?.error) return { status: 'not_verified' };
  if (check.ok && Date.now() - check.checked_at < maxAgeMs) return { status: 'available', checked_at: check.checked_at };
  if (!check.ok) return { status: 'error', checked_at: check.checked_at, detail: check.detail?.message || check.detail?.error || null };
  return { status: 'not_verified', checked_at: check.checked_at };
}
