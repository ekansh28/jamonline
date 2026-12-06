# Deploying Jamonline to Cloudflare

The whole control plane is one Cloudflare Worker (`apps/worker`, config in `apps/worker/wrangler.jsonc`):

| Piece | Cloudflare product | Binding |
|---|---|---|
| REST API (`/api/*`) and WebSocket entry (`/ws`) | Worker | – |
| One live session per room (signaling, chat, roles, bans, tickets) | Durable Object `Room`, SQLite-backed, WebSocket Hibernation API | `ROOM` |
| Accounts, sessions, rooms, social, history | D1 database `jamonline` | `DB` |
| The SPA (`apps/web/dist`), incl. COOP/COEP headers from `_headers` | Workers Static Assets | `ASSETS` |
| Auth / room-create / join throttling | Workers Rate Limiting | `AUTH_LIMITER`, `CREATE_LIMITER`, `JOIN_LIMITER` |
| Session + guest cleanup, occupancy reconciliation | Cron Trigger `*/10 * * * *` | – |
| NAT traversal relay (optional) | Cloudflare Realtime TURN, or your own coturn | – |

Audio never touches Cloudflare: it flows peer to peer (or through TURN).

## Deploy with Cloudflare Workers Builds (no API token)

In the Cloudflare dashboard: Workers & Pages > Create > Import a repository > pick this repo, then set
- Root directory: `/`
- Build command: `npm ci && npm run build`
- Deploy command: `cd apps/worker && npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`

The D1 database must exist and its id must be in `apps/worker/wrangler.jsonc` first
(`npx wrangler d1 create jamonline`). Every push to the production branch then deploys.

## Automatic deploys from GitHub Actions

`.github/workflows/deploy.yml` runs type-checks, the worker and web test suites and the build on every
push and pull request. On pushes to `main` it then deploys:

1. finds or creates the D1 database `jamonline` and writes its id into `wrangler.jsonc` (`scripts/cf-prepare.mjs`),
2. applies D1 migrations remotely,
3. builds the SPA and runs `wrangler deploy`,
4. creates the `SECRET` ticket key once if it does not exist,
5. smoke-tests `/api/health` and the COOP/COEP headers on the printed `*.workers.dev` URL.

One-time setup in the GitHub repository (Settings > Secrets and variables > Actions):

| Name | Kind | Value |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | secret | Cloudflare dashboard > My Profile > API Tokens > Create Token > template **Edit Cloudflare Workers**, then add the permission **Account > D1 > Edit** |
| `CLOUDFLARE_ACCOUNT_ID` | secret | Cloudflare dashboard > Workers & Pages > Account ID (right-hand column) |
| `PBKDF2_ITERATIONS` | variable (optional) | Leave unset on the Free plan (CI uses 10000 to stay inside the 10 ms CPU limit). On the Paid plan set `100000`. |

Then run the workflow (Actions > Test and deploy > Run workflow) or push to `main`.

## Manual first-time deploy

Run from the repository root unless noted. Needs Node ≥ 22.18 and a Cloudflare account.

