// Audio engine: AudioContext lifecycle, device I/O, worklet loading, metering.
// Keeps all per-sample work inside AudioWorklets; the main thread only wires nodes and reads meters.

import workletUrl from './worklets/processors.worklet.ts?worker&url';
import { METER_LEN, PS_LEN } from './worklets/meter-math.ts';
import { Ring, allocRing, type RingBuffers } from './ring.ts';
import type { JitterConfig } from './jitter.ts';

export type Routing = 'stereo' | 'mono-left' | 'mono-right' | 'mono-sum';

export interface EngineOptions {
  /** Omit to use the device/OS rate (recommended: avoids a resampling stage, and Firefox refuses
   *  mic sources whose rate differs from the context). */
  sampleRate?: number;
  latencyHint?: AudioContextLatencyCategory | number;
  /** Chrome 153+: requested render quantum (64/128/256…). Ignored where unsupported. */
  renderSizeHint?: number | 'default' | 'hardware';
  sinkId?: string;
}

export interface EngineInfo {
  state: AudioContextState | string;
  sampleRate: number;
  renderQuantumSize: number;
  renderSizeHintSupported: boolean;
  baseLatencyMs: number | null;
  outputLatencyMs: number | null;
  crossOriginIsolated: boolean;
  sinkIdSupported: boolean;
}

export interface DeviceLists { inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[]; labelsAvailable: boolean }

export const sabAvailable = () => typeof SharedArrayBuffer !== 'undefined' && (globalThis as any).crossOriginIsolated === true;

/** Live meter readout. `view` is updated by the worklet (SAB) or by throttled messages (fallback).
 *  Read it directly from requestAnimationFrame; do not copy it into reactive state. */
export class Meter {
  readonly view: Float32Array;
  readonly node: AudioWorkletNode;
  constructor(node: AudioWorkletNode, sab: SharedArrayBuffer | null, len = METER_LEN, offset = 0) {
    this.node = node;
    this.view = sab ? new Float32Array(sab, offset * 4, len) : new Float32Array(len);
    if (!sab) node.port.onmessage = (e) => { const d = e.data.meter ?? e.data.stats; if (d) this.view.set(offset ? d.subarray(offset, offset + len) : d.subarray(0, len)); };
  }
}

export function toDb(lin: number) { return lin > 1e-6 ? 20 * Math.log10(lin) : -120; }
export function fromDb(db: number) { return Math.pow(10, db / 20); }

export class AudioEngine {
  readonly ctx: AudioContext;
  /** Final mix bus → destination. */
  readonly master: GainNode;
  readonly masterMeter: Meter;
  /** Silent sink keeping analysis-only nodes in the render graph on every browser. */
  readonly sink: GainNode;
  readonly shared: boolean;
  private closed = false;
  private readonly inputs = new Set<InputChain>();

  private constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.shared = sabAvailable();
    this.sink = new GainNode(ctx, { gain: 0 });
    this.sink.connect(ctx.destination);
    const sab = this.shared ? new SharedArrayBuffer(METER_LEN * 4) : null;
    const mnode = new AudioWorkletNode(ctx, 'jam-meter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { meterSab: sab ?? undefined } });
    this.masterMeter = new Meter(mnode, sab);
    this.master = new GainNode(ctx, { gain: 1, channelCount: 2, channelCountMode: 'explicit' });
    this.master.connect(mnode).connect(ctx.destination);
  }

