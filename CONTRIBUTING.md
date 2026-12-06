# Contributing

Thanks for helping musicians play together.

- **Setup:** Node ≥ 22.18, then `npm install`. `npm run dev` starts the Worker (wrangler dev, port 8787) and Vite (5173).
- **Before a PR:** `npm run typecheck`, `npm test`, and for studio changes `npm run build && node e2e/studio.e2e.mjs http://127.0.0.1:8787` against `npm start`.
- **Latency is the product.** Changes on the audio path (`apps/web/src/audio`, `apps/web/src/net`) need before/after numbers from `bench/` in the PR. Never allocate inside `process()` in a worklet.
- **Honesty rules:** no fake data, placeholder buttons or invented benchmark numbers. If the browser can't do something, document the limit in `docs/`.
- **Design:** follow `docs/DESIGN.md` (tokens, components, accessibility).
- **Security issues:** please don't open public issues; use GitHub's private vulnerability reporting on this repository.
