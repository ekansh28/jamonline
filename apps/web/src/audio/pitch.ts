// Pitch detection for the tuner: YIN (de Cheveigné & Kawahara, 2002) on a window of samples, plus
// note naming against A4 = 440 Hz. Pure module; runs only while the tuner is open.

export interface Pitch { hz: number; clarity: number }

/**
 * Fundamental frequency of `buf` (mono samples at `sampleRate`), or null when there is no clear pitch.
 * Searches 30 Hz (low B on a 5-string bass) to 1.5 kHz.
 */
export function detectPitch(buf: Float32Array, sampleRate: number, threshold = 0.12): Pitch | null {
  const minLag = Math.max(2, Math.floor(sampleRate / 1500));
  const maxLag = Math.min(Math.floor(buf.length / 2), Math.ceil(sampleRate / 30));
  if (maxLag <= minLag + 2) return null;
  // Quiet input: no pitch (−50 dBFS RMS).
  let energy = 0;
  for (let i = 0; i < buf.length; i++) energy += buf[i] * buf[i];
  if (Math.sqrt(energy / buf.length) < 0.003) return null;

  const W = buf.length - maxLag;
  const d = new Float32Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau++) {
    let s = 0;
    for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + tau]; s += x * x; }
    d[tau] = s;
  }
  // Cumulative mean normalised difference.
  let run = 0;
  d[0] = 1;
  for (let tau = 1; tau <= maxLag; tau++) { run += d[tau]; d[tau] = run > 0 ? (d[tau] * tau) / run : 1; }

  let tau = -1;
  for (let t = minLag; t <= maxLag; t++) {
    if (d[t] < threshold) {
      while (t + 1 <= maxLag && d[t + 1] < d[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return null;
  // Parabolic interpolation around the minimum for sub-sample accuracy.
  const a = d[tau - 1] ?? d[tau], b = d[tau], c = d[tau + 1] ?? d[tau];
  const den = a - 2 * b + c;
  const shift = den !== 0 ? (0.5 * (a - c)) / den : 0;
  return { hz: sampleRate / (tau + Math.max(-1, Math.min(1, shift))), clarity: 1 - b };
}

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export interface Note { name: string; octave: number; midi: number; cents: number; targetHz: number }

/** Nearest equal-tempered note and how far off it is, in cents (−50…+50). */
export function noteOf(hz: number, a4 = 440): Note {
  const midiF = 69 + 12 * Math.log2(hz / a4);
  const midi = Math.round(midiF);
  return {
    name: NAMES[((midi % 12) + 12) % 12],
    octave: Math.floor(midi / 12) - 1,
    midi,
    cents: Math.round((midiF - midi) * 100),
    targetHz: a4 * 2 ** ((midi - 69) / 12),
  };
}

/** Same as detectPitch, on a copy decimated to about 12 kHz: ~16× less work, accurate enough for tuning. */
export function detectPitchFast(buf: Float32Array, sampleRate: number): Pitch | null {
  const f = Math.max(1, Math.floor(sampleRate / 12000));
  if (f === 1) return detectPitch(buf, sampleRate);
  const n = Math.floor(buf.length / f);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < f; k++) s += buf[i * f + k]; out[i] = s / f; }
  const coarse = detectPitch(out, sampleRate / f);
  if (!coarse) return null;
  // Refine at the full rate: the difference function only around the coarse period.
  const center = sampleRate / coarse.hz;
  const lo = Math.max(2, Math.floor(center - 2 * f)), hi = Math.min(Math.floor(buf.length / 2), Math.ceil(center + 2 * f));
  const W = buf.length - hi;
  if (W <= 0 || hi <= lo + 1) return coarse;
  let best = lo, bestV = Infinity;
  const d = new Float64Array(hi - lo + 1);
  for (let tau = lo; tau <= hi; tau++) {
    let acc = 0;
    for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + tau]; acc += x * x; }
    d[tau - lo] = acc;
    if (acc < bestV) { bestV = acc; best = tau; }
  }
  const i = best - lo;
  if (i === 0 || i === d.length - 1) return coarse;
  const a = d[i - 1], b = d[i], c = d[i + 1], den = a - 2 * b + c;
  const shift = den !== 0 ? (0.5 * (a - c)) / den : 0;
  return { hz: sampleRate / (best + Math.max(-1, Math.min(1, shift))), clarity: coarse.clarity };
}
