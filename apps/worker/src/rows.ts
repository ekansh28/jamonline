// Row shapes and column lists (no Workers types, so Node tests can import them too).
export interface UserRow {
  id: string;
  handle: string;
  display_name: string;
  pw_hash: string;
  instruments: string; // JSON array
  genres: string; // JSON array
  skill: string | null;
  region: string | null;
  bio: string;
  influences: string;
  looking_for_band: number;
  equipment: string;
  availability: string;
  show_region: number;
  discoverable: number;
  created_at: number;
  is_guest: number;
  edge_colo: string | null;
  edge_rtt_ms: number | null;
  edge_at: number | null;
}

export interface RoomRow {
  id: string;
  name: string;
  description: string;
  mode: string;
  visibility: string;
  pw_hash: string | null;
  capacity: number;
  genre: string | null;
  skill: string | null;
  language: string | null;
  region: string | null;
  bpm: number;
  ts_num: number;
  ts_den: number;
  interval_bars: number;
  locked: number;
  invite_code: string;
  creator_id: string | null;
  creator_name: string;
  created_at: number;
  last_active_at: number;
  occupancy: number;
  live_host: string | null;
  live_instruments: string;
}

export const USER_COLS = 'id, handle, display_name, pw_hash, instruments, genres, skill, region, bio, influences, looking_for_band, equipment, availability, show_region, discoverable, created_at, is_guest, edge_colo, edge_rtt_ms, edge_at';
export const ROOM_COLS = 'id, name, description, mode, visibility, pw_hash, capacity, genre, skill, language, region, bpm, ts_num, ts_den, interval_bars, locked, invite_code, creator_id, creator_name, created_at, last_active_at, occupancy, live_host, live_instruments';
