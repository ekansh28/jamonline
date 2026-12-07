// Transport B: WebCodecs Opus (2.5–20 ms frames) over an unordered, zero-retransmit RTCDataChannel,
// with our own adaptive jitter buffer in an AudioWorklet.
// Why: libwebrtc's audio track path cannot go below 10 ms frames and its NetEq buffer is not under
// app control. Here packetisation can be 2.5 ms and the buffer target is ours.
// Costs: per-packet overhead (16 B header + SCTP/DTLS/UDP/IP ≈ 80–100 B) is large at 400 pkt/s; SCTP
// congestion control is generic, not media-aware; and no in-band FEC decode is exposed by WebCodecs,
// so loss is concealed in the playout worklet.
import type { AudioEngine } from '../audio/engine.ts';
import { defaultJitterConfig, type JitterConfig } from '../audio/jitter.ts';
import { RB_SEQ, type Ring } from '../audio/ring.ts';
import { StreamResampler } from '../audio/resample.ts';
import { PS_BUFFERED, PS_TARGET, PS_UNDERRUNS, PS_DRIFT_PPM, PS_CONCEALED, PS_LOW } from '../audio/worklets/meter-math.ts';
import type { JitterConfig as PlayoutConfig } from '../audio/jitter.ts';
import { packPacket, packRed, unpackHeader, splitPayload, FLAG_ECHO_REQ, FLAG_ECHO_REPLY, HEADER_BYTES } from './packet.ts';
import { InterarrivalJitter, DelayWindow } from './seqstats.ts';
import { ReorderBuffer } from './reorder.ts';

export interface CodecConfig {
  frameUs: 2500 | 5000 | 10000 | 20000;
  bitrate: number;
  application: 'lowdelay' | 'audio';
  complexity?: number;
  channels: 1 | 2;
}

export const DEFAULT_CODEC: CodecConfig = { frameUs: 5000, bitrate: 160_000, application: 'lowdelay', channels: 2 };
export const OPUS_RATE = 48000;

/** Max bytes queued on a channel before we drop new packets (stale audio is worse than a gap). */
const MAX_BUFFERED_BYTES = 8 * 1024;

export function encoderConfig(cfg: CodecConfig, sampleRate: number): AudioEncoderConfig {
  return {
    codec: 'opus',
    sampleRate,
    numberOfChannels: cfg.channels,
    bitrate: cfg.bitrate,
    opus: { frameDuration: cfg.frameUs, application: cfg.application, complexity: cfg.complexity, signal: 'music', usedtx: false, useinbandfec: false, format: 'opus' },
  } as AudioEncoderConfig;
}

export interface CodecSupport { encode: boolean; decode: boolean; encodeRate: number }

/** Feature-detect WebCodecs Opus with our config. Falls back to encoding at 48 kHz if the context rate isn't accepted. */
export async function codecSupport(cfg: CodecConfig, ctxRate: number): Promise<CodecSupport> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioDecoder === 'undefined') return { encode: false, decode: false, encodeRate: 0 };
  let encodeRate = 0;
  for (const rate of ctxRate === OPUS_RATE ? [OPUS_RATE] : [ctxRate, OPUS_RATE]) {
    try { if ((await AudioEncoder.isConfigSupported(encoderConfig(cfg, rate))).supported) { encodeRate = rate; break; } } catch { /* next */ }
  }
  let decode = false;
  try { decode = !!(await AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate: OPUS_RATE, numberOfChannels: cfg.channels })).supported; } catch { /* no */ }
  return { encode: encodeRate > 0, decode, encodeRate };
}

export interface CaptureTap { ring: Ring; shared: boolean; port?: MessagePort }

/** Where decoded audio goes: a jitter-buffered playout node, made on the page's audio thread. */
export interface PlayoutLike {
  /** Layout: see PS_* in worklets/meter-math.ts */
  stats: Float32Array;
  write(planes: Float32Array[], frames: number): void;
  writeSilence(frames: number): void;
  setTarget(frames: number, adaptive?: boolean): void;
  close(): void;
}
export interface PlayoutHost { sampleRate: number; renderQuantum: number; create(cfg: PlayoutConfig): PlayoutLike }

/** Playout nodes made directly on the page, connected to `out`. */
export function pagePlayoutHost(engine: AudioEngine, out: AudioNode): PlayoutHost {
  return {
    sampleRate: engine.ctx.sampleRate,
    renderQuantum: engine.info().renderQuantumSize,
    create: (cfg) => { const h = engine.createPlayout(cfg); h.node.connect(out); return h; },
  };
}

