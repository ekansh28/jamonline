# Jamonline: plan

A browser-first platform where musicians plug in an audio interface and play together in real time.
It is a music tool first: every decision below is ranked by its effect on end-to-end audio latency.

## 1. Priorities (in order)

1. Minimum end-to-end audio latency.
2. Audio quality, reliability, stability.
3. Low CPU, memory and network use (must run on older laptops).
4. Premium, purposeful UI.
5. Accessibility and ease of use (one click from an invite link to playing).
6. Scalability and maintainability.
7. Feature completeness.

Latency targets (approximate, one-way, musician to musician): excellent ≤ 20 ms, good 20–35 ms,
noticeable 35–50 ms, difficult above that. Software cannot beat distance: light in fibre covers
roughly 200 km per ms, so a 2,000 km path costs ~10 ms one-way before any buffering.

## 2. Phases

| Phase | Scope | Status |
|---|---|---|
| 0 Discovery | Research, stack choice, budgets, design system, scaffolding, two transport prototypes | **Done.** Docs in this folder; transports measured ([PERFORMANCE.md](PERFORMANCE.md)) |
| 1 Audio foundation | Two-person streaming, device selection, stereo, meters, latency diagnostics, recovery, basic mixer | **Done (Chrome-verified).** Real hardware, WAN, Firefox, Safari runs still open |
| 2 Live studio | Multi-user rooms, personal mix, permissions, metronome, session modes, recording, responsive studio | **Mostly done.** Mesh up to 6 musicians; Studio mode lacks effects; recording is local only |
| 3 Community | Profiles, room discovery, Jam Radar, friends, bands, scheduling | **API + pages done.** Matchmaking uses coarse region, not measured RTT yet |
| 4 Music tools | DSP effects, MIDI, looper, backing tracks, interval jamming, exports | **Interval jamming done.** Effects, tuner, looper, MIDI, backing tracks, FLAC/compressed export open |
| 5 Production | Security review, integration tests, perf work, deploy, monitoring, a11y | **In progress.** Backend moving to Cloudflare Workers; deploy pending user sign-in |
| 6 Companion | Native app: ASIO/Core Audio/JACK/PipeWire, DAW routing, native UDP transport | **Planned** ([ARCHITECTURE.md §9](ARCHITECTURE.md#9-native-companion-phase-6)) |

The task-level tracker with owners, dependencies and evidence is [TASKS.md](TASKS.md).

## 3. Decision log

| # | Decision | Why | Evidence / revisit when |
|---|---|---|---|
| D1 | **Full-mesh P2P for ≤ 6 musicians**, extra joiners are listeners; SFU later | Mesh has no server hop (lowest latency), no media servers to pay for. Uplink is (N−1)×stream, fine for N ≤ 6 | Revisit for rooms > 6 or when TURN share is high; see ARCHITECTURE §8 |
| D2 | **Two transports, picked per direction.** B (WebCodecs Opus 5 ms frames over an unordered, zero-retransmit DataChannel, app jitter buffer in an AudioWorklet) for Live Jam; A (standard WebRTC Opus track, 10 ms frames, browser jitter buffer) for Studio/Interval and as automatic fallback | Measured on localhost: B 5 ms = 25.0 ms median vs A = 59.4 ms; libwebrtc's minimum Opus frame is 10 ms ([source](https://webrtc.googlesource.com/src/+/HEAD/modules/audio_coding/codecs/opus/audio_encoder_opus.cc)) and its jitter buffer held ~30 ms even with `jitterBufferTarget = 0` | B costs ~47 ms/s of main-thread time per send+receive pair. Revisit with real WAN + Firefox/Safari data |
| D3 | **Voice processing off** for instruments (`echoCancellation`, `noiseSuppression`, `autoGainControl` = false); voice chain kept separate | Those filters damage music and add delay | Settings read back from the track and shown in Diagnostics if a browser ignores them |
| D4 | **Preact + @preact/signals + Vite**, no UI library | Initial JS 34.9 kB (13.4 kB gzip); signals let meters and faders update without re-rendering; every page is a lazy chunk | Bundle sizes in PERFORMANCE.md |
| D5 | **Meters via SharedArrayBuffer + one rAF loop**; requires COOP/COEP | No per-frame postMessage, no React state churn; falls back to ≤ 30 Hz messages | `crossOriginIsolated` checked in e2e |
| D6 | **Control plane on Cloudflare Workers** (Durable Object per room for WebSocket signaling with hibernation, a SQLite-backed `Store` Durable Object for accounts/rooms (D1-compatible facade; swapped from D1 so Workers Builds deploys with default settings), static assets for the SPA) | User asked for Cloudflare; audio never touches it, so its per-request model fits; no servers to run | Worker passes the full API/WebSocket suite and the two-browser e2e under `wrangler dev`; the Node server was removed |
| D7 | **Local-first recording**: each stem captured losslessly in a worklet, saved as 24-bit WAV in IndexedDB | No upload cost, no server CPU, DAW-ready files; all stems start on the same context frame | Remote stems include that musician's network delay as heard locally (documented in UI) |
| D8 | **No sign-up** (user decision): a name creates a profile tied to the browser with full rights; a username + password can be added later to keep it across devices | Joining or starting a jam must take one step | Done; abuse controls in SECURITY.md |
| D9 | **Shared clock = server clock** (NTP-style, min-RTT filtered) drives metronome and interval grid | Clicks land at the same wall-clock instant for everyone | Error bound = best RTT / 2, shown internally |
| D10 | **No WASM DSP yet** | Current per-block JS processing is far below the deadline; WASM only where profiling shows a win | Revisit when effects land |

## 4. Scope cuts and browser limits (honest list)

- **Buffer size is not user-controllable in most browsers.** Only Chrome 153+ honours `renderSizeHint`
  (64/128/256 frames); elsewhere the render quantum is fixed at 128 frames and the OS buffer is chosen by
  the browser ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/renderQuantumSize)).
