// Test-signal generation and matched-filter onset detection for latency measurement. Pure module.

/** Hann-windowed linear chirp. Robust to codecs and room acoustics compared to a bare impulse. */
export function makeChirp(sampleRate: number, durMs = 5, f0 = 1000, f1 = 8000, amp = 0.7): Float32Array {
  const n = Math.max(16, Math.round((sampleRate * durMs) / 1000));
  const out = new Float32Array(n);
  const T = n / sampleRate;
  const k = (f1 - f0) / T;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    out[i] = amp * w * Math.sin(2 * Math.PI * (f0 * t + 0.5 * k * t * t));
  }
  return out;
}

function energy(x: ArrayLike<number>, from = 0, len = x.length) {
  let e = 0;
  for (let i = from; i < from + len; i++) e += x[i] * x[i];
  return e;
}

/** Offline normalized cross-correlation. Returns {index, score} of best match, index = template start. */
export function detectOnset(signal: Float32Array, template: Float32Array, threshold = 0.5): { index: number; score: number } | null {
  const L = template.length;
  if (signal.length < L) return null;
  const et = Math.sqrt(energy(template));
  let ew = energy(signal, 0, L);
  let best = -1, bestScore = 0;
  for (let i = 0; i + L <= signal.length; i++) {
    if (i > 0) ew += signal[i + L - 1] ** 2 - signal[i - 1] ** 2;
    if (ew <= 1e-12) continue;
    let c = 0;
    for (let j = 0; j < L; j++) c += signal[i + j] * template[j];
    const s = c / (et * Math.sqrt(ew));
    if (s > bestScore) { bestScore = s; best = i; }
  }
  return best >= 0 && bestScore >= threshold ? { index: best, score: bestScore } : null;
}

/** Streaming matched filter for use inside an AudioWorklet. No allocation after construction. */
export class StreamingDetector {
  private readonly L: number;
  private readonly tpl: Float32Array;
  private readonly et: number;
  private readonly buf: Float32Array; // doubled ring for contiguous window access
  private pos = 0;
  private ew = 0;
  private frame = 0;          // absolute frame of the next incoming sample
  private candidateScore = 0;
  private candidateFrame = -1;
  private hold = 0;
  private refractoryUntil = -1;
  private sinceRecalc = 0;
  /** Detected onsets as absolute frame indices; consumer drains via `takeOnsets`. */
  private readonly onsets = new Float64Array(16);
  private readonly scores = new Float32Array(16);
  private count = 0;

  private readonly threshold: number;
  private readonly refractoryFrames: number;

  constructor(template: Float32Array, threshold = 0.5, refractoryFrames = 4800) {
    this.threshold = threshold;
    this.refractoryFrames = refractoryFrames;
    this.L = template.length;
    this.tpl = template;
    this.et = Math.sqrt(energy(template));
    this.buf = new Float32Array(this.L * 2);
  }

  process(block: Float32Array, frames = block.length): void {
    const L = this.L, buf = this.buf, tpl = this.tpl;
    for (let n = 0; n < frames; n++) {
      const x = block[n];
      const old = buf[this.pos];
      buf[this.pos] = x;
      buf[this.pos + L] = x;
      this.pos = this.pos + 1 === L ? 0 : this.pos + 1;
      this.ew += x * x - old * old;
      if (++this.sinceRecalc >= 8192) { this.ew = energy(buf, this.pos, L); this.sinceRecalc = 0; }
      const f = this.frame++;
      // window = buf[pos .. pos+L), oldest first; window start frame = f - L + 1
      if (f < L - 1 || f < this.refractoryUntil) continue;
      let s = 0;
      if (this.ew > 1e-9) {
        let c = 0;
        const p = this.pos;
        for (let j = 0; j < L; j++) c += buf[p + j] * tpl[j];
        s = c / (this.et * Math.sqrt(this.ew));
      }
      if (this.candidateFrame >= 0) {
        if (s > this.candidateScore) { this.candidateScore = s; this.candidateFrame = f - L + 1; }
        if (--this.hold <= 0) this.emit();
      } else if (s >= this.threshold) {
        this.candidateScore = s;
        this.candidateFrame = f - L + 1;
        this.hold = L;
      }
    }
  }

  private emit() {
    if (this.count < this.onsets.length) {
      this.onsets[this.count] = this.candidateFrame;
      this.scores[this.count] = this.candidateScore;
      this.count++;
    }
    this.refractoryUntil = this.candidateFrame + this.refractoryFrames;
    this.candidateFrame = -1;
    this.candidateScore = 0;
  }

  /** Copies out detected onsets (allocates; call from non-realtime code or rarely). */
  takeOnsets(): { frame: number; score: number }[] {
    const out = [];
    for (let i = 0; i < this.count; i++) out.push({ frame: this.onsets[i], score: this.scores[i] });
    this.count = 0;
    return out;
  }

  pending(): number { return this.count; }
  onsetAt(i: number): number { return this.onsets[i]; }
  scoreAt(i: number): number { return this.scores[i]; }
  clear(): void { this.count = 0; }
}

export interface LatencySummary { n: number; medianMs: number; minMs: number; maxMs: number; iqrMs: number; samples: number[] }

export function summarize(samples: number[]): LatencySummary {
  const s = [...samples].sort((a, b) => a - b);
  const q = (p: number) => {
    if (!s.length) return NaN;
    const i = (s.length - 1) * p;
    const lo = Math.floor(i), hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
  };
  return { n: s.length, medianMs: q(0.5), minMs: s[0] ?? NaN, maxMs: s[s.length - 1] ?? NaN, iqrMs: q(0.75) - q(0.25), samples: s };
}