/** What a page-side link needs from a receiver, wherever it runs. */
export interface ReceiverLike {
  lastPacketAt: number;
  stats(): CodecReceiverStats;
  /** Packets received and lost on the wire (before redundancy recovery), cumulative. */
  lossCounts(): { received: number; rawLoss: number };
  close(): void;
}

/** What the page needs from an encoder, wherever it runs. */
export interface SenderLike {
  addChannel(dc: RTCDataChannel, red?: boolean): void;
  removeChannel(dc: RTCDataChannel): void;
  reportLoss?(pct: number): void;
  setRedundancy(mode: 'auto' | 'on' | 'off'): void;
  setTestDropRate(rate: number): void;
  close(): void;
}

export interface CodecSenderStats { packets: number; bytes: number; dropped: number; encodeQueue: number; lastPacketBytes: number; redundant: boolean }

/** Redundancy switches on when a listener reports more raw loss than this (%), and stays on this long after the last report. */
export const RED_ON_LOSS_PCT = 0.5;
export const RED_HOLD_MS = 20_000;

/** Encodes one capture tap once and fans packets out to every registered DataChannel. */
export class CodecSender implements SenderLike {
  readonly stats: CodecSenderStats = { packets: 0, bytes: 0, dropped: 0, encodeQueue: 0, lastPacketBytes: 0, redundant: false };
  private readonly channels = new Set<RTCDataChannel>();
  /** Channels whose receiver understands redundant packets (older clients get plain ones). */
  private readonly redOk = new Set<RTCDataChannel>();
  /** Redundancy: 'auto' follows listeners' loss reports; 'off' for the echo test sender. */
  redundancy: 'auto' | 'on' | 'off' = 'auto';
  private redUntil = 0;
  /** Test hook: drop this share of outgoing packets (0–1) to simulate a lossy network. */
  testDropRate = 0;
  private prev: { seq: number; frames: number; data: Uint8Array } | null = null;
  private readonly encoder: AudioEncoder;
  private readonly sr: number;
  private readonly encRate: number;
  private readonly resampler: StreamResampler | null;
  private readonly scratch: Float32Array[];
  private readonly rsOut: Float32Array[];
  private framesIn = 0;         // frames fed to the encoder (encoder-rate units)
  private framesCaptured = 0;   // frames read from tap (context-rate units)
  private anchor = Infinity;    // min(perfNow - capturedFrames/sr) ⇒ render time of frame 0
  private seq = 0;
  private running = false;
  private readonly flags: number;
  private readonly toShared: (localPerfMs: number) => number;
  private readonly tap: CaptureTap;
  private pcmHandler: ((e: MessageEvent) => void) | null = null;
  private readonly cfg: CodecConfig;
  private packetBuf = new Uint8Array(2048);

  /**
   * @param toShared maps performance.now() ms → shared clock ms (server-synchronised) for capture stamps.
   * @param flags packet flags (FLAG_ECHO_REQ for the echo test sender).
   */
  constructor(sampleRate: number, tap: CaptureTap, cfg: CodecConfig, encodeRate: number, toShared: (p: number) => number, flags = 0) {
    this.cfg = cfg;
    this.tap = tap;
    this.sr = sampleRate;
    this.encRate = encodeRate;
    this.flags = flags;
    this.toShared = toShared;
    this.resampler = encodeRate !== this.sr ? new StreamResampler(this.sr, encodeRate, 2) : null;
    this.scratch = [new Float32Array(8192), new Float32Array(8192)];
    this.rsOut = [new Float32Array(10000), new Float32Array(10000)];
    this.encoder = new AudioEncoder({ output: (c) => this.onChunk(c), error: (e) => console.error('[codec] encoder', e) });
    this.encoder.configure(encoderConfig(cfg, encodeRate));
  }

  addChannel(dc: RTCDataChannel, red = false) { dc.binaryType = 'arraybuffer'; this.channels.add(dc); if (red) this.redOk.add(dc); else this.redOk.delete(dc); }
  removeChannel(dc: RTCDataChannel) { this.channels.delete(dc); this.redOk.delete(dc); }

  /** A listener's raw packet loss over the last few seconds (%). */
  setRedundancy(mode: 'auto' | 'on' | 'off') { this.redundancy = mode; }
  setTestDropRate(rate: number) { this.testDropRate = Math.min(0.5, Math.max(0, rate)); }

  reportLoss(pct: number) {
    if (pct > RED_ON_LOSS_PCT) this.redUntil = performance.now() + RED_HOLD_MS;
  }

