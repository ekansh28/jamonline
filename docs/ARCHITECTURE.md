# Jamonline: architecture

Contract between client and server: [`packages/protocol/index.ts`](../packages/protocol/index.ts).
Measured numbers: [PERFORMANCE.md](PERFORMANCE.md). Decisions and phases: [PLAN.md](PLAN.md).

## 1. System overview

```
                 Control plane (HTTPS + WebSocket, small JSON)            Media plane (UDP, peer to peer)
 ┌──────────────┐   REST /api/*   ┌──────────────────────────────┐
 │ Browser A    │ ───────────────▶│ Cloudflare Worker            │
 │ Preact SPA   │                 │  auth, rooms, social, ICE    │──▶ Store DO (users, sessions, rooms,
 │ AudioWorklets│   WS /ws        │  tickets (HMAC, 60 s, 1-use) │        friends, bands, history)
 │ WebCodecs    │ ───────────────▶│ Durable Object "Room" (1/room)│
 └──────┬───────┘                 │  peers, roles, chat, tempo,  │
        │                         │  metronome, rec notice, clock│
        │                         └──────────────────────────────┘
        │  DTLS-SRTP (transport A) / DTLS-SCTP DataChannel (transport B)
        ├──────────────────────────────────────────────▶ Browser B   (direct, host/srflx candidates)
        └──────────────▶ TURN relay (Cloudflare Realtime TURN or coturn) ─────▶ Browser C   (strict NATs)
```

- **Control plane** never carries audio. It authenticates, admits people to rooms, relays SDP/ICE,
  and keeps shared musical state (BPM, time signature, metronome start, interval length, lock,
  recording notice). Every message is small JSON; the room's Durable Object is the single writer of
  room state, so there are no races between edge locations.
- **Media plane** is a full mesh of `RTCPeerConnection`s (one per pair). Audio goes straight between
  browsers unless ICE has to fall back to a TURN relay. No server decodes, mixes or transcodes audio.
- The control plane is a single Cloudflare Worker (`apps/worker`): REST + `/ws` routing in the Worker,
  one `Room` Durable Object per room (WebSocket Hibernation API), a `Store` Durable Object (SQLite) for accounts/rooms/social, and the
  SPA as static assets. Deploy steps: [DEPLOY.md](DEPLOY.md).

## 2. Client module map (`apps/web/src`)

| Folder | Responsibility | Key modules |
|---|---|---|
| `audio/` | Everything sample-level. No UI. | `engine.ts` (AudioContext, devices, `InputChain`, meters, playout), `worklets/processors.worklet.ts` (`jam-input`, `jam-meter`, `jam-playout`, `jam-impulse`, `jam-detect`, `jam-click`, `jam-rec`), `jitter.ts` (adaptive buffer + drift), `ring.ts` (SAB ring), `resample.ts`, `mixer.ts`, `metronome.ts`, `recorder.ts` + `wav.ts`, `latency-test.ts` + `onset.ts` |
| `net/` | Transport and signaling. No UI. | `signaling.ts` (WS + reconnect + clock), `clock.ts`, `peer.ts` (`PeerLink`, perfect negotiation, ICE restart), `transport-track.ts` (A), `transport-codec.ts` (B), `packet.ts`, `reorder.ts`, `seqstats.ts`, `sdp.ts` (Opus munging), `stats.ts` |
| `studio/` | Orchestration + studio screens | `session.ts` (`JamSession`: owns engine, input, links, mixer, metronome, recorder; exposes coarse signals), `studio.tsx`, `setup-wizard.tsx`, `diagnostics.tsx`, `audio-check.ts`, `meters.ts` (single rAF loop), `interval.ts`, `prefs.ts` |
| `ui/` | Design-system primitives | `Fader`, `PanKnob`, `Meter`, `LatencyBadge`, `Button`, `Dialog`, `toast`, `AppShell`, icons |
| `pages/` | Non-realtime pages, each a lazy chunk | landing, auth, dashboard, rooms, create-room, radar, profile, bands, recordings, settings, invite |

Rule: rapidly changing audio data (levels, buffer fill) is read from typed-array views inside one
`requestAnimationFrame` loop and written to per-meter signals that only touch a CSS variable. It never
enters component state. The loop stops when the tab is hidden.

