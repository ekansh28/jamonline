# PERFORMANCE

Latency is the product. This file holds the performance budgets, how we measure against them, and the
measured results. **Every number in the results section came from a real run of `bench/run.mjs`.**
Numbers come from simulated conditions: one machine, headless Chrome, a fake audio device, and loopback
networking. They are **not** internet or real-hardware results, and each is labeled with how it was made.

---

## 1. Latency budget (one way, musician A's instrument → musician B's ears)

| Stage | What sets it | Best realistic (browser) | Target for "Excellent" (≤ 20 ms) | How we measure |
|---|---|---|---|---|
| ADC + driver input buffer | Interface, OS driver, buffer size (64–256 frames ≈ 1.3–5.3 ms @ 48 kHz) | 2–6 ms | 3 ms | Hardware loopback test (input + output combined) |
| Browser capture path | OS audio API mode and Chrome/Firefox/Safari audio service buffering. **Not exposed by any API** | 3–10 ms | 4 ms | Hardware loopback (combined) |
| Input worklet (gain, routing, meters) | One render quantum of scheduling, 0 algorithmic delay | ≤ 2.7 ms (128 frames) | 1.3 ms with `renderSizeHint: 64` (Chrome 153+) | `engine.info().renderQuantumSize` |
| Opus framing + look-ahead | Frame size: **10 ms minimum on WebRTC tracks** (libwebrtc), 2.5 / 5 ms via WebCodecs (transport B) | 2.5 ms frame + codec look-ahead | 5 ms | Bench (end to end) |
| Network one way | Distance (≈ 5 µs/km in fiber, plus routing), queuing | ~1 ms per 200 km of fiber path | ≤ 5 ms (≈ 500–800 km in practice) | ICE `currentRoundTripTime` / 2 (network only) |
| Jitter buffer | Headroom against arrival jitter | 2–10 ms | 4 ms | Playout worklet `low`/`target` stats; NetEq `jitterBufferDelay` |
| Decode + output | Render quantum, `baseLatency` + `outputLatency`, DAC | 3–15 ms | 4 ms | `AudioContext.baseLatency/outputLatency` (estimates) + loopback |

What this means for users:

- The ≤ 20 ms "Excellent" tier needs a low-latency interface or driver, a short network path (same metro
  or region), and transport B. On transport A, Opus framing and NetEq buffering alone usually push one-way
  latency past 20 ms.
- Network RTT is **not** audio latency. The UI shows both and labels them separately: "Network 12 ms RTT"
  and "Estimated audio 27 ms". See `gradeLatency()` in `src/net/stats.ts`. Grading uses the estimated
  end-to-end figure, never RTT.
- No software can beat distance. For example, a 6,000 km path cannot drop below about 30 ms one way in
  fiber. The UI says so and points those users to Interval mode.

## 2. Resource budgets

| Resource | Budget | Status |
|---|---|---|
| Audio thread | No allocation, locks, or `postMessage` in `process()` on the SAB path. Per-sample work is O(channels). | Met by design: `processors.worklet.ts`. Browsers expose no high-resolution timer inside AudioWorklets, so `M_PROC_US` stays 0 unless the scope provides `performance`. |
| Main thread, media | ≤ 5% (50 ms/s) for one send plus one receive stream; ≤ 15% at 5 peers | One send + one receive at 5 ms frames measured **46.8 ms/s** (4.7%), so the 1-peer budget is barely met. Not yet measured at 5 peers. See gaps. |
| Main thread, UI | Meters are drawn on canvas from `requestAnimationFrame`, read straight from SAB views. Meter values never enter reactive state. | API supports this (`Meter.view`). The UI must follow it. |
| JS heap, studio | ≤ 50 MB | Bench page: 2–6 MB (engine + 2 links). The full app is not measured yet. |
| Initial JS (landing) | ≤ 60 KB gzip; audio engine and worklets load only in the studio chunk | Pending: the parent will measure after build |
| Join time (LAN) | ≤ 1.5 s from click to first audio | Not measured yet (needs the real server) |
| ICE restart recovery | ≤ 3 s after a network change | Logic in place: `disconnected` → restart after 2.5 s, `failed` → immediate restart. Not measured yet. |

