import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCaption, createCaptionTracker, chatLines, backoff, selectors, SELECTORS } from '../lib.mjs';

test('parseCaption splits speaker and text', () => {
  assert.deepEqual(parseCaption('Sara Khan\nAna, what is the budget?'), { speaker: 'Sara Khan', text: 'Ana, what is the budget?' });
  assert.equal(parseCaption('only one line'), null);
});

test('caption tracker sends a growing block once it is stable, then only new text', () => {
  const t = createCaptionTracker({ stableMs: 1000 });
  assert.deepEqual(t.update([{ id: 'a', speaker: 'Sara', text: 'Ana what' }], 0), []);
  assert.deepEqual(t.update([{ id: 'a', speaker: 'Sara', text: 'Ana what is the budget?' }], 500), []);
  assert.deepEqual(t.update([{ id: 'a', speaker: 'Sara', text: 'Ana what is the budget?' }], 1600), [{ speaker: 'Sara', text: 'Ana what is the budget?' }]);
  assert.deepEqual(t.update([{ id: 'a', speaker: 'Sara', text: 'Ana what is the budget?' }], 3000), []);
  t.update([{ id: 'a', speaker: 'Sara', text: 'Ana what is the budget? And the date?' }], 3100);
  assert.deepEqual(t.update([{ id: 'a', speaker: 'Sara', text: 'Ana what is the budget? And the date?' }], 4200), [{ speaker: 'Sara', text: 'And the date?' }]);
});

test('caption tracker finishes a block as soon as a newer one appears', () => {
  const t = createCaptionTracker({ stableMs: 5000 });
  t.update([{ id: 'a', speaker: 'Sara', text: 'First point.' }], 0);
  assert.deepEqual(t.update([{ id: 'a', speaker: 'Sara', text: 'First point.' }, { id: 'b', speaker: 'Omar', text: 'Second' }], 100), [{ speaker: 'Sara', text: 'First point.' }]);
});

test('chat lines, backoff and selector overrides', () => {
  assert.deepEqual(chatLines('Ana', 'Short answer.'), ['Ana: Short answer.']);
  const long = chatLines('Ana', 'One sentence here. '.repeat(60), 200);
  assert.ok(long.length > 3 && long.every((x) => x.length <= 200) && long[0].startsWith('Ana: '));
  assert.equal(backoff(0), 2000); assert.equal(backoff(10), 60000);
  assert.equal(selectors({}).inCall, SELECTORS.inCall);
  assert.equal(selectors({ MEET_SELECTORS: '{"inCall":"#x"}' }).inCall, '#x');
});