  static async create(opts: EngineOptions = {}): Promise<AudioEngine> {
    const o: AudioContextOptions & { renderSizeHint?: unknown; sinkId?: string } = { latencyHint: opts.latencyHint ?? 'interactive' };
    if (opts.sampleRate) o.sampleRate = opts.sampleRate;
    if (opts.renderSizeHint !== undefined) o.renderSizeHint = opts.renderSizeHint;
    if (opts.sinkId && 'setSinkId' in AudioContext.prototype) o.sinkId = opts.sinkId;
    let ctx: AudioContext;
    try { ctx = new AudioContext(o); }
    catch { delete o.renderSizeHint; delete o.sinkId; ctx = new AudioContext(o); }
    await ctx.audioWorklet.addModule(workletUrl);
    const eng = new AudioEngine(ctx);
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {}); // needs a user gesture on most browsers
    return eng;
  }

  info(): EngineInfo {
    const c = this.ctx as AudioContext & { renderQuantumSize?: number };
    return {
      state: c.state,
      sampleRate: c.sampleRate,
      renderQuantumSize: c.renderQuantumSize ?? 128,
      renderSizeHintSupported: c.renderQuantumSize !== undefined,
      baseLatencyMs: typeof c.baseLatency === 'number' ? c.baseLatency * 1000 : null,
      outputLatencyMs: typeof c.outputLatency === 'number' ? c.outputLatency * 1000 : null,
      crossOriginIsolated: this.shared,
      sinkIdSupported: 'setSinkId' in c,
    };
  }

  /** Maps context time (s) to performance.now() ms using the output timestamp. */
  contextToPerf(t: number): number {
    const ts = this.ctx.getOutputTimestamp();
    if (ts.contextTime === undefined || ts.performanceTime === undefined) return NaN;
    return ts.performanceTime + (t - ts.contextTime) * 1000;
  }

  async setOutputDevice(deviceId: string): Promise<boolean> {
    const c = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (!c.setSinkId) return false;
    await c.setSinkId(deviceId === 'default' ? '' : deviceId);
    return true;
  }

  resume() { return this.ctx.resume(); }
  suspend() { return this.ctx.suspend(); }

  async openInput(opts: InputOptions): Promise<InputChain> {
    const chain = await InputChain.open(this, opts);
    this.inputs.add(chain);
    chain.onClose = () => this.inputs.delete(chain);
    return chain;
  }

  /** Pass-through meter node: source → meter → (returned node) */
  createMeter(): Meter {
    const sab = this.shared ? new SharedArrayBuffer(METER_LEN * 4) : null;
    const node = new AudioWorkletNode(this.ctx, 'jam-meter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { meterSab: sab ?? undefined } });
    return new Meter(node, sab);
  }

  /** Jitter-buffered playout node fed from a ring (codec transport). */
  createPlayout(cfg: JitterConfig, ringFrames = 1 << 15): PlayoutHandle {
    const ring = allocRing(2, ringFrames, this.shared);
    const statsSab = this.shared ? new SharedArrayBuffer(PS_LEN * 4) : null;
    const node = new AudioWorkletNode(this.ctx, 'jam-playout', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
      processorOptions: { ring, cfg, statsSab: statsSab ?? undefined, block: this.info().renderQuantumSize },
    });
    const stats = statsSab ? new Float32Array(statsSab) : new Float32Array(PS_LEN);
    if (!statsSab) node.port.onmessage = (e) => { if (e.data.stats) stats.set(e.data.stats); };
    const writer = this.shared ? new Ring(ring) : null;
    return {
      node,
      stats,
      shared: statsSab ? { ring, statsSab } : undefined,
      write: (planes: Float32Array[], frames: number) => {
        if (writer) writer.write(planes, frames);
        else node.port.postMessage({ push: planes.map((p) => p.slice(0, frames)) });
      },
      writeSilence: (frames: number) => {
        if (writer) writer.writeFill(frames);
        else node.port.postMessage({ push: [new Float32Array(frames), new Float32Array(frames)] });
      },
      setTarget: (frames: number, adaptive?: boolean) => node.port.postMessage({ target: frames, adaptive }),
      close: () => { node.disconnect(); node.port.close(); },
    };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const i of [...this.inputs]) i.close();
    await this.ctx.close().catch(() => {});
  }
}

export interface PlayoutHandle {
  node: AudioWorkletNode;
  /** With cross-origin isolation: the ring and stats memory, so a worker can feed this node directly. */
  shared?: { ring: RingBuffers; statsSab: SharedArrayBuffer };
  /** Layout: see PS_* in worklets/meter-math.ts */
  stats: Float32Array;
  write(planes: Float32Array[], frames: number): void;
  writeSilence(frames: number): void;
  setTarget(frames: number, adaptive?: boolean): void;
  close(): void;
}

// ---------------------------------------------------------------------------

export interface InputOptions {
  deviceId?: string;
  channels: 1 | 2;
  /** Voice chain: turn browser echo cancellation / noise suppression / AGC on (talkback mic). */
  voice?: boolean;
  gainDb?: number;
  routing?: Routing;
}

export function musicConstraints(o: InputOptions, sampleRate?: number): MediaTrackConstraints {
  const voice = !!o.voice;
  const c: MediaTrackConstraints & Record<string, unknown> = {
    echoCancellation: voice,
    noiseSuppression: voice,
    autoGainControl: voice,
    channelCount: { ideal: o.channels },
    latency: { ideal: 0 },
  };
  if (o.deviceId && o.deviceId !== 'default') c.deviceId = { exact: o.deviceId };
  if (sampleRate) c.sampleRate = { ideal: sampleRate };
  const sup = navigator.mediaDevices.getSupportedConstraints() as Record<string, boolean>;
  if (sup.voiceIsolation) c.voiceIsolation = voice;
  return c;
}

