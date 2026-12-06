# Jamonline

Low-latency online jamming in the browser. Plug in your audio interface, open a room, send the invite
link, play together. Audio goes directly between musicians (peer to peer, WebRTC); the server only
handles accounts, rooms and signaling.

- **Live Jam**: lowest latency, WebCodecs Opus with 5 ms frames over an unreliable DataChannel and an
  AudioWorklet jitter buffer, automatic fallback to standard WebRTC audio.
- **Studio Session**: a little more buffering for stability, local multitrack recording (24-bit WAV stems).
- **Interval Jam**: NINJAM-style; you hear the others one interval later, perfectly in time. For musicians
  who are too far apart for real-time playing.

Plus: personal mixer, shared metronome on a synchronised clock, latency diagnostics with a loopback
test, setup wizard, no sign-up (a name is enough; accounts optional), one-click join from invite links, listen-only links, capacity guard, room discovery, Jam Radar, bands.

## Quick start

Requires Node ≥ 22.18 and a Chromium-based browser for the full feature set.

```bash
npm install

# Development: API + signaling on :8787, Vite on :5173 (proxies /api and /ws)
npm run dev                     # Worker (wrangler dev, local Durable Objects) + Vite; open http://localhost:5173

# Production build of the web app, served by the Worker exactly as in production
npm run build && npm run dev -w apps/worker   # http://127.0.0.1:8787
```

Deploying to Cloudflare (Workers Builds from GitHub, Durable Objects, TURN, rollback): [docs/DEPLOY.md](docs/DEPLOY.md).

## Tests

```bash
npm test -w apps/web       # unit tests: jitter buffer, ring, reorder, packets, clock, SDP, onset, resampler, WAV, interval
npm test -w apps/worker    # API + WebSocket tests against real `wrangler dev --local` instances
node e2e/studio.e2e.mjs http://127.0.0.1:8787   # two-browser end-to-end (needs the web build served by wrangler dev)
node bench/run.mjs --quick                     # transport latency benchmark (headless Chrome, fake devices)
```

The e2e and bench scripts drive `/usr/bin/google-chrome` through Playwright
(`PLAYWRIGHT_PATH` overrides the module location). Their numbers are localhost/simulated, see
[docs/PERFORMANCE.md](docs/PERFORMANCE.md).

## Layout

```
apps/web          Preact + signals SPA (Vite)
  src/audio       AudioContext engine, worklets, jitter buffer, mixer, metronome, recorder, latency tests
  src/net         signaling, PeerLink, transports A (WebRTC track) and B (WebCodecs over DataChannel), stats
  src/studio      JamSession orchestration, studio, setup wizard, diagnostics
  src/ui          design-system primitives
  src/pages       landing, auth, dashboard, rooms, radar, profile, bands, recordings, settings, invite
apps/worker       Cloudflare Worker: REST API, Durable Object per room (signaling), Store DO database, static assets
packages/protocol shared types and limits (the client/server contract)
bench/            transport benchmark harness
e2e/              end-to-end browser test
docs/             plan, architecture, performance, design, security, task tracker
```

## Docs

- [PLAN.md](docs/PLAN.md): priorities, phases, decision log, risks
- [ARCHITECTURE.md](docs/ARCHITECTURE.md): system design, audio graph, timing, scaling, costs, reference systems
- [PERFORMANCE.md](docs/PERFORMANCE.md): budgets and measured results
- [DESIGN.md](docs/DESIGN.md): design system
- [SECURITY.md](docs/SECURITY.md): threat model and open items
- [DEPLOY.md](docs/DEPLOY.md): first-time Cloudflare deploy, plan limits, rollback
- [TASKS.md](docs/TASKS.md): task tracker and browser compatibility matrix

## Honest limits

Browsers do not expose ASIO or input latency, most do not let you choose the audio buffer size, and
no software beats the speed of light. The target is under 35 ms one-way between nearby musicians on
wired connections; real-hardware and internet measurements have not been made yet.

## Contributing and license

Contributions welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). Released under the [MIT License](LICENSE).
