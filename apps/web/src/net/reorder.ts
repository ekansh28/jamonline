// Packet reorder stage for the codec transport. Opus decoding is stateful and must be in order, so
// packets that overtake each other on an unordered DataChannel are held briefly. A missing packet is
// declared lost when `maxHold` later packets are already waiting, or when the caller's timer fires
// (flushGap). Lost packets become concealment in the PCM timeline, so loss does not shrink the
// jitter buffer and is not mistaken for jitter. Pure module.
import { seqDiff } from './packet.ts';

export interface ReorderSink<T> { decode(seq: number, item: T): void; lost(seq: number, count: number): void }

export class ReorderBuffer<T> {
  next = -1;
  received = 0;
  lostCount = 0;
  late = 0;
  duplicates = 0;
  /** Packets rebuilt from the redundant copy in the next packet. */
  recovered = 0;
  private readonly held = new Map<number, T>();
  /** Later packets allowed to wait behind a hole before it is declared lost (tunable at runtime). */
  maxHold: number;
  private readonly sink: ReorderSink<T>;

  constructor(sink: ReorderSink<T>, maxHold = 2) { this.sink = sink; this.maxHold = maxHold; }

  push(seq: number, item: T): 'ok' | 'late' | 'dup' {
    if (this.next < 0) this.next = seq;
    const d = seqDiff(seq, this.next);
    if (d < 0) {
      if (d < -1000) { this.reset(seq); }
      else { this.late++; return 'late'; }
    } else if (d > 1000) {
      this.reset(seq); // sender restarted
    }
    if (this.held.has(seq)) { this.duplicates++; return 'dup'; }
    this.received++;
    this.held.set(seq, item);
    this.drain();
    if (this.held.size > 0) {
      let ahead = 0;
      for (const k of this.held.keys()) ahead = Math.max(ahead, seqDiff(k, this.next));
      if (ahead >= this.maxHold) this.flushGap();
    }
    return 'ok';
  }

  hasGap(): boolean { return this.held.size > 0; }

  /** Offer a redundant copy of `seq`. Used only if that packet is still missing and not yet given up on. */
  recover(seq: number, item: T): boolean {
    if (this.next < 0 || seqDiff(seq, this.next) < 0 || this.held.has(seq)) return false;
    this.recovered++;
    this.held.set(seq, item);
    this.drain();
    return true;
  }

  /** Loss before redundancy recovery: what the network did, which decides whether redundancy is needed. */
  rawLossCount(): number { return this.lostCount + this.recovered; }

  /** Declare the current gap lost and continue with the oldest held packet. */
  flushGap(): void {
    if (this.held.size === 0) return;
    let min = Infinity;
    for (const k of this.held.keys()) min = Math.min(min, seqDiff(k, this.next));
    if (min > 0) {
      this.sink.lost(this.next, min);
      this.lostCount += min;
      this.next = (this.next + min) >>> 0;
    }
    this.drain();
  }

  private drain() {
    while (this.held.has(this.next)) {
      const item = this.held.get(this.next)!;
      this.held.delete(this.next);
      this.sink.decode(this.next, item);
      this.next = (this.next + 1) >>> 0;
    }
  }

  private reset(seq: number) {
    this.held.clear();
    this.next = seq;
  }

  lossPct(): number {
    const t = this.received + this.lostCount;
    return t ? (100 * this.lostCount) / t : 0;
  }
}
