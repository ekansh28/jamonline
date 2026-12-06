-- Capacity guard: joins per UTC day (see DAILY_JOIN_LIMIT).
CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT PRIMARY KEY,
  joins INTEGER NOT NULL DEFAULT 0
);
