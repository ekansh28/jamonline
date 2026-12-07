import type { Room } from './room.ts';
import type { Store } from './store.ts';
import { DEFAULT_RATES, type RateRules } from './rates.ts';

export type { RateRule, RateRules } from './rates.ts';

/** Minimal shape of a Workers Rate Limiting binding. */
export interface RateLimitBinding { limit(o: { key: string }): Promise<{ success: boolean }> }

export interface Env {
  /** D1-compatible facade over the Store Durable Object (installed by ensureDb), or a real D1 binding. */
  DB: D1Database;
  STORE?: DurableObjectNamespace<Store>;
  /** Local measuring only: simulated delay per Store round trip (ms). */
  DEV_STORE_DELAY_MS?: string;
  /** Tests only: enables POST /__test/sql. */
  TEST_SQL?: string;
  ROOM: DurableObjectNamespace<Room>;
  ASSETS: Fetcher;
  AUTH_LIMITER?: RateLimitBinding;
  CREATE_LIMITER?: RateLimitBinding;
  JOIN_LIMITER?: RateLimitBinding;
  /** HMAC key for room tickets (secret). */
  SECRET?: string;
  /** coturn use-auth-secret shared secret (secret). */
  TURN_SECRET?: string;
  TURN_URLS?: string;
  STUN_URLS?: string;
  /** Cloudflare Realtime TURN key (id is a var or secret, token is a secret). */
  CF_TURN_KEY_ID?: string;
  CF_TURN_KEY_API_TOKEN?: string;
  /** Same as CF_TURN_KEY_ID / CF_TURN_KEY_API_TOKEN, under the names Cloudflare's TURN docs use. */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  PBKDF2_ITERATIONS?: string;
  /** Overrides used by tests (all optional). */
  TICKET_TTL_MS?: string;
  IDLE_UNLIST_MS?: string;
  RECONNECT_GRACE_MS?: string;
  TRUST_PROXY?: string;
  /** JSON Partial<RateRules>: forces in-isolate token buckets with these rules (tests / self-hosting). */
  RATE_LIMITS?: string;
  LOG?: string;
  /** Capacity guard: most people in live rooms at once across the service (0 = no limit). */
  MAX_LIVE_PEOPLE?: string;
  /** Capacity guard: most room joins per UTC day, to stay inside the plan's daily request allowance (0 = no limit). */
  DAILY_JOIN_LIMIT?: string;
  /** How long a room waits to write its occupancy to the Store after a change, so bursts of joins/leaves
   *  cost one write (ms; 0 = write immediately). */
  MIRROR_DELAY_MS?: string;
  /** How long a server instance may reuse a session lookup for GET requests (ms; 0 = always ask the Store).
   *  Writes always check the Store. Each lookup is a full trip to the Store object, which may be far away. */
  SESSION_CACHE_MS?: string;
  /** How long a server instance may reuse a public room-list answer (ms; 0 = off). */
  ROOM_LIST_CACHE_MS?: string;
}

const MIN = 60_000;

export interface Config {
  stunUrls: string[];
  turnUrls: string[];
  turnSecret: string | null;
  cfTurnKeyId: string | null;
  cfTurnToken: string | null;
  turnTtl: number;
  pbkdf2Iterations: number;
  ticketTtlMs: number;
  maxLivePeople: number;
  dailyJoinLimit: number;
  mirrorDelayMs: number;
  sessionCacheMs: number;
  roomListCacheMs: number;
  reconnectGraceMs: number;
  idleUnlistMs: number;
  trustProxy: boolean;
  bodyLimit: number;
  rates: RateRules;
  /** true when RATE_LIMITS is set: ignore the platform rate-limit bindings */
  localRatesOnly: boolean;
  log: boolean;
}

function list(v: string | undefined, dflt: string[]): string[] {
  if (v === undefined) return dflt;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

function num(v: string | undefined, dflt: number, min: number, max: number): number {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : dflt;
}

/** Workers' WebCrypto rejects PBKDF2 above 100k iterations. */
export const PBKDF2_MAX = 100_000;

const cache = new WeakMap<object, Config>();

export function config(env: Env): Config {
  const hit = cache.get(env);
  if (hit) return hit;
  let overrides: Partial<RateRules> = {};
  if (env.RATE_LIMITS) {
    try { overrides = JSON.parse(env.RATE_LIMITS); } catch { console.error(JSON.stringify({ level: 'error', msg: 'RATE_LIMITS is not valid JSON' })); }
  }
  const c: Config = {
    stunUrls: list(env.STUN_URLS, ['stun:stun.l.google.com:19302']),
    turnUrls: list(env.TURN_URLS, []),
    turnSecret: env.TURN_SECRET || null,
    cfTurnKeyId: env.CF_TURN_KEY_ID || env.TURN_KEY_ID || null,
    cfTurnToken: env.CF_TURN_KEY_API_TOKEN || env.TURN_KEY_API_TOKEN || null,
    turnTtl: 6 * 3600,
    pbkdf2Iterations: num(env.PBKDF2_ITERATIONS, PBKDF2_MAX, 1000, PBKDF2_MAX),
    ticketTtlMs: num(env.TICKET_TTL_MS, 60_000, 1, 3600_000),
    maxLivePeople: num(env.MAX_LIVE_PEOPLE, 0, 0, 1_000_000),
    dailyJoinLimit: num(env.DAILY_JOIN_LIMIT, 0, 0, 100_000_000),
    mirrorDelayMs: num(env.MIRROR_DELAY_MS, 3000, 0, 60_000),
    sessionCacheMs: num(env.SESSION_CACHE_MS, 30_000, 0, 300_000),
    roomListCacheMs: num(env.ROOM_LIST_CACHE_MS, 2000, 0, 60_000),
    reconnectGraceMs: num(env.RECONNECT_GRACE_MS, 60_000, 0, 3600_000),
    idleUnlistMs: num(env.IDLE_UNLIST_MS, 30 * MIN, 1, 7 * 24 * 60 * MIN),
    trustProxy: env.TRUST_PROXY === '1',
    bodyLimit: 16 * 1024,
    rates: { ...DEFAULT_RATES, ...overrides },
    localRatesOnly: !!env.RATE_LIMITS,
    log: env.LOG !== '0',
  };
  cache.set(env, c);
  return c;
}

export function log(env: Env, entry: Record<string, unknown>) {
  if (!config(env).log) return;
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...entry }));
}
