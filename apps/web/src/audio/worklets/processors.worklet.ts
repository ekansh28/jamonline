/// <reference path="./env.d.ts" />
// All AudioWorklet processors for the app, in one module (one addModule round trip).
// Loaded via `?worker&url` so Vite bundles imports into a single self-contained file.
// Rule for process(): no allocation, no locks, no postMessage except the throttled non-SAB fallbacks.

import { Ring, type RingBuffers } from '../ring.ts';
import { Playout, type JitterConfig } from '../jitter.ts';
import { StreamingDetector } from '../onset.ts';
import {
  MeterState, METER_LEN, M_PROC_US, PS_BUFFERED, PS_TARGET, PS_UNDERRUNS, PS_OVERRUNS, PS_DRIFT_PPM,
  PS_CONCEALED, PS_PRIMED, PS_RATIO_PPM, PS_METER, PS_LOW, PS_LEN,
} from './meter-math.ts';
import { RB_SEQ } from '../ring.ts';

type Routing = 'stereo' | 'mono-left' | 'mono-right' | 'mono-sum';

const perf: { now(): number } | undefined = (globalThis as any).performance;
const FALLBACK_POST_FRAMES = Math.round(sampleRate / 30); // ≤30 Hz meter posts without SAB

/** Meter sink: SAB view if available, else throttled postMessage. */
class MeterOut {
  readonly view: Float32Array;
  private readonly shared: boolean;
  private since = 0;
  private procAvg = 0;
  private readonly port: MessagePort;
  constructor(sab: SharedArrayBuffer | undefined, port: MessagePort, len = METER_LEN) {
    this.port = port;
    this.shared = !!sab;
    this.view = sab ? new Float32Array(sab) : new Float32Array(len);
  }
  proc(us: number) { this.procAvg += 0.05 * (us - this.procAvg); this.view[M_PROC_US] = this.procAvg; }
  flush(frames: number) {
    if (this.shared) return;
    this.since += frames;
    if (this.since >= FALLBACK_POST_FRAMES) { this.since = 0; this.port.postMessage({ meter: this.view }); }
  }
}

// ---------------------------------------------------------------------------
// jam-input: gain, routing, metering, clip detection, optional capture tap (for the codec transport).
class InputProcessor extends AudioWorkletProcessor {
  private gain = 1;
  private targetGain = 1;
  private routing: Routing = 'stereo';
  private readonly meter = new MeterState(sampleRate);
  private readonly out: MeterOut;
  private tap: Ring | null = null;
  private tapShared = false;
  private rawClips = 0;

