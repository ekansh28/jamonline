# Jamonline: security and privacy

Scope: the web app, the control plane (Node reference server and the Cloudflare Worker port), and the
peer-to-peer media plane. Status markers: ✅ implemented and tested, 🟡 partial, ⬜ open.

## 1. Assets and trust boundaries

- **Assets:** account credentials and sessions, room access (passwords, invites), what people play
  (live audio, local recordings), chat, profile data, IP addresses, TURN credentials, server secrets.
- **Boundaries:** browser ↔ control plane (HTTPS/WSS), browser ↔ browser (DTLS), browser ↔ TURN relay,
  Worker ↔ Durable Objects (Room, Store) (inside Cloudflare).

## 2. Threat model (STRIDE)

| Area | Threat | Mitigation | Status |
|---|---|---|---|
| Auth | Password guessing, credential stuffing | Rate limit 10/min/IP on login/register/guest; slow hashes (PBKDF2-SHA256, 100k iterations by default via `PBKDF2_ITERATIONS`, versioned `p1$iter$salt$hash`, rehash on login when the setting changes; Workers lack native scrypt and have CPU limits); constant-time compare; dummy hash for unknown handles | ✅ tested (Worker) |
| Sessions | Token theft or replay | 32-byte random token in `HttpOnly; SameSite=Lax; Secure` cookie; only SHA-256 of the token stored; 30-day expiry (no-login profiles: 1 year, on that browser only); max 20 sessions/user; logout deletes server-side | ✅ |
| CSRF | Cross-site form/fetch | Every non-GET `/api` needs header `x-jo: 1` (not settable by cross-site forms) and a matching `Origin`; SameSite=Lax | ✅ tested |
| XSS | Script injection via chat/profile | Preact escapes text; no `innerHTML`; CSP `script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'` | ✅ |
| Input | Oversized/invalid payloads | 16 KB JSON cap; every field validated against `LIMITS` and enum lists on the server | ✅ tested |
| Signaling spoofing | Forged `from` on SDP/ICE, cross-room signals | Server stamps `from`; relays only to peers in the same room | ✅ tested |
| Signaling abuse | Flooding, chat spam | WS flood guard (200 msgs/10 s → close 1008), chat 5 msgs/3 s, 500-char cap; heartbeat kills dead sockets | ✅ tested |
| Room access | Joining private/password rooms | Private rooms unlisted; access by invite code (≥ 10 random URL-safe chars), password (hashed) or creator; WS needs a ticket: HMAC-SHA256, 60 s TTL, single-use, bound to user + room + role | ✅ tested |
| Moderation | Disruptive participant | Host/mod: kick (banned from that room for its lifetime), move to listeners, lock room; host-only promote/demote; host handover when host leaves | ✅ tested |
| No-login profiles | Throwaway identities used for abuse | Anyone can use everything with just a name (product decision). Creation is rate-limited like logins (10/min/IP), room creation and joins keep their per-user and per-IP limits, profiles are hidden from Jam Radar until turned on, cannot log in by password until claimed (`POST /api/auth/claim`), and are deleted once no session remains. Bans and blocks are per profile, so a determined abuser can come back under a new name; room hosts can lock rooms or make them invite-only | ✅ tested |
| Capacity | Overload or the plan's daily quota running out mid-jam | `MAX_LIVE_PEOPLE` and `DAILY_JOIN_LIMIT` refuse new joins with 503 `service_full` / `daily_limit` and a clear message; people already in a room can reconnect. If Cloudflare itself refuses (e.g. error 1027), the client shows a "usage limit reached, try later" message | ✅ tested |
| TURN | Credential leakage, open relay abuse | Time-limited REST credentials (`expiry:userId`, HMAC-SHA1, 6 h) or Cloudflare Realtime TURN short-lived keys; issued only to logged-in users; secret never sent to the client | ✅ (coturn format tested) |
| Media confidentiality | Eavesdropping on audio | WebRTC mandates DTLS-SRTP for tracks and DTLS for DataChannels. Encryption is **hop-by-hop between the two browsers**; a TURN relay forwards ciphertext it cannot decrypt. **We do not claim end-to-end encryption** beyond that: a future SFU terminates DTLS and could access audio unless insertable-streams E2EE is added | ✅ (as stated) |
| Privacy: IPs | ICE candidates reveal public (and possibly local) IPs to the other musicians in a room | Inherent to direct P2P. Mitigations: IPs are never stored or shown in profiles; logs truncate IPv4 last octet; `relayOnly` (TURN-only) mode exists in `PeerLink` but has **no UI toggle yet** | 🟡 |
| Privacy: location | Precise location exposure | Only a coarse region (9 values), optional, hideable (`showRegion`); Radar returns `regionDistance = -1` for hidden regions | ✅ |
| Privacy: measured delay | Delay data hinting at where someone is | Stored per user: the Cloudflare location code (`cf.colo`, a data centre, set by the server) and the round trip to it, at most every 6 h; per pair: smoothed delay between two people who played together. Never returned by any API; Radar shows only the estimate between you and a match, and the same-location estimate only for people who show their region. Deleted with the account (FK cascade) | ✅ |
| Recording | Recording without people knowing | Starting a recording broadcasts a visible banner to everyone ("X is recording this session on their device"); recordings stay on the recorder's device (IndexedDB), nothing is uploaded. There is **no opt-out/consent gate** yet: others are notified, not asked | 🟡 |
| Account deletion | Data left behind | Password-confirmed delete removes user, sessions, memberships, friendships; open sockets closed (4002). Reports *about* the user are kept for moderation; reporter link removed from their own reports | ✅ tested |
| Abuse reporting | No follow-up on reports | Reports and blocks stored; blocked users' chat filtered per recipient; **no moderator review UI or admin role yet** | 🟡 |
| Headers | Clickjacking, sniffing, cross-origin leaks | CSP, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy` (microphone/midi self only), COOP `same-origin` + COEP `require-corp` (needed for SharedArrayBuffer) | ✅ |
| Secrets | Ticket/TURN keys in code or client | Worker: `wrangler secret put SECRET`, `TURN_SECRET` / Cloudflare TURN API token; Node: env vars. Nothing privileged in the client bundle; a random per-boot key is used (with a warning) if `SECRET` is missing | ✅ |
| DoS | Room/account spam | Room creation 10 per 10 min per user; join 30/min; Worker uses the rate-limiting binding (per location, best effort) | 🟡 |
| Sessions | Revoked session still used | Logout deletes the session row and forgets it in that instance. To save a Store round trip, GETs plus room create and room join may reuse a lookup the same instance made up to `SESSION_CACHE_MS` (30 s) earlier, so a session revoked on another instance can still do those for at most 30 s. Every other write asks the Store | 🟡 |
| Logging | Sensitive data in logs | Structured JSON; never logs passwords, tokens, cookies; IPs truncated | ✅ |

## 3. Open items (ordered)

1. UI toggle for **relay-only mode** ("hide my IP from other musicians"), with the latency cost shown.
2. ~~**Recording consent**~~ Done: "Don't record me" on your card. Honoured by the recorder of every
   up-to-date client (no stem, not in the Mix, silenced if set mid-take) and shown in the banners. It is a
   courtesy enforced by the app, not a guarantee: anyone can record their own speakers.
3. **Moderator/admin tooling**: report queue, account suspension, room takedown.
4. Disposable-name filtering.
5. Durable, cross-location rate limits for auth on the Worker (DO-backed counter for login).
6. Independent review of the Worker port (cookie flags, PBKDF2 iteration count vs CPU limit, DO
   authorization of every message) before public launch.
7. Content-moderation policy and abuse contact published on the site.
8. Dependency audit in CI (`npm audit`), CSP violation reporting endpoint.

## 4. Operating checklist

- [ ] `SECRET` set with `wrangler secret put` (≥ 32 random bytes), rotated on compromise (invalidates tickets only).
- [ ] TURN configured: Cloudflare Realtime TURN key or coturn `use-auth-secret` with `TURN_SECRET`.
- [ ] Cookies `Secure` in production (HTTPS only).
- [ ] Store DO point-in-time recovery restore tested.
- [ ] `_headers` deployed and `crossOriginIsolated === true` checked on the live site.