  private redActive(): boolean {
    return this.redundancy === 'on' || (this.redundancy === 'auto' && performance.now() < this.redUntil);
  }
  get channelCount() { return this.channels.size; }

  start() {
    if (this.running) return;
    this.running = true;
    const { ring, shared, port } = this.tap;
    const canWait = shared && typeof (Atomics as any).waitAsync === 'function';
    if (canWait) {
      const loop = async () => {
        // Wake only when a whole Opus frame is buffered: the encoder can't emit earlier anyway.
        const minFrames = Math.max(1, Math.floor((this.cfg.frameUs * this.sr) / 1e6) - 1);
        while (this.running) {
          const seq = Atomics.load(ring.ctrl, RB_SEQ);
          if (ring.available() >= minFrames) this.drainRing();
          const r = (Atomics as any).waitAsync(ring.ctrl, RB_SEQ, seq, 100);
          if (r.async) await r.value;
        }
      };
      loop();
    } else if (port) {
      // Fallback: worklet posts each processed block (works without cross-origin isolation).
      this.pcmHandler = (e: MessageEvent) => { const pcm = e.data?.pcm as Float32Array[] | undefined; if (pcm && this.running) this.feed(pcm, pcm[0].length); };
      port.addEventListener('message', this.pcmHandler);
      port.start();
    }
  }

  stop() {
    this.running = false;
    if (this.pcmHandler) this.tap.port?.removeEventListener('message', this.pcmHandler);
    this.pcmHandler = null;
  }

  close() {
    this.stop();
    this.channels.clear();
    try { this.encoder.close(); } catch { /* closed */ }
  }

  private drainRing() {
    const ring = this.tap.ring;
    let n = ring.available();
    while (n > 0) {
      const k = ring.read(this.scratch, Math.min(n, this.scratch[0].length));
      this.feed(this.scratch, k);
      n -= k;
    }
  }

  private feed(planes: Float32Array[], n: number) {
    // Anchor capture time: the newest frame was rendered ≈ now. Min-filter removes wake-up jitter;
    // a tiny upward leak follows clock drift between the audio and system clocks.
    this.framesCaptured += n;
    const est = performance.now() - (this.framesCaptured / this.sr) * 1000;
    this.anchor = Math.min(this.anchor + 0.0005, est);

    let src = planes, frames = n;
    if (this.resampler) { frames = this.resampler.process(planes, n, this.rsOut); src = this.rsOut; }
    if (frames === 0) return;
    const C = this.cfg.channels;
    const data = new Float32Array(frames * C);
    for (let c = 0; c < C; c++) data.set(src[c].subarray(0, frames), c * frames);
    const ad = new AudioData({ format: 'f32-planar', sampleRate: this.encRate, numberOfFrames: frames, numberOfChannels: C, timestamp: Math.round((this.framesIn / this.encRate) * 1e6), data });
    this.framesIn += frames;
    this.encoder.encode(ad);
    ad.close();
    this.stats.encodeQueue = this.encoder.encodeQueueSize;
  }

  private onChunk(chunk: EncodedAudioChunk) {
    const len = chunk.byteLength;
    if (this.packetBuf.byteLength < HEADER_BYTES + len) this.packetBuf = new Uint8Array(HEADER_BYTES + len);
    chunk.copyTo(this.packetBuf.subarray(HEADER_BYTES, HEADER_BYTES + len));
    const captureLocal = this.anchor + chunk.timestamp / 1000;
    const frames = Math.round(((chunk.duration ?? this.cfg.frameUs) * OPUS_RATE) / 1e6);
    const payload = this.packetBuf.subarray(HEADER_BYTES, HEADER_BYTES + len);
    const h = { flags: this.flags, channels: this.cfg.channels, frames, seq: this.seq++, captureMs: this.toShared(captureLocal) };
    const pkt = packPacket(h, payload);
    // Redundant copy: this frame plus the previous one, for receivers that can use it.
    const red = this.redActive() && this.redOk.size > 0 && this.prev && this.prev.seq === ((h.seq - 1) >>> 0) && this.prev.frames === frames
      ? packRed(h, payload, this.prev.data) : null;
    this.stats.redundant = !!red;
    this.prev = { seq: h.seq, frames, data: payload.slice() };
    this.stats.lastPacketBytes = (red ?? pkt).byteLength;
    if (this.testDropRate > 0 && Math.random() < this.testDropRate) return;
    for (const dc of this.channels) {
      if (dc.readyState !== 'open') continue;
      if (dc.bufferedAmount > MAX_BUFFERED_BYTES) { this.stats.dropped++; continue; }
      const out = red && this.redOk.has(dc) ? red : pkt;
      dc.send(out as Uint8Array<ArrayBuffer>);
      this.stats.packets++;
      this.stats.bytes += out.byteLength;
    }
  }
}

