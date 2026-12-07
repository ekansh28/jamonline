import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FarTracker } from '../src/studio/far.ts';

test('a musician is far only after 10 s above 40 ms, and clears below 30 ms', () => {
  const f = new FarTracker();
  f.update('a', 55, 0);
  f.update('b', 20, 0);
  assert.deepEqual(f.far(9_000), []);
  f.update('a', 52, 10_000);
  assert.deepEqual(f.far(10_000), [{ id: 'a', ms: 52 }]);
  f.update('a', 35, 11_000); // between the lines: still far
  assert.equal(f.far(11_000).length, 1);
  f.update('a', 25, 12_000);
  assert.deepEqual(f.far(12_000), []);
  f.update('a', null, 13_000);
  assert.deepEqual(f.far(30_000), []);
});
