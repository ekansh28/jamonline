import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepHold, HOLD_MS, HOLD_FALL_DB_S } from '../src/studio/meter-hold.ts';

const mem = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
const { recallStrip, rememberStrip, recallMaster, rememberMaster } = await import('../src/studio/mix-memory.ts');

test('peak hold sits for HOLD_MS, then falls at HOLD_FALL_DB_S, never below the live level', () => {
  let [h, at] = stepHold(-Infinity, 0, -6, 0, 16);
  assert.equal(h, -6);
  [h, at] = stepHold(h, at, -30, HOLD_MS - 1, 16);
  assert.equal(h, -6, 'still held');
  [h, at] = stepHold(h, at, -30, HOLD_MS + 500, 500);
  assert.equal(h, -6 - HOLD_FALL_DB_S / 2);
  [h, at] = stepHold(h, at, -30, HOLD_MS + 5000, 5000);
  assert.equal(h, -30, 'stops at the live level');
  [h, at] = stepHold(h, at, -3, HOLD_MS + 5001, 1);
  assert.deepEqual([h, at], [-3, HOLD_MS + 5001], 'a louder peak raises it at once');
});

test('mix memory keeps fader and pan per name (case-insensitive) and the master level', () => {
  assert.equal(recallStrip('Bob'), null);
  rememberStrip('Bob', { db: -6, pan: -0.3 });
  assert.deepEqual(recallStrip(' bob '), { db: -6, pan: -0.3 });
  rememberStrip('Bob', { db: 0, pan: 0 });
  assert.equal(recallStrip('Bob'), null, 'back to default forgets the entry');
  rememberMaster(-2);
  assert.equal(recallMaster(), -2);
  mem.set('jam.mix.v1', '{broken');
  assert.equal(recallMaster(), 0, 'bad storage falls back to defaults');
});

test('low power: on/off are explicit, auto follows the device', async () => {
  const { isLowPower } = await import('../src/studio/prefs.ts');
  const desk = { hardwareConcurrency: 8, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150' };
  const phone = { hardwareConcurrency: 8, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Chrome/150' };
  const old = { hardwareConcurrency: 4, userAgent: desk.userAgent };
  assert.equal(isLowPower({ lowPower: 'auto' }, desk), false);
  assert.equal(isLowPower({ lowPower: 'auto' }, phone), true);
  assert.equal(isLowPower({ lowPower: 'auto' }, old), true);
  assert.equal(isLowPower({ lowPower: 'off' }, phone), false);
  assert.equal(isLowPower({ lowPower: 'on' }, desk), true);
});