## 3. Worker (`apps/worker`)

- `fetch` handler: REST routes from `apps/web/src/api.ts`, CSRF header check (`x-jo: 1` + Origin),
  validation against `LIMITS`, PBKDF2-SHA256 password hashes, session cookie (`HttpOnly; SameSite=Lax;
  Secure`), guest identities, rate limiting binding, TURN credentials.
- `/ws?ticket=…` is forwarded to the room's Durable Object (`idFromName(roomId)`), which accepts the
  socket with the WebSocket Hibernation API and stores per-socket peer data as an attachment so the
  object can sleep between messages.
- Static assets (the Vite build) are served by Workers static assets with SPA fallback; a `_headers`
  file sets COOP/COEP/CSP so `crossOriginIsolated` is true.
- A cron trigger sweeps expired sessions, guests and stale rooms.

## 4. Signaling protocol (summary)

Client → server: `signal` (SDP/ICE to one peer, `from` is stamped by the server), `chat`, `state`
(ready/muted/instrument), `room` (BPM, time signature, lock, interval bars; host/mod only), `metro`
(start/stop; server sets `startAt` = now + 1.5 s), `rec` (recording notice), `mod`
(kick/promote/demote/spectate), `clock` (ping). `stats` is still accepted but clients no longer send it: per-link
numbers stay in the browser, because uploading them was the largest per-person cost of the room object.
The WebSocket URL carries `caps=d|e` (can decode / encode the broadcast stream) for the listener tree.
A plain-text `ping` every 30 s keeps proxies from closing the socket and is answered by the runtime
(`setWebSocketAutoResponse`) without waking the room.
Server → client: `welcome`, `peer-join`, `peer-leave`, `peer-update`, `signal`, `chat`, `room`, `clock`,
`kicked`, `error`. Close codes 4000 replaced, 4001 kicked, 4002 account deleted, 4003 refused are
terminal (no reconnect).

## 5. Audio graph per participant

```
mic/interface ─▶ MediaStreamSource ─▶ jam-input (gain, routing, peak/RMS, clip count) ─┬─▶ self strip (monitor, default off) ─┐
                                                                                      └─▶ sendGain (mute) ─┬─▶ MediaStreamDestination ─▶ track (A)
                                                                                                           └─▶ jam-input tap ─▶ SAB ring ─▶ CodecSender (WebCodecs Opus) ─▶ DataChannels (B)
per remote peer:  PeerLink.output (A track source + B jam-playout) ─▶ [interval: DelayNode] ─▶ strip (pan, fader, mute/solo, meter) ─┐
metronome:        jam-click (synthesised, sample-accurate) ─▶ gain ───────────────────────────────────────────────────────────────┤
                                                                                                         master gain ─▶ jam-meter ─▶ destination
recorder:         jam-rec per lane (you, each remote strip input, master), all start on the same context frame
```

- **Encode once.** Transport B encodes one Opus stream and fans packets out to every peer's channel.
  Transport A uses one shared track, but WebRTC runs one encoder per `RTCPeerConnection`.
- **Off the main thread.** Where the page is cross-origin isolated and the browser can transfer an
  `RTCDataChannel` to a worker, Transport B runs in `net/codec-worker.ts`: the audio channels move there the
  moment they are created, encoders read the capture rings and decoders write the playout rings directly
  (shared memory), and listener relays forward packets there too. Only playout nodes and the control
  channel stay on the page. `e2e/jank.e2e.mjs`: a page busy 20 / 40 ms in every 100 ms grew the receive
  buffer by 20 / 55 ms on the main-thread path and by 6 / 12 ms with the worker. `?mainthread` forces the
  old path.
- **Personal mix only.** Faders, pans, mute/solo affect only the local graph. Other musicians always
  receive your post-gain, pre-monitor signal.
- **Device changes.** `devicechange` refreshes lists (debounced); a track `ended` event shows a
  reconnect banner; a missing saved device falls back to the default input.

## 6. Timing

- **Clock sync.** NTP-style pings: 8 fast at connect, then every 30 s while shared timing is in use
  (metronome running or Interval mode), every 5 min otherwise, and never again for listeners in a
  room with no timing. Moving to the 30 s cadence starts with a short burst. Samples older than 15 min
  are dropped so a slow cadence still tracks drift. Each sample gives
  `offset = s − (c0 + c1)/2`; the lowest-RTT sample of the last 16 wins (error ≤ RTT/2) and the
  estimate is smoothed to avoid jumps.
