-- Jamonline D1 schema (port of the former Node server's SQLite schema v1 + v2 guest accounts).
-- D1 enforces foreign keys, so the ON DELETE clauses below do the account-deletion cascades.
-- Live room state (peers, chat, bans, tickets) lives in the Room Durable Object; the rooms table carries a
-- mirror of what the listing needs (occupancy, live host name, musicians' instruments), written by the DO.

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
  created_at INTEGER NOT NULL,
  -- guest accounts: one-click join from an invite link, no password, removed after a day
  is_guest INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX users_guest ON users(is_guest, created_at);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);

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
  created_at INTEGER NOT NULL,
  -- a room is listed while occupied or for IDLE_UNLIST_MS (30 min) after it was last active
  last_active_at INTEGER NOT NULL,
  -- live mirror written by the Room Durable Object
  occupancy INTEGER NOT NULL DEFAULT 0,
  live_host TEXT,
  live_instruments TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX rooms_listing ON rooms(visibility, last_active_at);
CREATE INDEX rooms_occupied ON rooms(occupancy) WHERE occupancy > 0;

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
CREATE INDEX history_open ON history(user_id) WHERE left_at IS NULL;