  constructor(opts: { processorOptions?: { meterSab?: SharedArrayBuffer; gain?: number; routing?: Routing } }) {
    super();
    const po = opts.processorOptions ?? {};
    this.out = new MeterOut(po.meterSab, this.port);
    this.gain = this.targetGain = po.gain ?? 1;
    this.routing = po.routing ?? 'stereo';
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (typeof m.gain === 'number') this.targetGain = m.gain;
      if (m.routing) this.routing = m.routing;
      if ('tap' in m) {
        this.tap = m.tap ? new Ring(m.tap as RingBuffers) : null;
        this.tapShared = !!m.tap && m.tap.ctrl.buffer instanceof SharedArrayBuffer;
      }
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const t0 = perf ? perf.now() : 0;
    const inp = inputs[0];
    const out = outputs[0];
    const L = out[0], R = out[1] ?? out[0];
    const n = L.length;
    if (!inp || inp.length === 0) {
      L.fill(0); if (R !== L) R.fill(0);
    } else {
      const a = inp[0], b = inp[1] ?? inp[0];
      // raw (pre-gain) clipping = interface/ADC overload
      for (let i = 0; i < n; i++) { const v = a[i]; if (v >= 0.9999 || v <= -0.9999) { this.rawClips++; break; } }
      // de-zippered gain: linear ramp to target across the block
      const g0 = this.gain, g1 = this.targetGain, dg = (g1 - g0) / n;
      let g = g0;
      switch (this.routing) {
        case 'stereo': for (let i = 0; i < n; i++, g += dg) { L[i] = a[i] * g; R[i] = b[i] * g; } break;
        case 'mono-left': for (let i = 0; i < n; i++, g += dg) { L[i] = R[i] = a[i] * g; } break;
        case 'mono-right': for (let i = 0; i < n; i++, g += dg) { L[i] = R[i] = b[i] * g; } break;
        case 'mono-sum': for (let i = 0; i < n; i++, g += dg) { L[i] = R[i] = 0.5 * (a[i] + b[i]) * g; } break;
      }
      this.gain = g1;
    }
    this.meter.analyse(0, L, n); // counts post-gain overs
    this.meter.analyse(1, R, n);
    this.meter.clips += this.rawClips; // plus interface/ADC overloads
    this.rawClips = 0;
    this.meter.writeTo(this.out.view);

    if (this.tap) {
      if (this.tapShared) {
        this.tap.write(out, n);
        Atomics.notify(this.tap.ctrl, RB_SEQ);
      } else {
        this.port.postMessage({ pcm: [L.slice(), R.slice()] }); // fallback path (allocates)
      }
    }
    if (perf) this.out.proc((perf.now() - t0) * 1000);
    this.out.flush(n);
    return true;
  }
}

// ---------------------------------------------------------------------------
// jam-meter: measure-only (for track-transport remote channels and the master bus). Passes audio through.
class MeterProcessor extends AudioWorkletProcessor {
  private readonly meter = new MeterState(sampleRate);
  private readonly out: MeterOut;
  constructor(opts: { processorOptions?: { meterSab?: SharedArrayBuffer } }) {
    super();
    this.out = new MeterOut(opts.processorOptions?.meterSab, this.port);
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const inp = inputs[0], out = outputs[0];
    const n = out[0].length;
    if (!inp || inp.length === 0) { for (const o of out) o.fill(0); }
    else for (let c = 0; c < out.length; c++) out[c].set(inp[c < inp.length ? c : 0]);
    this.meter.analyse(0, out[0], n);
    this.meter.analyse(1, out[1] ?? out[0], n);
    this.meter.writeTo(this.out.view);
    this.out.flush(n);
    return true;
  }
}

// ---------------------------------------------------------------------------
// jam-playout: adaptive jitter buffer + drift-compensated playout for one remote musician (codec transport).

class PlayoutProcessor extends AudioWorkletProcessor {
  private readonly playout: Playout;
  private readonly stats: Float32Array;
  private readonly shared: boolean;
  private readonly meter = new MeterState(sampleRate);
  private since = 0;

  constructor(opts: { processorOptions: { ring: RingBuffers; cfg: JitterConfig; statsSab?: SharedArrayBuffer; block?: number } }) {
    super();
    const po = opts.processorOptions;
    const ring = new Ring(po.ring);
    this.playout = new Playout(ring, po.cfg, po.block ?? 128);
    this.shared = !!po.statsSab;
    this.stats = po.statsSab ? new Float32Array(po.statsSab) : new Float32Array(PS_LEN);
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.push) ring.write(m.push as Float32Array[], (m.push as Float32Array[])[0].length);
      if (typeof m.target === 'number') this.playout.jc.setTarget(m.target, m.adaptive ?? this.playout.jc.cfg.adaptive);
    };
  }

  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const n = out[0].length;
    this.playout.render(out, n);
    const jc = this.playout.jc, s = this.stats;
    s[PS_BUFFERED] = this.playout.buffered();
    s[PS_TARGET] = jc.target;
    s[PS_UNDERRUNS] = jc.underruns;
    s[PS_OVERRUNS] = jc.overruns;
    s[PS_DRIFT_PPM] = jc.driftPpm;
    s[PS_CONCEALED] = this.playout.concealedFrames;
    s[PS_PRIMED] = jc.primed ? 1 : 0;
    s[PS_RATIO_PPM] = (jc.ratio - 1) * 1e6;
    s[PS_LOW] = jc.low;
    this.meter.analyse(0, out[0], n);
    this.meter.analyse(1, out[1] ?? out[0], n);
    this.meter.writeTo(s, PS_METER);
    if (!this.shared && (this.since += n) >= FALLBACK_POST_FRAMES) { this.since = 0; this.port.postMessage({ stats: s }); }
    return true;
  }
}

