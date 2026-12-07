// Real latency measurement with a test chirp and a matched filter (runs entirely in AudioWorklets).
//
// 1) Hardware loopback: output → (speaker→mic acoustically, or a cable from interface out to in) → input.
//    Measures output latency + input latency + conversion, i.e. the local part of the end-to-end path.
// 2) Network echo (codec transport): our chirp is encoded and sent with ECHO_REQ; the remote reflects the
//    packets untouched; we decode and detect. Measures encode + network RTT + decode + our jitter buffer
//    + render. It does NOT include the remote's decode/encode or jitter buffer, so one-way musician-to-
//    musician latency ≈ (echo / 2) + remote playout buffer + both hardware latencies. Reported as such.
import type { AudioEngine, InputChain } from './engine.ts';
import { makeChirp, summarize, type LatencySummary } from './onset.ts';
import { allocRing, Ring } from './ring.ts';
import { CodecReceiver, CodecSender, type CodecConfig, pagePlayoutHost } from '../net/transport-codec.ts';
import { FLAG_ECHO_REQ } from '../net/packet.ts';
import type { PeerLink } from '../net/peer.ts';

export interface LatencyResult extends LatencySummary {
  kind: 'hardware-loopback' | 'network-echo';
  trials: number;
  failures: number;
}

interface Rig { impulse: AudioWorkletNode; detect: AudioWorkletNode; sr: number; dispose: () => void }

function rig(engine: AudioEngine, threshold = 0.35): Rig {
  const ctx = engine.ctx;
  const template = makeChirp(ctx.sampleRate);
  const impulse = new AudioWorkletNode(ctx, 'jam-impulse', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { template } });
  const detect = new AudioWorkletNode(ctx, 'jam-detect', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { template, threshold, refractoryFrames: Math.round(ctx.sampleRate * 0.15) } });
  detect.connect(engine.sink);
  return {
    impulse, detect, sr: ctx.sampleRate,
    dispose: () => { impulse.disconnect(); detect.disconnect(); impulse.port.close(); detect.port.close(); },
  };
}

/** Fire `trials` chirps sequentially, pairing each emission with the first onset after it. */
async function runTrials(r: Rig, trials: number, timeoutMs: number, gapMs: number, onProgress?: (i: number, ms: number | null) => void): Promise<{ samples: number[]; failures: number }> {
  const samples: number[] = [];
  let failures = 0;
  let fired = -1;
  let resolveOnset: ((f: number) => void) | null = null;
  r.impulse.port.onmessage = (e) => { if (typeof e.data.fired === 'number') fired = e.data.fired; };
  r.detect.port.onmessage = (e) => {
    for (const o of e.data.onsets as { frame: number }[]) if (fired >= 0 && o.frame > fired && resolveOnset) resolveOnset(o.frame);
  };
  for (let i = 0; i < trials; i++) {
    fired = -1;
    const onset = await new Promise<number | null>((res) => {
      const t = setTimeout(() => { resolveOnset = null; res(null); }, timeoutMs);
      resolveOnset = (f) => { clearTimeout(t); resolveOnset = null; res(f); };
      r.impulse.port.postMessage({ fire: true });
    });
    const ms = onset !== null && fired >= 0 ? ((onset - fired) / r.sr) * 1000 : null;
    if (ms === null) failures++; else samples.push(ms);
    onProgress?.(i, ms);
    await new Promise((res) => setTimeout(res, gapMs));
  }
  return { samples, failures };
}

/** Requires the user to loop output back to input (cable, or speakers near the mic at moderate volume).
 *  Disable software monitoring first, or the monitored chirp will be detected instead. */
export async function measureHardwareLoopback(engine: AudioEngine, input: InputChain, trials = 8, onProgress?: (i: number, ms: number | null) => void): Promise<LatencyResult> {
  const r = rig(engine);
  r.impulse.connect(engine.ctx.destination);
  input.source.connect(r.detect);
  try {
    const { samples, failures } = await runTrials(r, trials, 1500, 250, onProgress);
    return { kind: 'hardware-loopback', trials, failures, ...summarize(samples) };
  } finally {
    try { input.source.disconnect(r.detect); } catch { /* gone */ }
    r.dispose();
  }
}

/** Round trip through a connected peer that has echoResponder enabled. Codec transport only. */
export async function measureNetworkEcho(
  engine: AudioEngine, link: PeerLink, cfg: CodecConfig, encodeRate: number, toShared: (p: number) => number,
  trials = 10, onProgress?: (i: number, ms: number | null) => void,
): Promise<LatencyResult> {
  if (!link.echoDc || link.echoDc.readyState !== 'open') throw new Error('Peer echo channel is not open');
  const r = rig(engine);
  const ctx = engine.ctx;
  // Dedicated capture node for the chirp → its own tap → encoder flagged ECHO_REQ.
  const cap = new AudioWorkletNode(ctx, 'jam-input', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: {} });
  const shared = engine.shared && typeof (Atomics as any).waitAsync === 'function';
  const ringBufs = allocRing(2, 1 << 14, shared);
  cap.port.postMessage({ tap: ringBufs });
  r.impulse.connect(cap).connect(engine.sink);
  const sender = new CodecSender(engine.ctx.sampleRate, { ring: new Ring(ringBufs), shared, port: cap.port }, cfg, encodeRate, toShared, FLAG_ECHO_REQ);
  sender.addChannel(link.echoDc);
  const rx = new CodecReceiver(pagePlayoutHost(engine, r.detect), toShared);
  link.onEchoReply = (buf) => rx.handlePacket(buf);
  sender.start();
  try {
    await new Promise((res) => setTimeout(res, 300)); // let the echo jitter buffer prime
    const { samples, failures } = await runTrials(r, trials, 2000, 200, onProgress);
    return { kind: 'network-echo', trials, failures, ...summarize(samples) };
  } finally {
    link.onEchoReply = null;
    sender.close();
    rx.close();
    cap.disconnect();
    r.dispose();
  }
}