- **Metronome.** Host sets `startAt` (server ms of bar 1, beat 1). Each client maps it to a context frame
  using `getOutputTimestamp()` so the click is *heard* at that wall-clock instant, then `jam-click`
  synthesises clicks on exact frame boundaries. Everyone hears the others late by the path latency.
- **Interval mode.** Interval length `I = 60000/BPM × beatsPerBar × bars` ms. A remote stream arriving
  `L` ms late (network one-way + receive buffer) is delayed by `I − L` (wrapped into `[0, I)`, max
  178.9 s) so what someone played in interval *k* is heard aligned in interval *k+1*. Delays are only
  re-applied when they move by ≥ 4 ms to avoid pitch wobble.
- **Jitter buffer (B).** Ring buffer fed by decoded frames; target headroom starts at one render quantum +
  one packet and adapts within [quantum + 8 frames, 250 ms] from the low envelope of buffer fill over
  0.5 s windows. Underruns trigger concealment (last frame repeated with a fade). **Drift** between the
  two sound cards is estimated from the fill trend and corrected with a Hermite resampler limited to
  ±2000 ppm. A's buffer is the browser's NetEq, nudged with `jitterBufferTarget`.

## 7. Reconnection

| Failure | Behaviour |
|---|---|
| WebSocket drop | Exponential backoff 0.5 s → 10 s with jitter; fresh single-use ticket each time; `welcome` reconciles peers. P2P audio keeps flowing meanwhile. |
| ICE `disconnected` | Wait 2.5 s (Wi-Fi blips often self-heal), then ICE restart. |
| ICE `failed` | Immediate ICE restart; marked failed after 15 s. |
| Input unplugged | Banner + "Reconnect input"; saved device missing → default input. |
| Kicked / replaced | Terminal close code, clear message, no retry. |

## 8. Scaling

**Listener broadcast tree (rooms up to 60).** Musicians stay a full mesh (≤ 6). Listeners are not
connected to every musician. The Room object plans a tree (`apps/worker/src/feed.ts`, pure and
unit-tested): the oldest listener whose browser can encode Opus is the **mix node**. It receives every
musician directly, sums their channels at unity gain (after Interval alignment, before its personal
faders) and encodes **one** stream (WebCodecs Opus, 20 ms frames, 96 kb/s). Every other listener gets
that stream from a parent listener over the existing `audio` data channel and forwards the packets
unchanged to at most `LIMITS.feedFanout` = 3 children. Parent pointers travel in `Peer.up` (null =
straight from the musicians), so every client derives its own links; existing parents are kept when
still valid, so a leave only re-homes the leaver's children, and a leaving mix node is replaced by the
next capable listener without rebuilding its children's connections (`PeerLink.setCodecSender`).
Listeners never send audio (`noTrack`). Listeners without a WebCodecs decoder fall back to direct
links from the musicians.

| | Before | With the tree |
|---|---|---|
| Musician upload with L listeners | (M−1) + L streams | (M−1) + 1 streams |
| Listener upload | 0 | ≤ 3 × ~0.11 Mb/s |
| 60 people (6 + 54) | not allowed (max 16) | depth ≤ 4 (1 + 3 + 9 + 27 + 81) |
| Extra delay for listeners | 0 | per hop: network + ~40 ms buffer; fine for an audience |
| Server work | signaling | signaling + an O(listeners) re-plan on join/leave |

Verified by `e2e/tree.e2e.mjs` (host + 6 listeners, all hear the band, host has one listener link,
the mix node leaving heals the tree) and `e2e/group.e2e.mjs`.

**Mesh math.** With N musicians and per-stream rate *b*, each musician sends and receives (N−1)·*b*.
Estimated wire rates (computed from packet sizes, not measured): B at 5 ms frames ≈ 160 kb/s Opus +
~100 B overhead × 200 pkt/s ≈ **0.32 Mb/s** per stream; A at 10 ms ≈ 160 kb/s + ~58 B × 100 pkt/s ≈
**0.21 Mb/s**. At N = 6 with B: 1.6 Mb/s up and down per person, acceptable on most broadband, so the
mesh cap is 6 musicians (`LIMITS.meshMusicians`), further joiners are listeners.

