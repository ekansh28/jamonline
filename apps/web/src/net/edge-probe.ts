// Measured-delay matchmaking: how far this browser is from its Cloudflare location, and the delay to
// people you actually played with. Both are sent rarely (probe at most every 6 hours, pairs once per session).
import { api } from '../api.ts';

const KEY = 'jam.edge.v1';
export const PROBE_EVERY_MS = 6 * 3600_000;

/** Smallest of a few round trips to the Worker (the first warms the connection and is dropped). */
export async function measureEdgeRtt(n = 6, fetchFn: typeof fetch = fetch): Promise<number> {
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    await fetchFn('/api/health', { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.arrayBuffer());
    const dt = performance.now() - t0;
    if (i > 0) best = Math.min(best, dt);
  }
  return Math.max(1, Math.round(best));
}

/** Probe and report if the last report is older than PROBE_EVERY_MS. Never throws. */
export async function maybeProbeEdge(): Promise<void> {
  try {
    const last = Number(localStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < PROBE_EVERY_MS) return;
    localStorage.setItem(KEY, String(Date.now())); // claim first: two tabs must not both probe
    await api.reportEdge(await measureEdgeRtt());
  } catch { /* best effort */ }
}

/** Median of a list (for per-person delay samples). */
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Send the delay to people you played with. keepalive lets it finish while the page unloads. */
export function reportPairs(peers: { userId: string; ms: number }[]): void {
  if (!peers.length) return;
  fetch('/api/me/latency', {
    method: 'POST', keepalive: true, credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-jo': '1' },
    body: JSON.stringify({ peers: peers.slice(0, 16) }),
  }).catch(() => {});
}