```bash
npm install
cd apps/worker

# 1. Log in (opens a browser).
npx wrangler login

# 2. Create the D1 database, then paste the printed database_id into wrangler.jsonc
#    (d1_databases[0].database_id, replacing the 00000000-... placeholder).
npx wrangler d1 create jamonline

# 3. Create the schema in the remote database.
npx wrangler d1 migrations apply DB --remote

# 4. Build the SPA and deploy the Worker + Durable Object + assets.
cd ../.. && npm run deploy && cd apps/worker

# 5. Ticket signing key (optional). If unset, the Worker generates one on first use and keeps it in D1
#    (table app_secrets), so deploys through Cloudflare Workers Builds need no secret step.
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
| `SECRET` | secret | random per isolate | HMAC key for room tickets. **Required in production** (tickets are issued and checked by different isolates). |
| `PBKDF2_ITERATIONS` | var | `100000` | Password hashing cost (Workers' maximum is 100000). See plan limits below. |
| `STUN_URLS` | var | `stun:stun.l.google.com:19302` | Comma-separated STUN servers. |
| `TURN_URLS` / `TURN_SECRET` | var / secret | empty | coturn REST credentials. |
| `CF_TURN_KEY_ID` / `CF_TURN_KEY_API_TOKEN` | secrets | empty | Cloudflare Realtime TURN. |
| `TRUST_PROXY` | var | off | Only if another proxy sits in front of Cloudflare: use the right-most `X-Forwarded-For` instead of `CF-Connecting-IP`. |
| `LOG` | var | on | `0` disables the JSON request/room logs (Workers Logs are enabled via `observability`). |

Local development reads secrets from `apps/worker/.dev.vars` (copy `.dev.vars.example`; never commit it).

## Updating

```bash
npx wrangler d1 migrations apply DB --remote   # only when apps/worker/migrations/ has new files (run in apps/worker)
npm run deploy                                 # from the repo root: builds apps/web, then wrangler deploy
```

Apply schema migrations **before** deploying code that needs them, and keep migrations additive
(new columns with defaults, new tables) so the previous Worker version still runs against the new schema.

## Plan limits that matter

- **CPU per request (password hashing).** Register, login, account deletion and joining a
  password-protected room run PBKDF2-SHA256. At 100 000 iterations that is roughly 40–80 ms of CPU
  (measured locally: register ≈ 90 ms wall time including D1). The **Free plan allows 10 ms CPU per
  request**, so on Free set `PBKDF2_ITERATIONS` to about `10000` in `wrangler.jsonc` (weaker against
  offline cracking if the database leaks) or use the **Paid plan** (30 s default CPU limit). Every stored
  hash records its own iteration count and login re-hashes to the current setting, so you can change the
  value at any time without locking anyone out. Every other endpoint uses well under 10 ms CPU.
- **Durable Objects / WebSockets.** Each room is one Durable Object; all its sockets terminate there.
  With the Hibernation API an idle room is not billed for duration, even while sockets stay open.
  Incoming WebSocket messages count as requests at a 20:1 ratio; outgoing messages are free. A client
  sends a clock sync every 10 s plus signaling bursts while peers connect, so a 6-person, 2-hour jam is
  on the order of a few thousand billable request units. Free plan: 100 000 DO requests and
  13 000 GB-s per day; Paid: 1 M requests and 400 000 GB-s per month included
  ([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)).
  The Free plan can use SQLite-backed Durable Objects, which is what `Room` is.
- **D1.** Each API call does 1–4 small queries; the Room DO writes to D1 on join/leave, room-setting
  changes and chat-block lookups, never per audio packet.
- **Rate Limiting binding.** Limits are per Cloudflare location and the period must be 10 or 60 s, so
  room creation is throttled at 10/min rather than the old 10 per 10 min.

## Rolling back

```bash
cd apps/worker
npx wrangler deployments list           # recent versions with their ids
npx wrangler rollback <version-id>      # serve a previous version again (Worker code + assets)
```

- A rollback does not undo D1 migrations or data. To restore data, use D1 Time Travel:
  `npx wrangler d1 time-travel info jamonline` then
  `npx wrangler d1 time-travel restore jamonline --timestamp=<unix-seconds or RFC 3339>`.
- Durable Object class migrations (`migrations` in `wrangler.jsonc`) cannot be rolled back; never
  rename or delete the `Room` class without a new migration tag.
- Live rooms survive a rollback or deploy only partly: deploys restart Durable Objects and drop open
  WebSockets without close events. Clients reconnect automatically (the first musician back becomes
  host), and the cron corrects stale occupancy in the room listing within about 20 minutes.

## Running it locally exactly like production

```bash
npm run build                       # apps/web/dist incl. _headers
npm run dev -w apps/worker          # applies migrations to the local D1, then wrangler dev on :8787
node e2e/studio.e2e.mjs http://127.0.0.1:8787
```

`npm run dev` (root) runs the Worker on :8787 and Vite on :5173 (Vite proxies `/api` and `/ws`).
