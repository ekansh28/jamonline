# Deploying Jamonline to Cloudflare

The whole control plane is one Cloudflare Worker (code in `apps/worker`, config in the root `wrangler.jsonc`):

| Piece | Cloudflare product | Binding |
|---|---|---|
| REST API (`/api/*`) and WebSocket entry (`/ws`) | Worker | – |
| One live session per room (signaling, chat, roles, bans, tickets) | Durable Object `Room`, SQLite-backed, WebSocket Hibernation API | `ROOM` |
| Accounts, sessions, rooms, social, history | Durable Object `Store` (one SQLite-backed instance; migrations in `apps/worker/migrations/` run automatically on start) | `STORE` |
| The SPA (`apps/web/dist`), incl. COOP/COEP headers from `_headers` | Workers Static Assets | `ASSETS` |
| Auth / room-create / join throttling | Workers Rate Limiting | `AUTH_LIMITER`, `CREATE_LIMITER`, `JOIN_LIMITER` |
| Session + guest cleanup, occupancy reconciliation | Cron Trigger `*/10 * * * *` | – |
| NAT traversal relay (optional) | Cloudflare Realtime TURN, or your own coturn | – |

Audio never touches Cloudflare: it flows peer to peer (or through TURN).

The database lives in a Durable Object rather than D1 so a deploy needs no database to be created
first and no extra API-token permissions. The code talks to it through a small D1-compatible facade
(`apps/worker/src/store.ts`), so moving to D1 later is a config change.

## Deploy with Cloudflare Workers Builds (recommended, no API token)

Cloudflare dashboard > Workers & Pages > Create > Import a repository > pick this repo, and keep the
defaults (root directory `/`, deploy command `npx wrangler deploy`). `wrangler.jsonc` has a
`build.command` (`node scripts/build-web.mjs`) that installs dependencies if needed and builds the SPA
before upload, so nothing else has to be configured. Every push to `main` then deploys.

The ticket signing key is generated on first use and kept in the Store (table `app_secrets`), so no
secret step is needed. `.github/workflows/ci.yml` only runs type-checks, tests and the build.

## Capacity guard

Two vars in `wrangler.jsonc` stop new joins cleanly before things break. People already in a room can
always reconnect; newcomers see "Jamonline is full right now" or "today's free usage limit" instead of
a broken session.

| Var | Default | Meaning |
|---|---|---|
| `MAX_LIVE_PEOPLE` | `300` | Most people in live rooms across the service at once. |
| `DAILY_JOIN_LIMIT` | `1500` | Most room joins per UTC day. Sized for the Free plan's 100,000 Durable Object requests/day: since the 2026-12-07 traffic cut a 2-hour jam costs about 20–30 request units per person in the room object (was ~400) plus Store queries from page loads; 1,500 leaves a 2× margin. Estimate from message rates, not a measurement. On the Paid plan set `0` (off) or raise it. |

If Cloudflare itself refuses requests (plan limit hit, error 1027), the app shows "usage limit reached,
try again later".

## Manual deploy

Needs Node ≥ 22.18 and a Cloudflare account. From the repository root:

```bash
npm install
npx wrangler login     # opens a browser
npx wrangler deploy    # builds apps/web, then uploads Worker + Durable Objects + assets
# Optional: a fixed ticket key instead of the generated one
openssl rand -base64 32 | npx wrangler secret put SECRET
```

`wrangler deploy` prints the `*.workers.dev` URL. To use your own domain, add a Custom Domain to the
Worker in the dashboard (Workers & Pages > jamonline > Settings > Domains & Routes) or a `routes` entry
in `wrangler.jsonc`. Cookies get `Secure` automatically because Cloudflare serves HTTPS.

Rate Limiting `namespace_id`s (`1001`–`1003`) must be unique within your account; change them if
another Worker already uses those numbers.

### TURN (optional but recommended)

About 10–20 % of users sit behind NATs that need a relay. Pick one:

- **Cloudflare Realtime TURN**: dashboard > Realtime > TURN Server > Create. Then
  ```bash
  npx wrangler secret put CF_TURN_KEY_ID
  npx wrangler secret put CF_TURN_KEY_API_TOKEN
  ```
  `/api/ice` then calls `POST https://rtc.live.cloudflare.com/v1/turn/keys/{CF_TURN_KEY_ID}/credentials/generate-ice-servers`
  with `{"ttl": 21600}` for each logged-in user and returns the relay servers it gets back (on failure
  it logs and falls back to STUN only).
- **coturn** (`use-auth-secret`): set `TURN_URLS` in `wrangler.jsonc` `vars` (comma-separated, e.g.
  `turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349`) and
  `npx wrangler secret put TURN_SECRET` with coturn's `static-auth-secret`.

### Variables

