// Local multitrack recorder. Every stem (own input + each remote musician as heard here, + master mix)
// is captured losslessly in an AudioWorklet and saved to IndexedDB as 24-bit WAV. Nothing is uploaded.
// Sync: all recorders start/stop on the same context frame → stems are sample-aligned with each other.
// Caveat (documented in UI): remote stems include each musician's network delay as heard by you.
import type { AudioEngine } from './engine.ts';
import { encodeWav, joinChunks } from './wav.ts';

export interface TakeTrack { name: string; channels: number; blob: Blob }
export interface Take {
  id: string; roomName: string; startedAt: number; durationSec: number; sampleRate: number;
  tracks: TakeTrack[]; markers: { t: number; label: string }[];
}

interface Lane { name: string; node: AudioWorkletNode; chunks: Float32Array[][]; done: Promise<void>; src: AudioNode }

export class SessionRecorder {
  private lanes: Lane[] = [];
  private startFrame = 0;
  private startedAt = 0;
  private markers: { t: number; label: string }[] = [];
  active = false;
  private readonly engine: AudioEngine;
  constructor(engine: AudioEngine) { this.engine = engine; }

  /** sources: [name, node] pairs, e.g. ['You', input.node], ['Alex', strip.input], ['Mix', engine.master] */
  start(sources: [string, AudioNode][]) {
    if (this.active) return;
    const ctx = this.engine.ctx;
    // Start a few render quanta ahead so every lane begins on exactly the same frame.
    this.startFrame = Math.ceil((ctx.currentTime + 0.05) * ctx.sampleRate);
    this.startedAt = Date.now();
    this.markers = [];
    this.lanes = sources.map(([name, src]) => {
      // One (silent) output wired to the engine sink: browsers only pull nodes that reach the destination.
      const node = new AudioWorkletNode(ctx, 'jam-rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit' });
      node.connect(this.engine.sink);
      const chunks: Float32Array[][] = [];
      const done = new Promise<void>((res) => {
        node.port.onmessage = (e) => { if (e.data.chunk) chunks.push(e.data.chunk); if (e.data.done) res(); };
      });
      src.connect(node);
      node.port.postMessage({ start: this.startFrame });
      return { name, node, chunks, done, src };
    });
    this.active = true;
  }

  marker(label: string) {
    if (!this.active) return;
    const ctx = this.engine.ctx;
    this.markers.push({ t: Math.max(0, ctx.currentTime - this.startFrame / ctx.sampleRate), label });
  }

  /** Stops all lanes on the same frame, encodes WAVs, stores the take. */
  async stop(roomName: string): Promise<Take | null> {
    if (!this.active) return null;
    this.active = false;
    const ctx = this.engine.ctx;
    const stopFrame = Math.ceil((ctx.currentTime + 0.05) * ctx.sampleRate);
    for (const l of this.lanes) l.node.port.postMessage({ stop: stopFrame });
    await Promise.race([Promise.all(this.lanes.map((l) => l.done)), new Promise((r) => setTimeout(r, 3000))]);
    const sr = ctx.sampleRate;
    const tracks: TakeTrack[] = [];
    let frames = 0;
    for (const l of this.lanes) {
      try { l.src.disconnect(l.node); } catch { /* gone */ }
      l.node.disconnect();
      l.node.port.close();
      if (!l.chunks.length) continue;
      const planes = joinChunks(l.chunks, 2);
      frames = Math.max(frames, planes[0].length);
      tracks.push({ name: l.name, channels: 2, blob: new Blob([encodeWav(planes, sr, 24) as BlobPart], { type: 'audio/wav' }) });
    }
    this.lanes = [];
    if (!tracks.length) return null;
    const take: Take = { id: crypto.randomUUID(), roomName, startedAt: this.startedAt, durationSec: frames / sr, sampleRate: sr, tracks, markers: this.markers };
    await saveTake(take);
    return take;
  }
}

export function openTakesDb(version?: number): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = version ? indexedDB.open('jam-recordings', version) : indexedDB.open('jam-recordings');
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('takes')) r.result.createObjectStore('takes', { keyPath: 'id' }); };
    r.onsuccess = () => {
      const db = r.result;
      // A database created elsewhere without the store (e.g. opened read-only first): bump the version to add it.
      if (!db.objectStoreNames.contains('takes')) { const v = db.version + 1; db.close(); openTakesDb(v).then(res, rej); return; }
      res(db);
    };
    r.onerror = () => rej(r.error);
  });
}

export async function saveTake(t: Take) {
  const db = await openTakesDb();
  await new Promise<void>((res, rej) => {
    const tx = db.transaction('takes', 'readwrite');
    tx.objectStore('takes').put(t);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
  db.close();
}