## 3. Transports evaluated

- **A — WebRTC audio track.** Opus over RTP. The browser runs NetEq, congestion control, and RED/FEC.
  SDP is munged to `stereo=1; sprop-stereo=1; maxaveragebitrate=192000; useinbandfec=1; usedtx=0; cbr=0`
  and `a=ptime:10` (`src/net/sdp.ts`). Each receiver gets `jitterBufferTarget = 0`, a hint that the
  browser clamps.
  - libwebrtc (`audio_encoder_opus.cc`) picks the smallest supported frame ≥ ptime from {10, 20, 40, 60}
    ms, so 10 ms is the floor.
  - `stereo=1` selects the "audio" (music) application.
- **B — WebCodecs Opus over an RTCDataChannel.** The encoder uses `frameDuration` 2.5 / 5 / 10 ms,
  `application: 'lowdelay'`, `signal: 'music'`. Packets go over a negotiated channel with
  `{ordered: false, maxRetransmits: 0}` and a 16-byte header.
  - Receive path: reorder stage → `AudioDecoder` → SPSC SharedArrayBuffer ring → playout AudioWorklet.
    The playout worklet runs an adaptive jitter buffer that steers on the *low envelope* of the buffered
    level, drift correction (±2000 ppm Hermite resampling), crossfaded trims, and fade-out concealment.
  - Needs cross-origin isolation (COOP/COEP) for SharedArrayBuffer plus `Atomics.waitAsync`. Without
    them it falls back to MessagePort.
  - `AudioEncoder` is supported in Chrome/Edge 94+, Firefox 130+, Safari 26+ (caniuse, checked
    2026-12). `isConfigSupported` gates it at runtime, and either side falls back to A per direction
    with no renegotiation.

Both transports are negotiated on every link, so switching is instant (`PeerLink.setPreferredTransport`).

## 4. Measured results

**Run:** 2026-12-06T09:50Z · `node bench/run.mjs` · Chrome 158.0.8127.88 headless · 4 vCPU Intel Xeon
2.1 GHz, 16 GB · Linux container with no sound card (Chrome fake audio output: `baseLatency` 10.0 ms,
`outputLatency` 30 ms reported) · 48 kHz, render quantum 128 · 20 s measured per scenario after 3 s of
warm-up · test signal: 5 ms chirp every 500 ms · raw data in `bench/results.json`.

**Method (latency):** "loop" mode puts the sender and receiver in **one page and one AudioContext**,
connected by real RTCPeerConnections over host candidates on loopback.
- The chirp is generated in the sender's worklet, sent through the full transport, and detected in the
  receiver's worklet with a matched filter.
- Emission and detection are frame indices on the **same sample clock**, so latency is exact to the
  frame.
- The result covers the software path only: capture worklet → transport → playout. It excludes the
  hardware input and output buffers in rows 1, 2 and 7 of the budget, which add on real devices.

| Scenario (simulated, localhost) | Detected / sent | Latency median | p05 – p95 | Receive buffer | Underruns | Main-thread task time | Chrome CPU (all processes, % of 1 core) |
|---|---|---|---|---|---|---|---|
| Idle: engine only, no link | – | – | – | – | – | 0.7 ms/s | 15.9 % |
| **A** track, Opus 10 ms | 40 / 40 | **59.4 ms** | 59.4 – 69.4 | NetEq 30 ms | n/a | 1.2 ms/s | 15.3 % |
| **B** codec, Opus 2.5 ms | 40 / 40 | **24.6 ms** | 19.0 – 28.7 | low env 6.2 ms (target 2.8) | 4 | 58.7 ms/s | 28.3 % |
| **B** codec, Opus 5 ms | 40 / 41 | **25.0 ms** | 22.3 – 34.9 | low env 8.7 ms (target 6.6) | 2 | 46.8 ms/s | 24.9 % |
| **B** codec, Opus 10 ms | 40 / 40 | **53.8 ms** | 32.5 – 67.8 | low env 23.7 ms (target 10.3) | 4 | 38.8 ms/s | 21.8 % |
| **B** 5 ms + 2% loss + 0–3 ms random delay (sim, in page) | 40 / 40 | **38.6 ms** | 22.1 – 40.0 | low env 11.9 ms | 4 | 52.7 ms/s | 26.1 % |
| **B** 5 ms + 5% loss + 0–10 ms random delay (sim, in page) | 40 / 39 | **47.7 ms** | 32.1 – 50.3 | low env 7.8 ms | 5 | 51.9 ms/s | 25.7 % |

