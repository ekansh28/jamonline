import type { Instrument, PublicUser, Region } from '@jam/protocol';
import { toPublicUser, USER_COLS, type Auth } from './auth.ts';
import type { AppCtx } from './context.ts';
import type { UserRow } from './db.ts';
import { HttpError, type AuthedCtx, type Router, noGuest } from './http.ts';
import { newId } from './ids.ts';
import * as v from './validate.ts';

// ---------- Network-compatibility model ----------
// Coarse region-distance classes, used as a proxy for one-way-ish round trip time between two players
// (public internet, typical last-mile included). Assumed RTT bands:
//   0 = same region            ~ 10-40 ms   (comfortable for live jamming)
//   1 = neighbouring regions    ~ 40-90 ms   (playable for slower grooves / with practice)
//   2 = cross-continent         ~ 90-160 ms  (studio/interval modes recommended)
//   3 = far side of the planet  ~ 160+ ms    (interval mode only)
// The matrix is symmetric; values are deliberately conservative.
const R = ['na-east', 'na-west', 'sa', 'eu-west', 'eu-central', 'ap-south', 'ap-east', 'oceania', 'africa'] as const;
const M: number[][] = [
  //   nae naw sa euw euc aps ape oce afr
  /* na-east    */ [0, 1, 1, 2, 2, 3, 3, 3, 3],
  /* na-west    */ [1, 0, 2, 2, 2, 3, 2, 2, 3],
  /* sa         */ [1, 2, 0, 2, 2, 3, 3, 3, 3],
  /* eu-west    */ [2, 2, 2, 0, 1, 2, 3, 3, 2],
  /* eu-central */ [2, 2, 2, 1, 0, 2, 3, 3, 2],
  /* ap-south   */ [3, 3, 3, 2, 2, 0, 1, 2, 2],
  /* ap-east    */ [3, 2, 3, 3, 3, 1, 0, 1, 3],
  /* oceania    */ [3, 2, 3, 3, 3, 2, 1, 0, 3],
  /* africa     */ [3, 3, 3, 2, 2, 2, 3, 3, 0],
];
const RTT_TEXT = ['under ~40 ms', '~40-90 ms', '~90-160 ms', 'over ~160 ms'];
const NET_SCORE = [1, 0.6, 0.25, 0];

/** Region distance class 0..3, or -1 when either region is unknown/hidden. */
export function regionDistance(a: Region | null, b: Region | null): number {
  if (!a || !b) return -1;
  const i = R.indexOf(a), j = R.indexOf(b);
  return i < 0 || j < 0 ? -1 : M[i][j];
}

const SKILL_ORDER = ['beginner', 'intermediate', 'advanced', 'pro'];
const STOP = new Set(['the', 'and', 'or', 'to', 'at', 'on', 'in', 'any', 'of', 'a', 'an', 'my', 'i', 'am', 'utc', 'time']);

function tokens(s: string): Set<string> {
  return new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !STOP.has(t)));
}

function list(xs: string[]): string {
  return xs.length <= 2 ? xs.join(' and ') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
}

export interface RadarMatch { user: PublicUser; score: number; reasons: string[]; regionDistance: number }

