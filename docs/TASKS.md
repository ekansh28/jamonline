# Jamonline: task tracker

Single source of truth for work status. Status: ✅ done (tests pass + reviewed), 🟡 in progress / partial,
⬜ not started, ⛔ blocked. "Evidence" points at a test, measurement or screenshot; a feature is not done
just because its UI exists.

Owners: **Lead** (technical lead / integration), **Arch**, **Audio**, **Net**, **FE** (frontend),
**UX** (design), **BE** (backend), **Perf**, **Sec**, **QA**.

## Phase 0: discovery and validation

| ID | Task | Owner | Depends on | Status | Evidence / blocker |
|---|---|---|---|---|---|
| T0.1 | Research reference systems + browser audio limits | Arch | – | ✅ | [ARCHITECTURE §11](ARCHITECTURE.md#11-reference-systems), [PLAN §4](PLAN.md#4-scope-cuts-and-browser-limits-honest-list) |
| T0.2 | Shared protocol contract | Lead | – | ✅ | `packages/protocol/index.ts` |
| T0.3 | Monorepo scaffold (Vite, Preact, workspaces, TS strict) | Lead | – | ✅ | `npm run build` |
| T0.4 | Performance budgets | Perf | T0.1 | ✅ | [PERFORMANCE.md](PERFORMANCE.md) |
| T0.5 | Transport A vs B prototypes + benchmark harness | Audio, Net | T0.2 | ✅ | `bench/`, B 5 ms = 25.0 ms vs A = 59.4 ms median (localhost) |
| T0.6 | Design system + primitives | UX | – | ✅ | [DESIGN.md](DESIGN.md), `docs/screenshots/` |
| T0.7 | Core docs (PLAN, ARCHITECTURE, SECURITY, TASKS) | Arch, Sec | T0.1 | ✅ | this folder |

## Phase 1: audio foundation

| ID | Task | Owner | Depends on | Status | Evidence / blocker |
|---|---|---|---|---|---|
| T1.1 | Audio engine: context, devices, hot-plug, music constraints | Audio | T0.3 | ✅ | e2e (fake devices); unit tests |
| T1.2 | Input worklet: gain, mono/stereo routing, peak/RMS, clip count | Audio | T1.1 | ✅ | meters move in e2e |
| T1.3 | Jitter buffer + drift compensation (B) | Audio | T1.1 | ✅ | `apps/web/test/ring-jitter.test.ts` |
| T1.4 | PeerLink: perfect negotiation, ICE restart, both transports | Net | T0.5 | ✅ | e2e "peer link connected" |
| T1.5 | Signaling client: reconnect, clock sync | Net | T0.2 | ✅ | unit tests (clock) + e2e |
| T1.6 | Latency diagnostics: loopback test, per-link stats, grades | Audio, FE | T1.2 | ✅ | `/diagnostics`, `/setup`; loopback needs real hardware to validate |
| T1.7 | Setup wizard (instrument → input → output → level → monitoring → network → latency) | FE, UX | T1.6 | ✅ | `/setup` |
| T1.8 | Real-hardware + WAN latency measurements | QA, Perf | T1.6 | ⬜ | Needs two machines with interfaces on different networks |
| T1.9 | Firefox + Safari runs of e2e and bench | QA | T1.4 | ⬜ | Harness is Chrome-only today |

## Phase 2: live studio

| ID | Task | Owner | Depends on | Status | Evidence / blocker |
|---|---|---|---|---|---|
| T2.1 | Backend: auth, rooms, tickets, signaling, moderation, social (Node) | BE | T0.2 | ✅ | 35/35 server tests |
| T2.2 | Studio UI: transport bar, participants, mixer, chat, perf mode, shortcuts | FE, UX | T1.*, T0.6 | ✅ | e2e 17/17, screenshots 1440/834/390 |
| T2.3 | Personal mixer (fader, pan, mute, solo, master, per-channel latency) | Audio, FE | T2.2 | ✅ | e2e remote meter |
| T2.4 | Shared metronome aligned to server clock; BPM/time signature | Audio | T1.5 | ✅ | e2e beat lights + BPM propagation; count-in (N) one bar then quiet, `e2e/countin.e2e.mjs` 5/5 |
| T2.5 | Session modes Live / Studio / Interval (distinct behaviour + UI) | Audio, FE | T2.4 | 🟡 | Interval delay math unit-tested; Studio mode has no effects yet |
| T2.6 | Local multitrack recording, 24-bit WAV stems, markers, notice to others | Audio | T2.3 | ✅ | e2e: 3 stems saved, notice shown |
| T2.7 | One-click join from invite link (guest identity) | BE, FE | T2.1 | ✅ | e2e: click→studio 151 ms |
| T2.8 | Recording opt-out ("don't record me") | Audio, Sec | T2.6 | ✅ | Checkbox on your card, remembered per device; recorders drop the lane and the Mix, or silence it mid-take; `e2e/consent.e2e.mjs` 7/7 |
| T2.9 | Relay-only (hide IP) toggle in UI | Net, Sec | T1.4 | ⬜ | `relayOnly` exists in `PeerLink` |

## Phase 3: community

| ID | Task | Owner | Depends on | Status | Evidence / blocker |
|---|---|---|---|---|---|
| T3.1 | Profiles, privacy settings, account deletion | BE, FE | T2.1 | ✅ | server tests; screenshots |
| T3.2 | Room discovery with filters | BE, FE | T2.1 | ✅ | server tests; `/rooms` |
| T3.3 | Jam Radar (region distance, genres, instruments, skill, availability) | BE | T3.1 | ✅ | server tests |
| T3.4 | Matchmaking by **measured** RTT (use stored `stats`) | BE, Net | T3.3 | ✅ | Radar ranks by delay measured in past jams (pair_latency) or via a shared Cloudflare location (edge probe), else region; worker tests in social.test.ts, e2e/matchmaking.e2e.mjs |
| T3.5 | Friends, bands, rehearsals, session history | BE, FE | T3.1 | ✅ | server tests; pages |
| T3.6 | Rehearsal → room auto-creation and reminders | BE | T3.5 | ⬜ | `roomId` always null |
| T3.7 | Guest → full account upgrade | BE, FE | T2.7 | ⬜ | |

## Phase 4: music tools

| ID | Task | Owner | Depends on | Status | Evidence / blocker |
|---|---|---|---|---|---|
| T4.1 | Effects as lazy-loaded worklets, fully bypassed when off: EQ, compressor, gate, limiter, reverb, delay | Audio | T2.3 | ⬜ | Benchmark JS vs WASM before choosing |
| T4.2 | Guitar tuner (autocorrelation/YIN in worklet) | Audio | T1.2 | ✅ | YIN on a decimated copy + full-rate refine, main thread only while open (<5 ms); `e2e/tuner.e2e.mjs` 5/5 |
| T4.3 | Looper (sample-accurate, tempo-synced) | Audio | T2.4 | ⬜ | |
| T4.4 | Backing tracks (shared file, synced start on shared clock) | Audio, BE | T2.4 | ⬜ | |
| T4.5 | MIDI input (Web MIDI; Chrome/Edge/Firefox only) | Audio | – | ⬜ | Safari lacks Web MIDI |
| T4.6 | Optional virtual instruments | Audio | T4.5 | ⬜ | |
| T4.7 | Optional video (off by default in Live Jam, separate connection) | Net, FE | T1.4 | ⬜ | |
| T4.8 | FLAC and compressed (Opus/AAC via WebCodecs) export | Audio | T2.6 | ✅ | Recordings: WAV / FLAC (own encoder in a Worker, LPC, bit-exact vs ffmpeg) / Opus (WebCodecs + Ogg mux); test/export.test.ts, e2e/export.e2e.mjs |
| T4.9 | Optional cloud recording upload (R2) with consent | BE | T2.6, T2.8 | ⬜ | |

## Phase 5: production readiness

| ID | Task | Owner | Depends on | Status | Evidence / blocker |
|---|---|---|---|---|---|
| T5.1 | Port backend to Cloudflare Workers (DO rooms, Store DO database, static assets, TURN) | BE | T2.1 | ✅ | 36/36 worker tests under `wrangler dev`; e2e 17/17; Node server removed; docs/DEPLOY.md |
| T5.2 | Deploy to Cloudflare | Lead | T5.1 | ✅ | Workers Builds on push to main |
| T5.3 | Re-run e2e + perf against the deployed site | QA, Perf | T5.2 | ⬜ | |
| T5.4 | Let Durable Objects hibernate (quieter signaling) | Perf, BE | T5.1 | ✅ | No stats upload, adaptive clock, runtime keepalive, coalesced listing writes; `capacity.test.ts` |
| T5.5 | Multi-peer profiling (2–6 peers), decode in Worker if needed | Perf | T1.4 | ✅ | bench/peers.mjs (one Chrome per musician, CPU per person by process). Meters cost most: compositor-only meters at 30 Hz cut 1 / 2 / 4 players from 31 / 47-54 / 79% to 18 / 33-37 / 57% of a core (4-core cloud box, software rendering) |
| T5.6 | FEC/redundancy for transport B | Audio | T1.3 | ✅ | Previous frame piggybacked (FLAG_RED), switched on by receiver loss reports; `e2e/loss.e2e.mjs`: 10% drop heard as 0.9% |
| T5.7 | Accessibility audit (keyboard, screen reader, contrast) | UX, QA | T2.2 | ✅ | axe-core (WCAG 2.2 AA + best practice): 0 violations on landing, rooms, start, create, lobby, studio 1440/390, dialogs |
| T5.8 | Receive buffer tuning | Audio, Perf | T1.3 | ✅ | Shrinks only by measured unused time (20 windows), grows faster on clustered dropouts; `bench/jitter-sim.ts` (5 networks, 180 s): dropouts 29 → ~1.3/min, buffer within ~3 ms |
| T5.9 | Join with one Store round trip | BE, Perf | T5.1 | ✅ | Bans, blocks and user ride in the join batch; history written after welcome. Local, Store 110 ms away (`DEV_STORE_DELAY_MS`): 490 → 140 ms |
| T5.12 | Listener broadcast tree (rooms up to 60) | Net, BE | T2.1 | ✅ | `feed.test.ts`, `e2e/tree.e2e.mjs`, `e2e/group.e2e.mjs` 16/16 |
| T5.13 | Studio stage view, labelled controls, phone dock, invite/connection dialogs | FE, UX | T2.2 | ✅ | `e2e/studio.e2e.mjs` 18/18 |
| T5.14 | Sample-rate mismatch recovery, 88.2/96 kHz, interface guide | Audio | T1.1 | ✅ | `e2e/rates.e2e.mjs` (96 kHz ↔ 44.1 kHz) |
| T5.8 | Monitoring: structured logs, error reporting, uptime, TURN/DO usage alerts | BE | T5.2 | ⬜ | |
| T5.9 | Security review of Worker port | Sec | T5.1 | ⬜ | SECURITY §3 |
| T5.10 | Moderator review UI + admin role | BE, FE | T3.* | ⬜ | |
| T5.11 | CI: typecheck, unit, server, e2e on push | QA | – | ⬜ | No repository yet |

## Phase 6: native companion

| ID | Task | Owner | Depends on | Status | Evidence / blocker |
|---|---|---|---|---|---|
| T6.1 | Companion spike: Tauri + cpal, ASIO/Core Audio/JACK, localhost bridge | Audio, Net | T5.* | ⬜ | ARCHITECTURE §9 |
| T6.2 | Native UDP transport + DAW routing | Audio, Net | T6.1 | ⬜ | |

## Browser compatibility matrix

Documented support from MDN/caniuse (first version). **Verified** = exercised by our automated tests;
today that is only headless Chrome 158 on Linux with fake devices.

| API (use) | Chrome | Edge | Firefox | Safari | iOS Safari | Android Chrome | Verified |
|---|---|---|---|---|---|---|---|
| AudioWorklet (all DSP, meters) | 66 | 79 | 76 | 14.1 | 14.5 | yes | Chrome ✅ |
| `getUserMedia` with EC/NS/AGC off | yes | yes | yes | yes | yes | yes | Chrome (fake device) ✅ |
| WebRTC audio track + Opus (transport A) | yes | yes | yes | yes | yes | yes | Chrome ✅ |
| RTCDataChannel unordered/0 retransmits (B) | yes | yes | yes | yes | yes | yes | Chrome ✅ |
| WebCodecs `AudioEncoder` Opus (B) ([caniuse](https://caniuse.com/mdn-api_audioencoder)) | 94 | 94 | 130 | 26 | 26 | yes | Chrome ✅ |
| `RTCRtpReceiver.jitterBufferTarget` ([caniuse](https://caniuse.com/mdn-api_rtcrtpreceiver_jitterbuffertarget)) | 124 | 124 | 115 | 27 | 27 | yes | Chrome ✅ |
| SharedArrayBuffer (needs COOP/COEP) ([caniuse](https://caniuse.com/sharedarraybuffer)) | 68* | 79* | 79 | 15.2 | 15.2 | yes | Chrome ✅ |
| `Atomics.waitAsync` (capture tap wake-up) ([caniuse](https://caniuse.com/mdn-javascript_builtins_atomics_waitasync)) | 90 | 90 | 145 | 16.4 | 16.4 | yes | Chrome ✅ |
| `AudioContext.setSinkId` (output choice) ([caniuse](https://caniuse.com/mdn-api_audiocontext_setsinkid)) | 110 | 110 | ✗ | ✗ | ✗ | yes | not tested |
| `renderSizeHint` / `renderQuantumSize` (64-frame blocks) | 153 | ? | ✗ | ✗ | ✗ | ? | Chrome reports 128 ✅ |
| `AudioContext.outputLatency` ([web.dev](https://web.dev/articles/audio-output-latency)) | 102 | 102 | 70 | 18.4 | ? | ? | Chrome ✅ |
| Web MIDI ([caniuse](https://caniuse.com/midi)) | 43 | 79 | 108 | ✗ | ✗ | yes | not used yet |
| IndexedDB with Blobs (recordings) | yes | yes | yes | yes | yes | yes | Chrome ✅ |

\* Chrome/Edge require cross-origin isolation for SharedArrayBuffer since Chrome 92. Without it the app
falls back to `postMessage` paths. Mobile: works in principle, but phone audio paths (Bluetooth,
built-in mics with OS processing) usually add far more latency than desktop interfaces; mobile is
listener-first until tested on real devices.