Effective loss in the impairment runs was 3.8% and 7.0%. These figures include packets that were
declared lost and then arrived late (89 and 92 of about 4,600). The reorder wait is capped by the
playout headroom on purpose: in Live Jam, a packet that comes too late to play counts as lost.

**Two-context runs** (two pages, two AudioContexts with independent fake-device clocks; latency can't be
paired exactly here, so only buffer stats are reported):

| Scenario | Receive buffer | Notes |
|---|---|---|
| A, two pages | NetEq 50 ms | |
| B 5 ms, two pages | low env 16 ms, 4 underruns, avg correction +717 ppm | The drift controller stayed bounded, with no runaway growth and no overruns. Correction includes adaptation, not only true clock drift. |

**Run-to-run variance.** These numbers are unstable. During development there were five loop-mode
runs: three of 8 s and two of 20 s, with jitter-buffer tuning changing between them.
- Track-transport medians ranged 57–94 ms; p05 ranged 57–65 ms.
- Codec 2.5 ms: medians 19–25 ms; p05 15–22 ms.
- Codec 5 ms: medians 21–28 ms; p05 19–28 ms.

Treat any single figure as ±5 ms for B and ±20 ms for A.

### What the evidence says, and what it doesn't

1. **Transport B is consistently 30–40 ms faster than A in this environment.** About 10 ms comes from
   framing: 2.5/5 ms frames against a 10 ms minimum. The rest is NetEq and the
   WebAudio↔WebRTC FIFOs. NetEq held 30–50 ms even with `jitterBufferTarget = 0`.
2. **This environment flatters neither transport.**
   - Chrome's fake audio device renders in 10 ms bursts, about 3.75 render quanta back to back. Arrivals
     are bursty even on loopback: measured interarrival jitter was 3.5–5 ms with zero network jitter.
   - Real interfaces with 128–256-frame callbacks should deliver less jitter, so both transports may do
     better on real hardware. That is **not yet verified**.
3. **2.5 ms frames gave no median win over 5 ms here.** The 10 ms device bursts swamp the frame-size
   difference. 2.5 ms also costs 26% more main-thread time and double the packet rate.
4. **10 ms codec frames were worse than 5 ms and unstable.** Large frames together with bursty delivery
   caused underruns, and each underrun raised the buffer target.
5. **CPU cost of B.** Transport B costs about 9–13% of one core (whole browser) and 47 ms/s of
   main-thread time per send + receive pair at 5 ms. Transport A costs close to nothing on the main
   thread, because its media work runs in browser threads.
6. **Bandwidth.** Not measured meaningfully: the test signal is mostly silence, so Opus VBR rates are
   low. Calculated per-packet overhead for B is a 16-byte header, ~28 bytes SCTP, ~37 bytes DTLS
   (AES-GCM), and 28 bytes UDP/IPv4, about 109 bytes per packet. That works out to **≈ 350 / 175 / 87
   kbit/s of overhead** at 2.5 / 5 / 10 ms. A, at 10 ms with RTP/SRTP, is about 46 kbit/s. This is an
   estimate, not a measurement.

## 5. Decision

