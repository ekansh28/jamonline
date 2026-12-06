-- Server-side generated keys, used when no SECRET is configured with `wrangler secret put`
-- (e.g. deploys through Cloudflare Workers Builds). Never exposed through any API.
CREATE TABLE IF NOT EXISTS app_secrets (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