**When to add an SFU:** rooms > 6 musicians, many listeners, or networks where uplink is the bottleneck.
An SFU makes uplink 1·*b* and adds one server hop (a regional server keeps that to a few ms).

| | [mediasoup](https://mediasoup.org/documentation/v3/scalability/) | [LiveKit](https://github.com/livekit/livekit) |
|---|---|---|
| Form | Node/Rust library + C++ workers; you write signaling | Go server on Pion, own signaling + SDKs, Apache-2.0 |
| Capacity | ~500 consumers per worker (one core), scale by workers/hosts, `pipeToRouter` | Distributed, multi-region features built in |
| Fit | Full control, fits our existing protocol; best for minimal-latency forwarding | Faster to run, heavier client SDK, less control over SDP munging |

Both forward Opus RTP without transcoding (transport A). Transport B rides a DataChannel; SFUs relay
DataChannels over SCTP per hop, adding buffering we have not measured. A B-style low-latency path
through servers would need a custom relay (e.g. WebTransport datagrams to a regional relay) and is
deferred until WAN data shows it is worth it. Recommendation: **mediasoup** for a first regional SFU.

## 9. Native companion (Phase 6)

Optional, never required. A small app (Tauri + Rust `cpal`, or JUCE) that:
- opens the interface through ASIO (Windows), Core Audio (macOS), JACK/PipeWire/ALSA (Linux) at 32–64
  frame buffers with predictable timing;
- sends/receives Opus or PCM over native UDP (Jamulus/JackTrip-style), sharing room signaling with the
  web app via a localhost WebSocket so the browser stays the UI;
- exposes DAW I/O (virtual device or plugin) for routing session audio into REAPER, Live, Logic, FL.
The web app detects it on `ws://127.0.0.1:<port>` and hands it the room ticket.

## 10. Infrastructure cost estimates

**Assumptions** (all stated, none measured at scale):
- Room size 4 musicians on average, full mesh: 3 outgoing streams per musician → streams = 3·M.
- Stream rate 0.322 Mb/s (transport B estimate above) → 0.145 GB per stream-hour.
- 20 % of streams relayed through TURN. Basis: callstats.io saw 22 % of conferences needing TURN
  (2015–16, [webrtcHacks](https://webrtchacks.com/usage-stats/)); treat as a planning assumption.
- The stated concurrency is sustained 6 h/day → 180 h/month (648,000 s).
- Signaling (before 2026-12-07): ~0.7 incoming WS messages/s per musician (clock ping every 10 s + `stats` ~0.2/s per peer).
  Now: clock every 30 s only while timing is shared, otherwise every 5 min, no `stats`: ~0.01–0.03 msg/s.
- Prices: Workers $5/mo base, 10 M requests + 30 M CPU-ms included; DO $0.15/M requests (incoming WS
  messages billed 20:1), $12.50/M GB-s duration over 400k GB-s, billed only while not hibernating;
  SQLite-in-DO storage 50 M rows written included ([Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)).
  Realtime TURN/SFU $0.05/GB egress, first 1,000 GB/month free, ingress free
  ([Realtime pricing](https://developers.cloudflare.com/realtime/pricing/)). Hetzner CCX13 (2 dedicated
  vCPU) €43.49/mo, CCX23 (4 vCPU) €86.49/mo, 20 TB traffic included, €1/TB after (EU,
  [review 2026](https://betterstack.com/community/guides/web-servers/hetzner-cloud-review/)).

**Formulas.** TURN GB/mo = 0.2 × 3M × 0.145 × 180 = 15.66·M.
DO requests = 0.7 × 648,000 × M / 20 = 22,680·M. DO GB-s (128 MB objects, M/4 rooms always awake) =
0.125 × 648,000 × M/4 = 20,250·M.

| Concurrent musicians (M) | 10 | 100 | 1,000 | 10,000 |
|---|---|---|---|---|
| P2P streams (direct, $0) | 24 | 240 | 2,400 | 24,000 |
| TURN egress GB/mo | 157 | 1,566 | 15,660 | 156,600 |
| Cloudflare TURN $ | 0 (free tier) | 28.30 | 733.00 | 7,780.00 |
| DO requests $ | 0 | 0.19 | 3.25 | 33.87 |
| DO duration $ (never hibernating) | 0 | 20.31 | 248.13 | 2,526.25 |
| Workers base + API $ (30 req/session-h; ~50 ms CPU per login, assumed) | 5 | 5 | 5 | 19.40 |
| Store DO $ (~10 queries/session, counted as DO requests + rows written) | 0 | 0 | 0 | 0 |
| **Total, all Cloudflare** | **≈ $5** | **≈ $54** | **≈ $989** | **≈ $10,360** |

Two levers change the large rows:
1. **Let Durable Objects hibernate** (done 2026-12-07). Send `stats` only on change and drop periodic WS traffic after
   clock convergence; DO duration then approaches zero (it is billed only while awake).
2. **Self-host TURN at scale.** Relay throughput = 0.6·M × 0.322 Mb/s: 193 Mb/s at M = 1,000, 1.93 Gb/s
   at M = 10,000. Assuming ~1 Gb/s usable per VM: M = 1,000 → one CCX13 (€43.49, 15.7 TB < 20 TB
   included); M = 10,000 → 3 × CCX13 (€130.47) + 96.6 TB overage (€96.60) ≈ **€227/mo** vs $7,780.
   Real deployments need ≥ 2–3 regions, so multiply by regions; Cloudflare's anycast TURN avoids that
   operational work at small scale.

**SFU scenario** (if every room used an SFU, transport A 0.206 Mb/s → 0.0927 GB per stream-hour; egress
streams still 3·M). At M = 1,000: 3,000 × 0.0927 × 180 = 50,058 GB/mo → Cloudflare Realtime SFU
(50,058 − 1,000) × $0.05 ≈ **$2,453/mo**; self-hosted mediasoup needs ~3,000 consumers ≈ 6 worker cores →
2 × CCX23 (€172.98) + 10 TB overage (€10) ≈ **€183/mo** for 618 Mb/s of egress (one region).

## 11. Reference systems

| System | Topology | Codec / frames | Latency approach | What we take |
|---|---|---|---|---|
| [Jamulus](https://jamulus.io/wiki/Software-Manual) | Client → server, server mixes, one mix back | Opus custom, 64/128-sample frames | Small frames, server as sync point, UDP + jitter buffer | Small frames matter; latency grades; the "server near everyone" idea for SFU placement |
| [JackTrip](https://ccrma.stanford.edu/docs/common/JackTrip.html) | P2P or hub server | Uncompressed PCM over UDP | Minimal processing, JACK buffers | No transcoding anywhere; PCM option for the native companion |
| SonoBus ([discussion](https://github.com/orgs/jamulussoftware/discussions/1313)) | P2P mesh via AOO, local mixing | Opus (≥ 2.5 ms) or PCM | Per-peer jitter buffer with auto mode, drift resampling | Mesh + personal mixing + drift resampling (our transport B) |
| [Soundjack](https://www.ianhowellcountertenor.com/soundjack-real-time-online-music) | P2P (+ server) | Opus or linear PCM | User-tuned sample/network/jitter buffers, one-way latency display | Show per-connection latency; expose buffer trade-offs plainly |
| [NINJAM](https://en.wikipedia.org/wiki/Ninjam) | Server relays encoded intervals | Compressed, interval-based | Turns latency into exactly one interval | Interval mode design and its honest "delayed collaboration" framing |
| [Audiomovers LISTENTO](https://mct-master.github.io/canyouhearme/docs/audio/listento) | DAW plugin → service → browser/DAW | AAC or PCM up to 32-bit float | Seconds-scale streaming (0.1–2 s), for review, not jamming | DAW-friendly stems and lossless export; it is not a latency reference |
| [BandLab](https://rekkerd.org/bandlab-launches-new-collaboration-tools/) | Cloud DAW, async revisions | n/a | Not real-time | Social layer (bands, profiles) without building a DAW |
| [LiveKit](https://github.com/livekit/livekit) | SFU (Go/Pion) | WebRTC Opus | Forwarding, selective subscription | SFU candidate |
| [mediasoup](https://mediasoup.org/documentation/v3/scalability/) | SFU library | WebRTC Opus | Forwarding, per-core workers | Preferred SFU candidate |
