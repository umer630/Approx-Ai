// Admin Feature Catalogue: 12-year Tue/Fri calendar, seeded proposals, admin-only access, approval → staging tests →
// production promotion gates, dependencies, history and audit.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, asAdmin, close, db } from './helpers.js';
import { programSummary, releaseSlots } from '../src/featurecatalog.js';
after(close);

test('calendar: every Tuesday and Friday for 12 years, numbered D1…', () => {
  const s = programSummary(), slots = releaseSlots();
  assert.equal(s.start, '2026-12-15'); assert.equal(s.end, '2038-12-14');
  assert.equal(s.tuesdays + s.fridays, s.total_releases); assert.equal(slots.length, s.total_releases);
  assert.equal(s.tuesdays, 627); assert.equal(s.fridays, 626); assert.equal(s.total_releases, 1253);
  for (const x of slots) assert.ok([2, 5].includes(new Date(`${x.date}T00:00:00Z`).getUTCDay()), x.date);
  assert.deepEqual(slots.slice(0, 3).map((x) => [x.id, x.date]), [['D1', '2026-12-15'], ['D2', '2026-12-18'], ['D3', '2026-12-22']]);
});

test('admin only; ordinary users and signed-out requests are refused', async () => {
  const u = await makeUser();
  assert.equal((await req('GET', '/api/admin/features')).status, 401);
  assert.equal((await req('GET', '/api/admin/features', { token: u.token })).status, 401);
  assert.equal((await req('PATCH', '/api/admin/features/f_d1', { token: u.token, body: { approval: 'approved' } })).status, 401);
});

test('seeded proposals, search, approve → test → promote gates, dependencies, history, audit', async () => {
  const a = await asAdmin(await makeUser());
  const l = await req('GET', '/api/admin/features', { token: a.token });
  assert.equal(l.status, 200); assert.ok(l.data.total >= 183); assert.equal(l.data.counts.proposed, l.data.total);
  // The code review of 18 Dec 2026: features already in the app are marked built, new proposals added, untouched ones re-planned.
  const by = (id) => l.data.features.find((f) => f.id === id);
  assert.equal(by('f_d7').impl_status, 'done'); assert.equal(by('f_d7').approval, 'proposed');
  assert.equal(by('f_d74').impl_status, 'in_progress');
  assert.equal(by('f_r1').priority, 'critical'); assert.ok(l.data.total >= 192);
  const untouched = l.data.features.filter((f) => f.impl_status === 'not_started' && f.planned_date).map((f) => f.planned_date).sort();
  assert.equal(by('f_r1').planned_date, untouched[0]);
  assert.ok(by('f_r2').planned_date < by('f_d1').planned_date);
  assert.equal(l.data.program.total_releases, 1253);
  const d1 = l.data.features.find((f) => f.id === 'f_d1');
  assert.ok(d1.planned_date > new Date().toISOString().slice(0, 10)); assert.equal(d1.approval, 'proposed');
  const s = await req('GET', `/api/admin/features?q=${d1.release_id}`, { token: a.token });
  assert.ok(s.data.features.some((f) => f.id === 'f_d1'));
  // Promotion refused before approval and passing staging tests.
  let r = await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { promotion: 'approved_for_production' } });
  assert.equal(r.status, 400);
  r = await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { approval: 'approved', priority: 'high', release_id: 'D5' } });
  assert.equal(r.status, 200); assert.equal(r.data.feature.planned_date, releaseSlots()[4].date);
  r = await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { test_status: 'failed', test_results: 'composer overflow on 360px' } });
  assert.equal((await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { promotion: 'approved_for_production' } })).status, 400);
  await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { test_status: 'passed' } });
  r = await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { promotion: 'approved_for_production' } });
  assert.equal(r.status, 200);
  assert.equal((await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { promotion: 'released' } })).status, 400, 'not finished yet');
  // Dependency must be released first.
  const n = await req('POST', '/api/admin/features', { token: a.token, body: { name: 'Voice notes', category: 'Voice and meetings', release_id: 'd9' } });
  assert.equal(n.status, 201); assert.equal(n.data.feature.approval, 'proposed');
  assert.equal((await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { dependencies: [d1.id] } })).status, 400);
  assert.equal((await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { dependencies: ['f_nope'] } })).status, 400);
  await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { dependencies: [n.data.feature.id], impl_status: 'done' } });
  r = await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { promotion: 'released' } });
  assert.equal(r.status, 400); assert.match(r.data.error.message, /Voice notes/);
  await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { dependencies: [] } });
  r = await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { promotion: 'released', release_notes: 'Edit and re-run.' } });
  assert.equal(r.status, 200); assert.equal(r.data.feature.promotion, 'released');
  assert.ok(r.data.feature.history.length >= 6);
  assert.ok((await req('GET', '/api/admin/release-history', { token: a.token })).data.features.some((f) => f.id === d1.id));
  const cal = await req('GET', '/api/admin/release-calendar?from=4&limit=2', { token: a.token });
  assert.equal(cal.data.slots[0].id, 'D5'); assert.ok(cal.data.slots[0].features.some((f) => f.id === d1.id));
  assert.equal((await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { release_id: 'D99999' } })).status, 400);
  assert.equal((await req('PATCH', `/api/admin/features/${d1.id}`, { token: a.token, body: { priority: 'urgent' } })).status, 400);
  assert.ok(await db.one("SELECT 1 x FROM audit_logs WHERE action = 'feature.update' AND target = ?", d1.id));
});
