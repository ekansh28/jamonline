import {
  GENRES, INSTRUMENTS, LIMITS, REGIONS,
  type CreateRoomResponse, type JoinRoomResponse, type RoomSummary,
} from '@jam/protocol';
import { b64url, hashSecret, newId, randomBytes, safeEq, verifySecret } from './crypto.ts';
import { Db, ROOM_COLS, type RoomRow } from './db.ts';
import { log, type Env } from './env.ts';
import { HttpError, type AuthedCtx, type Ctx, type Router } from './http.ts';
import { limit } from './ratelimit.ts';
import { issueTicket, ticketSecret } from './tickets.ts';
import * as v from './validate.ts';

const MODES = ['live', 'studio', 'interval'] as const;
const VISIBILITIES = ['public', 'private'] as const;
const SKILLS = ['beginner', 'intermediate', 'advanced', 'pro'] as const;
const ROOM_PASSWORD = { min: 4, max: 200 };

export function roomStub(env: Env, roomId: string) {
  return env.ROOM.get(env.ROOM.idFromName(roomId));
}

export function getRoom(db: Db, id: string) {
  return db.get<RoomRow>(`SELECT ${ROOM_COLS} FROM rooms WHERE id = ?`, id);
}

/** Summary from the D1 row; live fields (occupancy, host, lock, tempo) are mirrored there by the Room DO. */
export function summary(row: RoomRow): RoomSummary {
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
    occupancy: row.occupancy,
    hostName: row.occupancy > 0 && row.live_host ? row.live_host : row.creator_name,
    locked: !!row.locked,
    bpm: row.bpm,
    timeSig: [row.ts_num, row.ts_den],
    createdAt: row.created_at,
  };
}

const listMemo = new Map<string, { body: { rooms: RoomSummary[] }; until: number }>();

