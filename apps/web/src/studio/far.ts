// Decides when a musician is too far away (network delay) to play in time, so the app can suggest
// Interval mode. Pure module.

/** Above this one-way network delay (ms) playing in time stops working for most music. */
export const FAR_MS = 40;
/** Back under this, the warning clears (hysteresis, so it doesn't flicker around the line). */
export const NEAR_MS = 30;
/** How long the delay must stay high before we say anything. */
export const FAR_HOLD_MS = 10_000;

export class FarTracker {
  private readonly since = new Map<string, number>();
  private readonly last = new Map<string, number>();

  /** netMs: one-way network delay to this musician (null = unknown). */
  update(id: string, netMs: number | null, now: number) {
    if (netMs === null) return;
    this.last.set(id, netMs);
    if (netMs > FAR_MS) { if (!this.since.has(id)) this.since.set(id, now); }
    else if (netMs < NEAR_MS) this.since.delete(id);
  }

  forget(id: string) { this.since.delete(id); this.last.delete(id); }

  /** Musicians that have been far for at least FAR_HOLD_MS, with their latest delay. */
  far(now: number): { id: string; ms: number }[] {
    const out: { id: string; ms: number }[] = [];
    for (const [id, t] of this.since) if (now - t >= FAR_HOLD_MS) out.push({ id, ms: Math.round(this.last.get(id) ?? FAR_MS) });
    return out.sort((a, b) => b.ms - a.ms);
  }
}
