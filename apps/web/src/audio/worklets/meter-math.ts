// Shared meter ballistics. Pure, allocation-free.
// Peak: instant attack, ~26 dB/s release (IEC-ish PPM feel). RMS: one-pole ~300 ms.
export const METER_LEN = 8;
export const M_PEAK_L = 0, M_PEAK_R = 1, M_RMS_L = 2, M_RMS_R = 3, M_CLIPS = 4, M_PROC_US = 5;

export class MeterState {
  peak = new Float32Array(2);
  ms = new Float32Array(2);
  clips = 0;
  private readonly rel: number;
  private readonly rmsA: number;
  constructor(sr: number, block = 128) {
    this.rel = Math.pow(10, -(26 * block) / sr / 20); // per-block multiplier
    this.rmsA = 1 - Math.exp(-block / (sr * 0.3));
  }
  /** ch: 0|1. Analyse one block of samples. */
  analyse(ch: number, x: Float32Array, n: number): void {
    let pk = 0, sq = 0;
    for (let i = 0; i < n; i++) {
      const v = x[i];
      const a = v < 0 ? -v : v;
      if (a > pk) pk = a;
      sq += v * v;
    }
    if (pk >= 0.9999) this.clips++;
    const decayed = this.peak[ch] * this.rel;
    this.peak[ch] = pk > decayed ? pk : decayed;
    this.ms[ch] += this.rmsA * (sq / n - this.ms[ch]);
  }
  writeTo(out: Float32Array, base = 0): void {
    out[base + M_PEAK_L] = this.peak[0];
    out[base + M_PEAK_R] = this.peak[1];
    out[base + M_RMS_L] = Math.sqrt(this.ms[0]);
    out[base + M_RMS_R] = Math.sqrt(this.ms[1]);
    out[base + M_CLIPS] = this.clips;
  }
}

// Playout stats block layout (Float32Array, shared with main thread).
export const PS_BUFFERED = 0, PS_TARGET = 1, PS_UNDERRUNS = 2, PS_OVERRUNS = 3, PS_DRIFT_PPM = 4,
  PS_CONCEALED = 5, PS_PRIMED = 6, PS_RATIO_PPM = 7, PS_METER = 8 /* 5 slots */, PS_LOW = 13, PS_LEN = 16;
