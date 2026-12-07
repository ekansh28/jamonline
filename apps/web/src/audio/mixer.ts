// Personal monitor mixer: one strip per musician (and one for self-monitoring) → master.
// Purely local: nothing here changes what other participants hear.
import type { AudioEngine, Meter } from './engine.ts';
import { fromDb } from './engine.ts';

const RAMP = 0.01; // s, de-zipper for fader/mute changes

export class ChannelStrip {
  readonly id: string;
  /** Connect the source (PeerLink.output, InputChain.node) here. */
  readonly input: GainNode;
  readonly meter: Meter;
  private readonly pan: StereoPannerNode;
  private readonly fader: GainNode;
  private readonly ctx: BaseAudioContext;
  private faderDb = 0;
  private panValue = 0;
  muted = false;
  soloed = false;
  private audible = true;
  onChange: (() => void) | null = null;

  constructor(engine: AudioEngine, id: string, dest: AudioNode) {
    this.id = id;
    this.ctx = engine.ctx;
    this.input = new GainNode(engine.ctx, { gain: 1, channelCount: 2, channelCountMode: 'explicit' });
    this.pan = new StereoPannerNode(engine.ctx, { pan: 0 });
    this.fader = new GainNode(engine.ctx, { gain: 1 });
    this.meter = engine.createMeter(); // post-fader
    this.input.connect(this.pan).connect(this.fader).connect(this.meter.node).connect(dest);
  }

  setFaderDb(db: number) { this.faderDb = db; this.apply(); }
  getFaderDb() { return this.faderDb; }
  setPan(p: number) { this.panValue = Math.max(-1, Math.min(1, p)); this.pan.pan.setTargetAtTime(this.panValue, this.ctx.currentTime, RAMP); }
  getPan() { return this.panValue; }
  setMute(m: boolean) { this.muted = m; this.onChange?.(); }
  setSolo(s: boolean) { this.soloed = s; this.onChange?.(); }

  /** Called by the mixer after solo/mute changes. */
  setAudible(a: boolean) { this.audible = a; this.apply(); }

  private apply() {
    const g = this.audible && this.faderDb > -90 ? fromDb(this.faderDb) : 0;
    this.fader.gain.setTargetAtTime(g, this.ctx.currentTime, RAMP);
  }

  dispose() {
    this.input.disconnect();
    this.pan.disconnect();
    this.fader.disconnect();
    this.meter.node.disconnect();
  }
}

export class Mixer {
  readonly strips = new Map<string, ChannelStrip>();
  private readonly engine: AudioEngine;
  constructor(engine: AudioEngine) { this.engine = engine; }

  add(id: string): ChannelStrip {
    this.remove(id);
    const s = new ChannelStrip(this.engine, id, this.engine.master);
    s.onChange = () => this.recompute();
    this.strips.set(id, s);
    this.recompute();
    return s;
  }

  remove(id: string) {
    const s = this.strips.get(id);
    if (!s) return;
    s.dispose();
    this.strips.delete(id);
    this.recompute();
  }

  /** Master level the UI should show; kept here so the controls can be hidden and shown again. */
  masterDb = 0;
  setMasterDb(db: number) { this.masterDb = db; this.engine.master.gain.setTargetAtTime(fromDb(db), this.engine.ctx.currentTime, RAMP); }

  private recompute() {
    const anySolo = [...this.strips.values()].some((s) => s.soloed);
    for (const s of this.strips.values()) s.setAudible(!s.muted && (!anySolo || s.soloed));
  }

  dispose() { for (const id of [...this.strips.keys()]) this.remove(id); }
}
