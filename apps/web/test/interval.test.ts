import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intervalDelaySec, intervalMs, intervalProgress } from '../src/studio/interval.ts';

test('interval length', () => { assert.equal(intervalMs(120, 4, 4), 8000); });
test('delay compensates arrival latency', () => { assert.equal(intervalDelaySec(8000, 120), 7.88); });
test('arrival slower than an interval wraps to next boundary', () => { assert.equal(intervalDelaySec(1000, 1200), 0.8); });
test('progress wraps', () => {
  assert.equal(intervalProgress(1500, 0, 1000), 0.5);
  assert.equal(intervalProgress(-250, 0, 1000), 0.75);
});
