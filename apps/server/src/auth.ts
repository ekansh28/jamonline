import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GENRES, INSTRUMENTS, LIMITS, REGIONS, type PublicUser, type SelfUser } from '@jam/protocol';
import type { AppCtx } from './context.ts';
import type { UserRow } from './db.ts';
import { HttpError, parseCookies, type AuthedCtx, type Ctx, type Router, noGuest } from './http.ts';
import { newId } from './ids.ts';
import * as v from './validate.ts';

export const SESSION_COOKIE = 'jo_sid';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const GUEST_TTL_MS = 24 * 3600 * 1000;
const MAX_SESSIONS_PER_USER = 20;
const RESERVED_HANDLES = new Set(['admin', 'root', 'system', 'moderator', 'jamonline', 'support', 'staff', 'api']);

const SKILLS = ['beginner', 'intermediate', 'advanced', 'pro'] as const;

// ---------- password hashing (scrypt) ----------

function scrypt(pw: string, salt: Buffer, len: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => scryptCb(pw, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))));
}

const KEYLEN = 32;

/** Format: s1$N$r$p$salt(b64)$hash(b64) */
export async function hashSecret(secret: string, N: number): Promise<string> {
  const salt = randomBytes(16);
  const r = 8, p = 1;
  const key = await scrypt(secret.normalize('NFKC'), salt, KEYLEN, { N, r, p, maxmem: 256 * N * r });
  return `s1$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 's1') return false;
  const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  if (!Number.isInteger(N) || N < 2 || N > 2 ** 20 || r !== 8 || p !== 1) return false;
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (expected.length !== KEYLEN) return false;
  const key = await scrypt(secret.normalize('NFKC'), salt, KEYLEN, { N, r, p, maxmem: 256 * N * r });
  return timingSafeEqual(key, expected);
}

// ---------- user shape ----------

function parseArr<T extends string>(json: string, list: readonly T[]): T[] {
  try {
    const a = JSON.parse(json);
    return Array.isArray(a) ? a.filter((x): x is T => (list as readonly string[]).includes(x)) : [];
  } catch { return []; }
}

export function toPublicUser(u: UserRow): PublicUser {
  return {
    id: u.id,
    handle: u.handle,
    displayName: u.display_name,
    instruments: parseArr(u.instruments, INSTRUMENTS),
    genres: parseArr(u.genres, GENRES),
    skill: (u.skill as PublicUser['skill']) ?? null,
    region: u.show_region ? ((u.region as PublicUser['region']) ?? null) : null,
    bio: u.bio,
    influences: u.influences,
    lookingForBand: !!u.looking_for_band,
    equipment: u.equipment,
    availability: u.availability,
    createdAt: u.created_at,
  };
}

export function toSelfUser(u: UserRow): SelfUser {
  return {
    ...toPublicUser(u),
    region: (u.region as SelfUser['region']) ?? null, // owner always sees their own region
    privacy: { showRegion: !!u.show_region, discoverable: !!u.discoverable },
    guest: !!u.is_guest,
  };
}

export const USER_COLS = 'id, handle, display_name, pw_hash, instruments, genres, skill, region, bio, influences, looking_for_band, equipment, availability, show_region, discoverable, created_at, is_guest';

// ---------- sessions ----------

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export class Auth {
  private app: AppCtx;
  private dummyHash: Promise<string>;

  constructor(app: AppCtx) {
    this.app = app;
    // Used to equalize timing for unknown handles.
    this.dummyHash = hashSecret(randomBytes(16).toString('hex'), app.config.scryptN);
  }

  userById(id: string): UserRow | undefined {
    return this.app.db.get<UserRow>(`SELECT ${USER_COLS} FROM users WHERE id = ?`, id);
  }

  userByHandle(handle: string): UserRow | undefined {
    return this.app.db.get<UserRow>(`SELECT ${USER_COLS} FROM users WHERE handle = ?`, handle);
  }

  sessionUser(req: IncomingMessage): UserRow | null {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token || token.length > 128) return null;
    const row = this.app.db.get<UserRow>(
      `SELECT ${USER_COLS.split(', ').map((c) => 'u.' + c).join(', ')} FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      sha256(token), Date.now(),
    );
    return row ?? null;
  }

  private startSession(res: ServerResponse, userId: string, ttl = SESSION_TTL_MS) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const db = this.app.db;
    db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', sha256(token), userId, now, now + ttl);
    db.run('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?', userId, now);
    db.run(
      `DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN
       (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)`,
      userId, userId, MAX_SESSIONS_PER_USER,
    );
    res.appendHeader('set-cookie', this.cookie(token, ttl / 1000));
  }

  private cookie(value: string, maxAgeSec: number): string {
    const parts = [`${SESSION_COOKIE}=${value}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAgeSec}`];
    if (maxAgeSec > 0) parts.push(`Expires=${new Date(Date.now() + maxAgeSec * 1000).toUTCString()}`);
    else parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    if (this.app.config.cookieSecure) parts.push('Secure');
    return parts.join('; ');
  }

  private clearCookie(res: ServerResponse) {
    res.appendHeader('set-cookie', this.cookie('', 0));
  }

  sweepSessions() {
    this.app.db.run('DELETE FROM sessions WHERE expires_at <= ?', Date.now());
    // Guests are throwaway identities: remove them (and their history) once their session window is over.
    this.app.db.run('DELETE FROM users WHERE is_guest = 1 AND created_at <= ?', Date.now() - GUEST_TTL_MS - 3600_000);
  }

  private authLimit(ctx: Ctx) {
    if (!this.app.limiter.take('auth:' + ctx.ip, this.app.config.rates.auth)) {
      throw new HttpError(429, 'rate_limited', 'Too many attempts, try again in a minute');
    }
  }

  routes(r: Router, onUserDeleted: (userId: string) => void) {
    const db = this.app.db;
    const N = this.app.config.scryptN;

    r.public('GET', '/api/me', (ctx) => ({ user: ctx.user ? toSelfUser(ctx.user) : null }));

    r.public('POST', '/api/auth/register', async (ctx) => {
      this.authLimit(ctx);
      const b = v.body(ctx.body);
      const handle = v.handle(b.handle);
      const displayName = v.text(b.displayName ?? handle, 'displayName', LIMITS.displayName);
      const pw = v.password(b.password);
      if (RESERVED_HANDLES.has(handle)) throw new HttpError(409, 'handle_taken', 'That handle is not available');
      if (pw.toLowerCase().includes(handle)) v.bad('Password must not contain your handle', 'weak_password');
      if (this.userByHandle(handle)) throw new HttpError(409, 'handle_taken', 'That handle is not available');
      const hash = await hashSecret(pw, N);
      const id = newId();
      try {
        db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, handle, displayName, hash, Date.now());
      } catch (e) {
        if (String(e).includes('UNIQUE')) throw new HttpError(409, 'handle_taken', 'That handle is not available');
        throw e;
      }
      this.startSession(ctx.res, id);
      ctx.status = 201;
      return { user: toSelfUser(this.userById(id)!) };
    });

    // One-click join: a named guest identity with a 24 h session. Guests can join rooms (by invite or
    // public listing) but cannot create rooms, appear in discovery, or use social features.
    r.public('POST', '/api/auth/guest', async (ctx) => {
      this.authLimit(ctx);
      if (ctx.user) return { user: toSelfUser(ctx.user) };
      const b = v.body(ctx.body);
      const displayName = v.text(typeof b.displayName === 'string' && b.displayName.trim() ? b.displayName : 'Guest musician', 'displayName', LIMITS.displayName);
      const id = newId();
      const handle = 'guest_' + randomBytes(6).toString('hex');
      db.run('INSERT INTO users (id, handle, display_name, pw_hash, discoverable, show_region, is_guest, created_at) VALUES (?, ?, ?, ?, 0, 0, 1, ?)', id, handle, displayName, '!guest', Date.now());
      this.startSession(ctx.res, id, GUEST_TTL_MS);
      ctx.status = 201;
      return { user: toSelfUser(this.userById(id)!) };
    });

    r.public('POST', '/api/auth/login', async (ctx) => {
      this.authLimit(ctx);
      const b = v.body(ctx.body);
      if (typeof b.handle !== 'string' || typeof b.password !== 'string' || b.password.length > LIMITS.password.max) {
        v.bad('handle and password are required');
      }
      const user = this.userByHandle(b.handle.trim().toLowerCase().slice(0, 64));
      const ok = await verifySecret(b.password, user ? user.pw_hash : await this.dummyHash);
      if (!user || !ok) throw new HttpError(401, 'invalid_credentials', 'Wrong handle or password');
      this.startSession(ctx.res, user.id);
      return { user: toSelfUser(user) };
    });

    r.public('POST', '/api/auth/logout', (ctx) => {
      const token = parseCookies(ctx.req.headers.cookie)[SESSION_COOKIE];
      if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
      this.clearCookie(ctx.res);
      return undefined;
    });

    r.authed('PATCH', '/api/me', (ctx) => {
      noGuest(ctx);
      const b = v.body(ctx.body);
      const sets: string[] = [];
      const vals: (string | number | null)[] = [];
      const set = (col: string, val: string | number | null | undefined) => {
        if (val === undefined) return;
        sets.push(`${col} = ?`);
        vals.push(val);
      };
      set('display_name', v.optText(b.displayName, 'displayName', LIMITS.displayName));
      if (b.instruments !== undefined) set('instruments', JSON.stringify(v.enumArray(b.instruments, INSTRUMENTS, 'instruments', INSTRUMENTS.length)));
      if (b.genres !== undefined) set('genres', JSON.stringify(v.enumArray(b.genres, GENRES, 'genres', GENRES.length)));
      set('skill', v.optNullableOneOf(b.skill, SKILLS, 'skill'));
      set('region', v.optNullableOneOf(b.region, REGIONS, 'region'));
      set('bio', v.optText(b.bio, 'bio', { max: LIMITS.bio.max, multiline: true }));
      set('influences', v.optText(b.influences, 'influences', { max: 300, multiline: true }));
      set('equipment', v.optText(b.equipment, 'equipment', { max: 300, multiline: true }));
      set('availability', v.optText(b.availability, 'availability', { max: 120 }));
      if (b.lookingForBand !== undefined) set('looking_for_band', v.bool(b.lookingForBand, 'lookingForBand') ? 1 : 0);
      if (b.privacy !== undefined) {
        if (!v.isObj(b.privacy)) v.bad('privacy must be an object');
        if (b.privacy.showRegion !== undefined) set('show_region', v.bool(b.privacy.showRegion, 'privacy.showRegion') ? 1 : 0);
        if (b.privacy.discoverable !== undefined) set('discoverable', v.bool(b.privacy.discoverable, 'privacy.discoverable') ? 1 : 0);
      }
      if (sets.length) db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...vals, ctx.user.id);
      return { user: toSelfUser(this.userById(ctx.user.id)!) };
    });

    r.authed('POST', '/api/me/delete', async (ctx: AuthedCtx) => {
      this.authLimit(ctx);
      const b = v.body(ctx.body);
      if (typeof b.password !== 'string' || b.password.length > LIMITS.password.max) v.bad('password is required');
      if (!(await verifySecret(b.password, ctx.user.pw_hash))) throw new HttpError(403, 'invalid_credentials', 'Wrong password');
      const uid = ctx.user.id;
      db.tx(() => {
        // Reports filed *about* this user are kept for moderators; their own reports lose the reporter link (FK SET NULL).
        db.run('UPDATE reports SET reporter_id = NULL WHERE reporter_id = ?', uid);
        db.run("UPDATE rooms SET creator_name = 'Deleted user' WHERE creator_id = ?", uid); // creator_id is SET NULL by FK
        db.run('DELETE FROM users WHERE id = ?', uid); // cascades: sessions, friend_requests, blocks, bands owned, band_members, history, room_bans
      });
      onUserDeleted(uid);
      this.clearCookie(ctx.res);
      return undefined;
    });

    r.public('GET', '/api/users/:handle', (ctx) => {
      const h = ctx.params.handle.toLowerCase();
      const u = LIMITS.handle.re.test(h) ? this.userByHandle(h) : undefined;
      const viewer = ctx.user;
      const isSelf = !!viewer && !!u && viewer.id === u.id;
      const hidden = !u || (!isSelf && (!u.discoverable ||
        (viewer && db.get('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?', u.id, viewer.id))));
      if (hidden) throw new HttpError(404, 'not_found', 'User not found');
      return { user: toPublicUser(u!) };
    });
  }
}
