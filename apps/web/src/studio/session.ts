// JamSession: owns everything a live room needs (engine, input, signaling, peer links, mixer,
// metronome, recorder) and exposes coarse reactive state for the UI. High-rate data (meters,
// per-sample anything) never goes through signals: the UI reads meter views in its own rAF loop.
import { netDelayMs } from './health.ts';
import { median, reportPairs } from '../net/edge-probe.ts';
import { recallMaster, recallStrip } from './mix-memory.ts';
import { signal, batch } from '@preact/signals';
import type { ChatLine, ClientMsg, Peer, RoomState, RoomSummary, ServerMsg, SessionMode } from '@jam/protocol';
import { LIMITS } from '@jam/protocol';
import { api, HttpError } from '../api.ts';
import { AudioEngine, InputChain, RateMismatchError, fromDb, watchDevices } from '../audio/engine.ts';
import { Mixer, type ChannelStrip } from '../audio/mixer.ts';
import { Metronome } from '../audio/metronome.ts';
import { SessionRecorder, type Take } from '../audio/recorder.ts';
import { allocRing, Ring, type RingBuffers } from '../audio/ring.ts';
import { SignalingClient, type SignalingState } from '../net/signaling.ts';
import { PeerLink, type LinkState } from '../net/peer.ts';
import { TrackSender } from '../net/transport-track.ts';
import { CodecSender, codecSupport, DEFAULT_CODEC, type CodecConfig, type SenderLike } from '../net/transport-codec.ts';
import { CodecWorkerHost } from '../net/codec-host.ts';
import { detectPitchFast, type Pitch } from '../audio/pitch.ts';
import { FarTracker } from './far.ts';
import type { PacketSource } from '../net/peer.ts';
import { PacketFanout } from '../net/feed.ts';
import { emptyStats, type LinkStats } from '../net/stats.ts';
import { MUSIC_OPUS } from '../net/sdp.ts';
import { isLowPower, loadPrefs, LOW_POWER, savePrefs, type AudioPrefs } from './prefs.ts';
import { intervalDelaySec, intervalMs } from './interval.ts';

type LinkRel = 'mesh' | 'parent' | 'child' | 'child-mix';

/** The broadcast stream for listeners: robustness over latency (an audience does not play along). */
const FEED_CODEC: CodecConfig = { frameUs: 20000, bitrate: 96_000, application: 'audio', channels: 2 };

export type SessionStatus = 'idle' | 'joining' | 'live' | 'reconnecting' | 'ended' | 'error';

export interface RemoteInfo {
  peer: Peer;
  link: LinkState;
  stats: LinkStats;
  /** Best available estimate of one-way mouth-to-ear latency for this musician (ms), or null. */
  estLatencyMs: number | null;
}

export class JamSession {
  readonly status = signal<SessionStatus>('idle');
  readonly error = signal<string | null>(null);
  readonly signaling = signal<SignalingState>('closed');
  readonly room = signal<RoomState | null>(null);
  readonly summary = signal<RoomSummary | null>(null);
  readonly self = signal<Peer | null>(null);
  readonly remotes = signal<Map<string, RemoteInfo>>(new Map());
  readonly chat = signal<ChatLine[]>([]);
  readonly unread = signal(0);
  /** Musicians too far away (network delay) to play in time with, for the Interval suggestion. */
  readonly farPeers = signal<{ id: string; name: string; ms: number }[]>([]);
  private readonly farTracker = new FarTracker();
  /** Delay samples per musician (by user id), sent once at the end for measured-delay matchmaking. */
  private readonly delaySamples = new Map<string, number[]>();
  private readonly onPageHide = () => this.flushDelays();
  /** Test hook: pretend every musician is this far away (ms), from localStorage 'jam.debug.v1' {"netMs":60}. */
  private readonly debugNetMs: number | null = (() => { try { const v = JSON.parse(localStorage.getItem('jam.debug.v1') ?? 'null')?.netMs; return typeof v === 'number' ? v : null; } catch { return null; } })();
  readonly recordingLocal = signal(false);
  readonly lastTake = signal<Take | null>(null);
  readonly inputLost = signal(false);
  readonly beat = signal(-1);

  engine: AudioEngine | null = null;
  input: InputChain | null = null;
  mixer: Mixer | null = null;
  selfStrip: ChannelStrip | null = null;
  metronome: Metronome | null = null;
  prefs: AudioPrefs = loadPrefs();

