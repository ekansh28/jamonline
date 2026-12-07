// Clock offset estimation against the signaling server (NTP-style, min-RTT filtered).
// offset = serverTime - localTime. Pure module; local clock is injected.

export interface ClockSample { rtt: number; offset: number; at: number }

export class ClockSync {
  private samples: ClockSample[] = [];
  offset = 0;
  rtt = Infinity;
  synced = false;
  private readonly now: () => number;
  private readonly keep: number;
  /** Samples older than this are dropped: with slow re-syncs an old low-RTT sample would hide drift. */
  private readonly maxAgeMs: number;
  constructor(now: () => number, keep = 16, maxAgeMs = 15 * 60_000) { this.now = now; this.keep = keep; this.maxAgeMs = maxAgeMs; }

  /** c0: local send time, s: server time at receipt, c1: local receive time (defaults to now()). */
  add(c0: number, s: number, c1 = this.now()): void {
    const rtt = c1 - c0;
    if (rtt < 0 || !Number.isFinite(rtt)) return;
    this.samples.push({ rtt, offset: s - (c0 + c1) / 2, at: c1 });
    if (this.samples.length > this.keep) this.samples.shift();
    while (this.samples.length > 1 && c1 - this.samples[0].at > this.maxAgeMs) this.samples.shift();
    // Lowest-RTT samples have the smallest asymmetry error bound (±rtt/2).
    let best = this.samples[0];
    for (const x of this.samples) if (x.rtt < best.rtt) best = x;
    // Blend toward the best sample to avoid jumps when it rotates out.
    this.offset = this.synced ? this.offset + 0.5 * (best.offset - this.offset) : best.offset;
    this.rtt = best.rtt;
    this.synced = true;
  }

  /** Upper bound on the offset error in ms. */
  errorBound(): number { return this.synced ? this.rtt / 2 : Infinity; }

  serverNow(): number { return this.now() + this.offset; }
  toServer(local: number): number { return local + this.offset; }
  toLocal(server: number): number { return server - this.offset; }
}