// ---------------------------------------------------------------------------
// jam-impulse: emits a test template (chirp) on demand or periodically; reports emission frame.
class ImpulseProcessor extends AudioWorkletProcessor {
  private readonly tpl: Float32Array;
  private pos = -1;           // index into template while emitting
  private fireRequested = false;
  private period = 0;          // frames; 0 = one-shot only
  private nextAt = -1;
  constructor(opts: { processorOptions: { template: Float32Array } }) {
    super();
    this.tpl = opts.processorOptions.template;
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.fire) this.fireRequested = true;
      if (typeof m.periodFrames === 'number') { this.period = m.periodFrames; this.nextAt = m.periodFrames > 0 ? currentFrame : -1; }
    };
  }
  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const n = out[0].length;
    const o = out[0];
    o.fill(0);
    if (this.period > 0 && currentFrame >= this.nextAt) {
      this.fireRequested = true;
      this.nextAt += this.period;
    }
    if (this.fireRequested && this.pos < 0) {
      this.fireRequested = false;
      this.pos = 0;
      this.port.postMessage({ fired: currentFrame, sampleRate });
    }
    if (this.pos >= 0) {
      const k = Math.min(n, this.tpl.length - this.pos);
      for (let i = 0; i < k; i++) o[i] = this.tpl[this.pos + i];
      this.pos += k;
      if (this.pos >= this.tpl.length) this.pos = -1;
    }
    for (let c = 1; c < out.length; c++) out[c].set(o);
    return true;
  }
}

// ---------------------------------------------------------------------------
// jam-detect: streaming matched filter; reports absolute onset frames.
class DetectProcessor extends AudioWorkletProcessor {
  private readonly det: StreamingDetector;
  private base = -1;
  private readonly zeros = new Float32Array(128);
  constructor(opts: { processorOptions: { template: Float32Array; threshold?: number; refractoryFrames?: number } }) {
    super();
    const po = opts.processorOptions;
    this.det = new StreamingDetector(po.template, po.threshold ?? 0.5, po.refractoryFrames ?? Math.round(sampleRate * 0.1));
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.base < 0) this.base = currentFrame;
    const inp = inputs[0];
    const n = outputs[0]?.[0]?.length ?? 128;
    this.det.process(inp && inp.length ? inp[0] : this.zeros, n);
    if (this.det.pending() > 0) {
      const onsets = [];
      for (let i = 0; i < this.det.pending(); i++) onsets.push({ frame: this.base + this.det.onsetAt(i), score: this.det.scoreAt(i) });
      this.det.clear();
      this.port.postMessage({ onsets, sampleRate });
    }
    return true;
  }
}

