import type { RateRule } from './config.ts';

interface Bucket { tokens: number; last: number; capacity: number }

/** In-memory token buckets. Each key refills `capacity` tokens per `windowMs`, continuously. */
export class RateLimiter {
  private buckets = new Map<string, Bucket>();
  private now: () => number;

  constructor(now: () => number = Date.now) { this.now = now; }

  take(key: string, rule: RateRule, cost = 1): boolean {
    const now = this.now();
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: rule.capacity, last: now, capacity: rule.capacity };
      this.buckets.set(key, b);
    } else {
      const refill = ((now - b.last) * rule.capacity) / rule.windowMs;
      b.tokens = Math.min(rule.capacity, b.tokens + refill);
      b.last = now;
    }
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  }

  /** Drop buckets that have been idle long enough to be full again. */
  sweep(maxWindowMs: number) {
    const now = this.now();
    for (const [k, b] of this.buckets) if (now - b.last > maxWindowMs) this.buckets.delete(k);
  }

  delete(prefix: string) {
    for (const k of this.buckets.keys()) if (k.startsWith(prefix)) this.buckets.delete(k);
  }

  get size() { return this.buckets.size; }
}
