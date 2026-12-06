import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamResampler } from '../src/audio/resample.ts';

test('resampler 44.1k→48k preserves a sine across block boundaries', () => {
  const r = new StreamResampler(44100, 48000, 1);
  const f = 1000, blocks = 50, B = 128;
  const out: number[] = [];
  const o = [new Float32Array(r.maxOut(B))];
  for (let b = 0; b < blocks; b++) {
    const x = new Float32Array(B);
    for (let i = 0; i < B; i++) x[i] = Math.sin((2 * Math.PI * f * (b * B + i)) / 44100);
    const n = r.process([x], B, o);
    for (let i = 0; i < n; i++) out.push(o[0][i]);
  }
  const expected = Math.round((blocks * B * 48000) / 44100);
  assert.ok(Math.abs(out.length - expected) <= 3, `${out.length} vs ${expected}`);
  // find phase: output sample j corresponds to input time (j - d)/48000 for a constant small delay d
  let best = Infinity;
  for (let d = 0; d <= 3; d += 0.01) {
    let err = 0;
    for (let j = 200; j < out.length - 10; j++) err = Math.max(err, Math.abs(out[j] - Math.sin((2 * Math.PI * f * (j - d)) / 48000)));
    best = Math.min(best, err);
  }
  assert.ok(best < 0.01, `max error ${best}`);
});
