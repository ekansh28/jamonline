import { userByHandle, userById } from './auth.ts';
import { scoreMatch } from './radar.ts';
import { toPublicUser } from './users.ts';
import { newId } from './crypto.ts';
import { Db, USER_COLS, type UserRow } from './db.ts';
import { log } from './env.ts';
import { HttpError, type AuthedCtx, type Router } from './http.ts';
import { limit } from './ratelimit.ts';
import * as v from './validate.ts';

const COLS = USER_COLS.split(', ').map((c) => 'u.' + c).join(', ');

async function blockedEitherWay(db: Db, a: string, b: string): Promise<boolean> {
  return !!(await db.get('SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', a, b, b, a));
}

async function targetUser(db: Db, userId: unknown): Promise<UserRow> {
  const id = v.id(userId, 'userId');
  const u = await userById(db, id);
  if (!u) throw new HttpError(404, 'not_found', 'User not found');
  return u;
}

async function bandFor(db: Db, bandId: string) {
  const band = await db.get<{ id: string; name: string; description: string; owner_id: string; created_at: number }>('SELECT * FROM bands WHERE id = ?', bandId);
  if (!band) return null;
  const members = await db.all<UserRow & { role: string }>(
    `SELECT ${COLS}, m.role FROM band_members m JOIN users u ON u.id = m.user_id WHERE m.band_id = ? ORDER BY m.joined_at`, bandId);
  return {
    id: band.id, name: band.name, description: band.description, createdAt: band.created_at,
    members: members.map((m) => ({ user: toPublicUser(m), role: m.role as 'owner' | 'member' })),
  };
}

const dbOf = (ctx: AuthedCtx) => new Db(ctx.env.DB);

