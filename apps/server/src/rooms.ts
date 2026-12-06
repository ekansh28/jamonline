import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  GENRES, INSTRUMENTS, LIMITS, REGIONS,
  type ChatLine, type CreateRoomResponse, type JoinRoomResponse, type Peer, type Role, type RoomState, type RoomSummary,
  type SessionMode,
} from '@jam/protocol';
import { hashSecret, verifySecret } from './auth.ts';
import type { AppCtx } from './context.ts';
import type { RoomRow } from './db.ts';
import { HttpError, type AuthedCtx, type Router, noGuest } from './http.ts';
import { newId } from './ids.ts';
import type { Tickets } from './tickets.ts';
import * as v from './validate.ts';

const MODES = ['live', 'studio', 'interval'] as const;
const VISIBILITIES = ['public', 'private'] as const;
const SKILLS = ['beginner', 'intermediate', 'advanced', 'pro'] as const;
export const CHAT_HISTORY = 50;
const ROOM_PASSWORD = { min: 4, max: 200 };

export interface LinkStats { rttMs: number; jitterMs: number; lossPct: number; relayed: boolean; at: number }

export interface PeerConn {
  peer: Peer;
  ws: WebSocket;
  joinSeq: number;
  historyId: number;
  alive: boolean;
  /** set when removed from the room by kick/replace so the close handler does nothing more */
  detached: boolean;
}

export interface StoredChat { line: ChatLine; userId: string }

export interface LiveRoom {
  id: string;
  state: RoomState;
  capacity: number;
  peers: Map<string, PeerConn>;
  chat: StoredChat[];
  bans: Set<string>;
  /** host/mod that disconnected: may be re-admitted (bypassing lock/capacity) until `until` */
  reservations: Map<string, { role: Role; until: number }>;
  seq: number;
  /** latest network stats per directed pair "fromPeer>toPeer" (for future network-aware matchmaking) */
  stats: Map<string, LinkStats>;
  lastActive: number;
}

export const isMusicianRole = (r: Role) => r !== 'spectator';

