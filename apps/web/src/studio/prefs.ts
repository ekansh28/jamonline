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
  /** Low power: 10 ms mono frames at a lower bitrate and calmer visuals. 'auto' turns it on for weak devices. */
  lowPower: 'auto' | 'on' | 'off';
  setupDone: boolean;
}

export const DEFAULT_PREFS: AudioPrefs = {
  instrument: null, inputId: 'default', outputId: 'default', channels: 1, routing: 'mono-left', gainDb: 0,
  sampleRate: 0, renderSize: 128, monitor: false, monitorDb: -6, transport: 'auto', frameUs: 5000,
  bitrateKbps: 160, metronomeDb: -10, noRecord: false, lowPower: 'auto', setupDone: false,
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

/** Phones and machines with few cores get low power by default. */
export function weakDevice(nav: { hardwareConcurrency?: number; userAgent?: string } = navigator): boolean {
  const cores = nav.hardwareConcurrency ?? 8;
  return cores <= 4 || /Android|iPhone|iPad|Mobile/i.test(nav.userAgent ?? '');
}
export function isLowPower(p: Pick<AudioPrefs, 'lowPower'>, nav?: { hardwareConcurrency?: number; userAgent?: string }): boolean {
  return p.lowPower === 'on' || (p.lowPower === 'auto' && weakDevice(nav));
}
/** What low power changes in the send codec: 10 ms frames, mono, at most 96 kb/s. */
export const LOW_POWER = { frameUs: 10000 as const, channels: 1 as const, maxKbps: 96, meterHz: 15 };
