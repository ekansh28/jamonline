// Shared contract between web client and server.
// Erasable TypeScript only (no enums/namespaces) so Node can run it with type stripping.

export const PROTOCOL_VERSION = 1;

// ---------- Domain ----------
export type SessionMode = 'live' | 'studio' | 'interval';
export type Visibility = 'public' | 'private';
export type SkillLevel = 'beginner' | 'intermediate' | 'advanced' | 'pro';
export type Role = 'host' | 'mod' | 'musician' | 'spectator';

export const REGIONS = ['na-east', 'na-west', 'sa', 'eu-west', 'eu-central', 'ap-south', 'ap-east', 'oceania', 'africa'] as const;
export type Region = (typeof REGIONS)[number];

export const INSTRUMENTS = [
  'vocals', 'electric-guitar', 'acoustic-guitar', 'bass', 'drums', 'keys', 'synth',
  'violin', 'cello', 'saxophone', 'trumpet', 'percussion', 'dj', 'other',
] as const;
export type Instrument = (typeof INSTRUMENTS)[number];

export const GENRES = [
  'rock', 'jazz', 'blues', 'funk', 'metal', 'pop', 'electronic', 'hip-hop',
  'folk', 'classical', 'latin', 'r&b', 'reggae', 'country', 'ambient', 'other',
] as const;
export type Genre = (typeof GENRES)[number];

export interface PublicUser {
  id: string;
  handle: string;
  displayName: string;
  instruments: Instrument[];
  genres: Genre[];
  skill: SkillLevel | null;
  region: Region | null; // coarse region only, never IP or precise location
  bio: string;
  influences: string;
  lookingForBand: boolean;
  equipment: string;
  availability: string; // free text, e.g. "weeknights UTC 18-22"
  createdAt: number;
}

export interface SelfUser extends PublicUser {
  // private fields only returned to the owner
  privacy: { showRegion: boolean; discoverable: boolean };
  /** Guest identity from one-click invite join: no password, 24 h, cannot create rooms or use social features. */
  guest?: boolean;
}

export interface RoomSummary {
  id: string;
  name: string;
  description: string;
  mode: SessionMode;
  visibility: Visibility;
  hasPassword: boolean;
  genre: Genre | null;
  skill: SkillLevel | null;
  language: string | null; // BCP-47 primary tag, e.g. "en"
  region: Region | null;
  capacity: number;
  occupancy: number;
  hostName: string;
  locked: boolean;
  bpm: number;
  timeSig: [number, number];
  createdAt: number;
}

export interface CreateRoomRequest {
  name: string;
  description?: string;
  mode: SessionMode;
  visibility: Visibility;
  password?: string;
  capacity: number; // 2..60 (up to 6 musicians in a P2P mesh; the rest listen through the broadcast tree)
  genre?: Genre | null;
  skill?: SkillLevel | null;
  language?: string | null;
  region?: Region | null;
  bpm?: number;
  timeSig?: [number, number];
  intervalBars?: number; // interval mode only
}

export interface CreateRoomResponse { room: RoomSummary; inviteCode: string }

export interface JoinRoomRequest { password?: string; invite?: string; asSpectator?: boolean }
export interface JoinRoomResponse { ticket: string; wsUrl: string; room: RoomSummary }

export interface IceConfigResponse { iceServers: RTCIceServerLike[]; ttl: number }
export interface RTCIceServerLike { urls: string | string[]; username?: string; credential?: string }

export interface ApiError { error: string; code: string }

// ---------- Realtime room state ----------
export interface Peer {
  id: string;          // ephemeral per-connection id
  userId: string;
  name: string;
  role: Role;
  instrument: Instrument | null;
  color: string;       // hex accent for channel strip
  ready: boolean;
  muted: boolean;      // self-muted (send side)
  /** Asked not to be recorded: other musicians' recorders leave this person out. */
  noRecord?: boolean;
  /** Listeners only. Where this listener's audio comes from:
   *  null = straight from the musicians (the mix node, or a listener that cannot join the tree);
   *  a peer id = forwarded by that listener (broadcast tree). Absent for musicians. */
  up?: string | null;
  /** The listener that mixes the musicians into the single broadcast stream for the tree. */
  mix?: boolean;
}

export interface RoomState {
  id: string;
  name: string;
  mode: SessionMode;
  locked: boolean;
  bpm: number;
  timeSig: [number, number];
  intervalBars: number;
  /** startAt = server clock ms of bar 1 beat 1. countIn: bars of count-in starting at startAt (0 = none);
   *  clickAfter false = the click goes quiet after the count-in (the grid keeps running). */
  metronome: { running: boolean; startAt: number; countIn?: number; clickAfter?: boolean };
  recording: { active: boolean; by: string | null; startAt: number };
}

// Client -> Server
export type ClientMsg =
  | { t: 'signal'; to: string; data: SignalData }
  | { t: 'chat'; text: string }
  | { t: 'state'; ready?: boolean; muted?: boolean; instrument?: Instrument | null; noRecord?: boolean }
  | { t: 'room'; bpm?: number; timeSig?: [number, number]; locked?: boolean; intervalBars?: number }
  | { t: 'metro'; running: boolean; startAt?: number; countIn?: number; clickAfter?: boolean }
  | { t: 'rec'; active: boolean }
  | { t: 'mod'; action: 'kick' | 'promote' | 'demote' | 'spectate'; peerId: string }
  | { t: 'clock'; c0: number }
  | { t: 'stats'; peerId: string; rttMs: number; jitterMs: number; lossPct: number; relayed: boolean };

// Server -> Client
export type ServerMsg =
  | { t: 'welcome'; self: Peer; peers: Peer[]; room: RoomState; chat: ChatLine[] }
  | { t: 'peer-join'; peer: Peer }
  | { t: 'peer-leave'; peerId: string }
  | { t: 'peer-update'; peer: Peer }
  | { t: 'signal'; from: string; data: SignalData }
  | { t: 'chat'; line: ChatLine }
  | { t: 'room'; room: RoomState }
  | { t: 'clock'; c0: number; s: number }
  | { t: 'kicked'; reason: string }
  | { t: 'error'; code: string; message: string };

export interface ChatLine { id: string; from: string; name: string; text: string; ts: number }

export type SignalData =
  | { kind: 'offer' | 'answer'; sdp: string; transport: TransportKind }
  | { kind: 'candidate'; candidate: RTCIceCandidateInitLike | null }
  | { kind: 'restart' };

export interface RTCIceCandidateInitLike { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null }

/** 'track' = WebRTC audio track with Opus (browser NetEq jitter buffer, min 10 ms frames).
 *  'codec' = WebCodecs Opus (2.5-10 ms frames) over an unordered, zero-retransmit RTCDataChannel
 *            with an application jitter buffer inside an AudioWorklet. */
export type TransportKind = 'track' | 'codec';

// ---------- Limits (validated on both sides) ----------
export const LIMITS = {
  handle: { min: 3, max: 24, re: /^[a-z0-9_]+$/ },
  displayName: { min: 1, max: 40 },
  password: { min: 10, max: 200 },
  roomName: { min: 3, max: 60 },
  roomDesc: { max: 280 },
  chat: { max: 500 },
  bio: { max: 500 },
  capacity: { min: 2, max: 60 },
  meshMusicians: 6,
  /** Each listener forwards the broadcast stream to at most this many others. */
  feedFanout: 3,
  bpm: { min: 30, max: 300 },
} as const;
