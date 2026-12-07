-- Measured-delay matchmaking (T3.4).
-- edge_*: the Cloudflare location a user's browser reaches and its measured round trip to it (ms).
-- Never shown to anyone: used only to estimate delay between two users on the same location.
ALTER TABLE users ADD COLUMN edge_colo TEXT;
ALTER TABLE users ADD COLUMN edge_rtt_ms INTEGER;
ALTER TABLE users ADD COLUMN edge_at INTEGER;
-- Delay actually measured between two people who played together (one-way estimate, ms), a < b.
CREATE TABLE IF NOT EXISTS pair_latency (
  a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ms INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 1,
  at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE INDEX IF NOT EXISTS pair_latency_b ON pair_latency (b);
