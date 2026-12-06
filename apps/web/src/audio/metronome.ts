// Shared metronome. The host sets startAt (server-clock ms of bar 1, beat 1); each client converts
// that to a local context frame so clicks land at the same wall-clock instant for everyone.
// Each musician still hears the *others* late by the path latency: physics, not a bug.
import type { AudioEngine } from './engine.ts';
import { sharedMsToFrame } from './wav.ts';

export class Metronome {
  readonly node: AudioWorkletNode;
  readonly out: GainNode;
  onBeat: ((beat: number) => void) | null = null;
  private readonly engine: AudioEngine;
  constructor(engine: AudioEngine) {
    this.engine = engine;
    this.node = new AudioWorkletNode(engine.ctx, 'jam-click', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    this.out = new GainNode(engine.ctx, { gain: 1 });
    this.node.connect(this.out);
    this.node.port.onmessage = (e) => { if (typeof e.data.beat === 'number') this.onBeat?.(e.data.beat); };
  }

  /** sharedNow: current shared-clock ms (SignalingClient.clock.serverNow()). */
  start(startAtShared: number, sharedNow: number, bpm: number, beatsPerBar: number) {
    const ctx = this.engine.ctx;
    // Output timestamp gives the frame that is being *heard* now, which is what we align to.
    const ts = ctx.getOutputTimestamp();
    const heardFrame = (ts.contextTime ?? ctx.currentTime) * ctx.sampleRate;
    const anchor = sharedMsToFrame(startAtShared, sharedNow, heardFrame, ctx.sampleRate);
    this.node.port.postMessage({ anchor, bpm, beatsPerBar });
  }
  update(bpm: number, beatsPerBar: number) { this.node.port.postMessage({ bpm, beatsPerBar }); }
  setVolume(g: number) { this.node.port.postMessage({ gain: g }); }
  stop() { this.node.port.postMessage({ stop: true }); }
  dispose() { this.node.disconnect(); this.out.disconnect(); this.node.port.close(); }
}