export function socialRoutes(r: Router) {
  // ----- friends -----
  r.authed('GET', '/api/friends', async (ctx) => {
    const db = dbOf(ctx);
    const me = ctx.user.id;
    const [outgoing, incoming] = await Promise.all([
      db.all<UserRow>(`SELECT ${COLS} FROM friend_requests f JOIN users u ON u.id = f.to_id WHERE f.from_id = ?`, me),
      db.all<UserRow>(`SELECT ${COLS} FROM friend_requests f JOIN users u ON u.id = f.from_id WHERE f.to_id = ?`, me),
    ]);
    const inIds = new Set(incoming.map((u) => u.id));
    const outIds = new Set(outgoing.map((u) => u.id));
    const friends = [
      ...outgoing.map((u) => ({ user: toPublicUser(u), status: inIds.has(u.id) ? 'friends' as const : 'outgoing' as const })),
      ...incoming.filter((u) => !outIds.has(u.id)).map((u) => ({ user: toPublicUser(u), status: 'incoming' as const })),
    ];
    return { friends };
  });

  r.authed('POST', '/api/friends', async (ctx) => {
    const db = dbOf(ctx);
    const b = v.body(ctx.body);
    const h = v.handle(b.handle);
    const u = await userByHandle(db, h);
    if (!u || await blockedEitherWay(db, ctx.user.id, u.id)) throw new HttpError(404, 'not_found', 'User not found');
    if (u.id === ctx.user.id) v.bad('You cannot add yourself', 'self');
    const count = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM friend_requests WHERE from_id = ?', ctx.user.id))!.n;
    if (count >= 500) throw new HttpError(429, 'limit', 'Too many friends');
    await db.run('INSERT OR IGNORE INTO friend_requests (from_id, to_id, created_at) VALUES (?, ?, ?)', ctx.user.id, u.id, Date.now());
    return undefined;
  });

  r.authed('DELETE', '/api/friends/:userId', async (ctx) => {
    const id = v.id(ctx.params.userId, 'userId');
    await dbOf(ctx).run('DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)', ctx.user.id, id, id, ctx.user.id);
    return undefined;
  });

  // ----- blocks -----
  r.authed('GET', '/api/blocks', async (ctx) => ({
    blocks: (await dbOf(ctx).all<UserRow>(`SELECT ${COLS} FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ?`, ctx.user.id))
      .map((u) => ({ id: u.id, handle: u.handle, displayName: u.display_name })),
  }));

  r.authed('POST', '/api/blocks', async (ctx) => {
    const db = dbOf(ctx);
    const u = await targetUser(db, v.body(ctx.body).userId);
    if (u.id === ctx.user.id) v.bad('You cannot block yourself', 'self');
    await db.batch([
      db.prep('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)', ctx.user.id, u.id, Date.now()),
      db.prep('DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)', ctx.user.id, u.id, u.id, ctx.user.id),
    ]);
    return undefined;
  });

  r.authed('DELETE', '/api/blocks/:userId', async (ctx) => {
    await dbOf(ctx).run('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', ctx.user.id, v.id(ctx.params.userId, 'userId'));
    return undefined;
  });

  // ----- reports -----
  r.authed('POST', '/api/reports', async (ctx) => {
    if (!(await limit(ctx.env, 'report', ctx.user.id))) throw new HttpError(429, 'rate_limited', 'Too many reports');
    const db = dbOf(ctx);
    const b = v.body(ctx.body);
    const u = await targetUser(db, b.userId);
    const roomId = b.roomId === undefined || b.roomId === null ? null : v.id(b.roomId, 'roomId');
    const reason = v.text(b.reason, 'reason', { min: 3, max: 1000, multiline: true });
    await db.run('INSERT INTO reports (id, reporter_id, target_id, room_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      newId(), ctx.user.id, u.id, roomId, reason, Date.now());
    log(ctx.env, { msg: 'report', target: u.id, room: roomId });
    return undefined;
  });

  // ----- bands -----
  r.authed('GET', '/api/bands', async (ctx) => {
    const db = dbOf(ctx);
    const ids = await db.all<{ band_id: string }>('SELECT band_id FROM band_members WHERE user_id = ? ORDER BY joined_at', ctx.user.id);
    return { bands: (await Promise.all(ids.map((x) => bandFor(db, x.band_id)))).filter((b) => b !== null) };
  });

  r.authed('POST', '/api/bands', async (ctx) => {
    const db = dbOf(ctx);
    const b = v.body(ctx.body);
    const name = v.text(b.name, 'name', { min: 2, max: 60 });
    const description = v.optText(b.description, 'description', { max: 500, multiline: true }) ?? '';
    const owned = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM bands WHERE owner_id = ?', ctx.user.id))!.n;
    if (owned >= 20) throw new HttpError(429, 'limit', 'You own too many bands');
    const id = newId(9);
    const now = Date.now();
    await db.batch([
      db.prep('INSERT INTO bands (id, name, description, owner_id, created_at) VALUES (?, ?, ?, ?, ?)', id, name, description, ctx.user.id, now),
      db.prep("INSERT INTO band_members (band_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", id, ctx.user.id, now),
    ]);
    ctx.status = 201;
    return { band: await bandFor(db, id) };
  });

  r.authed('POST', '/api/bands/:id/members', async (ctx) => {
    const db = dbOf(ctx);
    const band = await db.get<{ owner_id: string }>('SELECT owner_id FROM bands WHERE id = ?', ctx.params.id);
    if (!band) throw new HttpError(404, 'not_found', 'Band not found');
    if (band.owner_id !== ctx.user.id) throw new HttpError(403, 'forbidden', 'Only the band owner can add members');
    const u = await userByHandle(db, v.handle(v.body(ctx.body).handle));
    if (!u || await blockedEitherWay(db, ctx.user.id, u.id)) throw new HttpError(404, 'not_found', 'User not found');
    const n = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM band_members WHERE band_id = ?', ctx.params.id))!.n;
    if (n >= 16) throw new HttpError(409, 'band_full', 'Bands are limited to 16 members');
    await db.run("INSERT OR IGNORE INTO band_members (band_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", ctx.params.id, u.id, Date.now());
    return undefined;
  });

  // ----- rehearsals -----
  r.authed('GET', '/api/rehearsals', async (ctx) => {
    const rows = await dbOf(ctx).all<{ id: string; band_id: string; title: string; starts_at: number; duration_min: number; room_id: string | null }>(
      `SELECT r.id, r.band_id, r.title, r.starts_at, r.duration_min, r.room_id FROM rehearsals r
       JOIN band_members m ON m.band_id = r.band_id AND m.user_id = ?
       WHERE r.starts_at + r.duration_min * 60000 > ? ORDER BY r.starts_at LIMIT 200`,
      ctx.user.id, Date.now() - 24 * 3600 * 1000);
    return { rehearsals: rows.map((x) => ({ id: x.id, bandId: x.band_id, title: x.title, startsAt: x.starts_at, durationMin: x.duration_min, roomId: x.room_id })) };
  });

  r.authed('POST', '/api/rehearsals', async (ctx: AuthedCtx) => {
    const db = dbOf(ctx);
    const b = v.body(ctx.body);
    const bandId = v.id(b.bandId, 'bandId');
    if (!(await db.get('SELECT 1 AS x FROM band_members WHERE band_id = ? AND user_id = ?', bandId, ctx.user.id))) {
      throw new HttpError(403, 'forbidden', 'Only band members can schedule rehearsals');
    }
    const title = v.text(b.title, 'title', { min: 1, max: 80 });
    const now = Date.now();
    const startsAt = v.int(b.startsAt, 'startsAt', now - 3600_000, now + 366 * 24 * 3600_000);
    const durationMin = v.int(b.durationMin, 'durationMin', 15, 600);
    const id = newId(9);
    await db.run('INSERT INTO rehearsals (id, band_id, title, starts_at, duration_min, room_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)',
      id, bandId, title, startsAt, durationMin, ctx.user.id, now);
    ctx.status = 201;
    return { rehearsal: { id, bandId, title, startsAt, durationMin, roomId: null } };
  });

  // ----- history -----
  r.authed('GET', '/api/history', async (ctx) => ({
    sessions: (await dbOf(ctx).all<{ room_id: string; room_name: string; joined_at: number; left_at: number | null }>(
      'SELECT room_id, room_name, joined_at, left_at FROM history WHERE user_id = ? ORDER BY joined_at DESC, id DESC LIMIT 50', ctx.user.id,
    )).map((h) => ({ roomId: h.room_id, roomName: h.room_name, joinedAt: h.joined_at, leftAt: h.left_at })),
  }));

  // ----- measured delay (matchmaking) -----
  // The browser measures its round trip to the Worker; the Cloudflare location comes from the request, not the client.
  r.authed('POST', '/api/me/edge', async (ctx) => {
    if (!(await limit(ctx.env, 'latency', ctx.user.id))) throw new HttpError(429, 'rate_limited', 'Too many delay reports');
    const b = v.body(ctx.body);
    const rtt = b.rttMs;
    if (typeof rtt !== 'number' || !Number.isFinite(rtt) || rtt < 1 || rtt > 2000) v.bad('rttMs must be 1..2000');
    const colo = (ctx.request as Request & { cf?: { colo?: unknown } }).cf?.colo;
    if (typeof colo !== 'string' || !/^[A-Z]{3}$/.test(colo)) return { ok: true, colo: null };
    await dbOf(ctx).run('UPDATE users SET edge_colo = ?, edge_rtt_ms = ?, edge_at = ? WHERE id = ?', colo, Math.round(rtt as number), Date.now(), ctx.user.id);
    return { ok: true, colo };
  });
  // Delay to people you just played with (one-way estimate, ms). Smoothed over sessions, newest weighted more.
  r.authed('POST', '/api/me/latency', async (ctx) => {
    if (!(await limit(ctx.env, 'latency', ctx.user.id))) throw new HttpError(429, 'rate_limited', 'Too many delay reports');
    const b = v.body(ctx.body);
    if (!Array.isArray(b.peers) || b.peers.length > 16) v.bad('peers must be an array of at most 16');
    const now = Date.now();
    const db = dbOf(ctx);
    const stmts = [];
    for (const p of b.peers as unknown[]) {
      const q = v.body(p);
      const ms = q.ms, other = q.userId;
      if (typeof other !== 'string' || other === ctx.user.id || other.length > 64) continue;
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 1 || ms > 2000) continue;
      const [a, bb] = ctx.user.id < other ? [ctx.user.id, other] : [other, ctx.user.id];
      stmts.push(db.prep(
        `INSERT INTO pair_latency (a, b, ms, n, at) SELECT ?, ?, ?, 1, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)
         ON CONFLICT (a, b) DO UPDATE SET ms = CAST(ROUND((pair_latency.ms * MIN(pair_latency.n, 4) + excluded.ms) / (MIN(pair_latency.n, 4) + 1.0)) AS INTEGER),
           n = pair_latency.n + 1, at = excluded.at`,
        a, bb, Math.round(ms), now, other));
    }
    if (stmts.length) await db.batch(stmts);
    return { ok: true, saved: stmts.length };
  });

  // ----- radar -----
  r.authed('GET', '/api/radar', async (ctx) => {
    const me = ctx.user;
    const candidates = await dbOf(ctx).all<UserRow>(
      `SELECT ${USER_COLS} FROM users WHERE discoverable = 1 AND id != ?
         AND id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
         AND id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
       ORDER BY created_at DESC LIMIT 1000`, me.id, me.id, me.id);
    const played = new Map((await dbOf(ctx).all<{ other: string; ms: number }>(
      'SELECT b AS other, ms FROM pair_latency WHERE a = ? UNION ALL SELECT a AS other, ms FROM pair_latency WHERE b = ?', me.id, me.id,
    )).map((p) => [p.other, p.ms]));
    const now = Date.now();
    const matches = candidates.map((c) => scoreMatch(me, c, played.get(c.id) ?? null, now)).filter((m) => m.score > 0);
    matches.sort((a, b) => b.score - a.score || b.user.createdAt - a.user.createdAt);
    return { matches: matches.slice(0, 30) };
  });
}
