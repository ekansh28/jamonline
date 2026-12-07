import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPitch, noteOf } from '../src/audio/pitch.ts';

const sr = 48000;
function tone(hz: number, n = 4096, harmonics = [1, 0.5, 0.3]) {
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) harmonics.forEach((g, k) => { b[i] += 0.2 * g * Math.sin((2 * Math.PI * hz * (k + 1) * i) / sr); });
  return b;
}

test('detects guitar and bass strings within 2 cents', () => {
  for (const hz of [41.2, 82.41, 110, 196, 329.63, 440, 987.77]) {
    const p = detectPitch(tone(hz), sr);
    assert.ok(p, `no pitch at ${hz}`);
    const cents = 1200 * Math.log2(p.hz / hz);
    assert.ok(Math.abs(cents) < 2, `${hz} Hz read as ${p.hz.toFixed(2)} (${cents.toFixed(1)} cents)`);
  }
});

test('silence and noise give no pitch', () => {
  assert.equal(detectPitch(new Float32Array(4096), sr), null);
  let seed = 1;
  const noise = new Float32Array(4096).map(() => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.5);
  assert.equal(detectPitch(noise, sr), null);
});

test('note names and cents', () => {
  assert.deepEqual({ ...noteOf(440), targetHz: 0 }, { name: 'A', octave: 4, midi: 69, cents: 0, targetHz: 0 });
  assert.equal(noteOf(82.41).name, 'E');
  assert.equal(noteOf(82.41).octave, 2);
  assert.equal(noteOf(446).cents, 23);
  assert.equal(noteOf(277.18).name, 'C♯');
});

test('fast (decimated) detection stays within 3 cents at 48 and 96 kHz', async () => {
  const { detectPitchFast } = await import('../src/audio/pitch.ts');
  for (const rate of [48000, 96000]) {
    for (const hz of [41.2, 82.41, 196, 440, 987.77]) {
      const n = rate === 96000 ? 8192 : 4096;
      const b = new Float32Array(n);
      for (let i = 0; i < n; i++) b[i] = 0.2 * Math.sin((2 * Math.PI * hz * i) / rate) + 0.1 * Math.sin((4 * Math.PI * hz * i) / rate);
      const p = detectPitchFast(b, rate);
      assert.ok(p, `no pitch at ${hz} @ ${rate}`);
      const cents = 1200 * Math.log2(p.hz / hz);
      assert.ok(Math.abs(cents) < 3, `${hz} Hz @ ${rate} read as ${p.hz.toFixed(2)} (${cents.toFixed(1)} cents)`);
    }
  }
  const t = performance.now();
  const b = new Float32Array(4096).map((_, i) => Math.sin((2 * Math.PI * 82.41 * i) / 48000));
  for (let k = 0; k < 20; k++) detectPitchFast(b, 48000);
  const ms = (performance.now() - t) / 20;
  assert.ok(ms < 5, `one detection took ${ms.toFixed(1)} ms`);
});
