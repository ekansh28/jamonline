// Receive-side statistics for the codec transport. Pure module.
import { seqDiff } from './packet.ts';

export class SeqTracker {
  expected = -1;
  received = 0;
  lost = 0;
  late = 0;       // arrived after we already concealed / moved on

  /** Returns number of packets missing immediately before this one (0 = in order), or -1 to discard. */
  push(seq: number): number {
    this.received++;
    if (this.expected < 0) { this.expected = (seq + 1) >>> 0; return 0; }
    const d = seqDiff(seq, this.expected);
    if (d === 0) { this.expected = (seq + 1) >>> 0; return 0; }
    if (d > 0) {
      if (d > 1000) { this.expected = (seq + 1) >>> 0; return 0; } // sender restarted
      this.lost += d;
      this.expected = (seq + 1) >>> 0;
      return d;
    }
    // d < 0: arrived after a later packet. It was counted lost and already concealed: un-count and drop.
    if (d > -1000) { this.late++; if (this.lost > 0) this.lost--; return -1; }
    this.expected = (seq + 1) >>> 0; // far behind: treat as sender restart
    return 0;
  }

  lossPct(): number {
    const total = this.received + this.lost;
    return total ? (100 * this.lost) / total : 0;
  }
}

/** RFC 3550 interarrival jitter estimator (ms). Uses transit differences, so no clock sync needed. */
export class InterarrivalJitter {
  jitter = 0;
  private lastTransit = NaN;
  push(sendMs: number, arriveMs: number): void {
    const transit = arriveMs - sendMs;
    if (!Number.isNaN(this.lastTransit)) {
      const d = Math.abs(transit - this.lastTransit);
      this.jitter += (d - this.jitter) / 16;
    }
    this.lastTransit = transit;
  }
}

/** Windowed min/avg of one-way delay estimates (ms). */
export class DelayWindow {
  private buf: number[] = [];
  private readonly size: number;
  constructor(size = 200) { this.size = size; }
  push(v: number) { this.buf.push(v); if (this.buf.length > this.size) this.buf.shift(); }
  min() { return this.buf.length ? Math.min(...this.buf) : NaN; }
  avg() { return this.buf.length ? this.buf.reduce((a, b) => a + b, 0) / this.buf.length : NaN; }
}