- **No ASIO/exclusive-mode access** from a browser; input latency is not reported by any browser API.
  `baseLatency`/`outputLatency` cover output only. The loopback test measures the real round trip.
- **Output device choice** (`AudioContext.setSinkId`) is Chrome/Edge only; others use the OS default
  ([caniuse](https://caniuse.com/mdn-api_audiocontext_setsinkid)).
- **WebRTC Opus frames ≥ 10 ms** and the browser jitter buffer is only hinted, so transport A cannot get
  below ~50–60 ms on localhost in our tests.
- **IP addresses are visible to peers** in direct P2P (inherent to ICE). A relay-only option exists in code.
- **No full DAW.** Recording is stems + markers; editing happens in the user's DAW.
- **Video** is not built yet (planned optional and off by default in Live Jam).
- **Effects** (EQ, compressor, gate, limiter, reverb, delay), tuner, looper, MIDI, backing tracks:
  not built yet; planned as lazy-loaded worklets that are fully bypassed when off.

## 5. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Transport B's DataChannel (SCTP) congestion control delays packets on busy links | Latency spikes, drops | Sender drops when `bufferedAmount` > 8 KB; automatic fallback to A; measure on real WAN |
| Main-thread jank (GC, layout) stalls B's decode path | Underruns | Move decode to a Worker; keep UI updates outside audio paths; profile 2–6 peers |
| Safari/Firefox behaviour differs (sample-rate rules, missing APIs) | Broken joins | Feature detection everywhere; run the e2e on Firefox and WebKit next |
| High TURN share on strict networks | Cost and +latency | Cloudflare Realtime TURN (anycast, 1 TB free) or regional coturn; show "relayed" clearly |
| Durable Objects never hibernate with chatty signaling | DO duration cost at scale | Cut periodic WS messages (stats every 5 s → on change); see ARCHITECTURE §10 |
| Users expect "zero latency" across continents | Disappointment | Latency grades, honest copy, Interval mode for distance |
