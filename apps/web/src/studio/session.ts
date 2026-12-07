// JamSession: owns everything a live room needs (engine, input, signaling, peer links, mixer,
// metronome, recorder) and exposes coarse reactive state for the UI. High-rate data (meters,
// per-sample anything) never goes through signals: the UI reads meter views in its own rAF loop.
import { signal, batch } from '@preact/signals';
import type { ChatLine, ClientMsg, Peer, RoomState, RoomSummary, ServerMsg, SessionMode } from '@jam/protocol';
import { api, HttpError } from '../api.ts';
import { AudioEngine, InputChain, RateMismatchError, fromDb, watchDevices } from '../audio/engine.ts';
import { Mixer, type ChannelStrip } from '../audio/mixer.ts';
import { Metronome } from '../audio/metronome.ts';
import { SessionRecorder, type Take } from '../audio/recorder.ts';
import { allocRing, Ring } from '../audio/ring.ts';
import { SignalingClient, type SignalingState } from '../net/signaling.ts';
import { PeerLink, type LinkState } from '../net/peer.ts';
import { TrackSender } from '../net/transport-track.ts';
import { CodecSender, codecSupport, DEFAULT_CODEC, type CodecConfig } from '../net/transport-codec.ts';
import { emptyStats, type LinkStats } from '../net/stats.ts';
import { MUSIC_OPUS } from '../net/sdp.ts';
import { loadPrefs, savePrefs, type AudioPrefs } from './prefs.ts';
import { intervalDelaySec, intervalMs } from './interval.ts';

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
  private codecSender: CodecSender | null = null;
  private sendGain: GainNode | null = null;
  private sendCap: AudioWorkletNode | null = null;
  private canDecodeCodec = false;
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
      this.mixer.setMasterDb(0);
      this.metronome = new Metronome(engine);
      this.metronome.out.connect(engine.master);
      this.metronome.setVolume(fromDb(prefs.metronomeDb));
      this.metronome.onBeat = (b) => { this.beat.value = b; };
      this.trackSender = new TrackSender(engine);
      this.sendGain = new GainNode(engine.ctx, { gain: 1 });
      this.sendGain.connect(this.trackSender.dest);

      const cfg: CodecConfig = { ...DEFAULT_CODEC, frameUs: prefs.frameUs, bitrate: prefs.bitrateKbps * 1000 };
      const sup = await codecSupport(cfg, engine.ctx.sampleRate).catch(() => ({ encode: false, decode: false, encodeRate: 48000 }));
      this.canDecodeCodec = sup.decode;
      if (sup.encode) {
        // Dedicated send-tap node after the mute gain, so muting never touches meters/monitoring.
        const shared = engine.shared && typeof (Atomics as unknown as { waitAsync?: unknown }).waitAsync === 'function';
        const rb = allocRing(2, 1 << 14, shared);
        this.sendCap = new AudioWorkletNode(engine.ctx, 'jam-input', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: {} });
        this.sendCap.port.postMessage({ tap: rb });
        this.sendGain.connect(this.sendCap).connect(engine.sink);
        this.codecSender = new CodecSender(engine, { ring: new Ring(rb), shared, port: this.sendCap.port }, cfg, sup.encodeRate, (p) => this.toShared(p));
        this.codecSender.start();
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

  async openInput() {
    const engine = this.engine!;
    const p = this.prefs;
    this.input?.close();
    let input: InputChain;
    try {
      input = await engine.openInput({ deviceId: p.inputId, channels: p.channels, routing: p.routing, gainDb: p.gainDb });
    } catch (e) {
      if ((e as DOMException).name === 'OverconstrainedError' || (e as DOMException).name === 'NotFoundError') {
        input = await engine.openInput({ channels: p.channels, routing: p.routing, gainDb: p.gainDb }); // saved device gone → default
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
        return `${wsBase}${t.wsUrl}?ticket=${encodeURIComponent(t.ticket)}`;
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
        for (const id of [...this.links.keys()]) if (!ids.has(id)) this.dropPeer(id);
        for (const p of m.peers) this.upsertPeer(p);
        this.send({ t: 'state', instrument: this.prefs.instrument, muted: false });
        this.applyMetronome();
        break;
      }
      case 'peer-join': this.upsertPeer(m.peer); break;
      case 'peer-update': {
        if (m.peer.id === this.self.value?.id) {
          this.self.value = m.peer;
          this.updateClockMode();
          // Promoted from listener: connect to the other listeners too.
          for (const r of this.remotes.value.values()) if (!this.links.has(r.peer.id) && this.wantsLink(r.peer)) this.createLink(r.peer);
          break;
        }
        this.upsertPeer(m.peer);
        break;
      }
      case 'peer-leave': this.dropPeer(m.peerId); break;
      case 'signal': {
        let link = this.links.get(m.from);
        if (!link) {
          const peer = this.remotes.value.get(m.from)?.peer;
          if (!peer) return;
          link = this.createLink(peer);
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

  private upsertPeer(p: Peer) {
    if (p.id === this.self.value?.id) return;
    const map = new Map(this.remotes.value);
    const cur = map.get(p.id);
    map.set(p.id, cur ? { ...cur, peer: p } : { peer: p, link: 'new', stats: emptyStats(), estLatencyMs: null });
    this.remotes.value = map;
    if (!this.links.has(p.id) && this.wantsLink(p)) this.createLink(p);
  }

  /** Listeners only need audio from musicians: no link between two listeners. */
  private wantsLink(p: Peer) { return !(this.isSpectator && p.role === 'spectator'); }

  private createLink(p: Peer): PeerLink {
    const engine = this.engine!;
    const selfId = this.self.value!.id;
    const mode = this.mode;
    const preferred = this.prefs.transport === 'track' ? 'track'
      : this.prefs.transport === 'codec' ? 'codec'
      : mode === 'live' ? 'codec' : 'track';
    const link = new PeerLink({
      engine, remoteId: p.id, polite: selfId > p.id, iceServers: this.iceServers,
      sendSignal: (data) => this.send({ t: 'signal', to: p.id, data }),
      preferred: this.isSpectator ? 'track' : preferred,
      trackSender: this.trackSender!,
      codecSender: this.isSpectator ? null : this.codecSender,
      canDecodeCodec: this.canDecodeCodec,
      opus: { ...MUSIC_OPUS, maxAverageBitrate: this.prefs.bitrateKbps * 1000 },
      // Studio mode trades a little delay for robustness.
      jitter: mode === 'studio' ? { minTargetFrames: Math.round(engine.ctx.sampleRate * 0.015) } : undefined,
      toShared: (x) => this.toShared(x),
      echoResponder: true,
      onState: (s) => this.patchRemote(p.id, { link: s }),
    });
    this.links.set(p.id, link);
    const strip = this.mixer!.add(p.id);
    this.strips.set(p.id, strip);
    if (mode === 'interval') {
      const d = new DelayNode(engine.ctx, { maxDelayTime: 179 });
      link.output.connect(d).connect(strip.input);
      this.delays.set(p.id, d);
      this.updateIntervalDelay(p.id, null);
    } else link.output.connect(strip.input);
    return link;
  }

  private dropPeer(id: string) {
    this.links.get(id)?.close();
    this.links.delete(id);
    this.delays.get(id)?.disconnect();
    this.delays.delete(id);
    this.mixer?.remove(id);
    this.strips.delete(id);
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
        const net = s.oneWayMs ?? (s.rttMs !== null ? s.rttMs / 2 : null);
        const est = net !== null ? net + (s.jitterBufferMs ?? 0) + outLat : null;
        map.set(id, { ...cur, stats: s, estLatencyMs: est });
        changed = true;
        if (this.mode === 'interval') this.updateIntervalDelay(id, net !== null ? net + (s.jitterBufferMs ?? 0) : null);
        // Link stats stay in the browser: sending them to the room server was its largest cost per person.
      } catch { /* closed mid-poll */ }
    }
    if (changed) this.remotes.value = map;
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

  private applyMetronome() {
    const room = this.room.value;
    const met = this.metronome;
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
      if (!room.metronome.running) met.setVolume(0);
      else met.setVolume(fromDb(this.prefs.metronomeDb));
    } else met.stop();
  }

  // ----- User actions -----
  setMuted(m: boolean) {
    if (this.sendGain && this.engine) this.sendGain.gain.setTargetAtTime(m ? 0 : 1, this.engine.ctx.currentTime, 0.01);
    this.send({ t: 'state', muted: m });
  }
  setReady(r: boolean) { this.send({ t: 'state', ready: r }); }
  setMonitor(on: boolean, db = this.prefs.monitorDb) { this.selfStrip?.setFaderDb(on ? db : -Infinity); }
  setMetronomeVolumeDb(db: number) { this.prefs.metronomeDb = db; if (this.room.value?.metronome.running) this.metronome?.setVolume(fromDb(db)); }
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
    const lanes: [string, AudioNode][] = [];
    if (this.input) lanes.push([this.self.value?.name ?? 'Me', this.input.node]);
    for (const [id, strip] of this.strips) lanes.push([this.remotes.value.get(id)?.peer.name ?? id, strip.input]);
    lanes.push(['Mix', this.engine.master]);
    this.recorder.start(lanes);
    this.recordingLocal.value = true;
    this.send({ t: 'rec', active: true }); // everyone gets a visible recording notice
  }
  addMarker(label: string) { this.recorder?.marker(label); }
  async stopRecording() {
    if (!this.recorder || !this.recordingLocal.value) return;
    this.recordingLocal.value = false;
    this.send({ t: 'rec', active: false });
    try { this.lastTake.value = await this.recorder.stop(this.summary.value?.name ?? 'Session'); }
    catch (e) { console.error('[rec] save failed', e); this.error.value = 'Recording could not be saved: ' + ((e as Error).message ?? e); }
  }

  async leave() {
    if (this.recordingLocal.value) await this.stopRecording().catch(() => {});
    this.sig?.close();
    this.sig = null;
    for (const id of [...this.links.keys()]) this.dropPeer(id);
    await this.teardownAudio();
    if (this.status.value !== 'error' && this.status.value !== 'ended') this.status.value = 'ended';
  }

  private async teardownAudio() {
    clearInterval(this.statsTimer);
    this.unwatch?.();
    this.unwatch = null;
    this.codecSender?.close();
    this.codecSender = null;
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
