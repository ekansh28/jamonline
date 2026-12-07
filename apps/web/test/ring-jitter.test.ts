import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ring, allocRing } from '../src/audio/ring.ts';
import { JitterController, Playout, defaultJitterConfig, hermite } from '../src/audio/jitter.ts';

test('ring write/read wraps and preserves order', () => {
  const r = new Ring(allocRing(2, 8, false));
  assert.equal(r.capacity, 8);
  const src = [Float32Array.from([1, 2, 3, 4, 5]), Float32Array.from([-1, -2, -3, -4, -5])];
  assert.equal(r.write(src, 5), 5);
  const out = [new Float32Array(3), new Float32Array(3)];
  assert.equal(r.read(out, 3), 3);
  assert.deepEqual([...out[0]], [1, 2, 3]);
  assert.equal(r.write(src, 5), 5); // wraps
  assert.equal(r.available(), 7);
  assert.equal(r.write(src, 5), 1); // only 1 slot free
  const all = [new Float32Array(8), new Float32Array(8)];
  assert.equal(r.read(all, 8), 8);
  assert.deepEqual([...all[1]], [-4, -5, -1, -2, -3, -4, -5, -1]);
});

test('ring index math survives int32 wrap', () => {
  const r = new Ring(allocRing(1, 4, false));
  r.ctrl[0] = 0x7ffffffe; r.ctrl[1] = 0x7ffffffe;
  r.write([Float32Array.from([1, 2, 3])], 3);
  assert.equal(r.available(), 3);
  const o = [new Float32Array(3)];
  r.read(o, 3);
  assert.deepEqual([...o[0]], [1, 2, 3]);
  assert.equal(r.available(), 0);
});

test('hermite interpolates exactly on a line and hits endpoints', () => {
  assert.equal(hermite(0, 1, 2, 3, 0), 1);
  assert.ok(Math.abs(hermite(0, 1, 2, 3, 0.5) - 1.5) < 1e-12);
  assert.ok(Math.abs(hermite(0, 1, 2, 3, 0.999999) - 2) < 1e-5);
});

test('jitter controller primes at target, grows on underrun, shrinks when slack persists', () => {
  const cfg = defaultJitterConfig(48000, 120);
  const jc = new JitterController(cfg, 128);
  const t0 = jc.target;
  // primes once target headroom + one packet is buffered
  assert.equal(jc.update(t0 + 119).primed, false);
  assert.equal(jc.update(t0 + 120).primed, true);
  jc.onUnderrun();
  assert.equal(jc.underruns, 1);
  assert.equal(jc.target, t0 + 120);
  assert.equal(jc.primed, false);
  // Shrinks only on evidence: 10 s of a settled level that never used its headroom.
  const high = jc.target;
  jc.update(high + 120);
  for (let i = 0; i < 375 * 5; i++) jc.update(high + (i % 2 ? 180 : 60)); // packet sawtooth
  assert.equal(jc.target, high, 'not before 10 s of evidence');
  for (let i = 0; i < 375 * 12; i++) jc.update(high + (i % 2 ? 180 : 60));
  assert.ok(jc.target < high, `target ${jc.target} should shrink below ${high} with unused headroom`);
  assert.ok(jc.target >= cfg.minTargetFrames);
});

test('jitter controller never shrinks into dips it has seen, and grows faster on clustered dropouts', () => {
  const cfg = defaultJitterConfig(48000, 240);
  const jc = new JitterController(cfg, 128);
  jc.update(jc.target + 240);
  // Level settles at the target but dips to one block of headroom every 3 s: no spare headroom, no shrinking.
  const t = jc.target;
  for (let i = 0; i < 375 * 30; i++) jc.update(i % 1125 === 0 ? 130 : t + 20);
  assert.equal(jc.target, t);
  const before = jc.target;
  jc.onUnderrun();
  jc.onUnderrun();
  assert.equal(jc.target, before + 240 + 480, 'second dropout in a row grows by two packets');
});

test('jitter controller trims hard overruns and steers ratio by fill error', () => {
  const jc = new JitterController(defaultJitterConfig(48000, 240), 128);
  jc.update(jc.target + 240);
  const a = jc.update(jc.target + 5000);
  assert.equal(a.drop, 5000 - 240);
  assert.equal(jc.overruns, 1);
  for (let i = 0; i < 500; i++) jc.update(jc.target + 200);
  assert.ok(jc.ratio > 1 && jc.ratio <= 1.002, 'should consume faster when above target');
  for (let i = 0; i < 2000; i++) jc.update(jc.target - 100);
  assert.ok(jc.ratio < 1, 'should consume slower when below target');
});

test('playout: steady stream plays without underruns; drift is absorbed', () => {
  // Producer runs 300 ppm fast relative to consumer. Over 60 s the buffer must stay bounded.
  const sr = 48000, pkt = 120;
  const ring = new Ring(allocRing(2, 16384, false));
  const cfg = defaultJitterConfig(sr, pkt);
  cfg.adaptive = false;
  const p = new Playout(ring, cfg, 128);
  const out = [new Float32Array(128), new Float32Array(128)];
  const src = [new Float32Array(pkt), new Float32Array(pkt)];
  let phase = 0;
  const producerRate = sr * (1 + 300e-6);
  let produced = 0;
  for (let b = 0; b < 375 * 60; b++) {
    const due = ((b + 1) * 128 * producerRate) / sr + cfg.initialTargetFrames;
    while (produced + pkt <= due) {
      for (let i = 0; i < pkt; i++) { const v = Math.sin(phase); phase += 0.05; src[0][i] = v; src[1][i] = v; }
      ring.write(src, pkt);
      produced += pkt;
    }
    p.render(out, 128);
  }
  assert.equal(p.jc.underruns, 0);
  assert.ok(p.buffered() < cfg.initialTargetFrames + 3 * pkt, `buffer bounded, got ${p.buffered()}`);
  assert.ok(Math.abs(p.jc.driftPpm - 300) < 120, `drift estimate ${p.jc.driftPpm.toFixed(0)} ppm ≈ 300`);
});

test('playout: a gap conceals (non-silent, decaying) and counts an underrun', () => {
  const ring = new Ring(allocRing(1, 4096, false));
  const cfg = defaultJitterConfig(48000, 128);
  const p = new Playout(ring, cfg, 128);
  const src = [new Float32Array(128).fill(0.5)];
  const out = [new Float32Array(128)];
  for (let i = 0; i < 4; i++) ring.write(src, 128);
  for (let i = 0; i < 2; i++) p.render(out, 128);
  // starve
  for (let i = 0; i < 4; i++) p.render(out, 128);
  assert.ok(p.jc.underruns >= 1);
  assert.ok(p.concealedFrames > 0);
});

test('playout trims persistent excess headroom with a crossfaded skip, no underrun', () => {
  const ring = new Ring(allocRing(1, 16384, false));
  const cfg = defaultJitterConfig(48000, 240);
  cfg.adaptive = false;
  const p = new Playout(ring, cfg, 128);
  const out = [new Float32Array(128)];
  const src = [new Float32Array(240).fill(0.25)];
  for (let i = 0; i < 20; i++) ring.write(src, 240); // 4800 frames ≫ target
  let produced = 0, consumed = 0;
  for (let b = 0; b < 375 * 2; b++) {
    consumed += 128;
    while (produced < consumed) { ring.write(src, 240); produced += 240; }
    p.render(out, 128);
  }
  assert.equal(p.jc.underruns, 0);
  assert.ok(p.skippedFrames > 0);
  assert.ok(p.buffered() < cfg.initialTargetFrames + 4 * 240, `buffer trimmed, got ${p.buffered()}`);
});