export function roomRoutes(r: Router) {
  r.public('GET', '/api/rooms', async (ctx: Ctx) => {
    // The list is the same for everyone, and room counts are only written every few seconds anyway, so
    // an instance reuses an answer briefly instead of asking the distant Store on every request.
    const key = ctx.url.search;
    const ttl = ctx.cfg.roomListCacheMs;
    const hit = ttl > 0 ? listMemo.get(key) : undefined;
    if (hit && hit.until > Date.now()) return hit.body;
    const body = await listRooms(ctx);
    if (ttl > 0) {
      if (listMemo.size > 200) listMemo.clear();
      listMemo.set(key, { body, until: Date.now() + ttl });
    }
    return body;
  });

  async function listRooms(ctx: Ctx) {
    const q = ctx.query;
    // Listed = occupied, or active within IDLE_UNLIST_MS (idle rooms drop out of the listing but survive).
    const where = ["visibility = 'public'", '(occupancy > 0 OR last_active_at >= ?)'];
    const params: (string | number)[] = [Date.now() - ctx.cfg.idleUnlistMs];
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
    if (instrument) {
      // musicians currently in the room playing this instrument
      where.push('occupancy > 0 AND EXISTS (SELECT 1 FROM json_each(rooms.live_instruments) WHERE json_each.value = ?)');
      params.push(instrument);
    }
    const rows = await new Db(ctx.env.DB).all<RoomRow>(
      `SELECT ${ROOM_COLS} FROM rooms WHERE ${where.join(' AND ')} ORDER BY occupancy DESC, created_at DESC LIMIT 100`, ...params);
    return { rooms: rows.map(summary) };
  }

  r.public('GET', '/api/rooms/:id', async (ctx) => {
    const row = await getRoom(new Db(ctx.env.DB), ctx.params.id);
    if (!row) throw new HttpError(404, 'not_found', 'Room not found');
    return { room: summary(row) };
  });

  r.public('GET', '/api/invites/:code', async (ctx) => {
    const code = ctx.params.code;
    const row = /^[A-Za-z0-9_-]{10,64}$/.test(code)
      ? await new Db(ctx.env.DB).get<RoomRow>(`SELECT ${ROOM_COLS} FROM rooms WHERE invite_code = ?`, code)
      : undefined;
    if (!row) throw new HttpError(404, 'not_found', 'Invite not found');
    return { room: summary(row) };
  });

  r.authed('POST', '/api/rooms', async (ctx) => {
    if (!(await limit(ctx.env, 'roomCreate', ctx.user.id))) throw new HttpError(429, 'rate_limited', 'You are creating rooms too quickly');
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
    const pwHash = password ? await hashSecret(password, ctx.cfg.pbkdf2Iterations) : null;
    const id = newId(9);
    const invite = b64url(randomBytes(12)); // 16 chars, 96 bits
    const now = Date.now();
    const db = new Db(ctx.env.DB);
    // Insert and read back in one Store trip.
    const [, created] = await db.batch([db.prep(
      `INSERT INTO rooms (id, name, description, mode, visibility, pw_hash, capacity, genre, skill, language, region, bpm, ts_num, ts_den,
        interval_bars, locked, invite_code, creator_id, creator_name, created_at, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      id, name, description, mode, visibility, pwHash, capacity, genre, skill, language, region, bpm, ts[0], ts[1],
      intervalBars, invite, ctx.user.id, ctx.user.display_name, now, now,
    ), db.prep(`SELECT ${ROOM_COLS} FROM rooms WHERE id = ?`, id)]);
    log(ctx.env, { msg: 'room_create', room: id, visibility });
    ctx.status = 201;
    const res: CreateRoomResponse = { room: summary(created.results[0] as RoomRow), inviteCode: invite };
    return res;
  }, { reuseSession: true });

  // Lets the creator or a current host/mod re-fetch the invite code (e.g. after host handover).
  r.authed('GET', '/api/rooms/:id/invite', async (ctx) => {
    const row = await getRoom(new Db(ctx.env.DB), ctx.params.id);
    if (!row) throw new HttpError(404, 'not_found', 'Room not found');
    if (row.creator_id !== ctx.user.id) {
      const role = row.occupancy > 0 ? await roomStub(ctx.env, row.id).roleOf(row.id, ctx.user.id) : null;
      if (role !== 'host' && role !== 'mod') throw new HttpError(403, 'forbidden', 'Only the host can see the invite');
    }
    return { inviteCode: row.invite_code };
  });

  r.authed('POST', '/api/rooms/:id/join', async (ctx: AuthedCtx) => {
    const user = ctx.user;
    if (!(await limit(ctx.env, 'join', user.id)) || !(await limit(ctx.env, 'join', 'ip:' + ctx.ip))) {
      throw new HttpError(429, 'rate_limited', 'Too many join attempts');
    }
    const b = v.body(ctx.body);
    if (b.password !== undefined && b.password !== null && (typeof b.password !== 'string' || b.password.length > ROOM_PASSWORD.max)) v.bad('password must be a string');
    if (b.invite !== undefined && b.invite !== null && (typeof b.invite !== 'string' || b.invite.length > 64)) v.bad('invite must be a string');
    if (b.asSpectator !== undefined) v.bool(b.asSpectator, 'asSpectator');
    // Every check the join needs, in ONE Store round trip (each call is a full trip to the Store object,
    // which can sit on another continent). See bench/wan-probe.mjs.
    const db = new Db(ctx.env.DB);
    const day = new Date().toISOString().slice(0, 10);
    // The room's bans and the joiner's block list ride along too, so the room object needs no Store
    // trip of its own before it welcomes them.
    const [roomRes, retRes, liveRes, usedRes, banRes, blockRes] = await db.batch([
      db.prep(`SELECT ${ROOM_COLS} FROM rooms WHERE id = ?`, ctx.params.id),
      db.prep('SELECT 1 AS x FROM history WHERE user_id = ? AND room_id = ? AND left_at IS NULL', user.id, ctx.params.id),
      db.prep('SELECT COALESCE(SUM(occupancy), 0) AS n FROM rooms WHERE occupancy > 0'),
      db.prep('SELECT joins FROM usage_daily WHERE day = ?', day),
      db.prep('SELECT user_id FROM room_bans WHERE room_id = ?', ctx.params.id),
      db.prep('SELECT blocked_id FROM blocks WHERE blocker_id = ?', user.id),
    ]);
    const row = roomRes.results[0] as RoomRow | undefined;
    if (!row) throw new HttpError(404, 'not_found', 'Room not found');

    // Access (password / invite-only). Users already in the room or holding a host/mod reconnect
    // reservation bypass it; the Room DO decides that, so we only pass the verdict along.
    const inviteOk = typeof b.invite === 'string' && b.invite.length > 0 && safeEq(b.invite, row.invite_code);
    let access: { status: number; code: string; message: string } | null = null;
    if (!inviteOk && row.creator_id !== user.id) {
      if (row.pw_hash) {
        if (typeof b.password !== 'string' || !b.password) access = { status: 403, code: 'password_required', message: 'This room needs a password' };
        else if (!(await verifySecret(b.password, row.pw_hash))) access = { status: 403, code: 'bad_password', message: 'Wrong room password' };
      } else if (row.visibility === 'private') {
        access = { status: 403, code: 'invite_required', message: 'This room is invite-only' };
      }
    }
    // Capacity guard: refuse new people cleanly before the service (or the Cloudflare plan's daily
    // allowance) is overloaded. People already in this room can always reconnect.
    const { maxLivePeople, dailyJoinLimit } = ctx.cfg;
    const guard = maxLivePeople > 0 || dailyJoinLimit > 0;
    const returning = guard && retRes.results.length > 0;
    if (guard && !returning) {
      if (maxLivePeople > 0) {
        const live = (liveRes.results[0] as { n: number } | undefined)?.n ?? 0;
        if (live >= maxLivePeople) throw new HttpError(503, 'service_full', 'Jamonline is full right now. Try again in a few minutes.');
      }
      if (dailyJoinLimit > 0) {
        const used = (usedRes.results[0] as { joins: number } | undefined)?.joins ?? 0;
        if (used >= dailyJoinLimit) throw new HttpError(503, 'daily_limit', "Jamonline has reached today's free usage limit. Try again after midnight UTC.");
      }
    }
    const admit = await roomStub(ctx.env, row.id).admit({
      roomId: row.id, userId: user.id, asSpectator: b.asSpectator === true, access, room: row,
      bans: (banRes.results as { user_id: string }[]).map((r) => r.user_id),
      joiner: {
        id: user.id, display_name: user.display_name, instruments: user.instruments,
        blocked: (blockRes.results as { blocked_id: string }[]).map((r) => r.blocked_id),
      },
    });
    if (!admit.ok) throw new HttpError(admit.status, admit.code, admit.message);
    if (dailyJoinLimit > 0 && !returning) {
      ctx.exec.waitUntil(db.run('INSERT INTO usage_daily (day, joins) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET joins = joins + 1', day).catch(() => {}));
    }
    const res: JoinRoomResponse = {
      ticket: await issueTicket(await ticketSecret(ctx.env), ctx.cfg.ticketTtlMs, user.id, row.id, admit.role),
      wsUrl: '/ws',
      room: summary(row),
    };
    return res;
  }, { reuseSession: true });
}
