import type { Config } from './config.ts';
import type { Db } from './db.ts';
import type { Logger } from './http.ts';
import type { RateLimiter } from './ratelimit.ts';

/** Shared services handed to every module. */
export interface AppCtx {
  config: Config;
  db: Db;
  limiter: RateLimiter;
  log: Logger;
}
