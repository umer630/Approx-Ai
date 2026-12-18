// Social content studio: drafts per platform from a real model call, checked against limits, saved as a document, never posted.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { req, makeUser, close } from './helpers.js';
import { one } from '../src/db.js';
import { checkPosts, postLength } from '../src/routes/social.js';
after(close);

test('limits: X counts links as 23, over-long drafts are flagged and never trimmed', () => {
  assert.equal(postLength('x', 'hi https://example.com/a/very/long/path/that/goes/on'), 3 + 23);
  const long = 'a'.repeat(300);
  const posts = checkPosts({ posts: [
    { platform: 'x', variant: 1, text: long, hashtags: ['launch'] },
    { platform: 'x', variant: 1, text: 'duplicate is dropped' },
    { platform: 'myspace', variant: 1, text: 'not requested' },
    { platform: 'linkedin', variant: 9, text: 'Clamped to the versions asked for', hashtags: ['#A', '#B'] },
  ] }, ['x', 'linkedin'], 2);
  assert.equal(posts.length, 2);
  assert.equal(posts[0].platform, 'x');
  assert.equal(posts[0].over_limit, true);
  assert.ok(posts[0].text.startsWith(long), 'text is kept whole');
  assert.match(posts[0].text, /#launch$/, 'hashtags are added at the end');
  assert.equal(posts[1].variant, 2);
  assert.deepEqual(checkPosts(null, ['x'], 1), []);
});

test('drafts for several platforms are saved as a document and nothing is posted', async () => {
  const u = await makeUser();
  const p = await req('GET', '/api/social/platforms', { token: u.token });
  assert.equal(p.status, 200); assert.equal(p.data.posts_for_you, false);

  assert.equal((await req('POST', '/api/social/drafts', { token: u.token, body: { topic: 'Launch of the new sidebar', platforms: ['myspace'] } })).status, 400);
  assert.equal((await req('POST', '/api/social/drafts', { token: u.token, body: { topic: 'Launch of the new sidebar', platforms: ['x'], tone: 'angry' } })).status, 400);

  const r = await req('POST', '/api/social/drafts', { token: u.token, body: { topic: 'Launch of the new Approx sidebar', platforms: ['x', 'instagram'], tone: 'friendly', language: 'roman-ur' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.posted, false);
  assert.deepEqual(r.data.posts.map((x) => x.platform), ['x', 'instagram']);
  assert.equal(r.data.posts[1].alt_text, 'Simulator alt text');
  assert.ok(r.data.doc_id);
  const d = await one('SELECT user_id, kind, content, source_type FROM documents WHERE id = ?', r.data.doc_id);
  assert.equal(d.user_id, u.id); assert.equal(d.source_type, 'social_studio');
  assert.match(d.content, /not posted anywhere/);
  assert.match(d.content, /## Instagram/);
  const usage = await one("SELECT COUNT(*) n FROM usage_events WHERE user_id = ? AND source = 'social-content'", u.id);
  assert.equal(usage.n, 1, 'one counted model request');

  // A source document of someone else is refused.
  const other = await makeUser();
  const theirs = (await req('POST', '/api/docs', { token: other.token, body: { title: 'Private', content: 'secret plan' } })).data;
  const tid = theirs.doc?.id || theirs.id;
  assert.equal((await req('POST', '/api/social/drafts', { token: u.token, body: { topic: 'Use their doc please', platforms: ['x'], source_doc_id: tid } })).status, 400);

  // save:false returns drafts without a document.
  const n = await req('POST', '/api/social/drafts', { token: u.token, body: { topic: 'Weekend offer for students', platforms: ['facebook'], save: false } });
  assert.equal(n.status, 200); assert.equal(n.data.doc_id, null);
});
