// WebSocket signaling client with reconnect/backoff and server clock synchronisation.
import type { ClientMsg, ServerMsg } from '@jam/protocol';
import { ClockSync } from './clock.ts';

export type SignalingState = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface SignalingOptions {
  /** Returns a fresh ws URL (with a new single-use ticket) for every (re)connect. */
  getUrl: () => Promise<string>;
  onMessage: (m: ServerMsg) => void;
  onState?: (s: SignalingState, detail?: { code?: number; reason?: string; attempt?: number }) => void;
}

/** Local clock in ms on the same scale as Date.now(), but monotonic and sub-ms. */
export const localNow = () => performance.timeOrigin + performance.now();

/** Close codes 4000–4099 are terminal (kicked, forbidden, room closed): do not reconnect. */
const isTerminal = (code: number) => code >= 4000 && code < 4100;

/** How often to re-sync the clock after the initial burst.
 *  'tight': shared timing is in use (metronome running, Interval mode), 'relaxed': nothing is timed,
 *  'off': this client never needs server time again (listeners). Each sync wakes the room's server object,
 *  which is the main per-person server cost, so it only happens as often as the music needs. */
export type ClockMode = 'tight' | 'relaxed' | 'off';
export const CLOCK_INTERVAL_MS: Record<ClockMode, number> = { tight: 30_000, relaxed: 300_000, off: Infinity };
/** Keeps proxies from closing a quiet socket. Answered by the runtime without waking the room. */
export const KEEPALIVE_MS = 30_000;
const BURST = 8;

export class SignalingClient {
  readonly clock = new ClockSync(localNow);
  state: SignalingState = 'closed';
  private ws: WebSocket | null = null;
  private attempt = 0;
  private stopped = false;
  private clockTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pings = 0;
  private clockMode: ClockMode = 'relaxed';
  private keepalive: ReturnType<typeof setInterval> | undefined;
  private readonly opts: SignalingOptions;

  constructor(opts: SignalingOptions) { this.opts = opts; }

  connect(): void {
    this.stopped = false;
    this.open();
  }

  private setState(s: SignalingState, d?: { code?: number; reason?: string; attempt?: number }) {
    this.state = s;
    this.opts.onState?.(s, d);
  }

  private async open() {
    this.setState(this.attempt ? 'reconnecting' : 'connecting', { attempt: this.attempt });
    let url: string;
    try { url = await this.opts.getUrl(); }
    catch (e) { return this.scheduleRetry(0, String(e)); }
    if (this.stopped) return;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.pings = 0;
      this.setState('open');
      this.pingClock();
      clearInterval(this.keepalive);
      this.keepalive = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send('ping'); }, KEEPALIVE_MS);
    };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      let m: ServerMsg;
      try { m = JSON.parse(e.data as string); } catch { return; }
      if (m.t === 'clock') { this.clock.add(m.c0, m.s); return; }
      this.opts.onMessage(m);
    };
    ws.onclose = (e) => {
      clearTimeout(this.clockTimer);
      clearInterval(this.keepalive);
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.stopped || isTerminal(e.code)) { this.setState('closed', { code: e.code, reason: e.reason }); return; }
      this.scheduleRetry(e.code, e.reason);
    };
  }

  private scheduleRetry(code: number, reason: string) {
    const delay = Math.min(10_000, 500 * 2 ** this.attempt) * (0.75 + Math.random() * 0.5);
    this.attempt++;
    this.setState('reconnecting', { code, reason, attempt: this.attempt });
    this.retryTimer = setTimeout(() => this.open(), delay);
  }

  /** Changes the re-sync cadence. Moving to 'tight' runs a short burst first so timing is fresh. */
  setClockMode(mode: ClockMode) {
    if (mode === this.clockMode) return;
    const wasTight = this.clockMode === 'tight';
    this.clockMode = mode;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.pings < BURST) return;
    clearTimeout(this.clockTimer);
    if (mode === 'tight' && !wasTight) { this.pings = BURST - 3; this.pingClock(); }
    else this.scheduleClock();
  }

  /** Burst of pings at start (fast convergence), then at the cadence of the current clock mode. */
  private pingClock() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ t: 'clock', c0: localNow() } satisfies ClientMsg));
    this.pings++;
    this.scheduleClock();
  }

  private scheduleClock() {
    const wait = this.pings < BURST ? 250 : CLOCK_INTERVAL_MS[this.clockMode];
    if (Number.isFinite(wait)) this.clockTimer = setTimeout(() => this.pingClock(), wait);
  }

  send(m: ClientMsg): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  close() {
    this.stopped = true;
    clearTimeout(this.clockTimer);
    clearInterval(this.keepalive);
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'leave');
    this.setState('closed');
  }
}
