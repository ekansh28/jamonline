// Standalone engine + input for the setup wizard and diagnostics (no room, no network media).
import { signal } from '@preact/signals';
import { AudioEngine, RateMismatchError, listDevices, watchDevices, type DeviceLists, type InputChain } from '../audio/engine.ts';
import { measureHardwareLoopback, type LatencyResult } from '../audio/latency-test.ts';
import { codecSupport, DEFAULT_CODEC } from '../net/transport-codec.ts';
import { api } from '../api.ts';
import { loadPrefs, savePrefs, type AudioPrefs } from './prefs.ts';

export class AudioCheck {
  readonly devices = signal<DeviceLists | null>(null);
  readonly error = signal<string | null>(null);
  readonly ready = signal(false);
  readonly inputLabel = signal('');
  /** Informational message, e.g. an automatic settings change. */
  readonly notice = signal<string | null>(null);
  engine: AudioEngine | null = null;
  input: InputChain | null = null;
  private monitorOn = false;
  private unwatch: (() => void) | null = null;

  /** Call from a click: creates the AudioContext and asks for input permission. */
  async start(p: AudioPrefs = loadPrefs()) {
    this.error.value = null;
    try {
      this.engine ??= await AudioEngine.create({ sampleRate: p.sampleRate || undefined, renderSizeHint: p.renderSize === 128 ? undefined : p.renderSize });
      await this.engine.resume().catch(() => {});
      try { await this.openInput(p); }
      catch (e) {
        if (!(e instanceof RateMismatchError)) throw e;
        // The interface runs at another rate and this browser can't convert: restart at the device's rate.
        await this.close();
        p = { ...p, sampleRate: 0 };
        savePrefs({ sampleRate: 0 });
        this.engine = await AudioEngine.create({ renderSizeHint: p.renderSize === 128 ? undefined : p.renderSize });
        await this.engine.resume().catch(() => {});
        await this.openInput(p);
        this.notice.value = `Your interface runs at ${e.deviceRate ? e.deviceRate / 1000 + ' kHz' : 'a different rate'}, so the sample rate was set to "Device default".`;
      }
      this.devices.value = await listDevices();
      this.unwatch ??= watchDevices((d) => { this.devices.value = d; });
      this.ready.value = true;
    } catch (e) {
      this.error.value = describeMediaError(e);
    }
  }

  async openInput(p: AudioPrefs) {
    if (!this.engine) return;
    this.input?.close();
    this.input = null;
    try {
      this.input = await this.engine.openInput({ deviceId: p.inputId, channels: p.channels, routing: p.routing, gainDb: p.gainDb });
    } catch (e) {
      if ((e as DOMException).name === 'OverconstrainedError' || (e as DOMException).name === 'NotFoundError') {
        this.input = await this.engine.openInput({ channels: p.channels, routing: p.routing, gainDb: p.gainDb });
      } else throw e;
    }
    this.inputLabel.value = this.input.track.label;
    this.input.onEnded = () => { this.error.value = 'The selected input was disconnected. Plug it back in or pick another device.'; };
    if (this.monitorOn) this.input.node.connect(this.engine.master);
  }

  setMonitor(on: boolean) {
    if (!this.engine || !this.input) return;
    this.monitorOn = on;
    try { this.input.node.disconnect(this.engine.master); } catch { /* not connected */ }
    if (on) this.input.node.connect(this.engine.master);
  }

  async setOutput(id: string) { return this.engine?.setOutputDevice(id) ?? false; }

  /** Short sine burst on the selected output so people can confirm where sound comes out. */
  testTone() {
    const e = this.engine;
    if (!e) return;
    const o = new OscillatorNode(e.ctx, { frequency: 440 });
    const g = new GainNode(e.ctx, { gain: 0 });
    const t = e.ctx.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.2, t + 0.02);
    g.gain.setValueAtTime(0.2, t + 0.6);
    g.gain.linearRampToValueAtTime(0, t + 0.7);
    o.connect(g).connect(e.master);
    o.start(t);
    o.stop(t + 0.75);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }

  async loopback(onProgress?: (i: number, ms: number | null) => void): Promise<LatencyResult> {
    if (!this.engine || !this.input) throw new Error('Start audio first');
    const wasMon = this.monitorOn;
    this.setMonitor(false); // monitored chirp would be detected instead of the looped one
    try { return await measureHardwareLoopback(this.engine, this.input, 8, onProgress); }
    finally { this.setMonitor(wasMon); }
  }

  async close() {
    this.unwatch?.();
    this.unwatch = null;
    this.input?.close();
    this.input = null;
    await this.engine?.close();
    this.engine = null;
    this.ready.value = false;
  }
}

