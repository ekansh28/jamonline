import { DatabaseSync, type StatementSync } from 'node:sqlite';

export interface UserRow {
  id: string;
  handle: string;
  display_name: string;
  pw_hash: string;
  instruments: string; // JSON array
  genres: string; // JSON array
  skill: string | null;
  region: string | null;
  bio: string;
  influences: string;
  looking_for_band: number;
  equipment: string;
  availability: string;
  show_region: number;
  discoverable: number;
  created_at: number;
  is_guest: number;
}

export interface RoomRow {
  id: string;
  name: string;
  description: string;
  mode: string;
  visibility: string;
  pw_hash: string | null;
  capacity: number;
  genre: string | null;
  skill: string | null;
  language: string | null;
  region: string | null;
  bpm: number;
  ts_num: number;
  ts_den: number;
  interval_bars: number;
  locked: number;
  invite_code: string;
  creator_id: string | null;
  creator_name: string;
  listed: number;
  created_at: number;
  last_active_at: number;
}

/** Ordered migrations; index + 1 = schema version (PRAGMA user_version). */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    handle TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    pw_hash TEXT NOT NULL,
    instruments TEXT NOT NULL DEFAULT '[]',
    genres TEXT NOT NULL DEFAULT '[]',
    skill TEXT,
    region TEXT,
    bio TEXT NOT NULL DEFAULT '',
    influences TEXT NOT NULL DEFAULT '',
    looking_for_band INTEGER NOT NULL DEFAULT 0,
    equipment TEXT NOT NULL DEFAULT '',
    availability TEXT NOT NULL DEFAULT '',
    show_region INTEGER NOT NULL DEFAULT 1,
    discoverable INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL,
    visibility TEXT NOT NULL,
    pw_hash TEXT,
    capacity INTEGER NOT NULL,
    genre TEXT,
    skill TEXT,
    language TEXT,
    region TEXT,
    bpm REAL NOT NULL,
    ts_num INTEGER NOT NULL,
    ts_den INTEGER NOT NULL,
    interval_bars INTEGER NOT NULL,
    locked INTEGER NOT NULL DEFAULT 0,
    invite_code TEXT NOT NULL UNIQUE,
    creator_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    creator_name TEXT NOT NULL,
    listed INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_active_at INTEGER NOT NULL
  );
  CREATE INDEX rooms_listing ON rooms(visibility, listed, created_at);
  CREATE TABLE room_bans (
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, user_id)
  );
  CREATE TABLE friend_requests (
    from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_id)
  );
  CREATE INDEX friend_requests_to ON friend_requests(to_id);
  CREATE TABLE blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
  );
  CREATE INDEX blocks_blocked ON blocks(blocked_id);
  CREATE TABLE reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    target_id TEXT NOT NULL,
    room_id TEXT,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE bands (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE band_members (
    band_id TEXT NOT NULL REFERENCES bands(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (band_id, user_id)
  );
  CREATE INDEX band_members_user ON band_members(user_id);
  CREATE TABLE rehearsals (
    id TEXT PRIMARY KEY,
    band_id TEXT NOT NULL REFERENCES bands(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    duration_min INTEGER NOT NULL,
    room_id TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX rehearsals_band ON rehearsals(band_id, starts_at);
  CREATE TABLE history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    room_id TEXT NOT NULL,
    room_name TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    left_at INTEGER
  );
  CREATE INDEX history_user ON history(user_id, joined_at);
  `,
  // v2: guest accounts (one-click join from an invite link, no password, expire after a day)
  `
  ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX users_guest ON users(is_guest, created_at);
  `,
];

export class Db {
  raw: DatabaseSync;
  private cache = new Map<string, StatementSync>();

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec('PRAGMA foreign_keys = ON');
    if (path !== ':memory:') {
      this.raw.exec('PRAGMA journal_mode = WAL');
      this.raw.exec('PRAGMA synchronous = NORMAL');
    }
    this.raw.exec('PRAGMA busy_timeout = 2000');
    this.migrate();
  }

  private migrate() {
    const row = this.raw.prepare('PRAGMA user_version').get() as { user_version: number };
    let v = row.user_version;
    while (v < MIGRATIONS.length) {
      this.raw.exec('BEGIN');
      try {
        this.raw.exec(MIGRATIONS[v]);
        v++;
        this.raw.exec(`PRAGMA user_version = ${v}`);
        this.raw.exec('COMMIT');
      } catch (e) {
        this.raw.exec('ROLLBACK');
        throw e;
      }
    }
  }

  stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) { s = this.raw.prepare(sql); this.cache.set(sql, s); }
    return s;
  }

  get<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
    return this.stmt(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: (string | number | null)[]): T[] {
    return this.stmt(sql).all(...params) as T[];
  }

  run(sql: string, ...params: (string | number | null)[]) {
    return this.stmt(sql).run(...params);
  }

  tx<T>(fn: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.raw.exec('COMMIT');
      return r;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }

  close() { this.cache.clear(); this.raw.close(); }
}
