import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeChirp, detectOnset, StreamingDetector, summarize } from '../src/audio/onset.ts';

function noisy(n: number, seed = 1, amp = 0.02) {
  let s = seed;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; out[i] = ((s / 0x7fffffff) * 2 - 1) * amp; }
  return out;
}

test('offline detector finds chirp at exact offset in noise', () => {
  const tpl = makeChirp(48000);
  const sig = noisy(48000);
  const at = 12345;
  for (let i = 0; i < tpl.length; i++) sig[at + i] += tpl[i] * 0.5;
  const r = detectOnset(sig, tpl)!;
  assert.equal(r.index, at);
  assert.ok(r.score > 0.9);
  assert.equal(detectOnset(noisy(4800, 7), tpl), null);
});

test('streaming detector matches offline detector across block boundaries', () => {
  const tpl = makeChirp(48000);
  const sig = noisy(48000 * 2, 3);
  const at = [7000, 40000, 77777];
  for (const a of at) for (let i = 0; i < tpl.length; i++) sig[a + i] += tpl[i] * 0.3;
  const d = new StreamingDetector(tpl, 0.5, 4800);
  for (let o = 0; o < sig.length; o += 128) d.process(sig.subarray(o, Math.min(sig.length, o + 128)));
  const found = d.takeOnsets().map((x) => x.frame);
  assert.deepEqual(found, at);
});

test('summary stats', () => {
  const s = summarize([5, 1, 3, 2, 4]);
  assert.equal(s.medianMs, 3);
  assert.equal(s.minMs, 1);
  assert.equal(s.maxMs, 5);
  assert.equal(s.iqrMs, 2);
});