export function describeMediaError(e: unknown): string {
  const n = (e as DOMException)?.name;
  if (n === 'NotAllowedError') return 'Audio input permission was blocked. Click the lock or settings icon in the address bar, allow the microphone for this site, then try again.';
  if (n === 'NotFoundError') return 'No audio input was found. Connect your interface or microphone, then try again.';
  if (n === 'NotReadableError') return 'The input is in use by another app or could not be opened. Close other audio apps (DAWs sometimes take exclusive control), then try again.';
  if (n === 'OverconstrainedError') return 'That device cannot provide the requested format. Try "Device default" sample rate or mono input.';
  return (e as Error)?.message ?? String(e);
}

// ---------------------------------------------------------------------------
// Network checks: honest, limited. Browser JS cannot ping or run UDP tests directly, so we measure
// HTTPS round trip to the app server and whether ICE can find server-reflexive (NAT) and relay paths.
export interface NetCheck { httpRttMs: number | null; srflx: boolean; relay: boolean; host: boolean; turnConfigured: boolean; error?: string }

export async function checkNetwork(): Promise<NetCheck> {
  const out: NetCheck = { httpRttMs: null, srflx: false, relay: false, host: false, turnConfigured: false };
  const rtts: number[] = [];
  for (let i = 0; i < 6; i++) {
    const t0 = performance.now();
    try { await fetch('/api/health', { cache: 'no-store' }); rtts.push(performance.now() - t0); } catch { /* offline */ }
  }
  out.httpRttMs = rtts.length ? Math.min(...rtts) : null;
  let iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
  try { iceServers = (await api.ice()).iceServers as RTCIceServer[]; } catch { /* logged out: default STUN */ }
  out.turnConfigured = iceServers.some((s) => [s.urls].flat().some((u) => String(u).startsWith('turn')));
  const pc = new RTCPeerConnection({ iceServers });
  pc.createDataChannel('probe');
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise<void>((res) => {
      const t = setTimeout(res, 5000);
      pc.onicecandidate = (e) => {
        if (!e.candidate) { clearTimeout(t); res(); return; }
        const typ = e.candidate.type;
        if (typ === 'srflx') out.srflx = true;
        if (typ === 'relay') out.relay = true;
        if (typ === 'host') out.host = true;
      };
    });
  } catch (e) { out.error = String(e); }
  pc.close();
  return out;
}

export interface Capabilities {
  audioWorklet: boolean; crossOriginIsolated: boolean; webCodecsOpusEncode: boolean; webCodecsOpusDecode: boolean;
  setSinkId: boolean; jitterBufferTarget: boolean; renderSizeHint: boolean; webMidi: boolean; outputLatency: boolean;
}

export async function capabilities(sampleRate = 48000): Promise<Capabilities> {
  const sup = await codecSupport(DEFAULT_CODEC, sampleRate).catch(() => ({ encode: false, decode: false }));
  const AC = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  return {
    audioWorklet: typeof AudioWorkletNode !== 'undefined',
    crossOriginIsolated: (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true,
    webCodecsOpusEncode: sup.encode,
    webCodecsOpusDecode: sup.decode,
    setSinkId: !!AC && 'setSinkId' in AC.prototype,
    jitterBufferTarget: typeof RTCRtpReceiver !== 'undefined' && 'jitterBufferTarget' in RTCRtpReceiver.prototype,
    renderSizeHint: !!AC && 'renderQuantumSize' in (globalThis.BaseAudioContext?.prototype ?? {}),
    webMidi: 'requestMIDIAccess' in navigator,
    outputLatency: !!AC && 'outputLatency' in AC.prototype,
  };
}
