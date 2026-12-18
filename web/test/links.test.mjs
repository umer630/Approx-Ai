import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceUrl } from '../js/links.js';

test('source links: https, http and bare domains are accepted; anything else is refused', () => {
  assert.equal(sourceUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(sourceUrl('http://example.org'), 'http://example.org/');
  assert.equal(sourceUrl('  example.com/page '), 'https://example.com/page');
  for (const bad of ['', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://x.com', 'https://user:pw@example.com', 'localhost', 'not a url']) assert.equal(sourceUrl(bad), null, bad);
});