const ROOM_COLS = 'id, name, description, mode, visibility, pw_hash, capacity, genre, skill, language, region, bpm, ts_num, ts_den, interval_bars, locked, invite_code, creator_id, creator_name, listed, created_at, last_active_at';

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class Rooms {
  live = new Map<string, LiveRoom>();
  private app: AppCtx;
  private tickets: Tickets;

  constructor(app: AppCtx, tickets: Tickets) {
    this.app = app;
    this.tickets = tickets;
  }

  row(id: string): RoomRow | undefined {
    return this.app.db.get<RoomRow>(`SELECT ${ROOM_COLS} FROM rooms WHERE id = ?`, id);
  }

  /** Live (in-memory) state for a room, created on demand from its DB row. */
  getLive(id: string): LiveRoom | null {
    const existing = this.live.get(id);
    if (existing) return existing;
    const row = this.row(id);
    if (!row) return null;
    const bans = new Set(this.app.db.all<{ user_id: string }>('SELECT user_id FROM room_bans WHERE room_id = ?', id).map((b) => b.user_id));
    const lr: LiveRoom = {
      id,
      state: {
        id,
        name: row.name,
        mode: row.mode as SessionMode,
        locked: !!row.locked,
        bpm: row.bpm,
        timeSig: [row.ts_num, row.ts_den],
        intervalBars: row.interval_bars,
        metronome: { running: false, startAt: 0 },
        recording: { active: false, by: null, startAt: 0 },
      },
      capacity: row.capacity,
      peers: new Map(),
      chat: [],
      bans,
      reservations: new Map(),
      seq: 0,
      stats: new Map(),
      lastActive: Date.now(),
    };
    this.live.set(id, lr);
    return lr;
  }

  persistState(lr: LiveRoom) {
    const s = lr.state;
    this.app.db.run('UPDATE rooms SET bpm = ?, ts_num = ?, ts_den = ?, interval_bars = ?, locked = ? WHERE id = ?',
      s.bpm, s.timeSig[0], s.timeSig[1], s.intervalBars, s.locked ? 1 : 0, lr.id);
  }

  touch(id: string) {
    this.app.db.run('UPDATE rooms SET last_active_at = ?, listed = 1 WHERE id = ?', Date.now(), id);
  }

  ban(lr: LiveRoom, userId: string) {
    lr.bans.add(userId);
    lr.reservations.delete(userId);
    this.app.db.run('INSERT OR IGNORE INTO room_bans (room_id, user_id, created_at) VALUES (?, ?, ?)', lr.id, userId, Date.now());
  }

  host(lr: LiveRoom): PeerConn | undefined {
    for (const c of lr.peers.values()) if (c.peer.role === 'host') return c;
    return undefined;
  }

  musicianCount(lr: LiveRoom): number {
    let n = 0;
    for (const c of lr.peers.values()) if (isMusicianRole(c.peer.role)) n++;
    return n;
  }

  musicianCap(lr: LiveRoom): number {
    return Math.min(LIMITS.meshMusicians, lr.capacity);
  }

  peerByUser(lr: LiveRoom, userId: string): PeerConn | undefined {
    for (const c of lr.peers.values()) if (c.peer.userId === userId) return c;
    return undefined;
  }

  validReservation(lr: LiveRoom, userId: string) {
    const r = lr.reservations.get(userId);
    if (r && r.until > Date.now()) return r;
    if (r) lr.reservations.delete(userId);
    return undefined;
  }

  summary(row: RoomRow): RoomSummary {
    const lr = this.live.get(row.id);
    const host = lr ? this.host(lr) : undefined;
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      mode: row.mode as RoomSummary['mode'],
      visibility: row.visibility as RoomSummary['visibility'],
      hasPassword: !!row.pw_hash,
      genre: row.genre as RoomSummary['genre'],
      skill: row.skill as RoomSummary['skill'],
      language: row.language,
      region: row.region as RoomSummary['region'],
      capacity: row.capacity,
      occupancy: lr ? lr.peers.size : 0,
      hostName: host ? host.peer.name : row.creator_name,
      locked: lr ? lr.state.locked : !!row.locked,
      bpm: lr ? lr.state.bpm : row.bpm,
      timeSig: lr ? [...lr.state.timeSig] : [row.ts_num, row.ts_den],
      createdAt: row.created_at,
    };
  }

  /** Mark idle rooms unlisted and drop empty in-memory rooms. */
  sweep() {
    const now = Date.now();
    const { db, config } = this.app;
    for (const lr of this.live.values()) {
      for (const [uid, r] of lr.reservations) if (r.until <= now) lr.reservations.delete(uid);
      if (lr.peers.size > 0) {
        lr.lastActive = now;
        db.run('UPDATE rooms SET last_active_at = ? WHERE id = ?', now, lr.id);
      } else if (now - lr.lastActive > config.idleUnlistMs && lr.reservations.size === 0) {
        this.live.delete(lr.id);
      }
    }
    db.run('UPDATE rooms SET listed = 0 WHERE listed = 1 AND last_active_at < ?', now - config.idleUnlistMs);
  }

  routes(r: Router) {
    const { db, config, limiter } = this.app;

    r.public('GET', '/api/rooms', (ctx) => {
      const q = ctx.query;
      const where = ["visibility = 'public'", 'listed = 1'];
      const params: (string | number)[] = [];
      const name = q.get('q');
      if (name) {
        const s = v.text(name, 'q', { max: LIMITS.roomName.max });
        if (s) { where.push("name LIKE ? ESCAPE '\\'"); params.push('%' + s.replace(/[\\%_]/g, (m) => '\\' + m) + '%'); }
      }
      const eq = (key: string, col: string, list: readonly string[]) => {
        const val = q.get(key);
        if (val) { where.push(`${col} = ?`); params.push(v.oneOf(val, list, key)); }
      };
      eq('mode', 'mode', MODES);
      eq('genre', 'genre', GENRES);
      eq('skill', 'skill', SKILLS);
      eq('region', 'region', REGIONS);
      const lang = q.get('language');
      if (lang) { where.push('language = ?'); params.push(v.language(lang)!); }
      const instrument = q.get('instrument') ? v.oneOf(q.get('instrument'), INSTRUMENTS, 'instrument') : null;
      const rows = db.all<RoomRow>(`SELECT ${ROOM_COLS} FROM rooms WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 500`, ...params);
      let list = rows.map((row) => this.summary(row));
      if (instrument) {
        list = list.filter((s) => {
          const lr = this.live.get(s.id);
          if (!lr) return false;
          for (const c of lr.peers.values()) if (isMusicianRole(c.peer.role) && c.peer.instrument === instrument) return true;
          return false;
        });
      }
      list.sort((a, b) => b.occupancy - a.occupancy || b.createdAt - a.createdAt);
      return { rooms: list.slice(0, 100) };
    });

    r.public('GET', '/api/rooms/:id', (ctx) => {
      const row = this.row(ctx.params.id);
      if (!row) throw new HttpError(404, 'not_found', 'Room not found');
      return { room: this.summary(row) };
    });

    r.public('GET', '/api/invites/:code', (ctx) => {
      const code = ctx.params.code;
      const row = /^[A-Za-z0-9_-]{10,64}$/.test(code)
        ? db.get<RoomRow>(`SELECT ${ROOM_COLS} FROM rooms WHERE invite_code = ?`, code)
        : undefined;
      if (!row) throw new HttpError(404, 'not_found', 'Invite not found');
      return { room: this.summary(row) };
    });

    r.authed('POST', '/api/rooms', async (ctx) => {
      noGuest(ctx);
      if (!limiter.take('roomCreate:' + ctx.user.id, config.rates.roomCreate)) {
        throw new HttpError(429, 'rate_limited', 'You are creating rooms too quickly');
      }
      const b = v.body(ctx.body);
      const name = v.text(b.name, 'name', LIMITS.roomName);
      const description = v.optText(b.description, 'description', { max: LIMITS.roomDesc.max, multiline: true }) ?? '';
      const mode = v.oneOf(b.mode, MODES, 'mode');
      const visibility = v.oneOf(b.visibility, VISIBILITIES, 'visibility');
      const capacity = v.int(b.capacity, 'capacity', LIMITS.capacity.min, LIMITS.capacity.max);
      let password: string | null = null;
      if (b.password !== undefined && b.password !== null && b.password !== '') {
        if (typeof b.password !== 'string' || b.password.length < ROOM_PASSWORD.min || b.password.length > ROOM_PASSWORD.max) {
          v.bad(`password must be ${ROOM_PASSWORD.min}-${ROOM_PASSWORD.max} characters`, 'invalid_password');
        }
        password = b.password;
      }
      const genre = v.optNullableOneOf(b.genre, GENRES, 'genre') ?? null;
      const skill = v.optNullableOneOf(b.skill, SKILLS, 'skill') ?? null;
      const language = v.language(b.language) ?? null;
      const region = v.optNullableOneOf(b.region, REGIONS, 'region') ?? null;
      const bpm = b.bpm === undefined ? 120 : v.bpm(b.bpm);
      const ts = b.timeSig === undefined ? [4, 4] : v.timeSig(b.timeSig);
      const intervalBars = b.intervalBars === undefined ? 4 : v.int(b.intervalBars, 'intervalBars', 1, 16);
      const pwHash = password ? await hashSecret(password, config.scryptN) : null;
      const id = newId(9);
      const invite = randomBytes(12).toString('base64url'); // 16 chars, 96 bits
      const now = Date.now();
      db.run(
        `INSERT INTO rooms (id, name, description, mode, visibility, pw_hash, capacity, genre, skill, language, region, bpm, ts_num, ts_den,
          interval_bars, locked, invite_code, creator_id, creator_name, listed, created_at, last_active_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 1, ?, ?)`,
        id, name, description, mode, visibility, pwHash, capacity, genre, skill, language, region, bpm, ts[0], ts[1],
        intervalBars, invite, ctx.user.id, ctx.user.display_name, now, now,
      );
      this.app.log({ msg: 'room_create', room: id, visibility });
      ctx.status = 201;
      const res: CreateRoomResponse = { room: this.summary(this.row(id)!), inviteCode: invite };
      return res;
    });

    // Lets the creator or a current host/mod re-fetch the invite code (e.g. after host handover).
    r.authed('GET', '/api/rooms/:id/invite', (ctx) => {
      const row = this.row(ctx.params.id);
      if (!row) throw new HttpError(404, 'not_found', 'Room not found');
      const lr = this.live.get(row.id);
      const p = lr ? this.peerByUser(lr, ctx.user.id) : undefined;
      if (row.creator_id !== ctx.user.id && !(p && (p.peer.role === 'host' || p.peer.role === 'mod'))) {
        throw new HttpError(403, 'forbidden', 'Only the host can see the invite');
      }
      return { inviteCode: row.invite_code };
    });

    r.authed('POST', '/api/rooms/:id/join', async (ctx: AuthedCtx) => {
      const user = ctx.user;
      if (!limiter.take('join:' + user.id, config.rates.join) || !limiter.take('joinip:' + ctx.ip, config.rates.join)) {
        throw new HttpError(429, 'rate_limited', 'Too many join attempts');
      }
      const b = v.body(ctx.body);
      if (b.password !== undefined && b.password !== null && (typeof b.password !== 'string' || b.password.length > ROOM_PASSWORD.max)) v.bad('password must be a string');
      if (b.invite !== undefined && b.invite !== null && (typeof b.invite !== 'string' || b.invite.length > 64)) v.bad('invite must be a string');
      if (b.asSpectator !== undefined) v.bool(b.asSpectator, 'asSpectator');
      const row = this.row(ctx.params.id);
      if (!row) throw new HttpError(404, 'not_found', 'Room not found');
      const lr = this.getLive(row.id)!;
      if (lr.bans.has(user.id)) throw new HttpError(403, 'banned', 'You were removed from this room');

      const existing = this.peerByUser(lr, user.id);
      const reservation = this.validReservation(lr, user.id);
      const inviteOk = typeof b.invite === 'string' && b.invite.length > 0 && safeEq(b.invite, row.invite_code);
      const isCreator = row.creator_id === user.id;
      if (!existing && !reservation && !inviteOk && !isCreator) {
        if (row.pw_hash) {
          if (typeof b.password !== 'string' || !b.password) throw new HttpError(403, 'password_required', 'This room needs a password');
          if (!(await verifySecret(b.password, row.pw_hash))) throw new HttpError(403, 'bad_password', 'Wrong room password');
        } else if (row.visibility === 'private') {
          throw new HttpError(403, 'invite_required', 'This room is invite-only');
        }
      }

      let role: Role;
      if (existing) role = existing.peer.role;
      else if (reservation) role = reservation.role;
      else {
        if (lr.peers.size >= lr.capacity) throw new HttpError(403, 'room_full', 'This room is full');
        if (b.asSpectator === true) role = 'spectator';
        else if (lr.state.locked) throw new HttpError(403, 'room_locked', 'This room is locked; you can join as a spectator');
        else role = this.musicianCount(lr) >= this.musicianCap(lr) ? 'spectator' : 'musician';
      }
      const res: JoinRoomResponse = { ticket: this.tickets.issue(user.id, row.id, role), wsUrl: '/ws', room: this.summary(row) };
      return res;
    });
  }
}
