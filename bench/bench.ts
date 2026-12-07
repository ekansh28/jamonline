// Two-page transport benchmark. role=sender|receiver, transport=track|codec, frameUs, loss (0..1), jitterMs.
// Signaling over BroadcastChannel (both pages share one origin in one browser).
// Sender emits a chirp every 500 ms into the send path; receiver detects it after the full transport.
// Both pages publish event times in epoch ms (performance.timeOrigin + output-timestamp mapping), which
// share the same wall clock on one machine, so their difference is the software path latency.
import type { SignalData } from '@jam/protocol';
import { AudioEngine } from '../apps/web/src/audio/engine.ts';
import { allocRing, Ring } from '../apps/web/src/audio/ring.ts';
import { makeChirp } from '../apps/web/src/audio/onset.ts';
import { PeerLink } from '../apps/web/src/net/peer.ts';
import { TrackSender } from '../apps/web/src/net/transport-track.ts';
import { CodecSender, codecSupport, DEFAULT_CODEC, type CodecConfig } from '../apps/web/src/net/transport-codec.ts';

const q = new URLSearchParams(location.search);
const role = q.get('role') as 'sender' | 'receiver';
const transport = (q.get('transport') ?? 'codec') as 'track' | 'codec';
const frameUs = Number(q.get('frameUs') ?? 5000) as CodecConfig['frameUs'];
const loss = Number(q.get('loss') ?? 0);
const jitterMs = Number(q.get('jitterMs') ?? 0);
const chan = q.get('chan') ?? 'bench';
const sr = Number(q.get('sr') ?? 48000);
const mode = (q.get('mode') ?? 'loop') as 'loop' | 'pair';

const log = (...a: unknown[]) => { (document.getElementById('log')!).textContent += a.join(' ') + '\n'; };
const w = window as any;
w.fired = [] as number[];
w.onsets = [] as number[];
w.benchReady = false;
w.benchError = null;

/** Loop mode: sender and receiver links in ONE page and ONE AudioContext, so emission and detection
 *  share a sample clock and latency is exact to the frame. This is the primary latency measurement. */
async function loopMain() {
  const engine = await AudioEngine.create({ sampleRate: sr, latencyHint: 'interactive' });
  w.engineInfo = engine.info();
  const ctx = engine.ctx;
  const toShared = (p: number) => performance.timeOrigin + p;
  const cfg: CodecConfig = { ...DEFAULT_CODEC, frameUs };
  const sup = await codecSupport(cfg, ctx.sampleRate);
  w.codecSupport = sup;
  const template = makeChirp(ctx.sampleRate);
  const impulse = new AudioWorkletNode(ctx, 'jam-impulse', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { template } });
  const cap = new AudioWorkletNode(ctx, 'jam-input', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: {} });
  impulse.connect(cap).connect(engine.sink);
  const firedFrames: number[] = [];
  impulse.port.onmessage = (e) => { if (typeof e.data.fired === 'number') { firedFrames.push(e.data.fired); w.fired.push(e.data.fired); } };

  const txTrack = new TrackSender(engine);
  const rxTrack = new TrackSender(engine); // silent return path
  let codecSender: CodecSender | null = null;
  if (transport === 'codec') {
    if (!sup.encode) throw new Error('WebCodecs Opus encode unsupported');
    const shared = engine.shared && typeof (Atomics as any).waitAsync === 'function';
    const rb = allocRing(2, 1 << 14, shared);
    cap.port.postMessage({ tap: rb });
    codecSender = new CodecSender(engine.ctx.sampleRate, { ring: new Ring(rb), shared, port: cap.port }, cfg, sup.encodeRate, toShared);
    codecSender.start();
    w.senderStats = () => codecSender!.stats;
  } else txTrack.connectSource(cap);

  let a: PeerLink, b: PeerLink;
  a = new PeerLink({ engine, remoteId: 'b', polite: false, iceServers: [], sendSignal: (d) => queueMicrotask(() => b.handleSignal(d)), preferred: transport, trackSender: txTrack, codecSender, canDecodeCodec: sup.decode, toShared });
  b = new PeerLink({
    engine, remoteId: 'a', polite: true, iceServers: [], sendSignal: (d) => queueMicrotask(() => a.handleSignal(d)), preferred: 'track', trackSender: rxTrack, codecSender: null, canDecodeCodec: sup.decode, toShared,
    onState: (s) => { if (s === 'connected') w.linkConnected = true; },
  });
  const detect = new AudioWorkletNode(ctx, 'jam-detect', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { template, threshold: Number(q.get('thr') ?? 0.35), refractoryFrames: Math.round(ctx.sampleRate * 0.2) } });
  b.output.connect(detect).connect(engine.sink);
  b.output.connect(engine.master);
  // latency in ms = (onset frame − latest emission frame) / sr
  detect.port.onmessage = (e) => {
    for (const o of e.data.onsets) {
      let f = -1;
      for (const x of firedFrames) if (x <= o.frame) f = x;
      if (f >= 0) w.onsets.push(((o.frame - f) / ctx.sampleRate) * 1000);
    }
  };
  if (loss > 0 || jitterMs > 0) impair(b);
  w.startClicks = () => impulse.port.postMessage({ periodFrames: Math.round(ctx.sampleRate * 0.5) });
  w.statsPrimer = setInterval(() => b.stats(), 1000);
  w.receiverStats = async () => ({ link: await b.stats(), codec: b.codecRx.stats(), recv: b.recvTransport(), send: a.sendTransport });
  w.link = b;
  w.benchReady = true;
}