  private sig: SignalingClient | null = null;
  private links = new Map<string, PeerLink>();
  private strips = new Map<string, ChannelStrip>();
  private delays = new Map<string, DelayNode>();
  private trackSender: TrackSender | null = null;
  private codecSender: SenderLike | null = null;
  /** Runs the low-latency audio path off the main thread where the browser allows it. */
  private codecHost: CodecWorkerHost | null = null;
  private sendGain: GainNode | null = null;
  private sendCap: AudioWorkletNode | null = null;
  private canDecodeCodec = false;
  /** Broadcast-tree capabilities, sent to the room server when connecting. */
  private caps = { decode: false, encode: false };
  private encodeRate = 48000;
  /** Relationship each open link was created for (mesh / parent / child / child-mix). */
  private linkRel = new Map<string, LinkRel>();
  /** Forwards the broadcast stream to our children in the listener tree. */
  private fanout: PacketSource & { close(): void; send?(buf: ArrayBuffer): void } = new PacketFanout();
  /** Only on the mix node: sum of the musicians → one Opus encoder → children. */
  private feed: { bus: GainNode; cap: AudioWorkletNode; sender: SenderLike } | null = null;
  private iceServers: RTCIceServer[] = [];
  private statsTimer: ReturnType<typeof setInterval> | undefined;
  private unwatch: (() => void) | null = null;
  private firstTicket: { ticket: string; wsUrl: string } | null = null;
  private joinReq: { password?: string; invite?: string; asSpectator?: boolean } = {};
  private recorder: SessionRecorder | null = null;
  private chatOpen = false;
  private readonly roomId: string;

  constructor(roomId: string) { this.roomId = roomId; }

  get mode(): SessionMode { return this.room.value?.mode ?? this.summary.value?.mode ?? 'live'; }
  get isMod() { const r = this.self.value?.role; return r === 'host' || r === 'mod'; }
  /** Low power profile for this session (decided at join from prefs and the device). */
  readonly lowPower = isLowPower(loadPrefs());
  get isSpectator() { return this.self.value?.role === 'spectator'; }

