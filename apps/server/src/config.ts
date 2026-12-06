import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

export interface RateRule { capacity: number; windowMs: number }

export interface RateRules {
  /** login/register/account-delete attempts, per IP */
  auth: RateRule;
  /** room creation, per user */
  roomCreate: RateRule;
  /** room join (ticket issue), per user */
  join: RateRule;
  /** WS chat messages, per user */
  chat: RateRule;
  /** WS signal messages, per connection */
  signal: RateRule;
  /** all WS messages, per connection (exceeding closes the socket) */
  wsAny: RateRule;
  /** all /api requests, per IP */
  api: RateRule;
  /** abuse reports, per user */
  report: RateRule;
  /** WS upgrade attempts, per IP */
  wsUpgrade: RateRule;
}

export interface Config {
  port: number;
  host: string;
  dbPath: string;
  /** HMAC key for room tickets */
  secret: Buffer;
  cookieSecure: boolean;
  trustProxy: boolean;
  stunUrls: string[];
  turnSecret: string | null;
  turnUrls: string[];
  /** seconds */
  turnTtl: number;
  production: boolean;
  webDist: string;
  log: boolean;
  /** scrypt cost parameter (power of two) */
  scryptN: number;
  ticketTtlMs: number;
  heartbeatMs: number;
  /** host/mod re-admission window after disconnect */
  reconnectGraceMs: number;
  /** rooms with nobody connected for this long are unlisted */
  idleUnlistMs: number;
  sweepMs: number;
  bodyLimit: number;
  rates: RateRules;
}

const MIN = 60_000;

export const DEFAULT_RATES: RateRules = {
  auth: { capacity: 10, windowMs: MIN },
  roomCreate: { capacity: 10, windowMs: 10 * MIN },
  join: { capacity: 30, windowMs: MIN },
  chat: { capacity: 5, windowMs: 3_000 },
  signal: { capacity: 200, windowMs: 10_000 },
  wsAny: { capacity: 600, windowMs: 10_000 },
  api: { capacity: 600, windowMs: MIN },
  report: { capacity: 10, windowMs: 60 * MIN },
  wsUpgrade: { capacity: 60, windowMs: MIN },
};

function list(v: string | undefined, dflt: string[]): string[] {
  if (v === undefined) return dflt;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8787);
  return {
    port: Number.isInteger(port) && port >= 0 && port < 65536 ? port : 8787,
    host: env.HOST ?? '0.0.0.0',
    dbPath: env.DB_PATH ?? './jam.db',
    // Derive a fixed-length key from SECRET; otherwise random per boot (tickets live 60 s, so that is fine).
    secret: env.SECRET ? createHash('sha256').update(env.SECRET).digest() : randomBytes(32),
    cookieSecure: env.COOKIE_SECURE === '1',
    trustProxy: env.TRUST_PROXY === '1',
    stunUrls: list(env.STUN_URLS, ['stun:stun.l.google.com:19302']),
    turnSecret: env.TURN_SECRET || null,
    turnUrls: list(env.TURN_URLS, []),
    turnTtl: 6 * 3600,
    production: env.NODE_ENV === 'production',
    webDist: env.WEB_DIST ?? resolve(import.meta.dirname, '../../web/dist'),
    log: env.LOG !== '0',
    scryptN: 2 ** 15,
    ticketTtlMs: 60_000,
    heartbeatMs: 15_000,
    reconnectGraceMs: 60_000,
    idleUnlistMs: 30 * MIN,
    sweepMs: MIN,
    bodyLimit: 16 * 1024,
    rates: { ...DEFAULT_RATES },
  };
}

export type ConfigOverrides = Partial<Omit<Config, 'rates'>> & { rates?: Partial<RateRules> };

export function resolveConfig(overrides: ConfigOverrides = {}, env: NodeJS.ProcessEnv = process.env): Config {
  const base = loadConfig(env);
  const { rates, ...rest } = overrides;
  return { ...base, ...rest, rates: { ...base.rates, ...rates } };
}
