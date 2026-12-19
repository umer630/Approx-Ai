// Usage banner / ring: built only from /api/usage, the real limit closest to running out, named as it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { usageHeadline, bannerText, resetText } from '../js/usagehead.js';

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const base = { window: { minutes: 60, limit: 100, used: 10, resets_at: NOW + 30 * 60_000 }, cycle: { days: 2, limit: null, used: 10, renews_at: NOW + 86_400_000 }, weekly: { limit: null, used: null, resets_at: null } };

test('no limit at all → nothing shown', () => {
  assert.equal(usageHeadline(null), null);
  assert.equal(usageHeadline({ window: { limit: 0 }, cycle: {}, weekly: {} }), null);
});
test('only the hourly plan limit exists → it is named "hourly limit", never "weekly"', () => {
  const t = usageHeadline(base);
  assert.equal(t.kind, 'window'); assert.equal(t.name, 'hourly limit'); assert.equal(t.pct, 10);
  assert.equal(bannerText(base, 75, NOW), null, 'below 75 % → no banner');
  const hi = { ...base, window: { ...base.window, used: 80 } };
  assert.equal(bannerText(hi, 75, NOW), "You've used 80% of your hourly limit, resets in 30 min");
});
test('the person\'s own weekly limit wins when it is closer to full', () => {
  const u = { ...base, weekly: { limit: 50, used: 45, resets_at: NOW + 3 * 3_600_000 } };
  const t = usageHeadline(u); assert.equal(t.kind, 'weekly'); assert.equal(t.pct, 90);
  assert.equal(bannerText(u, 75, NOW), "You've used 90% of your weekly limit, resets in 3 h");
});
test('full limit and cycle limit wording', () => {
  const u = { ...base, cycle: { days: 2, limit: 200, used: 200, renews_at: NOW + 10 * 60_000 } };
  assert.equal(usageHeadline(u).kind, 'cycle');
  assert.equal(bannerText(u, 75, NOW), "You've reached your 2-day usage limit, resets in 10 min");
  assert.equal(usageHeadline({ ...base, window: { ...base.window, used: 500 } }).pct, 100, 'capped at 100');
});
test('resetText', () => {
  assert.equal(resetText(null), '');
  assert.equal(resetText(NOW - 1, NOW), 'resets now');
  assert.match(resetText(NOW + 3 * 86_400_000, NOW), /^resets /);
});
