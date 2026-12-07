import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignFeed, type FeedNode } from '../src/feed.ts';

const full = { decode: true, encode: true };
const node = (id: string, joinSeq: number, o: Partial<FeedNode> = {}): FeedNode => ({ id, joinSeq, caps: full, up: null, mix: false, ...o });

function depthOf(plan: Map<string, { up: string | null }>, id: string): number {
  let d = 0;
  for (let cur = plan.get(id)!.up; cur; cur = plan.get(cur)!.up) d++;
  return d;
}

test('feed tree: oldest capable listener mixes, others fan out at most 3 per node, shallowest first', () => {
  const nodes = Array.from({ length: 13 }, (_, i) => node('L' + i, i));
  const plan = assignFeed(nodes, 3);
  assert.deepEqual(plan.get('L0'), { up: null, mix: true });
  const kids = new Map<string, number>();
  for (const [, a] of plan) if (a.up) kids.set(a.up, (kids.get(a.up) ?? 0) + 1);
  for (const n of kids.values()) assert.ok(n <= 3);
  // 1 + 3 + 9 = 13 nodes fit in depth 2
  assert.equal(Math.max(...nodes.map((n) => depthOf(plan, n.id))), 2);
  assert.equal([...plan.values()].filter((a) => a.up === null).length, 1, 'only the mix node gets the musicians directly');
});

test('feed tree: a leave re-homes only the leaver\'s children', () => {
  const nodes = Array.from({ length: 10 }, (_, i) => node('L' + i, i));
  const first = assignFeed(nodes, 3);
  const leaver = 'L1';
  const rest = nodes.filter((n) => n.id !== leaver).map((n) => ({ ...n, up: first.get(n.id)!.up, mix: first.get(n.id)!.mix }));
  const second = assignFeed(rest, 3);
  for (const n of rest) {
    if (first.get(n.id)!.up !== leaver) assert.deepEqual(second.get(n.id), first.get(n.id), n.id + ' kept its parent');
    else assert.notEqual(second.get(n.id)!.up, leaver);
  }
});

test('feed tree: mix node leaving hands over to the next capable listener; no cycles', () => {
  const nodes = [node('A', 1), node('B', 2), node('C', 3), node('D', 4)];
  const first = assignFeed(nodes, 3);
  const rest = nodes.slice(1).map((n) => ({ ...n, up: first.get(n.id)!.up, mix: first.get(n.id)!.mix }));
  const second = assignFeed(rest, 3);
  assert.equal([...second.values()].filter((a) => a.mix).length, 1);
  assert.deepEqual(second.get('B'), { up: null, mix: true });
  for (const id of ['C', 'D']) assert.ok(depthOf(second, id) >= 1 && depthOf(second, id) < 4);
});

test('feed tree: listeners without a decoder, or nobody able to encode, get the musicians directly', () => {
  const noEnc = assignFeed([node('A', 1, { caps: { decode: true, encode: false } }), node('B', 2, { caps: { decode: true, encode: false } })], 3);
  assert.deepEqual([...noEnc.values()], [{ up: null, mix: false }, { up: null, mix: false }]);
  const mixed = assignFeed([node('A', 1), node('B', 2, { caps: { decode: false, encode: false } }), node('C', 3)], 3);
  assert.deepEqual(mixed.get('B'), { up: null, mix: false });
  assert.deepEqual(mixed.get('C'), { up: 'A', mix: false });
});
