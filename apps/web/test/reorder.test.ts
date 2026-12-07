import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReorderBuffer } from '../src/net/reorder.ts';

function harness(maxHold = 2) {
  const out: string[] = [];
  const rb = new ReorderBuffer<number>({ decode: (s) => out.push('d' + s), lost: (s, n) => out.push(`L${s}x${n}`) }, maxHold);
  return { rb, out };
}

test('in-order packets decode immediately', () => {
  const { rb, out } = harness();
  for (const s of [5, 6, 7]) rb.push(s, s);
  assert.deepEqual(out, ['d5', 'd6', 'd7']);
});

test('swapped pair is reordered, not lost', () => {
  const { rb, out } = harness();
  rb.push(1, 1); rb.push(3, 3); rb.push(2, 2); rb.push(4, 4);
  assert.deepEqual(out, ['d1', 'd2', 'd3', 'd4']);
  assert.equal(rb.lostCount, 0);
});

test('gap is declared lost once maxHold packets wait, late arrival dropped', () => {
  const { rb, out } = harness(2);
  rb.push(1, 1); rb.push(3, 3); rb.push(4, 4);
  assert.deepEqual(out, ['d1', 'L2x1', 'd3', 'd4']);
  assert.equal(rb.push(2, 2), 'late');
  assert.equal(rb.late, 1);
  assert.ok(Math.abs(rb.lossPct() - 25) < 1e-9);
});

test('timer flush declares gap lost', () => {
  const { rb, out } = harness(5);
  rb.push(10, 10); rb.push(13, 13);
  assert.ok(rb.hasGap());
  rb.flushGap();
  assert.deepEqual(out, ['d10', 'L11x2', 'd13']);
});

test('wraps around 2^32', () => {
  const { rb, out } = harness();
  rb.push(0xffffffff, 0); rb.push(0, 0); rb.push(1, 0);
  assert.deepEqual(out, ['d4294967295', 'd0', 'd1']);
});

test('redundant copy fills a lost packet before the next one decodes', () => {
  const { rb, out } = harness(2);
  rb.push(1, 1);
  // packet 2 lost; packet 3 carries a copy of 2
  assert.equal(rb.recover(2, 2), true);
  rb.push(3, 3);
  assert.deepEqual(out, ['d1', 'd2', 'd3']);
  assert.equal(rb.lostCount, 0);
  assert.equal(rb.recovered, 1);
  assert.equal(rb.rawLossCount(), 1);
  // copies of packets already decoded or already held are ignored
  assert.equal(rb.recover(3, 3), false);
  assert.equal(rb.push(2, 2), 'late');
});

test('no recovery before the first packet', () => {
  const { rb, out } = harness(2);
  assert.equal(rb.recover(9, 9), false);
  rb.push(10, 10);
  assert.deepEqual(out, ['d10']);
});
