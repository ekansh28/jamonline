// Per-device audio preferences (localStorage: device ids are per-browser and meaningless elsewhere).
import type { Instrument } from '@jam/protocol';
import type { Routing } from '../audio/engine.ts';

export interface AudioPrefs {
  instrument: Instrument | null;
  inputId: string;
  outputId: string;
  channels: 1 | 2;
  routing: Routing;
  gainDb: number;
  /** 0 = device default (recommended: no resampling stage). */
  sampleRate: number;
  /** Requested render quantum (Chrome 153+). 128 = spec default. */
  renderSize: 64 | 128 | 256;
  monitor: boolean;
  monitorDb: number;
  /** auto = WebCodecs low-latency transport in Live Jam where both sides support it, else WebRTC track. */
  transport: 'auto' | 'track' | 'codec';
  frameUs: 2500 | 5000 | 10000;
  bitrateKbps: number;
  metronomeDb: number;
  /** Ask others not to record me (sent to the room on join). */
  noRecord: boolean;
  setupDone: boolean;
}

export const DEFAULT_PREFS: AudioPrefs = {
  instrument: null, inputId: 'default', outputId: 'default', channels: 1, routing: 'mono-left', gainDb: 0,
  sampleRate: 0, renderSize: 128, monitor: false, monitorDb: -6, transport: 'auto', frameUs: 5000,
  bitrateKbps: 160, metronomeDb: -10, noRecord: false, setupDone: false,
};

const KEY = 'jam.audio.v1';

export function loadPrefs(): AudioPrefs {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; }
  catch { return { ...DEFAULT_PREFS }; }
}

export function savePrefs(p: Partial<AudioPrefs>): AudioPrefs {
  const next = { ...loadPrefs(), ...p };
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}
