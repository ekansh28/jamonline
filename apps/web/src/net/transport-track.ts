// Transport A: standard WebRTC audio track (Opus via RTP, browser-managed NetEq jitter buffer).
// Pros: works in every browser, congestion control, FEC/RED, well tested.
// Cons: 10 ms minimum Opus frame in libwebrtc, NetEq adds its own (adaptive, typically ≥20 ms) buffering
// that we can only influence via receiver.jitterBufferTarget (a hint), plus the WebAudio→WebRTC FIFO.
import type { AudioEngine } from '../audio/engine.ts';

/** Shared send path: input chain → MediaStreamAudioDestinationNode → one track sent to every peer. */
export class TrackSender {
  readonly dest: MediaStreamAudioDestinationNode;
  readonly track: MediaStreamTrack;
  constructor(engine: AudioEngine) {
    this.dest = new MediaStreamAudioDestinationNode(engine.ctx, { channelCount: 2, channelCountMode: 'explicit' });
    this.track = this.dest.stream.getAudioTracks()[0];
    // Hint the encoder pipeline that this is music, not speech.
    try { (this.track as MediaStreamTrack & { contentHint: string }).contentHint = 'music'; } catch { /* unsupported */ }
  }
  /** Connect a processed source (InputChain.node, or a test signal) to the outgoing track. */
  connectSource(node: AudioNode) { node.connect(this.dest); }
  disconnectSource(node: AudioNode) { try { node.disconnect(this.dest); } catch { /* not connected */ } }
  close() { this.track.stop(); this.dest.disconnect(); }
}

export async function configureAudioSender(sender: RTCRtpSender, maxBitrate: number) {
  const p = sender.getParameters();
  if (!p.encodings || p.encodings.length === 0) p.encodings = [{}];
  const enc = p.encodings[0] as RTCRtpEncodingParameters & { priority?: string; networkPriority?: string };
  enc.maxBitrate = maxBitrate;
  enc.priority = 'high';
  enc.networkPriority = 'high';
  try { await sender.setParameters(p); } catch { /* some fields unsupported (e.g. Firefox networkPriority) */ }
}

/** Minimise receive buffering. jitterBufferTarget (ms, Baseline 2026) is a hint; the browser clamps it. */
export function minimiseReceiverDelay(receiver: RTCRtpReceiver, targetMs = 0) {
  const r = receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null; playoutDelayHint?: number };
  if ('jitterBufferTarget' in RTCRtpReceiver.prototype) { try { r.jitterBufferTarget = targetMs; } catch { /* RangeError */ } }
  else if ('playoutDelayHint' in RTCRtpReceiver.prototype) { try { r.playoutDelayHint = targetMs / 1000; } catch { /* ignore */ } }
}

/** Route a remote WebRTC audio track into the Web Audio graph. */
export function attachRemoteTrack(engine: AudioEngine, track: MediaStreamTrack): { node: MediaStreamAudioSourceNode; dispose: () => void } {
  const stream = new MediaStream([track]);
  // Chrome only pulls remote WebRTC audio into Web Audio while a media element consumes the stream.
  const el = new Audio();
  el.muted = true;
  el.srcObject = stream;
  el.play().catch(() => {});
  const node = new MediaStreamAudioSourceNode(engine.ctx, { mediaStream: stream });
  return {
    node,
    dispose: () => { node.disconnect(); el.srcObject = null; },
  };
}
