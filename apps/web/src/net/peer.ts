// One RTCPeerConnection per remote musician (full mesh for small Live Jam rooms).
// Perfect negotiation (W3C pattern) + SDP munging for music Opus, ICE restart on failure,
// both transports negotiated up-front so we can switch per direction without renegotiation:
//   - an audio transceiver (Transport A, 'track')
//   - pre-negotiated data channels: id 0 'audio' (unordered, 0 retransmits; Transport B),
//     id 1 'echo' (same, for network echo tests), id 2 'ctl' (reliable, capability exchange).
import type { SignalData, TransportKind } from '@jam/protocol';
import type { AudioEngine } from '../audio/engine.ts';
import { mungeOpus, MUSIC_OPUS, type OpusParams } from './sdp.ts';
import { attachRemoteTrack, configureAudioSender, minimiseReceiverDelay, type TrackSender } from './transport-track.ts';
import { CodecReceiver, pagePlayoutHost, reflectEcho, type ReceiverLike } from './transport-codec.ts';
import type { CodecWorkerHost } from './codec-host.ts';
import type { JitterConfig } from '../audio/jitter.ts';
import { pollPcStats, type LinkStats } from './stats.ts';

export type LinkState = 'new' | 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'closed';

export interface PeerLinkOptions {
  engine: AudioEngine;
  remoteId: string;
  /** Polite peer yields on offer collisions. Convention: the peer with the larger id is polite. */
  polite: boolean;
  iceServers: RTCIceServer[];
  /** Force relay (TURN) only, e.g. for testing restrictive networks. */
  relayOnly?: boolean;
  sendSignal: (d: SignalData) => void;
  /** Desired send transport; 'codec' silently falls back to 'track' if either side lacks WebCodecs Opus. */
  preferred: TransportKind;
  trackSender: TrackSender;
  /** Where outgoing codec packets come from: our own encoder, the broadcast mix encoder, or a relay. */
  codecSender: PacketSource | null;
  /** Never send the audio track (listeners send nothing; tree links carry only the broadcast stream). */
  noTrack?: boolean;
  /** Called with every packet received on the audio channel (listeners forward these down the tree). */
  onAudioPacket?: (buf: ArrayBuffer) => void;
  /** Run the audio channel in this worker instead (then forwarding goes to the worker's own fanout). */
  codecHost?: CodecWorkerHost | null;
  /** Does this browser decode WebCodecs Opus? */
  canDecodeCodec: boolean;
  opus?: OpusParams;
  jitter?: Partial<JitterConfig>;
  /** Maps performance.now() → shared clock (server-synchronised) ms. */
  toShared: (p: number) => number;
  /** Reflect the remote's echo-test packets back (enable for diagnostics consent). */
  echoResponder?: boolean;
  onState?: (s: LinkState) => void;
}

/** Anything that can push codec packets into a set of data channels. */
export interface PacketSource {
  /** `red`: the receiver understands packets that carry a redundant copy of the previous frame. */
  addChannel(dc: RTCDataChannel, red?: boolean): void;
  removeChannel(dc: RTCDataChannel): void;
  /** A receiver's raw loss (%), so the source can switch redundancy on. */
  reportLoss?(pct: number): void;
}

/** How often a receiver tells the sender its raw packet loss. */
const LOSS_REPORT_MS = 2000;

/** What this peer can *receive*. */
interface Caps { codecDecode: boolean; red?: boolean }

export class PeerLink {
  readonly pc: RTCPeerConnection;
  /** Sum of both receive paths → connect to this musician's channel strip. */
  readonly output: GainNode;
  codecRx: ReceiverLike;
  private readonly codecOut: GainNode;
  private localRx: CodecReceiver | null = null;
  state: LinkState = 'new';
  sendTransport: TransportKind = 'track';
  remoteCaps: Caps | null = null;
  audioDc: RTCDataChannel | null = null;
  echoDc: RTCDataChannel | null = null;
  ctlDc: RTCDataChannel | null = null;
  /** Receives our own echo-test packets reflected by the remote. */
  onEchoReply: ((buf: ArrayBuffer) => void) | null = null;

  private readonly o: PeerLinkOptions;
  private makingOffer = false;
  private ignoreOffer = false;
  private settingRemoteAnswer = false;
  private transceiver: RTCRtpTransceiver | null = null;
  private remoteTrack: { dispose: () => void } | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private failTimer: ReturnType<typeof setTimeout> | undefined;
  private statsPrev: Awaited<ReturnType<typeof pollPcStats>>['prev'] | undefined;
  private readonly opus: OpusParams;
  private lossTimer: ReturnType<typeof setInterval> | undefined;
  private lossPrev = { got: 0, lost: 0 };

