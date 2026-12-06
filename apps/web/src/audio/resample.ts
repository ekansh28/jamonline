// Streaming fixed-ratio resampler (4-point Hermite), used only when the AudioContext rate differs
// from Opus' 48 kHz. Hermite is a deliberate CPU/quality trade-off for a live path; a windowed-sinc
// (or running the context at 48 kHz, the recommended setting) is better for studio exports. Pure.
import { hermite } from './jitter.ts';

export class StreamResampler {
  readonly ratio: number; // input frames per output frame
  private readonly hist: Float32Array[]; // last 3 input samples per channel
  private pos = 0; // fractional read position relative to the start of the next input block, ≥ -1
  private readonly channels: number;

  constructor(fromRate: number, toRate: number, channels: number) {
    this.ratio = fromRate / toRate;
    this.channels = channels;
    this.hist = Array.from({ length: channels }, () => new Float32Array(3));
  }

  /** Max output frames for an input block of n frames. */
  maxOut(n: number) { return Math.ceil((n + 2) / this.ratio) + 2; }

  /** Resample planar input; returns frames written to out. */
  process(input: Float32Array[], n: number, out: Float32Array[]): number {
    // virtual signal v[k]: k=-3..-1 from hist, 0..n-1 from input
    let written = 0;
    let p = this.pos;
    const C = this.channels;
    // need v[floor(p)-1 .. floor(p)+2] with floor(p)+2 <= n-1
    while (Math.floor(p) + 2 <= n - 1) {
      const i = Math.floor(p), t = p - i;
      for (let c = 0; c < C; c++) {
        const x = input[c], h = this.hist[c];
        const v = (k: number) => (k >= 0 ? x[k] : h[3 + k]);
        out[c][written] = hermite(v(i - 1), v(i), v(i + 1), v(i + 2), t);
      }
      written++;
      p += this.ratio;
    }
    for (let c = 0; c < C; c++) {
      const x = input[c], h = this.hist[c];
      // keep last 3 samples of (hist ++ input)
      const v = (k: number) => (k >= 0 ? x[k] : h[3 + k]);
      const a = v(n - 3), b = v(n - 2), d = v(n - 1);
      h[0] = a; h[1] = b; h[2] = d;
    }
    this.pos = p - n;
    return written;
  }
}
