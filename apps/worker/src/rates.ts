// Rate-limit rules (same numbers as the former Node server).
export interface RateRule { capacity: number; windowMs: number }
export interface RateRules {
  /** login/register/guest/account-delete attempts, per IP */
  auth: RateRule;
  /** room creation, per user */
  roomCreate: RateRule;
  /** room join (ticket issue), per user and per IP */
  join: RateRule;
  /** WS chat messages, per user (in the Room DO) */
  chat: RateRule;
  /** WS signal messages, per connection (in the Room DO) */
  signal: RateRule;
  /** all WS messages, per connection (exceeding closes the socket) */
  wsAny: RateRule;
  /** all /api requests, per IP (per isolate) */
  api: RateRule;
  /** abuse reports, per user (per isolate) */
  report: RateRule;
  /** WS upgrade attempts, per IP (per isolate) */
  wsUpgrade: RateRule;
  /** delay reports (edge probe, measured pairs), per user (per isolate) */
  latency: RateRule;
}

const MIN = 60_000;
export const DEFAULT_RATES: RateRules = {
  auth: { capacity: 10, windowMs: MIN },
  roomCreate: { capacity: 10, windowMs: 10 * MIN },
  join: { capacity: 30, windowMs: MIN },
  chat: { capacity: 5, windowMs: 3_000 },
  latency: { capacity: 6, windowMs: 10 * MIN },
  signal: { capacity: 200, windowMs: 10_000 },
  wsAny: { capacity: 600, windowMs: 10_000 },
  api: { capacity: 600, windowMs: MIN },
  report: { capacity: 10, windowMs: 60 * MIN },
  wsUpgrade: { capacity: 60, windowMs: MIN },
};