- **Live Jam default: Transport B with 5 ms frames**, used when both peers support WebCodecs Opus and
  the page is cross-origin isolated.
  - Offer **2.5 ms as an opt-in** "LAN / same-city" setting only after a hardware test shows a benefit.
  - **Fall back to A automatically**, per direction, at runtime.
- **Studio Session and Interval Jam: Transport A.** In those modes robustness, congestion control and
  FEC matter more than 20–30 ms.
- **10 ms codec frames are not offered.** Use A instead.
- **Re-evaluate on real hardware before locking.** Run the hardware loopback test
  (`measureHardwareLoopback`) plus two machines on a real WAN. Record the results here as a separate
  "real hardware / internet" section. Never merge them into the table above.

## 6. Known gaps

- **Per-peer scaling is unmeasured.** The send side encodes once (`CodecSender` fans out), but receive
  cost grows linearly. Profile 2–6 peers next. If the main thread exceeds budget, move decode to a
  Worker: `AudioDecoder` works in workers; the DataChannel still lands on the main thread unless
  transferable data channels are available.
- **No in-band FEC on B.** WebCodecs exposes no FEC decode, so concealment is fade-out repetition.
  Options: duplicate the previous packet at low bitrate, or app-level RED.
- **SCTP is not media-aware.** Its congestion control can delay unordered packets under load.
  `bufferedAmount` > 8 KB triggers drops on the sender. Behavior on real congested links is untested.
- **No real-hardware or WAN numbers yet.** Firefox and Safari have not been benchmarked: the harness is
  Chrome-only. Firefox refuses mic sources whose rate differs from the context rate; the engine reports
  a clear error and defaults to the device rate.
- **SFU path for B.** mediasoup and LiveKit can forward data channels (SCTP per hop), but the added hop
  latency is unmeasured.

## 7. Reproduce

```bash
npm install
cd apps/web && node --test test/*.test.ts     # unit tests: ring, jitter, reorder, packet, clock, SDP, onset, resampler
cd ../.. && node bench/run.mjs                # full run (~4.5 min), writes bench/results.json
node bench/run.mjs --quick --only codec       # 8 s per scenario, filter by name
```

The harness builds `bench/` with Vite and serves it with COOP/COEP. It drives `/usr/bin/google-chrome`
through Playwright (`PLAYWRIGHT_PATH` overrides the module location) with the flags
`--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --autoplay-policy=no-user-gesture-required --disable-features=WebRtcHideLocalIpsWithMdns`.
CPU is measured as the summed utime + stime of all Chrome processes. Main-thread time comes from CDP
`Performance.getMetrics` (TaskDuration).

## 8. End-to-end (two browsers, localhost, headless Chrome fake devices)

**Simulated, not real hardware or internet.** `node e2e/studio.e2e.mjs` against the production build
served by the Worker under `wrangler dev --local` (re-run after the Workers port: 17/17, click → studio 214 ms, link → studio 445 ms; the table is the earlier Node-server run): two separate browser contexts (host logged in, guest with no account) in
headless Chrome 158 with Chrome's fake audio device, both on one machine.

| Metric | Result | Note |
|---|---|---|
| Guest join, click "Join jam" → studio visible | 151 ms | includes guest identity, ticket, AudioContext, mic |
| Invite link opened → studio visible | 340 ms | includes page load and the one click |
| Network RTT shown | 0–1 ms | loopback |
| Estimated latency shown per musician | 70–97 ms | dominated by the headless fake output path (40 ms reported `baseLatency + outputLatency`) plus a 13–31 ms receive buffer; not representative of real devices |
| Route / transport | Direct, low-latency (B) | after the first stats poll |
| Checks passed | 17 / 17 | join, P2P link, remote meter, chat, metronome, BPM sync, read-only tempo for guests, recording notice, 3 stems saved, kick, leave |

**Bundle sizes** (Vite production build): initial `index` chunk 34.9 kB (13.4 kB gzip); the studio
route adds two chunks of 18.2 kB and 48.9 kB (uncompressed). Every page is its own lazy chunk.