/** The input device runs at a different rate than the session and this browser (Firefox) cannot
 *  convert between them. Callers recover by restarting audio at the device's own rate. */
export class RateMismatchError extends Error {
  readonly deviceRate: number | null;
  readonly sessionRate: number;
  constructor(deviceRate: number | null, sessionRate: number) {
    super(`This browser can't mix a ${deviceRate ?? '?'} Hz input into a ${sessionRate} Hz session. Set the sample rate to "Device default" or match your interface's rate.`);
    this.name = 'RateMismatchError';
    this.deviceRate = deviceRate;
    this.sessionRate = sessionRate;
  }
}

export class InputChain {
  readonly stream: MediaStream;
  readonly track: MediaStreamTrack;
  readonly source: MediaStreamAudioSourceNode;
  /** Processed stereo output (post gain/routing). Connect to monitor / MediaStreamDestination. */
  readonly node: AudioWorkletNode;
  readonly meter: Meter;
  readonly settings: MediaTrackSettings;
  readonly opts: InputOptions;
  onEnded: (() => void) | null = null;
  onClose: (() => void) | null = null;
  private tapRing: ReturnType<typeof allocRing> | null = null;
  private readonly engine: AudioEngine;

  private constructor(engine: AudioEngine, stream: MediaStream, opts: InputOptions) {
    this.engine = engine;
    this.opts = opts;
    this.stream = stream;
    this.track = stream.getAudioTracks()[0];
    this.settings = this.track.getSettings();
    const ctx = engine.ctx;
    this.source = new MediaStreamAudioSourceNode(ctx, { mediaStream: stream });
    const sab = engine.shared ? new SharedArrayBuffer(METER_LEN * 4) : null;
    const routing: Routing = opts.routing ?? (opts.channels === 1 ? 'mono-left' : 'stereo');
    this.node = new AudioWorkletNode(ctx, 'jam-input', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete',
      processorOptions: { meterSab: sab ?? undefined, gain: fromDb(opts.gainDb ?? 0), routing },
    });
    this.meter = new Meter(this.node, sab);
    this.source.connect(this.node);
    this.node.connect(engine.sink); // keep processing even when not monitored or sent
    this.track.addEventListener('ended', () => this.onEnded?.());
  }

  static async open(engine: AudioEngine, opts: InputOptions): Promise<InputChain> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: musicConstraints(opts, engine.ctx.sampleRate), video: false });
    try {
      return new InputChain(engine, stream, opts);
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      if ((e as DOMException).name === 'NotSupportedError') {
        throw new RateMismatchError(stream.getAudioTracks()[0]?.getSettings().sampleRate ?? null, engine.ctx.sampleRate);
      }
      throw e;
    }
  }

  setGainDb(db: number) { this.node.port.postMessage({ gain: fromDb(db) }); }
  setRouting(r: Routing) { this.node.port.postMessage({ routing: r }); }

  /** Capture tap for the codec transport: worklet writes processed PCM into the returned ring. */
  enableTap(frames = 1 << 14): { ring: Ring; shared: boolean; port: MessagePort } {
    // Shared ring only if the consumer can sleep on it (Atomics.waitAsync); otherwise per-block messages.
    const shared = this.engine.shared && typeof (Atomics as any).waitAsync === 'function';
    this.tapRing = allocRing(2, frames, shared);
    this.node.port.postMessage({ tap: this.tapRing });
    return { ring: new Ring(this.tapRing), shared, port: this.node.port };
  }
  disableTap() { this.node.port.postMessage({ tap: null }); this.tapRing = null; }

  close() {
    this.track.stop();
    this.source.disconnect();
    this.node.disconnect();
    this.node.port.close();
    this.onClose?.();
  }
}

// ---------------------------------------------------------------------------

export async function listDevices(): Promise<DeviceLists> {
  const all = await navigator.mediaDevices.enumerateDevices();
  const inputs = all.filter((d) => d.kind === 'audioinput');
  const outputs = all.filter((d) => d.kind === 'audiooutput');
  return { inputs, outputs, labelsAvailable: inputs.some((d) => d.label) };
}

/** Calls back with fresh device lists on hot-plug. Returns an unsubscribe function. */
export function watchDevices(cb: (d: DeviceLists) => void): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  const h = () => { clearTimeout(t); t = setTimeout(() => listDevices().then(cb), 250); }; // debounce bursts
  navigator.mediaDevices.addEventListener('devicechange', h);
  return () => { clearTimeout(t); navigator.mediaDevices.removeEventListener('devicechange', h); };
}