/** Score candidate `c` for viewer `me`. Weights: network 35, genres 25, instruments 20, skill 10, availability 10. */
export function scoreMatch(me: UserRow, c: UserRow): RadarMatch {
  const mine = toPublicUser({ ...me, show_region: 1 });
  const them = toPublicUser(c); // respects their showRegion
  const reasons: string[] = [];
  let score = 0;

  const dist = regionDistance(mine.region, them.region);
  if (dist >= 0) {
    score += 35 * NET_SCORE[dist];
    reasons.push(dist === 0 ? `Same region (${RTT_TEXT[0]} round trip)` : `Estimated round trip ${RTT_TEXT[dist]}`);
  } else {
    score += 35 * 0.2; // unknown: assume cross-continent-ish, but do not reveal anything
  }

  const g = them.genres.filter((x) => mine.genres.includes(x));
  const gUnion = new Set([...them.genres, ...mine.genres]).size;
  if (gUnion) score += 25 * (g.length / gUnion);
  if (g.length) reasons.push(`Shares ${g.length === 1 ? 'a genre' : g.length + ' genres'}: ${list(g)}`);

  if (them.instruments.length) {
    const complementary = them.instruments.filter((i: Instrument) => !mine.instruments.includes(i));
    const frac = complementary.length / them.instruments.length;
    score += 20 * (mine.instruments.length ? 0.2 + 0.8 * frac : 0.6);
    if (complementary.length && mine.instruments.length) reasons.push(`Plays ${list(complementary)}, which complements your ${list(mine.instruments)}`);
    else if (!complementary.length && mine.instruments.length) reasons.push(`Also plays ${list(them.instruments)}`);
  }

  if (mine.skill && them.skill) {
    const d = Math.abs(SKILL_ORDER.indexOf(mine.skill) - SKILL_ORDER.indexOf(them.skill));
    score += 10 * (1 - d / 3);
    if (d === 0) reasons.push('Same skill level');
    else if (d === 1) reasons.push('Similar skill level');
  } else {
    score += 5;
  }

  const a = tokens(mine.availability), b = tokens(them.availability);
  if (a.size && b.size) {
    const common = [...a].filter((t) => b.has(t));
    score += 10 * (common.length / new Set([...a, ...b]).size);
    if (common.length) reasons.push(`Overlapping availability: ${list(common.slice(0, 4))}`);
  }

  if (them.lookingForBand) reasons.push('Looking for a band');
  return { user: them, score: Math.round(score), reasons, regionDistance: dist };
}

export class Social {
  private app: AppCtx;
  private auth: Auth;

  constructor(app: AppCtx, auth: Auth) {
    this.app = app;
    this.auth = auth;
  }

  private blockedEitherWay(a: string, b: string): boolean {
    return !!this.app.db.get('SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', a, b, b, a);
  }

  private targetUser(userId: unknown): UserRow {
    const id = v.id(userId, 'userId');
    const u = this.auth.userById(id);
    if (!u) throw new HttpError(404, 'not_found', 'User not found');
    return u;
  }

  private bandFor(bandId: string) {
    const { db } = this.app;
    const band = db.get<{ id: string; name: string; description: string; owner_id: string; created_at: number }>('SELECT * FROM bands WHERE id = ?', bandId);
    if (!band) return null;
    const members = db.all<UserRow & { role: string }>(
      `SELECT ${USER_COLS.split(', ').map((c) => 'u.' + c).join(', ')}, m.role FROM band_members m JOIN users u ON u.id = m.user_id
       WHERE m.band_id = ? ORDER BY m.joined_at`, bandId);
    return {
      id: band.id, name: band.name, description: band.description, createdAt: band.created_at,
      members: members.map((m) => ({ user: toPublicUser(m), role: m.role as 'owner' | 'member' })),
    };
  }

