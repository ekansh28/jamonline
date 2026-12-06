import type { RoomRow, UserRow } from './rows.ts';

export type { RoomRow, UserRow };
export { ROOM_COLS, USER_COLS } from './rows.ts';

type P = string | number | null;

/** Tiny D1 convenience wrapper. */
export class Db {
  d1: D1Database;
  constructor(d1: D1Database) { this.d1 = d1; }
  prep(sql: string, ...params: P[]) { return this.d1.prepare(sql).bind(...params); }
  async get<T>(sql: string, ...params: P[]): Promise<T | undefined> {
    return (await this.prep(sql, ...params).first<T>()) ?? undefined;
  }
  async all<T>(sql: string, ...params: P[]): Promise<T[]> {
    return (await this.prep(sql, ...params).all<T>()).results;
  }
  run(sql: string, ...params: P[]) { return this.prep(sql, ...params).run(); }
  /** Atomic: D1 runs a batch as one transaction. */
  batch(stmts: D1PreparedStatement[]) { return this.d1.batch(stmts); }
}
