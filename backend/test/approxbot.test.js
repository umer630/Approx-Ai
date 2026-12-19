// Approx Bot launch: public links only when real https links are configured, counted impressions and clicks with no
// person stored, an admin-only summary, and a per-account "seen" mark for the announcement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, db, close, asAdmin } from './helpers.js';
import { safeUrl, botInfo } from '../src/routes/approxbot.js';

test.after(close);

test('links: only https, no user name or password; anything else is not offered', () => {
  assert.equal(safeUrl('https://example.com/a.apk').url, 'https://example.com/a.apk');
  for (const bad of ['http://example.com/a.apk', 'javascript:alert(1)', 'https://u:p@example.com/a', 'not a url'])
    assert.equal(safeUrl(bad).url, null, bad);
  assert.equal(safeUrl('').problem, null);
});

test('missing links show as not available, never as a fake download', async () => {
  const r = await req('GET', '/api/approx-bot');
  assert.equal(r.status, 200);
  assert.equal(r.data.landing_url, null);
  for (const p of ['android', 'windows']) { assert.equal(r.data.downloads[p].available, false); assert.equal(r.data.downloads[p].url, null); }
  assert.equal(r.data.announcement.id, 'approx-bot-coming-soon-1');
});

test('configured links come back with version, size and checksum; a bad one is held back and named only to admins', () => {
  const info = botInfo({
    APPROX_BOT_LANDING_URL: 'https://bot.example.com/',
    APPROX_BOT_ANDROID_DOWNLOAD_URL: 'https://dl.example.com/approx-bot-1.2.0.apk', APPROX_BOT_ANDROID_VERSION: '1.2.0',
    APPROX_BOT_ANDROID_SIZE_BYTES: '24117248', APPROX_BOT_ANDROID_SHA256: 'A'.repeat(64),
    APPROX_BOT_WINDOWS_DOWNLOAD_URL: 'http://dl.example.com/setup.exe', APPROX_BOT_ANNOUNCEMENT_ID: 'approx-bot-2',
  });
  assert.equal(info.landing_url, 'https://bot.example.com/');
  assert.deepEqual([info.downloads.android.available, info.downloads.android.version, info.downloads.android.size_bytes], [true, '1.2.0', 24117248]);
  assert.equal(info.downloads.android.sha256, 'a'.repeat(64));
  assert.equal(info.downloads.windows.available, false);
  assert.match(info.downloads.windows.config_problem, /https/);
  assert.equal(info.announcement.id, 'approx-bot-2');
});

test('events: signed-in only, checked names, counted per day without any user id', async () => {
  const u = await makeUser();
  assert.equal((await req('POST', '/api/approx-bot/events', { body: { event: 'popup_impression' } })).status, 401);
  assert.equal((await req('POST', '/api/approx-bot/events', { token: u.token, body: { event: 'steal_data' } })).status, 400);
  assert.equal((await req('POST', '/api/approx-bot/events', { token: u.token, body: { event: 'download_click', platform: 'ios' } })).status, 400);
  for (let i = 0; i < 3; i++) assert.equal((await req('POST', '/api/approx-bot/events', { token: u.token, body: { event: 'popup_impression' } })).status, 200);
  assert.equal((await req('POST', '/api/approx-bot/events', { token: u.token, body: { event: 'download_click', platform: 'android' } })).status, 200);
  const rows = await db.all('SELECT * FROM approx_bot_events');
  assert.deepEqual(Object.keys(rows[0]).sort(), ['count', 'day', 'event', 'platform']);
  assert.equal(rows.find((x) => x.event === 'popup_impression').count, 3);
});

test('the summary is for administrators only', async () => {
  const u = await makeUser();
  assert.equal((await req('GET', '/api/admin/approx-bot', { token: u.token })).status, 401);
  const a = await asAdmin(await makeUser());
  const r = await req('GET', '/api/admin/approx-bot', { token: a.token });
  assert.equal(r.status, 200);
  assert.ok(r.data.totals.popup_impression >= 3);
});

test('the announcement is marked seen per account, and only a plain id is accepted', async () => {
  const u = await makeUser();
  const ok = await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { approx_bot_seen: 'approx-bot-launch-1' } } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.settings.prefs.approx_bot_seen, 'approx-bot-launch-1');
  assert.equal((await req('PATCH', '/api/settings', { token: u.token, body: { prefs: { approx_bot_seen: '<script>' } } })).status, 400);
});