  routes(r: Router) {
    const { db, limiter, config } = this.app;
    const cols = USER_COLS.split(', ').map((c) => 'u.' + c).join(', ');

    // ----- friends -----
    r.authed('GET', '/api/friends', (ctx) => {
      const me = ctx.user.id;
      const outgoing = db.all<UserRow>(`SELECT ${cols} FROM friend_requests f JOIN users u ON u.id = f.to_id WHERE f.from_id = ?`, me);
      const incoming = db.all<UserRow>(`SELECT ${cols} FROM friend_requests f JOIN users u ON u.id = f.from_id WHERE f.to_id = ?`, me);
      const inIds = new Set(incoming.map((u) => u.id));
      const outIds = new Set(outgoing.map((u) => u.id));
      const friends = [
        ...outgoing.map((u) => ({ user: toPublicUser(u), status: inIds.has(u.id) ? 'friends' as const : 'outgoing' as const })),
        ...incoming.filter((u) => !outIds.has(u.id)).map((u) => ({ user: toPublicUser(u), status: 'incoming' as const })),
      ];
      return { friends };
    });

    r.authed('POST', '/api/friends', (ctx) => {
      noGuest(ctx);
      const b = v.body(ctx.body);
      const h = v.handle(b.handle);
      const u = this.auth.userByHandle(h);
      if (!u || this.blockedEitherWay(ctx.user.id, u.id)) throw new HttpError(404, 'not_found', 'User not found');
      if (u.id === ctx.user.id) v.bad('You cannot add yourself', 'self');
      const count = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM friend_requests WHERE from_id = ?', ctx.user.id)!.n;
      if (count >= 500) throw new HttpError(429, 'limit', 'Too many friends');
      db.run('INSERT OR IGNORE INTO friend_requests (from_id, to_id, created_at) VALUES (?, ?, ?)', ctx.user.id, u.id, Date.now());
      return undefined;
    });

    r.authed('DELETE', '/api/friends/:userId', (ctx) => {
      noGuest(ctx);
      const id = v.id(ctx.params.userId, 'userId');
      db.run('DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)', ctx.user.id, id, id, ctx.user.id);
      return undefined;
    });

    // ----- blocks -----
    r.authed('GET', '/api/blocks', (ctx) => ({
      blocks: db.all<UserRow>(`SELECT ${cols} FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ?`, ctx.user.id)
        .map((u) => ({ id: u.id, handle: u.handle, displayName: u.display_name })),
    }));

    r.authed('POST', '/api/blocks', (ctx) => {
      const u = this.targetUser(v.body(ctx.body).userId);
      if (u.id === ctx.user.id) v.bad('You cannot block yourself', 'self');
      db.tx(() => {
        db.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)', ctx.user.id, u.id, Date.now());
        db.run('DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)', ctx.user.id, u.id, u.id, ctx.user.id);
      });
      return undefined;
    });

    r.authed('DELETE', '/api/blocks/:userId', (ctx) => {
      db.run('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', ctx.user.id, v.id(ctx.params.userId, 'userId'));
      return undefined;
    });

