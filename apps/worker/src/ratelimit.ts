import { config, type Env, type RateLimitBinding, type RateRule, type RateRules } from './env.ts';

interface Bucket { tokens: number; last: number }

/** In-memory token buckets. Each key refills `capacity` tokens per `windowMs`, continuously.
 *  In a Worker this is per isolate (best effort); in a Durable Object it is exact for that room. */
export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  take(key: string, rule: RateRule, cost = 1): boolean {
    const now = Date.now();
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: rule.capacity, last: now };
      this.buckets.set(key, b);
      if (this.buckets.size > 50_000) this.sweep(60 * 60_000);
    } else {
      const refill = ((now - b.last) * rule.capacity) / rule.windowMs;
      b.tokens = Math.min(rule.capacity, b.tokens + refill);
      b.last = now;
    }
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  }

  sweep(maxWindowMs: number) {
    const now = Date.now();
    for (const [k, b] of this.buckets) if (now - b.last > maxWindowMs) this.buckets.delete(k);
  }

  delete(prefix: string) {
    for (const k of this.buckets.keys()) if (k.startsWith(prefix)) this.buckets.delete(k);
  }
}

/** Per-isolate fallback limiter shared by every request this isolate serves. */
export const isolateLimiter = new RateLimiter();

const BINDINGS: Partial<Record<keyof RateRules, keyof Env>> = { auth: 'AUTH_LIMITER', roomCreate: 'CREATE_LIMITER', join: 'JOIN_LIMITER' };

/** Take one token for `key` under rule `kind`: the platform Rate Limiting binding when configured
 *  (global per Cloudflare location), otherwise the in-isolate bucket with the Node server's numbers. */
export async function limit(env: Env, kind: keyof RateRules, key: string): Promise<boolean> {
  const cfg = config(env);
  const bindingName = BINDINGS[kind];
  const binding = bindingName && !cfg.localRatesOnly ? (env[bindingName] as RateLimitBinding | undefined) : undefined;
  if (binding) {
    try {
      return (await binding.limit({ key: kind + ':' + key })).success;
    } catch {
      // binding unavailable: fall through to the in-isolate bucket
    }
  }
  return isolateLimiter.take(kind + ':' + key, cfg.rates[kind]);
}
