// Messages between the page (codec-host.ts) and the codec worker (codec-worker.ts). Types only.
import type { JitterConfig } from '../audio/jitter.ts';
import type { RingBuffers } from '../audio/ring.ts';
import type { CodecConfig, CodecReceiverStats, CodecSenderStats } from './transport-codec.ts';

export type Src = number | 'fanout' | null;

export type ToWorker =
  | { t: 'init'; sampleRate: number; renderQuantum: number; offset: number }
  | { t: 'probe'; dc?: RTCDataChannel }
  | { t: 'offset'; offset: number }
  | { t: 'chan'; id: number; dc: RTCDataChannel; receive: boolean; forward: boolean; jitter?: Partial<JitterConfig> }
  | { t: 'chanClose'; id: number }
  | { t: 'forward'; id: number; on: boolean }
  /** Point a channel's outgoing packets at a source. `only`: do it only if the channel currently uses that source. */
  | { t: 'route'; chan: number; src: Src; red: boolean; only?: Src }
  | { t: 'playout'; chan: number; ring: RingBuffers; statsSab: SharedArrayBuffer }
  | { t: 'sender'; id: number; ring: RingBuffers; cfg: CodecConfig; encodeRate: number; sampleRate: number; flags: number }
  | { t: 'senderSet'; id: number; redundancy?: 'auto' | 'on' | 'off'; testDropRate?: number }
  | { t: 'senderClose'; id: number }
  | { t: 'loss'; src: number | 'fanout'; pct: number };

export interface ChanStats { stats: CodecReceiverStats; received: number; rawLoss: number; lastPacketAgoMs: number }

export type FromWorker =
  | { t: 'probe'; encode: boolean; decode: boolean }
  | { t: 'needPlayout'; chan: number; cfg: JitterConfig }
  | { t: 'setTarget'; chan: number; frames: number; adaptive?: boolean }
  | { t: 'closePlayout'; chan: number }
  | { t: 'stats'; chans: Record<number, ChanStats>; senders: Record<number, CodecSenderStats> };