  constructor(o: PeerLinkOptions) {
    this.o = o;
    this.opus = o.opus ?? MUSIC_OPUS;
    const ctx = o.engine.ctx;
    this.output = new GainNode(ctx, { gain: 1, channelCount: 2, channelCountMode: 'explicit' });
    this.codecOut = new GainNode(ctx, { gain: 1, channelCount: 2, channelCountMode: 'explicit' });
    this.codecOut.connect(this.output);
    this.localRx = new CodecReceiver(pagePlayoutHost(o.engine, this.codecOut), o.toShared, o.jitter);
    this.codecRx = this.localRx;
    this.pc = new RTCPeerConnection({
      iceServers: o.iceServers,
      iceTransportPolicy: o.relayOnly ? 'relay' : 'all',
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });
    this.wire();
    if (!o.polite) this.setupLocal(); // impolite side creates m-lines; polite adopts them on first offer
  }

  private wire() {
    const pc = this.pc;
    pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        const offer = await pc.createOffer();
        if (pc.signalingState !== 'stable') return;
        await pc.setLocalDescription({ type: 'offer', sdp: mungeOpus(offer.sdp!, this.opus) });
        this.o.sendSignal({ kind: 'offer', sdp: pc.localDescription!.sdp, transport: this.o.preferred });
      } catch (e) {
        console.warn('[peer] negotiation', e);
      } finally {
        this.makingOffer = false;
      }
    };
    pc.onicecandidate = ({ candidate }) => this.o.sendSignal({ kind: 'candidate', candidate: candidate ? candidate.toJSON() as any : null });
    pc.ontrack = (e) => {
      if (e.track.kind !== 'audio') return;
      this.transceiver ??= e.transceiver;
      minimiseReceiverDelay(e.receiver, 0);
      this.remoteTrack?.dispose();
      const r = attachRemoteTrack(this.o.engine, e.track);
      r.node.connect(this.output);
      this.remoteTrack = r;
    };
    pc.oniceconnectionstatechange = () => {
      const s = pc.iceConnectionState;
      clearTimeout(this.disconnectTimer);
      if (s === 'connected' || s === 'completed') {
        clearTimeout(this.failTimer);
        this.setState('connected');
      } else if (s === 'disconnected') {
        this.setState('reconnecting');
        // Often recovers by itself within a couple of seconds (Wi-Fi blip); otherwise restart ICE.
        this.disconnectTimer = setTimeout(() => this.restartIce(), 2500);
      } else if (s === 'failed') {
        this.setState('reconnecting');
        this.restartIce();
        clearTimeout(this.failTimer);
        this.failTimer = setTimeout(() => { if (pc.iceConnectionState === 'failed') this.setState('failed'); }, 15_000);
      } else if (s === 'checking' && this.state === 'new') this.setState('connecting');
    };
  }

  private setState(s: LinkState) {
    if (this.state === s || this.state === 'closed') return;
    this.state = s;
    this.o.onState?.(s);
  }

  /** Transceiver + negotiated data channels. Safe to call more than once. */
  private setupLocal() {
    const pc = this.pc;
    if (!this.transceiver) {
      this.transceiver = pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio' && t.currentDirection !== 'stopped') ?? pc.addTransceiver('audio', { direction: 'sendrecv' });
      this.transceiver.direction = 'sendrecv';
    }
    if (!this.audioDc) {
      const unreliable: RTCDataChannelInit = { ordered: false, maxRetransmits: 0, negotiated: true };
      this.audioDc = pc.createDataChannel('audio', { ...unreliable, id: 0 });
      this.echoDc = pc.createDataChannel('echo', { ...unreliable, id: 1 });
      this.ctlDc = pc.createDataChannel('ctl', { ordered: true, negotiated: true, id: 2 });
      for (const dc of [this.audioDc, this.echoDc, this.ctlDc]) dc.binaryType = 'arraybuffer';
      if (this.o.codecHost) {
        // Hand the channel to the codec worker now: browsers only allow it before the channel is used.
        this.localRx?.close();
        this.localRx = null;
        this.codecRx = this.o.codecHost.attach(this.audioDc, { receive: true, forward: !!this.o.onAudioPacket, out: this.codecOut, jitter: this.o.jitter });
      } else {
        this.audioDc.onmessage = (e) => {
          this.o.onAudioPacket?.(e.data as ArrayBuffer); // forward first: decoding may transfer the buffer
          this.localRx?.handlePacket(e.data as ArrayBuffer);
        };
      }
      this.echoDc.onmessage = (e) => {
        const buf = e.data as ArrayBuffer;
        if (this.o.echoResponder && reflectEcho(buf, this.echoDc!)) return;
        this.onEchoReply?.(buf);
      };
      this.ctlDc.onopen = () => {
        this.ctlDc!.send(JSON.stringify({ caps: { codecDecode: this.o.canDecodeCodec, red: true } satisfies Caps }));
        clearInterval(this.lossTimer);
        this.lossTimer = setInterval(() => this.reportLoss(), LOSS_REPORT_MS);
      };
      this.ctlDc.onmessage = (e) => {
        try {
          const m = JSON.parse(e.data as string);
          if (m.caps) { this.remoteCaps = m.caps; this.applySendTransport(); }
          if (typeof m.loss === 'number' && Number.isFinite(m.loss)) this.o.codecSender?.reportLoss?.(m.loss);
        } catch { /* ignore */ }
      };
    }
    this.applySendTransport();
  }

  /** Choose and apply the outgoing transport. */
  private applySendTransport() {
    const codecOk = this.o.preferred === 'codec' && !!this.o.codecSender && !!this.remoteCaps?.codecDecode;
    const next: TransportKind = codecOk ? 'codec' : 'track';
    this.sendTransport = next;
    const sender = this.transceiver?.sender;
    if (next === 'codec') {
      this.o.codecSender!.addChannel(this.audioDc!, !!this.remoteCaps?.red);
      sender?.replaceTrack(null).catch(() => {});
    } else {
      if (this.audioDc) this.o.codecSender?.removeChannel(this.audioDc);
      if (this.o.noTrack) { if (sender?.track) sender.replaceTrack(null).catch(() => {}); return; }
      if (sender && sender.track !== this.o.trackSender.track) {
        sender.replaceTrack(this.o.trackSender.track).then(() => configureAudioSender(sender, this.opus.maxAverageBitrate)).catch(() => {});
      }
    }
  }

  /** Swap where outgoing codec packets come from without renegotiating (e.g. a relay becoming the mix node). */
  setCodecSender(src: PacketSource | null) {
    if (this.audioDc) this.o.codecSender?.removeChannel(this.audioDc);
    this.o.codecSender = src;
    if (this.audioDc) this.applySendTransport();
  }

  setPreferredTransport(kind: TransportKind) {
    this.o.preferred = kind;
    this.applySendTransport();
  }

  /** Transport the remote is currently using towards us. */
  recvTransport(): TransportKind | null {
    if (performance.now() - this.codecRx.lastPacketAt < 1000) return 'codec';
    return this.state === 'connected' ? 'track' : null;
  }

  async handleSignal(d: SignalData) {
    const pc = this.pc;
    try {
      if (d.kind === 'offer' || d.kind === 'answer') {
        const readyForOffer = !this.makingOffer && (pc.signalingState === 'stable' || this.settingRemoteAnswer);
        const collision = d.kind === 'offer' && !readyForOffer;
        this.ignoreOffer = !this.o.polite && collision;
        if (this.ignoreOffer) return;
        this.settingRemoteAnswer = d.kind === 'answer';
        await pc.setRemoteDescription({ type: d.kind, sdp: mungeOpus(d.sdp, this.opus) });
        this.settingRemoteAnswer = false;
        if (d.kind === 'offer') {
          this.setupLocal();
          const ans = await pc.createAnswer();
          await pc.setLocalDescription({ type: 'answer', sdp: mungeOpus(ans.sdp!, this.opus) });
          this.o.sendSignal({ kind: 'answer', sdp: pc.localDescription!.sdp, transport: this.o.preferred });
        }
      } else if (d.kind === 'candidate') {
        try { await pc.addIceCandidate(d.candidate ?? undefined); }
        catch (e) { if (!this.ignoreOffer) throw e; }
      } else if (d.kind === 'restart') {
        this.restartIce();
      }
    } catch (e) {
      console.warn('[peer] signal', d.kind, e);
    }
  }

  /** Tell the sender how many of its packets the network lost lately (before redundancy recovery). */
  private reportLoss() {
    const { received: got, rawLoss: lost } = this.codecRx.lossCounts(); // each sent packet is either received or lost on the wire
    const dGot = got - this.lossPrev.got, dLost = lost - this.lossPrev.lost;
    this.lossPrev = { got, lost };
    if (dGot + dLost <= 0 || this.ctlDc?.readyState !== 'open') return;
    this.ctlDc.send(JSON.stringify({ loss: (100 * dLost) / (dGot + dLost) }));
  }

  restartIce() {
    if (this.state === 'closed') return;
    try { this.pc.restartIce(); } catch { /* old browsers */ }
  }

  async stats(): Promise<LinkStats> {
    const { stats, prev } = await pollPcStats(this.pc, this.statsPrev);
    this.statsPrev = prev;
    const rt = this.recvTransport();
    stats.recvTransport = rt;
    if (rt === 'codec') {
      const c = this.codecRx.stats();
      stats.jitterMs = c.jitterMs;
      stats.lossPct = c.lossPct;
      stats.jitterBufferMs = c.bufferMs;
      stats.oneWayMs = c.oneWayMinMs;
      stats.underruns = c.underruns;
      stats.driftPpm = c.driftPpm;
    }
    return stats;
  }

  close() {
    this.state = 'closed';
    clearTimeout(this.disconnectTimer);
    clearTimeout(this.failTimer);
    clearInterval(this.lossTimer);
    if (this.audioDc) this.o.codecSender?.removeChannel(this.audioDc);
    this.remoteTrack?.dispose();
    this.codecRx.close();
    this.codecOut.disconnect();
    this.output.disconnect();
    this.pc.close();
  }
}