export interface CodecReceiverStats {
  /** lossPct is what was heard (after recovery); recovered counts packets rebuilt from redundant copies. */
  packets: number; lossPct: number; recovered: number; late: number; jitterMs: number; oneWayMinMs: number; oneWayAvgMs: number;
  /** bufferMs: instantaneous level; lowMs: low envelope (headroom actually kept); targetMs: desired headroom. */
  bufferMs: number; lowMs: number; targetMs: number; underruns: number; driftPpm: number; concealedMs: number; decodeErrors: number;
}

/** One remote musician: DataChannel packets → reorder → AudioDecoder → jitter-buffered playout node. */
export class CodecReceiver implements ReceiverLike {
  readonly reorder: ReorderBuffer<{ data: Uint8Array; frames: number }>;
  readonly jitter = new InterarrivalJitter();
  readonly delay = new DelayWindow(400);
  lastPacketAt = 0;
  decodeErrors = 0;
  private decoder: AudioDecoder | null = null;
  private decChannels = 0;
  private playout: PlayoutLike | null = null;
  private packetFrames = 0;
  private ts = 0;
  private readonly host: PlayoutHost;
  private readonly sr: number;
  private resampler: StreamResampler | null = null;
  private planes: Float32Array[] = [new Float32Array(2048), new Float32Array(2048)];
  private rsOut: Float32Array[] = [new Float32Array(4096), new Float32Array(4096)];
  private last: Float32Array[] = [new Float32Array(0), new Float32Array(0)];
  private concealGain = 1;
  /** Output order: 'd' = a decode in flight, number = frames of concealment to emit at that point. */
  private readonly order: ('d' | number)[] = [];
  private gapTimer: ReturnType<typeof setTimeout> | undefined;
  private frameMs = 5;
  private readonly jitterOverrides: Partial<JitterConfig>;
  private readonly toShared: (p: number) => number;

  constructor(host: PlayoutHost, toShared: (p: number) => number, jitter: Partial<JitterConfig> = {}) {
    this.host = host;
    this.sr = host.sampleRate;
    this.toShared = toShared;
    this.jitterOverrides = jitter;
    if (this.sr !== OPUS_RATE) this.resampler = new StreamResampler(OPUS_RATE, this.sr, 2);
    this.reorder = new ReorderBuffer({
      decode: (_seq, p) => this.decode(p.data, p.frames),
      lost: (_seq, n) => { this.order.push(Math.round((n * this.packetFrames))); this.drainOrder(); },
    }, 2);
  }

  private closed = false;

  handlePacket(buf: ArrayBuffer) {
    if (this.closed) return;
    const h = unpackHeader(buf);
    if (!h) return;
    const arrival = this.toShared(performance.now());
    this.lastPacketAt = performance.now();
    this.jitter.push(h.captureMs, arrival);
    this.delay.push(arrival - h.captureMs);
    this.ensure(h.channels, h.frames);
    const parts = splitPayload(buf, h.flags);
    if (!parts) return;
    // A redundant copy fills the hole left by a lost previous packet before this one is queued.
    if (parts.prev) this.reorder.recover((h.seq - 1) >>> 0, { data: parts.prev, frames: h.frames });
    this.reorder.push(h.seq, { data: parts.primary, frames: h.frames });
    clearTimeout(this.gapTimer);
    // How long can we wait for a hole to fill? As long as the playout headroom lasts: waiting longer
    // would underrun anyway. So the reorder window follows the jitter buffer's low envelope.
    if (this.reorder.hasGap()) {
      const headroomMs = this.playout ? (this.playout.stats[PS_LOW] * 1000) / this.sr : this.frameMs;
      // leave one render quantum (~3 ms) so concealment lands before the playout runs dry
      const waitMs = Math.min(40, Math.max(1, headroomMs - 3));
      this.reorder.maxHold = Math.max(2, Math.ceil(waitMs / this.frameMs) + 1);
      this.gapTimer = setTimeout(() => this.reorder.flushGap(), waitMs);
    }
  }

