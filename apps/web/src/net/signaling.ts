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

export class SignalingClient {
  readonly clock = new ClockSync(localNow);
  state: SignalingState = 'closed';
  private ws: WebSocket | null = null;
  private attempt = 0;
  private stopped = false;
  private clockTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pings = 0;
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
    };
    ws.onmessage = (e) => {
      let m: ServerMsg;
      try { m = JSON.parse(e.data as string); } catch { return; }
      if (m.t === 'clock') { this.clock.add(m.c0, m.s); return; }
      this.opts.onMessage(m);
    };
    ws.onclose = (e) => {
      clearTimeout(this.clockTimer);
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

  /** Burst of pings at start (fast convergence), then every 10 s to track drift. */
  private pingClock() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ t: 'clock', c0: localNow() } satisfies ClientMsg));
    this.pings++;
    this.clockTimer = setTimeout(() => this.pingClock(), this.pings < 8 ? 250 : 10_000);
  }

  send(m: ClientMsg): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  close() {
    this.stopped = true;
    clearTimeout(this.clockTimer);
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'leave');
    this.setState('closed');
  }
}