  /** Must be called from a user gesture (click) so the AudioContext may start. */
  async join(req: { password?: string; invite?: string; asSpectator?: boolean }, prepare?: () => Promise<void>, retried = false): Promise<void> {
    this.status.value = 'joining';
    this.error.value = null;
    this.joinReq = req;
    try {
      const prefs = this.prefs = loadPrefs();
      // Create the context inside the gesture, before any await that could lose activation.
      const enginePromise = AudioEngine.create({
        sampleRate: prefs.sampleRate || undefined,
        latencyHint: 'interactive',
        renderSizeHint: prefs.renderSize === 128 ? undefined : prefs.renderSize,
      });
      // prepare(): e.g. create a guest identity. Runs after the AudioContext was created inside the click.
      if (prepare) await prepare();
      const [joinRes, ice, engine] = await Promise.all([api.joinRoom(this.roomId, req), api.ice().catch(() => null), enginePromise]);
      this.engine = engine;
      this.summary.value = joinRes.room;
      this.firstTicket = { ticket: joinRes.ticket, wsUrl: joinRes.wsUrl };
      this.iceServers = (ice?.iceServers ?? [{ urls: 'stun:stun.l.google.com:19302' }]) as RTCIceServer[];
      if (prefs.outputId !== 'default') await engine.setOutputDevice(prefs.outputId).catch(() => false);

      this.mixer = new Mixer(engine);
      this.mixer.setMasterDb(recallMaster());
      this.metronome = new Metronome(engine);
      this.metronome.out.connect(engine.master);
      this.metronome.setVolume(fromDb(prefs.metronomeDb));
      this.metronome.onBeat = (b) => { this.beat.value = b; };
      this.trackSender = new TrackSender(engine);
      this.sendGain = new GainNode(engine.ctx, { gain: 1 });
      this.sendGain.connect(this.trackSender.dest);

      // Low power halves encode work (measured: about 7 instead of 14 to 20 ms of CPU per second of audio) and packets, for 5 ms more delay.
      const cfg: CodecConfig = this.lowPower
        ? { ...DEFAULT_CODEC, frameUs: Math.max(prefs.frameUs, LOW_POWER.frameUs) as CodecConfig['frameUs'], channels: LOW_POWER.channels, bitrate: Math.min(prefs.bitrateKbps, LOW_POWER.maxKbps) * 1000 }
        : { ...DEFAULT_CODEC, frameUs: prefs.frameUs, bitrate: prefs.bitrateKbps * 1000 };
      const sup = await codecSupport(cfg, engine.ctx.sampleRate).catch(() => ({ encode: false, decode: false, encodeRate: 48000 }));
      this.canDecodeCodec = sup.decode;
      this.caps = { decode: sup.decode, encode: sup.encode };
      this.encodeRate = sup.encodeRate || 48000;
      if (sup.encode || sup.decode) {
        this.codecHost = await CodecWorkerHost.create(engine, () => this.sig?.clock.offset ?? 0).catch(() => null);
        if (this.codecHost) this.fanout = this.codecHost.fanout;
      }
      if (sup.encode) {
        // Dedicated send-tap node after the mute gain, so muting never touches meters/monitoring.
        const shared = !!this.codecHost || (engine.shared && typeof (Atomics as unknown as { waitAsync?: unknown }).waitAsync === 'function');
        const rb = allocRing(2, 1 << 14, shared);
        this.sendCap = new AudioWorkletNode(engine.ctx, 'jam-input', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: {} });
        this.sendCap.port.postMessage({ tap: rb });
        this.sendGain.connect(this.sendCap).connect(engine.sink);
        this.codecSender = this.newSender(rb, shared, this.sendCap.port, cfg);
        // Test hook (e2e): {"red":"on"|"off","drop":0.1} in localStorage 'jam.debug.v1'.
        try {
          const dbg = JSON.parse(localStorage.getItem('jam.debug.v1') ?? 'null') as { red?: 'on' | 'off'; drop?: number } | null;
          if (dbg?.red === 'on' || dbg?.red === 'off') this.codecSender.setRedundancy(dbg.red);
          if (typeof dbg?.drop === 'number') this.codecSender.setTestDropRate(dbg.drop);
        } catch { /* no storage */ }
      }

      this.selfStrip = this.mixer.add('self');
      this.selfStrip.setFaderDb(prefs.monitor ? prefs.monitorDb : -Infinity);
      if (!req.asSpectator) await this.openInput();

      this.unwatch = watchDevices(() => { /* device list refresh handled in settings panel */ });
      this.connectSignaling();
      this.statsTimer = setInterval(() => this.pollStats(), 1000);
    } catch (e) {
      if (e instanceof RateMismatchError && !retried) {
        // Interface runs at another rate and this browser can't convert: start over at the device's rate.
        await this.teardownAudio();
        this.prefs = savePrefs({ sampleRate: 0 });
        return this.join(req, undefined, true);
      }
      this.status.value = 'error';
      this.error.value = e instanceof HttpError ? e.message : e instanceof DOMException && e.name === 'NotAllowedError'
        ? 'Microphone permission was blocked. Allow audio input for this site in the browser address bar, then try again, or join as a listener.'
        : (e as Error).message || String(e);
      if (e instanceof HttpError) this.error.value = joinErrorText(e);
      await this.teardownAudio();
    }
  }

  /** Tuner tap on your own input (before mute, so you can tune silently). Null without an input. */
  startTuner(): { read(): Pitch | null; stop(): void } | null {
    const engine = this.engine, input = this.input;
    if (!engine || !input) return null;
    const ctx = engine.ctx;
    const an = new AnalyserNode(ctx, { fftSize: ctx.sampleRate > 50_000 ? 8192 : 4096, smoothingTimeConstant: 0 });
    input.node.connect(an);
    const buf = new Float32Array(an.fftSize);
    return {
      read: () => { an.getFloatTimeDomainData(buf); return detectPitchFast(buf, ctx.sampleRate); },
      stop: () => { try { input.node.disconnect(an); } catch { /* input already closed */ } },
    };
  }

  async openInput() {
    const engine = this.engine!;
    const p = this.prefs;
    this.input?.close();
    let input: InputChain;
    try {
      input = await engine.openInput({ deviceId: p.inputId, channels: this.lowPower ? 1 : p.channels, routing: p.routing, gainDb: p.gainDb });
    } catch (e) {
      if ((e as DOMException).name === 'OverconstrainedError' || (e as DOMException).name === 'NotFoundError') {
        input = await engine.openInput({ channels: this.lowPower ? 1 : p.channels, routing: p.routing, gainDb: p.gainDb }); // saved device gone → default
      } else throw e;
    }
    this.input = input;
    this.inputLost.value = false;
    input.onEnded = () => { this.inputLost.value = true; };
    input.node.connect(this.sendGain!);
    input.node.connect(this.selfStrip!.input);
  }

  /** Re-open after a device change or unplug. */
  async reopenInput(patch?: Partial<AudioPrefs>) {
    if (patch) this.prefs = { ...this.prefs, ...patch };
    if (this.engine && !this.isSpectator) await this.openInput();
  }

  /** Current time on the shared (server-synchronised) clock, ms. */
  sharedNow() { return this.sig ? this.sig.clock.serverNow() : Date.now(); }

  /** An encoder for a capture ring: in the codec worker when there is one, else on this thread. */
  private newSender(rb: RingBuffers, shared: boolean, port: MessagePort, cfg: CodecConfig): SenderLike {
    if (this.codecHost) return this.codecHost.sender(rb, cfg, this.encodeRate);
    const s = new CodecSender(this.engine!.ctx.sampleRate, { ring: new Ring(rb), shared, port }, cfg, this.encodeRate, (p) => this.toShared(p));
    s.start();
    return s;
  }

  private toShared(perfMs: number) {
    const local = performance.timeOrigin + perfMs;
    return this.sig ? this.sig.clock.toServer(local) : local;
  }

  private connectSignaling() {
    const wsBase = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
    this.sig = new SignalingClient({
      getUrl: async () => {
        const t = this.firstTicket ?? (await api.joinRoom(this.roomId, this.joinReq));
        this.firstTicket = null;
        const caps = (this.caps.decode ? 'd' : '') + (this.caps.encode ? 'e' : '');
        return `${wsBase}${t.wsUrl}?ticket=${encodeURIComponent(t.ticket)}&caps=${caps}`;
      },
      onMessage: (m) => this.onMessage(m),
      onState: (s, d) => {
        this.signaling.value = s;
        if (s === 'reconnecting' && this.status.value === 'live') this.status.value = 'reconnecting';
        if (s === 'closed' && d?.code && d.code >= 4000) {
          this.status.value = 'ended';
          this.error.value = d.code === 4001 ? 'You were removed from this room by a moderator.'
            : d.code === 4000 ? 'This room was opened in another tab or device.' : d.reason || 'The session ended.';
          this.leave();
        }
      },
    });
    this.sig.connect();
    addEventListener('pagehide', this.onPageHide);
  }

  private send(m: ClientMsg) { this.sig?.send(m); }

  private onMessage(m: ServerMsg) {
    switch (m.t) {
      case 'welcome': {
        batch(() => {
          this.self.value = m.self;
          this.room.value = m.room;
          this.chat.value = m.chat;
          this.status.value = 'live';
        });
        // Reconcile links: drop ones for peers that are gone (after a signaling reconnect).
        const ids = new Set(m.peers.map((p) => p.id));
        for (const id of [...this.remotes.value.keys()]) if (!ids.has(id)) this.dropPeer(id);
        for (const p of m.peers) this.upsertPeer(p, false);
        this.reconcileLinks();
        this.send({ t: 'state', instrument: this.prefs.instrument, muted: false, noRecord: this.prefs.noRecord });
        this.applyMetronome();
        break;
      }
      case 'peer-join': this.upsertPeer(m.peer); break;
      case 'peer-update': {
        if (m.peer.id === this.self.value?.id) {
          this.self.value = m.peer;
          this.updateClockMode();
          this.reconcileLinks(); // role or broadcast-tree position changed
          break;
        }
        this.upsertPeer(m.peer);
        if (m.peer.noRecord) this.recGates.get(m.peer.id)?.gain.setValueAtTime(0, this.engine?.ctx.currentTime ?? 0);
        break;
      }
      case 'peer-leave': this.dropPeer(m.peerId); this.reconcileLinks(); break;
      case 'signal': {
        let link = this.links.get(m.from);
        if (!link) {
          const peer = this.remotes.value.get(m.from)?.peer;
          const rel = peer && this.relation(peer);
          if (!peer || !rel) return;
          link = this.createLink(peer, rel);
        }
        link.handleSignal(m.data);
        break;
      }
      case 'chat': {
        this.chat.value = [...this.chat.value.slice(-199), m.line];
        if (!this.chatOpen && m.line.from !== this.self.value?.id) this.unread.value++;
        break;
      }
      case 'room': {
        const prev = this.room.value;
        this.room.value = m.room;
        if (!prev || prev.metronome.running !== m.room.metronome.running || prev.metronome.startAt !== m.room.metronome.startAt
          || prev.bpm !== m.room.bpm || prev.timeSig[0] !== m.room.timeSig[0] || prev.intervalBars !== m.room.intervalBars) this.applyMetronome();
        break;
      }
      case 'kicked': this.error.value = m.reason || 'You were removed from this room.'; break;
      case 'error': this.error.value = m.message; break;
    }
  }

  private upsertPeer(p: Peer, reconcile = true) {
    if (p.id === this.self.value?.id) return;
    const map = new Map(this.remotes.value);
    const cur = map.get(p.id);
    map.set(p.id, cur ? { ...cur, peer: p } : { peer: p, link: 'new', stats: emptyStats(), estLatencyMs: null });
    this.remotes.value = map;
    if (reconcile) this.reconcileLinks();
  }

  /**
   * Which link we need with a peer:
   * - musicians form a full mesh, and also send to listeners who take audio straight from them
   *   (the broadcast mix node, or listeners whose browser can't decode the broadcast);
   * - other listeners get one stream from their parent in the broadcast tree and forward it to their children.
   */
  private relation(p: Peer): LinkRel | null {
    const me = this.self.value;
    if (!me) return null;
    const meL = me.role === 'spectator', pL = p.role === 'spectator';
    if (!meL && !pL) return 'mesh';
    if (!meL) return p.up == null ? 'mesh' : null;
    if (!pL) return me.up == null ? 'mesh' : null;
    if (me.up === p.id) return 'parent';
    if (p.up === me.id) return me.mix ? 'child-mix' : 'child';
    return null;
  }

  /** Open the links we need and close the ones we no longer need (after joins, leaves, tree changes). */
  private reconcileLinks() {
    if (!this.engine || !this.self.value) return;
    this.updateMixRole();
    for (const r of this.remotes.value.values()) {
      const want = this.relation(r.peer);
      const have = this.linkRel.get(r.peer.id);
      const isChild = (x: LinkRel | null | undefined) => x === 'child' || x === 'child-mix';
      if (have && want && have !== want && isChild(have) && isChild(want)) {
        // Same connection, new packet source: we became (or stopped being) the mix node. The child
        // sees no change, so the link must stay up rather than be rebuilt on one side only.
        this.links.get(r.peer.id)!.setCodecSender(want === 'child-mix' ? this.feed?.sender ?? null : this.fanout);
        this.linkRel.set(r.peer.id, want);
        continue;
      }
      if (have && have !== want) this.closeLink(r.peer.id);
      if (want && !this.links.has(r.peer.id)) this.createLink(r.peer, want);
    }
  }

  private createLink(p: Peer, rel: LinkRel): PeerLink {
    const engine = this.engine!;
    const selfId = this.self.value!.id;
    const mode = this.mode;
    const spectator = this.isSpectator;
    const preferred = this.prefs.transport === 'track' ? 'track'
      : this.prefs.transport === 'codec' ? 'codec'
      : mode === 'live' ? 'codec' : 'track';
    const tree = rel !== 'mesh';
    const link = new PeerLink({
      engine, remoteId: p.id, polite: selfId > p.id, iceServers: this.iceServers,
      sendSignal: (data) => this.send({ t: 'signal', to: p.id, data }),
      preferred: tree ? 'codec' : spectator ? 'track' : preferred,
      trackSender: this.trackSender!,
      codecSender: rel === 'child-mix' ? this.feed?.sender ?? null : rel === 'child' ? this.fanout : spectator || tree ? null : this.codecSender,
      noTrack: spectator,
      onAudioPacket: rel === 'parent' ? (b) => this.fanout.send?.(b) : undefined,
      codecHost: this.codecHost,
      canDecodeCodec: this.canDecodeCodec,
      opus: { ...MUSIC_OPUS, maxAverageBitrate: this.prefs.bitrateKbps * 1000 },
      // Studio mode trades a little delay for robustness; the broadcast stream (20 ms frames) gets a 40 ms cushion.
      jitter: rel === 'parent' ? { minTargetFrames: Math.round(engine.ctx.sampleRate * 0.04) }
        : mode === 'studio' ? { minTargetFrames: Math.round(engine.ctx.sampleRate * 0.015) } : undefined,
      toShared: (x) => this.toShared(x),
      echoResponder: true,
      onState: (s) => this.patchRemote(p.id, { link: s }),
    });
    this.links.set(p.id, link);
    this.linkRel.set(p.id, rel);
    if (rel === 'child' || rel === 'child-mix') return link; // we only send to children
    const strip = this.mixer!.add(p.id);
    const kept = recallStrip(p.name);
    if (kept) { strip.setFaderDb(kept.db); strip.setPan(kept.pan); }
    this.strips.set(p.id, strip);
    if (mode === 'interval' && rel === 'mesh') {
      const d = new DelayNode(engine.ctx, { maxDelayTime: 179 });
      link.output.connect(d).connect(strip.input);
      this.delays.set(p.id, d);
      this.updateIntervalDelay(p.id, null);
    } else link.output.connect(strip.input);
    if (this.feed && rel === 'mesh' && p.role !== 'spectator') strip.input.connect(this.feed.bus);
    return link;
  }

  /** Become (or stop being) the broadcast mix node. Feeds every musician's channel, at unity gain and
   *  after Interval alignment but before our personal faders, into one 20 ms / 96 kb/s Opus stream. */
  private updateMixRole() {
    const want = !!this.self.value?.mix && this.isSpectator && this.caps.encode;
    if (want === !!this.feed || !this.engine) return;
    if (!want) {
      this.feed!.sender.close();
      this.feed!.bus.disconnect();
      this.feed!.cap.disconnect();
      this.feed = null;
      return;
    }
    const engine = this.engine;
    const shared = !!this.codecHost || (engine.shared && typeof (Atomics as unknown as { waitAsync?: unknown }).waitAsync === 'function');
    const rb = allocRing(2, 1 << 14, shared);
    const bus = new GainNode(engine.ctx, { gain: 1, channelCount: 2, channelCountMode: 'explicit' });
    const cap = new AudioWorkletNode(engine.ctx, 'jam-input', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: {} });
    cap.port.postMessage({ tap: rb });
    bus.connect(cap).connect(engine.sink);
    const sender = this.newSender(rb, shared, cap.port, FEED_CODEC);
    this.feed = { bus, cap, sender };
    for (const [id, strip] of this.strips) if (this.linkRel.get(id) === 'mesh' && this.remotes.value.get(id)?.peer.role !== 'spectator') strip.input.connect(bus);
  }

  private closeLink(id: string) {
    this.links.get(id)?.close();
    this.links.delete(id);
    this.linkRel.delete(id);
    this.delays.get(id)?.disconnect();
    this.delays.delete(id);
    this.mixer?.remove(id);
    this.strips.delete(id);
    this.patchRemote(id, { link: 'new', estLatencyMs: null });
  }

  private dropPeer(id: string) {
    this.closeLink(id);
    this.farTracker.forget(id);
    if (this.remotes.value.has(id)) {
      const map = new Map(this.remotes.value);
      map.delete(id);
      this.remotes.value = map;
    }
  }

  private patchRemote(id: string, patch: Partial<RemoteInfo>) {
    const cur = this.remotes.value.get(id);
    if (!cur) return;
    const map = new Map(this.remotes.value);
    map.set(id, { ...cur, ...patch });
    this.remotes.value = map;
  }

  strip(id: string) { return id === 'self' ? this.selfStrip : this.strips.get(id) ?? null; }
  link(id: string) { return this.links.get(id) ?? null; }

  private async pollStats() {
    if (!this.links.size) return;
    const outLat = (this.engine?.info().outputLatencyMs ?? 0) + (this.engine?.info().baseLatencyMs ?? 0);
    const map = new Map(this.remotes.value);
    let changed = false;
    for (const [id, link] of this.links) {
      if (link.state !== 'connected') continue;
      try {
        const s = await link.stats();
        const cur = map.get(id);
        if (!cur) continue;
        // Estimate: network one-way + receive buffer + our output path. Capture side of the remote is unknown.
        const net = netDelayMs(s.oneWayMs, s.rttMs);
        const est = net !== null ? net + (s.jitterBufferMs ?? 0) + outLat : null;
        map.set(id, { ...cur, stats: s, estLatencyMs: est });
        changed = true;
        if (this.mode === 'interval') this.updateIntervalDelay(id, net !== null ? net + (s.jitterBufferMs ?? 0) : null);
        else if (this.linkRel.get(id) === 'mesh' && cur.peer.role !== 'spectator' && !this.isSpectator) {
          this.farTracker.update(id, this.debugNetMs ?? net, performance.now());
          if (est !== null && cur.peer.userId !== this.self.value?.userId) {
            const xs = this.delaySamples.get(cur.peer.userId) ?? [];
            xs.push(est);
            if (xs.length > 600) xs.shift();
            this.delaySamples.set(cur.peer.userId, xs);
          }
        }
        // Link stats stay in the browser: sending them to the room server was its largest cost per person.
      } catch { /* closed mid-poll */ }
    }
    if (changed) this.remotes.value = map;
    const far = this.farTracker.far(performance.now()).flatMap((f) => { const p = map.get(f.id)?.peer; return p ? [{ ...f, name: p.name }] : []; });
    if (JSON.stringify(far) !== JSON.stringify(this.farPeers.value)) this.farPeers.value = far;
  }

  /** Host: open an Interval room with the same settings, post its invite in chat, and return its path. */
  async openIntervalRoom(): Promise<string> {
    const cur = this.summary.value!, room = this.room.value!;
    const res = await api.createRoom({ name: `${cur.name} (Interval)`.slice(0, LIMITS.roomName.max), mode: 'interval', visibility: 'private', capacity: cur.capacity, bpm: room.bpm, timeSig: room.timeSig, intervalBars: 4 });
    const link = `${location.origin}/i/${res.inviteCode}`;
    this.sendChat(`Delay is too high for playing in time, so I opened an Interval room: ${link}`);
    return `/r/${res.room.id}?invite=${encodeURIComponent(res.inviteCode)}`;
  }

  // ----- Interval mode -----
  private intervalApplied = new Map<string, number>();
  private updateIntervalDelay(id: string, arrivalMs: number | null) {
    const room = this.room.value;
    const d = this.delays.get(id);
    if (!room || !d || !this.engine) return;
    const I = intervalMs(room.bpm, room.timeSig[0], room.intervalBars);
    const sec = intervalDelaySec(I, arrivalMs ?? 0);
    const prev = this.intervalApplied.get(id);
    if (prev !== undefined && Math.abs(prev - sec) < 0.004) return; // avoid pitch-wobbling re-tunes
    this.intervalApplied.set(id, sec);
    d.delayTime.setValueAtTime(sec, this.engine.ctx.currentTime);
  }

  /** Re-sync the shared clock only as often as the music needs it (each sync wakes the room server). */
  private updateClockMode() {
    const room = this.room.value;
    if (!this.sig || !room) return;
    const timed = room.metronome.running || room.mode === 'interval';
    // Listeners send no timed audio; they only need the clock to keep a running click roughly in place.
    this.sig.setClockMode(this.isSpectator ? (timed ? 'relaxed' : 'off') : timed ? 'tight' : 'relaxed');
  }

  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private recNodes: AudioNode[] = [];
  private readonly recGates = new Map<string, GainNode>();

  private applyMetronome() {
    const room = this.room.value;
    const met = this.metronome;
    clearTimeout(this.quietTimer);
    this.updateClockMode();
    if (!room || !met || !this.sig) return;
    if (room.mode === 'interval') {
      for (const id of this.delays.keys()) { this.intervalApplied.delete(id); this.updateIntervalDelay(id, null); }
    }
    if (room.metronome.running || room.mode === 'interval') {
      // Interval mode always needs the shared grid; if the host hasn't started it, anchor at room epoch 0.
      const startAt = room.metronome.running ? room.metronome.startAt : 0;
      const beatMs = 60000 / room.bpm;
      const now = this.sig.clock.serverNow();
      // Anchor at the latest bar start not in the future (keeps the grid but avoids huge frame numbers).
      const barMs = beatMs * room.timeSig[0];
      const anchor = startAt > now ? startAt : startAt + Math.ceil((now - startAt) / barMs) * barMs;
      met.start(anchor, now, room.bpm, room.timeSig[0]);
      const m = room.metronome;
      const quietAt = m.running && m.countIn && m.clickAfter === false ? m.startAt + m.countIn * barMs : null;
      if (!m.running || (quietAt !== null && now >= quietAt - 30)) met.setVolume(0);
      else {
        met.setVolume(fromDb(this.prefs.metronomeDb));
        // Count-in only: go quiet just before the first bar of the song (the next click is on that bar line).
        if (quietAt !== null) this.quietTimer = setTimeout(() => met.setVolume(0), Math.max(0, quietAt - 30 - now));
      }
    } else met.stop();
  }

  // ----- User actions -----
  setMuted(m: boolean) {
    if (this.sendGain && this.engine) this.sendGain.gain.setTargetAtTime(m ? 0 : 1, this.engine.ctx.currentTime, 0.01);
    this.send({ t: 'state', muted: m });
  }
  setReady(r: boolean) { this.send({ t: 'state', ready: r }); }
  setMonitor(on: boolean, db = this.prefs.monitorDb) { this.selfStrip?.setFaderDb(on ? db : -Infinity); }
  setMetronomeVolumeDb(db: number) {
    this.prefs.metronomeDb = db;
    const m = this.room.value?.metronome;
    const quiet = m?.countIn && m.clickAfter === false && this.sig && this.sig.clock.serverNow() >= m.startAt + m.countIn * (60000 / this.room.value!.bpm) * this.room.value!.timeSig[0];
    if (m?.running && !quiet) this.metronome?.setVolume(fromDb(db));
  }
  /** One bar of clicks on the shared clock, then quiet: everyone starts the song together. */
  countIn(bars = 1) { if (this.room.value && this.sig) this.send({ t: 'metro', running: true, countIn: bars, clickAfter: false }); }
  sendChat(text: string) { const t = text.trim(); if (t) this.send({ t: 'chat', text: t }); }
  setChatOpen(open: boolean) { this.chatOpen = open; if (open) this.unread.value = 0; }
  updateRoom(p: { bpm?: number; timeSig?: [number, number]; locked?: boolean; intervalBars?: number }) { this.send({ t: 'room', ...p }); }
  toggleMetronome() {
    const r = this.room.value;
    if (!r || !this.sig) return;
    this.send({ t: 'metro', running: !r.metronome.running });
  }
  moderate(action: 'kick' | 'promote' | 'demote' | 'spectate', peerId: string) { this.send({ t: 'mod', action, peerId }); }

  startRecording() {
    if (!this.engine || this.recordingLocal.value) return;
    this.recorder ??= new SessionRecorder(this.engine);
    const ctx = this.engine.ctx;
    const lanes: [string, AudioNode][] = [];
    // The Mix lane sums the recorded lanes at unity, so people who asked not to be recorded are not in it either.
    const mix = new GainNode(ctx, { gain: 1, channelCount: 2, channelCountMode: 'explicit' });
    const gate = (src: AudioNode) => { const g = new GainNode(ctx, { gain: 1, channelCount: 2, channelCountMode: 'explicit' }); src.connect(g); g.connect(mix); return g; };
    this.recNodes = [mix];
    if (this.input) { const g = gate(this.input.node); this.recNodes.push(g); lanes.push([this.self.value?.name ?? 'Me', g]); }
    for (const [id, strip] of this.strips) {
      const peer = this.remotes.value.get(id)?.peer;
      if (!peer || peer.noRecord || peer.role === 'spectator') continue;
      const g = gate(strip.input);
      this.recNodes.push(g);
      this.recGates.set(id, g); // silenced if they opt out during the take
      lanes.push([peer.name, g]);
    }
    lanes.push(['Mix', mix]);
    this.recorder.start(lanes);
    this.recordingLocal.value = true;
    this.send({ t: 'rec', active: true }); // everyone gets a visible recording notice
  }
  addMarker(label: string) { this.recorder?.marker(label); }
  /** Ask everyone's recorders to leave you out (remembered on this device). */
  setNoRecord(on: boolean) { this.prefs = savePrefs({ noRecord: on }); this.send({ t: 'state', noRecord: on }); }
  async stopRecording() {
    if (!this.recorder || !this.recordingLocal.value) return;
    this.recordingLocal.value = false;
    this.send({ t: 'rec', active: false });
    try { this.lastTake.value = await this.recorder.stop(this.summary.value?.name ?? 'Session'); }
    catch (e) { console.error('[rec] save failed', e); this.error.value = 'Recording could not be saved: ' + ((e as Error).message ?? e); }
    finally {
      for (const n of this.recNodes) n.disconnect();
      this.recNodes = [];
      this.recGates.clear();
    }
  }

  /** Report the median delay to each musician played with for at least 5 stats samples, then forget them. */
  private flushDelays() {
    const peers: { userId: string; ms: number }[] = [];
    for (const [userId, xs] of this.delaySamples) {
      const m = xs.length >= 5 ? median(xs) : null;
      if (m !== null) peers.push({ userId, ms: Math.round(m) });
    }
    this.delaySamples.clear();
    reportPairs(peers);
  }

  async leave() {
    this.flushDelays();
    removeEventListener('pagehide', this.onPageHide);
    if (this.recordingLocal.value) await this.stopRecording().catch(() => {});
    this.sig?.close();
    this.sig = null;
    for (const id of [...this.links.keys()]) this.dropPeer(id);
    await this.teardownAudio();
    if (this.status.value !== 'error' && this.status.value !== 'ended') this.status.value = 'ended';
  }

  private async teardownAudio() {
    clearInterval(this.statsTimer);
    clearTimeout(this.quietTimer);
    this.feed?.sender.close();
    this.feed = null;
    this.fanout.close();
    this.unwatch?.();
    this.unwatch = null;
    this.codecSender?.close();
    this.codecSender = null;
    this.codecHost?.close();
    this.codecHost = null;
    this.fanout = new PacketFanout();
    this.trackSender?.close();
    this.trackSender = null;
    this.metronome?.dispose();
    this.metronome = null;
    this.mixer?.dispose();
    this.mixer = null;
    this.input?.close();
    this.input = null;
    await this.engine?.close();
    this.engine = null;
  }
}

function joinErrorText(e: HttpError): string {
  switch (e.code) {
    case 'password_required': case 'bad_password': return 'This room needs a password.';
    case 'invite_required': return 'This is a private room. Ask the host for an invite link.';
    case 'room_locked': return 'The host has locked this room. You can still join as a listener.';
    case 'room_full': return 'This room is full.';
    case 'banned': return 'You were removed from this room and cannot rejoin.';
    case 'unauthorized': return 'Please log in to join.';
    default: return e.message;
  }
}
