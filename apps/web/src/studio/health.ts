// Jam health: one plain-language line about who is late and why, built from stats each player already measures.
// Pure, so the wording can be unit tested.
export interface HealthInput {
  name: string;
  /** Estimated one-way mouth-to-ear delay (ms). */
  est: number | null;
  /** Network part of it (one-way) and the receive buffer part. */
  netMs: number | null;
  bufferMs: number | null;
  lossPct: number | null;
  concealedPct: number | null;
  relayed: boolean | null;
}
export type HealthTone = 'ok' | 'warn' | 'bad' | 'wait';
export interface HealthItem { tone: HealthTone; text: string; name?: string; score: number }

/** Below this, timing feels tight. Above BAD_MS it is hard to play in time. */
export const TIGHT_MS = 30;
export const BAD_MS = 50;
export const LOSS_PCT = 2;
/** Our own output path above this is worth naming as the cause. */
export const DEVICE_MS = 20;

const r = (n: number) => Math.round(n);

/** The reason a musician is late, as a short clause. */
function cause(p: HealthInput, outMs: number): string {
  const net = p.netMs ?? 0, buf = p.bufferMs ?? 0;
  const parts: [number, string][] = [
    [net, p.relayed ? `the connection goes through a relay (${r(net)} ms)` : `distance on the network (${r(net)} ms)`],
    [buf, `an unsteady connection, often Wi-Fi (${r(buf)} ms of buffer)`],
    [outMs, `your audio output (${r(outMs)} ms; wired headphones or an audio interface help)`],
  ];
  parts.sort((a, b) => b[0] - a[0]);
  return parts[0][1];
}

export function diagnose(peers: HealthInput[], outMs: number): HealthItem[] {
  const items: HealthItem[] = [];
  for (const p of peers) {
    const loss = Math.max(p.lossPct ?? 0, p.concealedPct ?? 0);
    if (loss >= LOSS_PCT) {
      items.push({ tone: loss >= 5 ? 'bad' : 'warn', name: p.name, score: 100 + loss, text: `${p.name}'s audio is dropping out (${loss.toFixed(1)}% lost).` });
      continue;
    }
    if (p.est == null) { items.push({ tone: 'wait', name: p.name, score: 0, text: `Measuring ${p.name}…` }); continue; }
    if (p.est <= TIGHT_MS) continue;
    items.push({ tone: p.est > BAD_MS ? 'bad' : 'warn', name: p.name, score: p.est, text: `${p.name} is ${r(p.est)} ms behind. Biggest part: ${cause(p, outMs)}.` });
  }
  items.sort((a, b) => b.score - a.score);
  if (items.some((i) => i.tone !== 'wait')) return items.filter((i) => i.tone !== 'wait');
  if (items.length) return [items[0]];
  if (!peers.length) return [];
  const worst = Math.max(...peers.map((p) => p.est ?? 0));
  return [{ tone: 'ok', score: 0, text: peers.length === 1 ? `Tight: ${peers[0].name} is ${r(worst)} ms away.` : `Tight: everyone is within ${r(worst)} ms.` }];
}

/** Network part of the delay. The one-way figure compares two clocks each synced to the room server, so
 *  a lopsided route to the server (common far from it) skews it by tens of ms. A real one-way trip can't
 *  take longer than the round trip, or less than nothing, so the round trip bounds it. */
export function netDelayMs(oneWayMs: number | null, rttMs: number | null): number | null {
  const ok = (x: number | null): x is number => x !== null && Number.isFinite(x);
  if (!ok(oneWayMs)) return ok(rttMs) ? rttMs / 2 : null;
  if (!ok(rttMs)) return Math.max(0, oneWayMs);
  return Math.min(Math.max(oneWayMs, 0), rttMs);
}
