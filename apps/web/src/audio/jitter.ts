// Adaptive jitter buffer + drift-compensating playout. Pure logic, no DOM.
// Runs inside the playout AudioWorklet; unit-tested in Node.

import { Ring } from './ring.ts';

export interface JitterConfig {
  sampleRate: number;
  packetFrames: number;   // frames per network packet (e.g. 120 for 2.5 ms @ 48k)
  minTargetFrames: number;
  maxTargetFrames: number;
  initialTargetFrames: number;
  adaptive: boolean;
  /** Max resampling deviation in ppm used for drift correction. 2000 ppm ≈ 3.5 cents, inaudible as a transient. */
  maxPpm: number;
}

export function defaultJitterConfig(sampleRate: number, packetFrames: number, quantum = 128): JitterConfig {
  // target = minimum headroom at block start: one render quantum must always be available.
  const min = quantum + 8;
  return {
    sampleRate,
    packetFrames,
    minTargetFrames: min,
    maxTargetFrames: Math.round(sampleRate * 0.25),
    initialTargetFrames: quantum + packetFrames,
    adaptive: true,
    maxPpm: 2000,
  };
}

/** Catmull-Rom (4-point Hermite) interpolation between x0 and x1 at t∈[0,1). */
export function hermite(xm1: number, x0: number, x1: number, x2: number, t: number): number {
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

export interface JitterAction { primed: boolean; ratio: number; drop: number }

/**
 * Target semantics: `target` is the desired *minimum* buffered level (safety headroom) seen at block
 * starts, not the mean. Arrivals are bursty (packets, and OS audio callbacks that render several
 * quanta back-to-back), so steering on the mean would hold a pointless extra half-burst of latency;
 * steering on the low envelope keeps exactly the headroom needed to ride out the observed jitter.
 */
export class JitterController {
  cfg: JitterConfig;
  target: number;
  primed = false;
  /** Low envelope of the buffered level: snaps down instantly, relaxes upward slowly. */
  low = 0;
  ratio = 1;
  driftPpm = 0;          // slow average of applied correction ≈ clock drift between sender and receiver
  underruns = 0;
  overruns = 0;           // hard drops because buffer grew far past target
  /** Unused headroom (lowest level minus one block) of each recent 0.5 s window, oldest first. */
  private readonly spare: number[] = [];
  private streak = 0;
  private blocksSinceUnderrun = 1e9;
  private windowMin = Infinity;
  private windowBlocks = 0;
  private readonly blocksPerWindow: number;
  private readonly block: number;
  private readonly lowRise: number;
  private readonly act: JitterAction = { primed: false, ratio: 1, drop: 0 };

  constructor(cfg: JitterConfig, blockFrames = 128) {
    this.cfg = cfg;
    this.target = cfg.initialTargetFrames;
    this.blocksPerWindow = Math.max(1, Math.round((cfg.sampleRate * 0.5) / blockFrames));
    this.block = blockFrames;
    // relax by one packet per ~250 ms
    this.lowRise = cfg.packetFrames / Math.max(1, (cfg.sampleRate * 0.25) / blockFrames);
  }

  setTarget(frames: number, adaptive = this.cfg.adaptive) {
    this.cfg.adaptive = adaptive;
    this.target = clamp(frames, this.cfg.minTargetFrames, this.cfg.maxTargetFrames);
  }

  /** Called once per render block with the buffered frame count before reading. Reuses one object (no alloc). */
  update(buffered: number): JitterAction {
    const a = this.act;
    a.drop = 0;
    this.blocksSinceUnderrun++;
    const p = this.cfg.packetFrames;

    if (!this.primed) {
      if (buffered >= this.target + p) {
        this.primed = true;
        this.low = buffered;
      } else {
        a.primed = false;
        a.ratio = 1;
        return a;
      }
    }

    // Hard overrun: way past target (e.g. a network stall delivered a burst). Trim to target + 1 packet.
    const hardLimit = this.target + Math.max(6 * p, 2048);
    if (buffered > hardLimit) {
      a.drop = buffered - this.target - p;
      this.overruns++;
      buffered -= a.drop;
      this.low = buffered;
    }

    if (buffered < this.low) this.low = buffered;
    else this.low += this.lowRise;
    const err = this.low - this.target;
    const ppm = clamp((err / p) * 500, -this.cfg.maxPpm, this.cfg.maxPpm);
    this.ratio = 1 + ppm * 1e-6;
    this.driftPpm += 0.0005 * (ppm - this.driftPpm);

    // Adaptive target: after 2 s without underruns, give back a little headroom.
    if (buffered < this.windowMin) this.windowMin = buffered;
    if (++this.windowBlocks >= this.blocksPerWindow) {
      // Excess headroom for a whole window (e.g. after a jitter spike passed): trim it now with a
      // crossfaded skip instead of waiting seconds for the ±ppm resampler to drain it.
      // One packet of slack is the normal arrival sawtooth; more than that is latency nobody needs.
      const excess = this.windowMin - this.target;
      if (excess > p + 32 && a.drop === 0) {
        a.drop = Math.floor(excess - p / 4);
        this.low -= a.drop;
        this.overruns++;
      }
      // Shrink only by headroom that went unused in every window of the last SPARE_WINDOWS (10 s), minus a
      // safety margin. No probing: the buffer gets smaller only on evidence, so it does not shrink into dropouts.
      // Evidence only counts once the level has settled near the target: while it drains from above,
      // a high minimum says nothing about how deep the network's dips are.
      if (this.cfg.adaptive && this.low - this.target > p / 2) this.spare.length = 0;
      else if (this.cfg.adaptive) {
        this.spare.push(Math.min(this.windowMin, this.target + p) - this.block);
        if (this.spare.length > SPARE_WINDOWS) this.spare.shift();
        if (this.spare.length === SPARE_WINDOWS) {
          const unused = Math.min(...this.spare) - SAFETY_FRAMES;
          const step = Math.min(Math.floor(unused), Math.max(8, Math.floor(p / 4)), this.target - this.cfg.minTargetFrames);
          if (step > 0) {
            this.target -= step;
            for (let i = 0; i < this.spare.length; i++) this.spare[i] -= step;
          }
        }
      }
      this.windowMin = Infinity;
      this.windowBlocks = 0;
    }

    a.primed = true;
    a.ratio = this.ratio;
    return a;
  }

  onUnderrun() {
    this.underruns++;
    this.primed = false;
    if (this.cfg.adaptive) {
      // Dropouts close together mean the dips are deep: grow faster (1, 2, 3... packets) instead of
      // dropping out once per packet of missing headroom.
      this.streak = this.blocksSinceUnderrun < this.blocksPerWindow * 10 ? this.streak + 1 : 1;
      this.target = Math.min(this.cfg.maxTargetFrames, this.target + this.cfg.packetFrames * this.streak);
      this.spare.length = 0; // old evidence no longer holds
    }
    this.blocksSinceUnderrun = 0;
  }
}

/** Windows (0.5 s each) of evidence needed before the buffer shrinks, and the headroom always kept (frames). */
export const SPARE_WINDOWS = 20;
export const SAFETY_FRAMES = 192;

const HIST = 256;
const FADE_IN = 64;
const XFADE = 64;

/** Reads a Ring through a JitterController with fractional (drift) resampling and loss concealment. */
export class Playout {
  readonly ring: Ring;
  readonly jc: JitterController;
  concealedFrames = 0;
  playedFrames = 0;
  skippedFrames = 0;
  private frac = 0;
  private readonly hist: Float32Array[];
  private histPos = 0;
  private concealGain = 0;
  private concealPos = 0;
  private fadeIn = FADE_IN;
  private readonly decay: number;

  constructor(ring: Ring, cfg: JitterConfig, blockFrames = 128) {
    this.ring = ring;
    this.jc = new JitterController(cfg, blockFrames);
    this.hist = [];
    for (let c = 0; c < ring.channels; c++) this.hist.push(new Float32Array(HIST));
    this.decay = Math.pow(0.001, 1 / (cfg.sampleRate * 0.03)); // -60 dB in 30 ms
  }

  /** Buffered frames as seen by the jitter controller (excludes the 3-frame interpolation guard). */
  buffered(): number { return this.ring.available(); }

  render(out: Float32Array[], frames: number): void {
    const ring = this.ring;
    const act = this.jc.update(ring.available());
    if (!act.primed) {
      this.conceal(out, 0, frames);
      return;
    }
    const ratio = act.ratio;
    const avail = ring.available();
    // Skip (trim) with a short crossfade so it doesn't click; only if enough audio is buffered.
    let skip = act.drop;
    if (skip > 0 && avail - skip < Math.ceil(frames * ratio) + 4 + XFADE) skip = Math.max(0, avail - Math.ceil(frames * ratio) - 4 - XFADE);
    let r = ring.readIndex();
    let frac = this.frac;
    let consumed = 0;
    const chs = out.length;
    let i = 0;
    for (; i < frames; i++) {
      if (avail - consumed < 3 + skip) break;
      const g = this.fadeIn < FADE_IN ? this.fadeIn++ / FADE_IN : 1;
      const xg = skip > 0 ? i / XFADE : 0;
      for (let c = 0; c < chs; c++) {
        const rc = c < ring.channels ? c : 0;
        let y = hermite(ring.at(rc, r - 1), ring.at(rc, r), ring.at(rc, r + 1), ring.at(rc, r + 2), frac);
        if (skip > 0) {
          const s = r + skip;
          y = y * (1 - xg) + hermite(ring.at(rc, s - 1), ring.at(rc, s), ring.at(rc, s + 1), ring.at(rc, s + 2), frac) * xg;
        }
        if (g < 1) y = y * g + this.concealSample(c) * (1 - g);
        out[c][i] = y;
        this.hist[c][this.histPos] = y;
      }
      this.histPos = (this.histPos + 1) & (HIST - 1);
      frac += ratio;
      const adv = frac | 0;
      frac -= adv;
      r += adv;
      consumed += adv;
      if (skip > 0 && i === XFADE - 1) { r += skip; consumed += skip; this.skippedFrames += skip; skip = 0; }
    }
    ring.skip(consumed);
    this.frac = frac;
    this.playedFrames += i;
    if (i < frames) {
      this.jc.onUnderrun();
      this.concealPos = this.histPos;
      this.concealGain = 1;
      this.conceal(out, i, frames);
    }
  }

  private concealSample(c: number): number {
    return this.hist[c][this.concealPos] * this.concealGain;
  }

  /** Replay recent output with exponential fade: masks short gaps without a hard click. */
  private conceal(out: Float32Array[], from: number, frames: number) {
    const chs = out.length;
    for (let i = from; i < frames; i++) {
      for (let c = 0; c < chs; c++) out[c][i] = this.hist[c][this.concealPos] * this.concealGain;
      this.concealPos = (this.concealPos + 1) & (HIST - 1);
      this.concealGain *= this.decay;
    }
    if (this.concealGain > 1e-4) this.concealedFrames += frames - from;
    this.fadeIn = 0;
  }
}

function clamp(x: number, lo: number, hi: number) { return x < lo ? lo : x > hi ? hi : x; }
