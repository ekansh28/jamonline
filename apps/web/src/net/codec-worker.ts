// Codec worker: runs the low-latency audio path (Transport B) off the page's main thread.
// It owns the audio DataChannels (transferred here the moment they are created), encodes from the
// capture rings, decodes into the playout rings, and relays broadcast packets down the listener tree.
// A busy page (layout, meters, chat) can then no longer delay audio packets: measured with
// e2e/jank.e2e.mjs, a page busy 20 ms in every 100 ms added 20 ms of receive buffer on the main-thread path.
// Needs cross-origin isolation (SharedArrayBuffer) and transferable RTCDataChannel; codec-host.ts checks both.
import { CodecSender, CodecReceiver, type CodecConfig, type PlayoutHost, type PlayoutLike, type CodecSenderStats } from './transport-codec.ts';
import { PacketFanout } from './feed.ts';
import { Ring, type RingBuffers } from '../audio/ring.ts';
import { PS_LEN } from '../audio/worklets/meter-math.ts';
import type { JitterConfig } from '../audio/jitter.ts';
import type { ToWorker, FromWorker, ChanStats } from './codec-protocol.ts';

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);

let offset = 0;
let sampleRate = 48000;
let renderQuantum = 128;
// shared clock = epoch ms + server offset; the worker's timeOrigin differs from the page's, so go via epoch time
const toShared = (perfMs: number) => performance.timeOrigin + perfMs + offset;

interface Chan {
  dc: RTCDataChannel;
  rx: CodecReceiver | null;
  forward: boolean;
  src: number | 'fanout' | null;
  playout: WorkerPlayout | null;
}
const chans = new Map<number, Chan>();
const senders = new Map<number, CodecSender>();
const fanout = new PacketFanout();

/** Playout node lives on the page; this side writes into its shared ring once the page has made it. */
class WorkerPlayout implements PlayoutLike {
  stats: Float32Array<ArrayBufferLike> = new Float32Array(PS_LEN);
  ring: Ring | null = null;
  private readonly chan: number;
  constructor(chan: number) { this.chan = chan; }
  write(planes: Float32Array[], frames: number) { this.ring?.write(planes, frames); }
  writeSilence(frames: number) { this.ring?.writeFill(frames); }
  setTarget(frames: number, adaptive?: boolean) { post({ t: 'setTarget', chan: this.chan, frames, adaptive }); }
  close() { post({ t: 'closePlayout', chan: this.chan }); }
}

function playoutHost(id: number): PlayoutHost {
  return {
    get sampleRate() { return sampleRate; },
    get renderQuantum() { return renderQuantum; },
    create: (cfg: JitterConfig) => {
      const c = chans.get(id);
      const p = new WorkerPlayout(id);
      if (c) c.playout = p;
      post({ t: 'needPlayout', chan: id, cfg });
      return p;
    },
  };
}

function srcOf(src: number | 'fanout' | null) {
  return src === 'fanout' ? fanout : src === null ? null : senders.get(src) ?? null;
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  switch (m.t) {
    case 'init': sampleRate = m.sampleRate; renderQuantum = m.renderQuantum; offset = m.offset; break;
    case 'probe': post({ t: 'probe', encode: typeof AudioEncoder !== 'undefined', decode: typeof AudioDecoder !== 'undefined' }); break;
    case 'offset': offset = m.offset; break;
    case 'chan': {
      const c: Chan = { dc: m.dc, rx: null, forward: m.forward, src: null, playout: null };
      chans.set(m.id, c);
      m.dc.binaryType = 'arraybuffer';
      if (m.receive) c.rx = new CodecReceiver(playoutHost(m.id), toShared, m.jitter ?? {});
      m.dc.onmessage = (ev) => {
        const buf = ev.data as ArrayBuffer;
        if (c.forward) fanout.send(buf); // forward first: decoding may keep the buffer
        c.rx?.handlePacket(buf);
      };
      break;
    }
    case 'chanClose': {
      const c = chans.get(m.id);
      if (!c) break;
      srcOf(c.src)?.removeChannel(c.dc);
      c.rx?.close();
      c.dc.onmessage = null;
      chans.delete(m.id);
      break;
    }
    case 'forward': { const c = chans.get(m.id); if (c) c.forward = m.on; break; }
    case 'route': {
      const c = chans.get(m.chan);
      if (!c) break;
      if (m.only !== undefined && c.src !== m.only) break; // removal from a source this channel no longer uses
      srcOf(c.src)?.removeChannel(c.dc);
      c.src = m.src;
      srcOf(m.src)?.addChannel(c.dc, m.red);
      break;
    }
    case 'playout': {
      const p = chans.get(m.chan)?.playout;
      if (p) { p.ring = new Ring(m.ring as RingBuffers); p.stats = new Float32Array(m.statsSab); }
      break;
    }
    case 'sender': {
      const s = new CodecSender(m.sampleRate, { ring: new Ring(m.ring as RingBuffers), shared: true }, m.cfg as CodecConfig, m.encodeRate, toShared, m.flags);
      senders.set(m.id, s);
      s.start();
      break;
    }
    case 'senderSet': {
      const s = senders.get(m.id);
      if (m.redundancy) s?.setRedundancy(m.redundancy);
      if (m.testDropRate !== undefined) s?.setTestDropRate(m.testDropRate);
      break;
    }
    case 'loss': (m.src === 'fanout' ? null : senders.get(m.src))?.reportLoss(m.pct); break;
    case 'senderClose': {
      const s = senders.get(m.id);
      for (const c of chans.values()) if (c.src === m.id) c.src = null;
      s?.close();
      senders.delete(m.id);
      break;
    }
  }
};

// Stats for the page (connection details, loss reports, transport detection), twice a second.
setInterval(() => {
  const out: Record<number, ChanStats> = {};
  const now = performance.now();
  for (const [id, c] of chans) {
    if (!c.rx) continue;
    out[id] = { stats: c.rx.stats(), ...c.rx.lossCounts(), lastPacketAgoMs: c.rx.lastPacketAt ? now - c.rx.lastPacketAt : Infinity };
  }
  const snd: Record<number, CodecSenderStats> = {};
  for (const [id, s] of senders) snd[id] = { ...s.stats };
  post({ t: 'stats', chans: out, senders: snd });
}, 500);
