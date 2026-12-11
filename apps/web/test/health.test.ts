import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnose, type HealthInput } from '../src/studio/health.ts';

const p = (o: Partial<HealthInput>): HealthInput => ({ name: 'Sam', est: 20, netMs: 10, bufferMs: 5, lossPct: 0, concealedPct: 0, relayed: false, ...o });

test('all tight gives one green line', () => {
  assert.deepEqual(diagnose([p({ est: 18 }), p({ name: 'Ana', est: 24 })], 5).map((i) => [i.tone, i.text]), [['ok', 'Tight: everyone is within 24 ms.']]);
});
test('names the biggest cause of delay', () => {
  assert.match(diagnose([p({ est: 45, netMs: 8, bufferMs: 30 })], 7)[0].text, /^Sam is 45 ms behind. Biggest part: an unsteady connection, often Wi-Fi/);
  assert.match(diagnose([p({ est: 60, netMs: 45, bufferMs: 8 })], 7)[0].text, /distance on the network \(45 ms\)/);
  assert.match(diagnose([p({ est: 60, netMs: 45, relayed: true })], 7)[0].text, /through a relay/);
  assert.match(diagnose([p({ est: 40, netMs: 5, bufferMs: 5 })], 30)[0].text, /your audio output \(30 ms/);
  assert.equal(diagnose([p({ est: 60 })], 5)[0].tone, 'bad');
  assert.equal(diagnose([p({ est: 40 })], 5)[0].tone, 'warn');
});
test('dropouts come first, worst first', () => {
  const out = diagnose([p({ name: 'A', est: 70 }), p({ name: 'B', lossPct: 3 })], 5);
  assert.deepEqual(out.map((i) => i.name), ['B', 'A']);
  assert.match(out[0].text, /B's audio is dropping out \(3\.0% lost\)/);
});
test('while measuring, says so only if nothing else is known', () => {
  assert.equal(diagnose([p({ est: null })], 5)[0].tone, 'wait');
  assert.deepEqual(diagnose([p({ est: null }), p({ name: 'B', est: 45 })], 5).map((i) => i.name), ['B']);
  assert.deepEqual(diagnose([], 5), []);
});

test('network delay: the round trip bounds a skewed one-way reading', async () => {
  const { netDelayMs } = await import('../src/studio/health.ts');
  assert.equal(netDelayMs(250, 6), 6); // clocks skewed by a lopsided route to the server
  assert.equal(netDelayMs(-40, 6), 0);
  assert.equal(netDelayMs(4, 6), 4);
  assert.equal(netDelayMs(null, 30), 15);
  assert.equal(netDelayMs(12, null), 12);
  assert.equal(netDelayMs(null, null), null);
});
