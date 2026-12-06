// Interval-synchronised jamming (NINJAM-style). Everyone shares a beat grid on the server clock.
// Audio a musician plays during interval k is heard by others during interval k+1, exactly one
// interval later: delay = interval length − measured arrival latency. Pure helpers for testing.

export function intervalMs(bpm: number, beatsPerBar: number, bars: number): number {
  return (60000 / bpm) * beatsPerBar * bars;
}

/** Seconds of extra delay to apply to a remote stream that already arrives `arrivalMs` late. */
export function intervalDelaySec(intervalLenMs: number, arrivalMs: number): number {
  // If the path is slower than an interval, skip whole intervals rather than drift.
  let d = intervalLenMs - Math.max(0, arrivalMs);
  while (d < 0) d += intervalLenMs;
  return Math.min(178.9, d / 1000); // DelayNode limit is < 180 s
}

/** Position within the current interval (0..1) for a shared-clock time. */
export function intervalProgress(nowMs: number, startAt: number, intervalLenMs: number): number {
  const t = (nowMs - startAt) % intervalLenMs;
  return (t < 0 ? t + intervalLenMs : t) / intervalLenMs;
}