| Name | Kind | Default | Purpose |
|---|---|---|---|
| `SECRET` | secret | generated, stored in the Store | HMAC key for room tickets. Optional. |
| `PBKDF2_ITERATIONS` | var | `100000` | Password hashing cost (Workers' maximum is 100000). See plan limits below. |
| `STUN_URLS` | var | `stun:stun.l.google.com:19302` | Comma-separated STUN servers. |
| `TURN_URLS` / `TURN_SECRET` | var / secret | empty | coturn REST credentials. |
| `CF_TURN_KEY_ID` / `CF_TURN_KEY_API_TOKEN` (or `TURN_KEY_ID` / `TURN_KEY_API_TOKEN`) | secrets | empty | Cloudflare Realtime TURN. Credentials are minted per `/api/ice` call (3 s timeout, STUN-only if it fails), port-53 URLs are dropped, and browsers reuse them for half their lifetime. |
| `TRUST_PROXY` | var | off | Only if another proxy sits in front of Cloudflare: use the right-most `X-Forwarded-For` instead of `CF-Connecting-IP`. |
| `LOG` | var | on | `0` disables the JSON request/room logs (Workers Logs are enabled via `observability`). |

Local development reads secrets from `apps/worker/.dev.vars` (copy `.dev.vars.example`; never commit it).

## Updating

Push to `main` (Workers Builds) or run `npx wrangler deploy` from the repo root. New files in
`apps/worker/migrations/` are applied by the Store when it starts; list them in `MIGRATIONS` in
`store.ts`. Keep migrations additive (new columns with defaults, new tables) so the previous Worker
version still runs against the new schema.

## Plan limits that matter

- **CPU per request (password hashing).** Register, login, account deletion and joining a
  password-protected room run PBKDF2-SHA256. At 100 000 iterations that is roughly 40–80 ms of CPU
  (measured locally: register ≈ 90 ms wall time). The **Free plan allows 10 ms CPU per
  request**, so on Free set `PBKDF2_ITERATIONS` to about `10000` in `wrangler.jsonc` (weaker against
  offline cracking if the database leaks) or use the **Paid plan** (30 s default CPU limit). Every stored
  hash records its own iteration count and login re-hashes to the current setting, so you can change the
  value at any time without locking anyone out. Every other endpoint uses well under 10 ms CPU.
- **Durable Objects / WebSockets.** Each room is one Durable Object; all its sockets terminate there.
  With the Hibernation API an idle room is not billed for duration, even while sockets stay open.
  Incoming WebSocket messages count as requests at a 20:1 ratio; outgoing messages are free. A client
  re-syncs its clock every 30 s only while the metronome runs (5 min otherwise), sends a keepalive the
  runtime answers without waking the room, and signaling bursts while peers connect. Room-list updates
  are coalesced by a 3 s alarm (`MIRROR_DELAY_MS`) and a join is one Store call, so a 6-person, 2-hour
  jam is on the order of 150–200 billable request units. Free plan: 100 000 DO requests and
  13 000 GB-s per day; Paid: 1 M requests and 400 000 GB-s per month included
  ([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
  The Free plan can use SQLite-backed Durable Objects, which is what `Room` is.
- **Store DO.** Each API call does 1–4 small queries against one Durable Object (each is a DO request
  on the bill); the Room DO writes to it on join/leave, room-setting changes and chat-block lookups,
  never per audio packet. A single Store handles roughly 1 000 simple queries per second; shard or move
  to D1 well before that.
- **Rate Limiting binding.** Limits are per Cloudflare location and the period must be 10 or 60 s, so
  room creation is throttled at 10/min rather than the old 10 per 10 min.

## Rolling back

```bash
npx wrangler deployments list           # recent versions with their ids
npx wrangler rollback <version-id>      # serve a previous version again (Worker code + assets)
```

- A rollback does not undo Store migrations or data. SQLite-backed Durable Objects keep 30 days of
  point-in-time recovery (`ctx.storage.getBookmarkForTime` / `onNextSessionRestoreBookmark`).
- Durable Object class migrations (`migrations` in `wrangler.jsonc`) cannot be rolled back; never
  rename or delete the `Room` or `Store` class without a new migration tag.
- Live rooms survive a rollback or deploy only partly: deploys restart Durable Objects and drop open
  WebSockets without close events. Clients reconnect automatically (the first musician back becomes
  host), and the cron corrects stale occupancy in the room listing within about 20 minutes.

## Running it locally exactly like production

```bash
npm run build                       # apps/web/dist incl. _headers
npm start                           # wrangler dev on :8787 (Store migrates itself)
node e2e/studio.e2e.mjs http://127.0.0.1:8787
```

`npm run dev` (root) runs the Worker on :8787 and Vite on :5173 (Vite proxies `/api` and `/ws`).
