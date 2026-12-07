// Page side of the codec worker (see codec-worker.ts): hands audio DataChannels and capture rings to
// the worker and makes the playout nodes it asks for. Falls back (create() → null) where the browser
// lacks cross-origin isolation, transferable DataChannels, or WebCodecs in workers.
import type { AudioEngine, PlayoutHandle } from '../audio/engine.ts';
import type { RingBuffers } from '../audio/ring.ts';
import type { JitterConfig } from '../audio/jitter.ts';
import type { CodecConfig, CodecReceiverStats, ReceiverLike, SenderLike } from './transport-codec.ts';
import type { ToWorker, FromWorker, ChanStats, Src } from './codec-protocol.ts';
import type { PacketSource } from './peer.ts';

const EMPTY_STATS: CodecReceiverStats = {
  packets: 0, lossPct: 0, recovered: 0, late: 0, jitterMs: 0, oneWayMinMs: NaN, oneWayAvgMs: NaN,
  bufferMs: NaN, lowMs: NaN, targetMs: NaN, underruns: 0, driftPpm: 0, concealedMs: 0, decodeErrors: 0,
};

export class CodecWorkerHost {
  private readonly worker: Worker;
  private readonly engine: AudioEngine;
  private nextId = 1;
  private readonly chanIds = new WeakMap<RTCDataChannel, number>();
  private readonly outs = new Map<number, AudioNode>();
  private readonly playouts = new Map<number, PlayoutHandle>();
  private readonly chanStats = new Map<number, ChanStats & { at: number }>();
  private offsetTimer: ReturnType<typeof setInterval>;
  private lastOffset = NaN;
  readonly fanout: PacketSource & { close(): void };

  private constructor(worker: Worker, engine: AudioEngine, offset: () => number) {
    this.worker = worker;
    this.engine = engine;
    worker.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(e.data);
    this.post({ t: 'init', sampleRate: engine.ctx.sampleRate, renderQuantum: engine.info().renderQuantumSize, offset: offset() });
    this.offsetTimer = setInterval(() => {
      const o = offset();
      if (o !== this.lastOffset) { this.lastOffset = o; this.post({ t: 'offset', offset: o }); }
    }, 1000);
    this.fanout = this.sourceProxy('fanout');
  }

  /** A worker host, or null when this browser can't run the audio path off the main thread. */
  static async create(engine: AudioEngine, offset: () => number): Promise<CodecWorkerHost | null> {
    if (!engine.shared || typeof Worker === 'undefined' || typeof RTCPeerConnection === 'undefined') return null;
    if (new URLSearchParams(location.search).has('mainthread') || localStorage.getItem('jam.codecWorker') === 'off') return null;
    let worker: Worker;
    try { worker = new Worker(new URL('./codec-worker.ts', import.meta.url), { type: 'module', name: 'jam-codec' }); } catch { return null; }
    // Can a DataChannel move to a worker, and does the worker have WebCodecs?
    const pc = new RTCPeerConnection();
    try {
      const dc = pc.createDataChannel('probe', { negotiated: true, id: 0 });
      worker.postMessage({ t: 'probe', dc } satisfies ToWorker, [dc as unknown as Transferable]);
    } catch { pc.close(); worker.terminate(); return null; }
    const ok = await new Promise<boolean>((res) => {
      const timer = setTimeout(() => res(false), 2000);
      worker.onmessage = (e: MessageEvent<FromWorker>) => { if (e.data.t === 'probe') { clearTimeout(timer); res(e.data.encode && e.data.decode); } };
      worker.onerror = () => { clearTimeout(timer); res(false); };
    });
    pc.close();
    if (!ok) { worker.terminate(); return null; }
    return new CodecWorkerHost(worker, engine, offset);
  }

  private post(m: ToWorker, transfer: Transferable[] = []) { this.worker.postMessage(m, transfer); }

  private onMessage(m: FromWorker) {
    switch (m.t) {
      case 'needPlayout': {
        const out = this.outs.get(m.chan);
        if (!out) return;
        this.playouts.get(m.chan)?.close();
        const h = this.engine.createPlayout(m.cfg);
        h.node.connect(out);
        this.playouts.set(m.chan, h);
        if (h.shared) this.post({ t: 'playout', chan: m.chan, ring: h.shared.ring, statsSab: h.shared.statsSab });
        break;
      }
      case 'setTarget': this.playouts.get(m.chan)?.setTarget(m.frames, m.adaptive); break;
      case 'closePlayout': { this.playouts.get(m.chan)?.close(); this.playouts.delete(m.chan); break; }
      case 'stats': {
        const at = performance.now();
        for (const [id, s] of Object.entries(m.chans)) this.chanStats.set(Number(id), { ...s, at });
        break;
      }
    }
  }

  /**
   * Move an audio DataChannel into the worker. Must be called in the same task that created the channel
   * (browsers only allow transferring a channel before it is used). Decoded audio plays into `out`.
   */
  attach(dc: RTCDataChannel, o: { receive: boolean; forward: boolean; out: AudioNode; jitter?: Partial<JitterConfig> }): ReceiverLike {
    const id = this.nextId++;
    this.chanIds.set(dc, id);
    this.outs.set(id, o.out);
    this.post({ t: 'chan', id, dc, receive: o.receive, forward: o.forward, jitter: o.jitter }, [dc as unknown as Transferable]);
    const host = this;
    return {
      get lastPacketAt() { const s = host.chanStats.get(id); return s && Number.isFinite(s.lastPacketAgoMs) ? s.at - s.lastPacketAgoMs : 0; },
      stats: () => this.chanStats.get(id)?.stats ?? EMPTY_STATS,
      lossCounts: () => { const s = this.chanStats.get(id); return { received: s?.received ?? 0, rawLoss: s?.rawLoss ?? 0 }; },
      close: () => {
        this.post({ t: 'chanClose', id });
        this.playouts.get(id)?.close();
        this.playouts.delete(id);
        this.outs.delete(id);
        this.chanStats.delete(id);
      },
    };
  }

  setForward(dc: RTCDataChannel, on: boolean) {
    const id = this.chanIds.get(dc);
    if (id) this.post({ t: 'forward', id, on });
  }

  private sourceProxy(src: number | 'fanout'): PacketSource & { close(): void } {
    return {
      addChannel: (dc, red = false) => { const chan = this.chanIds.get(dc); if (chan) this.post({ t: 'route', chan, src, red }); },
      removeChannel: (dc) => { const chan = this.chanIds.get(dc); if (chan) this.post({ t: 'route', chan, src: null, red: false, only: src }); },
      reportLoss: (pct) => this.post({ t: 'loss', src, pct }),
      close: () => { if (src !== 'fanout') this.post({ t: 'senderClose', id: src }); },
    };
  }

  /** An encoder in the worker reading the capture ring `ring` (must be shared memory). */
  sender(ring: RingBuffers, cfg: CodecConfig, encodeRate: number, flags = 0): SenderLike {
    const id = this.nextId++;
    this.post({ t: 'sender', id, ring, cfg, encodeRate, sampleRate: this.engine.ctx.sampleRate, flags });
    const p = this.sourceProxy(id);
    return {
      ...p,
      setRedundancy: (mode) => this.post({ t: 'senderSet', id, redundancy: mode }),
      setTestDropRate: (rate) => this.post({ t: 'senderSet', id, testDropRate: rate }),
    };
  }

  close() {
    clearInterval(this.offsetTimer);
    for (const h of this.playouts.values()) h.close();
    this.playouts.clear();
    this.worker.terminate();
  }
}

export type { Src };