    // ----- reports -----
    r.authed('POST', '/api/reports', (ctx) => {
      if (!limiter.take('report:' + ctx.user.id, config.rates.report)) throw new HttpError(429, 'rate_limited', 'Too many reports');
      const b = v.body(ctx.body);
      const u = this.targetUser(b.userId);
      const roomId = b.roomId === undefined || b.roomId === null ? null : v.id(b.roomId, 'roomId');
      const reason = v.text(b.reason, 'reason', { min: 3, max: 1000, multiline: true });
      db.run('INSERT INTO reports (id, reporter_id, target_id, room_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        newId(), ctx.user.id, u.id, roomId, reason, Date.now());
      this.app.log({ msg: 'report', target: u.id, room: roomId });
      return undefined;
    });

    // ----- bands -----
    r.authed('GET', '/api/bands', (ctx) => {
      const ids = db.all<{ band_id: string }>('SELECT band_id FROM band_members WHERE user_id = ? ORDER BY joined_at', ctx.user.id);
      return { bands: ids.map((x) => this.bandFor(x.band_id)).filter((b) => b !== null) };
    });

    r.authed('POST', '/api/bands', (ctx) => {
      noGuest(ctx);
      const b = v.body(ctx.body);
      const name = v.text(b.name, 'name', { min: 2, max: 60 });
      const description = v.optText(b.description, 'description', { max: 500, multiline: true }) ?? '';
      const owned = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM bands WHERE owner_id = ?', ctx.user.id)!.n;
      if (owned >= 20) throw new HttpError(429, 'limit', 'You own too many bands');
      const id = newId(9);
      const now = Date.now();
      db.tx(() => {
        db.run('INSERT INTO bands (id, name, description, owner_id, created_at) VALUES (?, ?, ?, ?, ?)', id, name, description, ctx.user.id, now);
        db.run("INSERT INTO band_members (band_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", id, ctx.user.id, now);
      });
      ctx.status = 201;
      return { band: this.bandFor(id) };
    });

    r.authed('POST', '/api/bands/:id/members', (ctx) => {
      noGuest(ctx);
      const band = db.get<{ owner_id: string }>('SELECT owner_id FROM bands WHERE id = ?', ctx.params.id);
      if (!band) throw new HttpError(404, 'not_found', 'Band not found');
      if (band.owner_id !== ctx.user.id) throw new HttpError(403, 'forbidden', 'Only the band owner can add members');
      const u = this.auth.userByHandle(v.handle(v.body(ctx.body).handle));
      if (!u || this.blockedEitherWay(ctx.user.id, u.id)) throw new HttpError(404, 'not_found', 'User not found');
      const n = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM band_members WHERE band_id = ?', ctx.params.id)!.n;
      if (n >= 16) throw new HttpError(409, 'band_full', 'Bands are limited to 16 members');
      db.run("INSERT OR IGNORE INTO band_members (band_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", ctx.params.id, u.id, Date.now());
      return undefined;
    });

    // ----- rehearsals -----
    r.authed('GET', '/api/rehearsals', (ctx) => {
      const rows = db.all<{ id: string; band_id: string; title: string; starts_at: number; duration_min: number; room_id: string | null }>(
        `SELECT r.id, r.band_id, r.title, r.starts_at, r.duration_min, r.room_id FROM rehearsals r
         JOIN band_members m ON m.band_id = r.band_id AND m.user_id = ?
         WHERE r.starts_at + r.duration_min * 60000 > ? ORDER BY r.starts_at LIMIT 200`,
        ctx.user.id, Date.now() - 24 * 3600 * 1000);
      return { rehearsals: rows.map((x) => ({ id: x.id, bandId: x.band_id, title: x.title, startsAt: x.starts_at, durationMin: x.duration_min, roomId: x.room_id })) };
    });

    r.authed('POST', '/api/rehearsals', (ctx: AuthedCtx) => {
      noGuest(ctx);
      const b = v.body(ctx.body);
      const bandId = v.id(b.bandId, 'bandId');
      if (!db.get('SELECT 1 FROM band_members WHERE band_id = ? AND user_id = ?', bandId, ctx.user.id)) {
        throw new HttpError(403, 'forbidden', 'Only band members can schedule rehearsals');
      }
      const title = v.text(b.title, 'title', { min: 1, max: 80 });
      const now = Date.now();
      const startsAt = v.int(b.startsAt, 'startsAt', now - 3600_000, now + 366 * 24 * 3600_000);
      const durationMin = v.int(b.durationMin, 'durationMin', 15, 600);
      const id = newId(9);
      db.run('INSERT INTO rehearsals (id, band_id, title, starts_at, duration_min, room_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)',
        id, bandId, title, startsAt, durationMin, ctx.user.id, now);
      ctx.status = 201;
      return { rehearsal: { id, bandId, title, startsAt, durationMin, roomId: null } };
    });

    // ----- history -----
    r.authed('GET', '/api/history', (ctx) => ({
      sessions: db.all<{ room_id: string; room_name: string; joined_at: number; left_at: number | null }>(
        'SELECT room_id, room_name, joined_at, left_at FROM history WHERE user_id = ? ORDER BY joined_at DESC LIMIT 50', ctx.user.id,
      ).map((h) => ({ roomId: h.room_id, roomName: h.room_name, joinedAt: h.joined_at, leftAt: h.left_at })),
    }));

    // ----- radar -----
    r.authed('GET', '/api/radar', (ctx) => {
      noGuest(ctx);
      const me = ctx.user;
      const candidates = db.all<UserRow>(
        `SELECT ${USER_COLS} FROM users WHERE discoverable = 1 AND id != ?
           AND id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
           AND id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
         ORDER BY created_at DESC LIMIT 1000`, me.id, me.id, me.id);
      const matches = candidates.map((c) => scoreMatch(me, c)).filter((m) => m.score > 0);
      matches.sort((a, b) => b.score - a.score || b.user.createdAt - a.user.createdAt);
      return { matches: matches.slice(0, 30) };
    });
  }
}
