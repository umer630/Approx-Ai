// Code screen ⋮ menu → Group by Date / Status / Folder / None.
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupSessions } from '../js/codegroup.js';

const today = new Date(2026, 11, 19, 15, 0, 0);
const at = (daysAgo) => new Date(2026, 11, 19 - daysAgo, 10, 0, 0).getTime();
const S = [
  { id: 'a', last_activity: at(0), project: { name: 'approx-web' }, st: 'running' },
  { id: 'b', last_activity: at(1), device: { name: 'Work laptop' }, st: 'idle' },
  { id: 'c', last_activity: at(3), project: { name: 'approx-web' }, st: 'waiting' },
  { id: 'd', last_activity: at(40), st: 'stopped' },
];
const ids = (g) => g.map(([k, items]) => [k, items.map((x) => x.id)]);
const stateOf = (s) => s.st;

test('None keeps one ungrouped list in server order', () => {
  assert.deepEqual(ids(groupSessions(S, 'none', stateOf, today)), [[null, ['a', 'b', 'c', 'd']]]);
});
test('Date: Today / Yesterday / Previous 7 days / Older', () => {
  assert.deepEqual(ids(groupSessions(S, 'date', stateOf, today)), [['Today', ['a']], ['Yesterday', ['b']], ['Previous 7 days', ['c']], ['Older', ['d']]]);
});
test('Status: fixed order Running, Waiting for you, Stopped, Idle', () => {
  assert.deepEqual(ids(groupSessions(S, 'status', stateOf, today)), [['Running', ['a']], ['Waiting for you', ['c']], ['Stopped', ['d']], ['Idle', ['b']]]);
});
test('Folder: repository/project, else device, "No folder" last', () => {
  assert.deepEqual(ids(groupSessions(S, 'folder', stateOf, today)), [['approx-web', ['a', 'c']], ['Work laptop', ['b']], ['No folder', ['d']]]);
});