// ---------------------------------------------------------------------------
// jam-click: sample-accurate metronome. Beat grid anchored at an absolute context frame so every
// participant's click lines up with the shared (server-synchronised) clock. Synthesised: no samples.
class ClickProcessor extends AudioWorkletProcessor {
  private anchor = -1;       // context frame of bar 1 beat 1; -1 = stopped
  private beatFrames = 0;
  private beatsPerBar = 4;
  private gain = 0.5;
  private phase = -1;        // frames into the current click, -1 = silent
  private accent = false;
  private lastBeat = -1;
  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.stop) { this.anchor = -1; this.phase = -1; return; }
      if (typeof m.anchor === 'number') { this.anchor = m.anchor; this.lastBeat = -1; }
      if (typeof m.bpm === 'number') this.beatFrames = (60 / m.bpm) * sampleRate;
      if (typeof m.beatsPerBar === 'number') this.beatsPerBar = m.beatsPerBar;
      if (typeof m.gain === 'number') this.gain = m.gain;
    };
  }
  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const o = out[0];
    const n = o.length;
    o.fill(0);
    if (this.anchor >= 0 && this.beatFrames > 0) {
      const len = Math.round(sampleRate * 0.03);
      for (let i = 0; i < n; i++) {
        const f = currentFrame + i - this.anchor;
        if (f >= 0) {
          const beat = Math.floor(f / this.beatFrames);
          if (beat !== this.lastBeat && f - beat * this.beatFrames < 1) {
            this.lastBeat = beat;
            this.phase = 0;
            this.accent = beat % this.beatsPerBar === 0;
            this.port.postMessage({ beat, frame: currentFrame + i });
          }
        }
        if (this.phase >= 0) {
          const t = this.phase / sampleRate;
          const env = Math.exp(-t * 180);
          o[i] = this.gain * env * Math.sin(2 * Math.PI * (this.accent ? 1760 : 1320) * t);
          if (++this.phase >= len) this.phase = -1;
        }
      }
    }
    for (let c = 1; c < out.length; c++) out[c].set(o);
    return true;
  }
}

// ---------------------------------------------------------------------------
// jam-rec: lossless capture of one stereo bus. All recorders in a session start on the same
// context frame, so stems are sample-aligned with each other. Chunks are transferred, not copied.
const REC_CHUNK = 16384;
class RecorderProcessor extends AudioWorkletProcessor {
  private startAt = -1;
  private stopAt = -1;
  private bufL: Float32Array | null = null;
  private bufR: Float32Array | null = null;
  private fill = 0;
  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (typeof m.start === 'number') { this.startAt = m.start; this.stopAt = -1; this.fill = 0; this.alloc(); }
      if (typeof m.stop === 'number') this.stopAt = m.stop;
    };
  }
  private alloc() { this.bufL = new Float32Array(REC_CHUNK); this.bufR = new Float32Array(REC_CHUNK); this.fill = 0; }
  private flush(done: boolean) {
    if (!this.bufL || !this.bufR) return;
    const l = this.fill === REC_CHUNK ? this.bufL : this.bufL.slice(0, this.fill);
    const r = this.fill === REC_CHUNK ? this.bufR : this.bufR.slice(0, this.fill);
    this.port.postMessage({ chunk: [l, r], done }, [l.buffer, r.buffer]);
    if (done) { this.bufL = this.bufR = null; this.fill = 0; } else this.alloc();
  }
  process(inputs: Float32Array[][]): boolean {
    if (this.startAt < 0 || !this.bufL || !this.bufR) return true;
    const inp = inputs[0];
    const n = inp && inp[0] ? inp[0].length : 128;
    for (let i = 0; i < n; i++) {
      const f = currentFrame + i;
      if (f < this.startAt) continue;
      if (this.stopAt >= 0 && f >= this.stopAt) { this.flush(true); this.startAt = -1; return true; }
      this.bufL[this.fill] = inp && inp[0] ? inp[0][i] : 0;
      this.bufR[this.fill] = inp && inp[1] ? inp[1][i] : (inp && inp[0] ? inp[0][i] : 0);
      if (++this.fill === REC_CHUNK) this.flush(false);
    }
    return true;
  }
}

registerProcessor('jam-input', InputProcessor);
registerProcessor('jam-meter', MeterProcessor);
registerProcessor('jam-playout', PlayoutProcessor);
registerProcessor('jam-impulse', ImpulseProcessor);
registerProcessor('jam-detect', DetectProcessor);
registerProcessor('jam-click', ClickProcessor);
registerProcessor('jam-rec', RecorderProcessor);
