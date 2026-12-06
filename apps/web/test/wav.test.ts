import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeWav, joinChunks, sharedMsToFrame } from '../src/audio/wav.ts';

test('wav header and 24-bit samples', () => {
  const b = encodeWav([new Float32Array([0, 1, -1]), new Float32Array([0.5, 0, 0])], 48000, 24);
  const v = new DataView(b.buffer);
  assert.equal(String.fromCharCode(...b.slice(0, 4)), 'RIFF');
  assert.equal(v.getUint16(22, true), 2);
  assert.equal(v.getUint32(24, true), 48000);
  assert.equal(v.getUint16(34, true), 24);
  assert.equal(v.getUint32(40, true), 3 * 2 * 3);
  // frame 1, left = +1.0 → 8388607
  const o = 44 + 6;
  assert.equal(b[o] | (b[o + 1] << 8) | (b[o + 2] << 16), 8388607);
});

test('joinChunks concatenates', () => {
  const j = joinChunks([[new Float32Array([1, 2]), new Float32Array([3, 4])], [new Float32Array([5]), new Float32Array([6])]]);
  assert.deepEqual([...j[0]], [1, 2, 5]);
  assert.deepEqual([...j[1]], [3, 4, 6]);
});

test('sharedMsToFrame maps future shared time to frames', () => {
  assert.equal(sharedMsToFrame(1500, 1000, 48000, 48000), 72000);
});