  private decode(data: Uint8Array, frames: number) {
    if (!this.decoder || this.closed || this.decoder.state === 'closed') return;
    this.order.push('d');
    this.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.ts, data }));
    this.ts += Math.round((frames / OPUS_RATE) * 1e6);
  }

  private ensure(channels: number, frames: number) {
    if (!this.decoder || this.decChannels !== channels) {
      this.decoder?.close();
      this.decChannels = channels;
      this.order.length = 0;
      this.decoder = new AudioDecoder({ output: (d) => this.onAudio(d), error: (e) => { this.decodeErrors++; console.warn('[codec] decoder', e); this.decoder = null; } });
      this.decoder.configure({ codec: 'opus', sampleRate: OPUS_RATE, numberOfChannels: channels });
    }
    const pf = Math.round((frames * this.sr) / OPUS_RATE);
    if (!this.playout || pf !== this.packetFrames) {
      this.playout?.close();
      this.packetFrames = pf;
      this.frameMs = (frames / OPUS_RATE) * 1000;
      const cfg = { ...defaultJitterConfig(this.sr, pf, this.host.renderQuantum), ...this.jitterOverrides };
      this.playout = this.host.create(cfg);
    }
  }

  private onAudio(d: AudioData) {
    const n = d.numberOfFrames;
    if (this.planes[0].length < n) this.planes = [new Float32Array(n), new Float32Array(n)];
    for (let c = 0; c < 2; c++) d.copyTo(this.planes[c].subarray(0, n), { planeIndex: c < d.numberOfChannels ? c : 0, format: 'f32-planar' });
    d.close();
    if (this.order[0] === 'd') this.order.shift();
    let out = this.planes, m = n;
    if (this.resampler) { m = this.resampler.process(this.planes, n, this.rsOut); out = this.rsOut; }
    this.playout?.write(out, m);
    if (this.last[0].length !== m) this.last = [new Float32Array(m), new Float32Array(m)];
    this.last[0].set(out[0].subarray(0, m)); this.last[1].set(out[1].subarray(0, m));
    this.concealGain = 1;
    this.drainOrder();
  }

  /** Emit concealment that is not waiting behind an in-flight decode: last frame repeated with a fade. */
  private drainOrder() {
    while (this.order.length && typeof this.order[0] === 'number') {
      let frames = this.order.shift() as number;
      const L = this.last[0].length;
      if (!this.playout) continue;
      if (L === 0) { this.playout.writeSilence(frames); continue; }
      while (frames > 0) {
        const k = Math.min(frames, L);
        const g0 = this.concealGain, g1 = g0 * 0.5; // −6 dB per concealed packet
        const a = new Float32Array(k), b = new Float32Array(k);
        for (let i = 0; i < k; i++) { const g = g0 + ((g1 - g0) * i) / k; a[i] = this.last[0][i] * g; b[i] = this.last[1][i] * g; }
        this.concealGain = g1;
        this.playout.write([a, b], k);
        frames -= k;
      }
    }
  }

  lossCounts() { return { received: this.reorder.received, rawLoss: this.reorder.rawLossCount() }; }

  setTargetMs(ms: number, adaptive = true) { this.playout?.setTarget(Math.round((ms * this.sr) / 1000), adaptive); }

  stats(): CodecReceiverStats {
    const s = this.playout?.stats;
    const toMs = (f: number) => (f * 1000) / this.sr;
    return {
      packets: this.reorder.received,
      lossPct: this.reorder.lossPct(),
      recovered: this.reorder.recovered,
      late: this.reorder.late,
      jitterMs: this.jitter.jitter,
      oneWayMinMs: this.delay.min(),
      oneWayAvgMs: this.delay.avg(),
      bufferMs: s ? toMs(s[PS_BUFFERED]) : NaN,
      lowMs: s ? toMs(s[PS_LOW]) : NaN,
      targetMs: s ? toMs(s[PS_TARGET]) : NaN,
      underruns: s ? s[PS_UNDERRUNS] : 0,
      driftPpm: s ? s[PS_DRIFT_PPM] : 0,
      concealedMs: s ? toMs(s[PS_CONCEALED]) : 0,
      decodeErrors: this.decodeErrors,
    };
  }

  close() {
    this.closed = true;
    clearTimeout(this.gapTimer);
    try { this.decoder?.close(); } catch { /* closed */ }
    this.playout?.close();
  }
}

/** Echo responder: reflect ECHO_REQ packets back unchanged except for the flag. */
export function reflectEcho(buf: ArrayBuffer, dc: RTCDataChannel): boolean {
  const u8 = new Uint8Array(buf);
  if (u8.byteLength < HEADER_BYTES || !(u8[0] & FLAG_ECHO_REQ)) return false;
  u8[0] = (u8[0] & ~FLAG_ECHO_REQ) | FLAG_ECHO_REPLY;
  if (dc.readyState === 'open' && dc.bufferedAmount < MAX_BUFFERED_BYTES) dc.send(u8);
  return true;
}