/** Simulated network impairment for the codec transport: random drop + random extra delay (reorders). */
function impair(link: PeerLink) {
  const iv = setInterval(() => {
    const dc = link.audioDc;
    if (!dc) return;
    clearInterval(iv);
    const rx = link.codecRx as unknown as { handlePacket(b: ArrayBuffer): void };
    const orig = (e: MessageEvent) => rx.handlePacket(e.data);
    dc.onmessage = (e) => {
      if (Math.random() < loss) return;
      if (jitterMs > 0) setTimeout(() => orig(e), Math.random() * jitterMs);
      else orig(e);
    };
  }, 20);
}

/** Pair mode: two pages, two AudioContexts (independent clocks) — used for drift/adaptation stats only. */
async function main() {
  const engine = await AudioEngine.create({ sampleRate: sr, latencyHint: 'interactive' });
  w.engineInfo = engine.info();
  const toEpoch = (ctxFrame: number) => performance.timeOrigin + engine.contextToPerf(ctxFrame / engine.ctx.sampleRate);
  const toShared = (p: number) => performance.timeOrigin + p;
  const bc = new BroadcastChannel(chan);
  const me = role, other = role === 'sender' ? 'receiver' : 'sender';
  const cfg: CodecConfig = { ...DEFAULT_CODEC, frameUs };
  const sup = await codecSupport(cfg, engine.ctx.sampleRate);
  w.codecSupport = sup;

  const ctx = engine.ctx;
  const trackSender = new TrackSender(engine);
  let codecSender: CodecSender | null = null;

  if (role === 'sender') {
    const template = makeChirp(ctx.sampleRate);
    const impulse = new AudioWorkletNode(ctx, 'jam-impulse', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { template } });
    // Stand-in for the musician's InputChain: same processor, same tap path.
    const cap = new AudioWorkletNode(ctx, 'jam-input', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: {} });
    impulse.connect(cap).connect(engine.sink);
    impulse.port.onmessage = (e) => { if (typeof e.data.fired === 'number') w.fired.push(toEpoch(e.data.fired)); };
    if (transport === 'codec') {
      if (!sup.encode) throw new Error('WebCodecs Opus encode unsupported');
      const shared = engine.shared && typeof (Atomics as any).waitAsync === 'function';
      const rb = allocRing(2, 1 << 14, shared);
      cap.port.postMessage({ tap: rb });
      codecSender = new CodecSender(engine.ctx.sampleRate, { ring: new Ring(rb), shared, port: cap.port }, cfg, sup.encodeRate, toShared);
      codecSender.start();
      w.senderStats = () => codecSender!.stats;
    } else {
      trackSender.connectSource(cap);
    }
    w.startClicks = () => impulse.port.postMessage({ periodFrames: Math.round(ctx.sampleRate * 0.5) });
  }

  const link = new PeerLink({
    engine, remoteId: other, polite: role === 'receiver', iceServers: [],
    sendSignal: (d: SignalData) => bc.postMessage({ from: me, to: other, d }),
    preferred: transport, trackSender, codecSender, canDecodeCodec: sup.decode, toShared,
    onState: (s) => { log('link', s); if (s === 'connected') w.linkConnected = true; },
  });
  bc.onmessage = (e) => { if (e.data.to === me) link.handleSignal(e.data.d); };
  w.link = link;

  if (role === 'receiver') {
    const template = makeChirp(ctx.sampleRate);
    const detect = new AudioWorkletNode(ctx, 'jam-detect', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { template, threshold: 0.35, refractoryFrames: Math.round(ctx.sampleRate * 0.2) } });
    link.output.connect(detect).connect(engine.sink);
    link.output.connect(engine.master);
    detect.port.onmessage = (e) => { for (const o of e.data.onsets) w.onsets.push(toEpoch(o.frame)); };
    if (loss > 0 || jitterMs > 0) impair(link);
    w.statsPrimer = setInterval(() => link.stats(), 1000);
    w.receiverStats = async () => ({ link: await link.stats(), codec: link.codecRx.stats(), recv: link.recvTransport(), send: link.sendTransport });
  }
  w.benchReady = true;
  log('ready', role, transport, JSON.stringify(w.engineInfo));
}

(mode === 'loop' ? loopMain() : main()).catch((e) => { w.benchError = String(e?.stack ?? e); log('ERROR', e); });
