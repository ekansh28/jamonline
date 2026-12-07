import { GENRES, INSTRUMENTS, LIMITS, REGIONS } from '@jam/protocol';
import { toPublicUser, toSelfUser } from './users.ts';
import { b64url, hashIterations, hashSecret, hex, newId, randomBytes, sha256Hex, verifySecret } from './crypto.ts';
import { Db, USER_COLS, type UserRow } from './db.ts';
import { log, type Env } from './env.ts';
import { HttpError, parseCookies, type AuthedCtx, type Ctx, type Router } from './http.ts';
import { limit } from './ratelimit.ts';
import * as v from './validate.ts';

export const SESSION_COOKIE = 'jo_sid';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
/** No-login profiles: a year-long session on this browser. The profile is removed once it has no session left. */
export const GUEST_TTL_MS = 365 * 24 * 3600 * 1000;
const MAX_SESSIONS_PER_USER = 20;
const RESERVED_HANDLES = new Set(['admin', 'root', 'system', 'moderator', 'jamonline', 'support', 'staff', 'api']);
const SKILLS = ['beginner', 'intermediate', 'advanced', 'pro'] as const;

const PREFIXED_COLS = USER_COLS.split(', ').map((c) => 'u.' + c).join(', ');

export function userById(db: Db, id: string) {
  return db.get<UserRow>(`SELECT ${USER_COLS} FROM users WHERE id = ?`, id);
}

export function userByHandle(db: Db, handle: string) {
  return db.get<UserRow>(`SELECT ${USER_COLS} FROM users WHERE handle = ?`, handle);
}

/** Per-instance memo of recent session lookups: token hash → user, reused only by GET requests. */
const sessionMemo = new Map<string, { user: UserRow; until: number }>();

/** `cacheMs` > 0 lets a GET reuse a lookup this instance made in the last `cacheMs`; any other request
 *  asks the Store and refreshes the memo, so writes (and reads right after your own writes) stay exact. */
export async function sessionUser(db: Db, req: Request, cacheMs = 0, reuseOnWrite = false): Promise<UserRow | null> {
  const token = parseCookies(req.headers.get('cookie'))[SESSION_COOKIE];
  if (!token || token.length > 128) return null;
  const hash = await sha256Hex(token);
  const now = Date.now();
  const read = req.method === 'GET' || req.method === 'HEAD';
  const reuse = cacheMs > 0 && (read || reuseOnWrite);
  if (reuse) {
    const hit = sessionMemo.get(hash);
    if (hit && hit.until > now) return hit.user;
  }
  const row = await db.get<UserRow>(
    `SELECT ${PREFIXED_COLS} FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`,
    hash, now,
  );
  // Only reads (and writes that leave the user alone) fill the memo. Any other write may change the user
  // (name, handle, deletion), so it clears the memo and the next request asks the Store again.
  if (!reuse || !row) sessionMemo.delete(hash);
  else {
    if (sessionMemo.size > 5000) sessionMemo.clear();
    sessionMemo.set(hash, { user: row, until: now + cacheMs });
  }
  return row ?? null;
}

/** Forget a session in this instance (logout, account changes). Other instances expire it within the cache time. */
export function forgetSession(tokenHash: string) { sessionMemo.delete(tokenHash); }
function forgetUser(userId: string) { for (const [h, e] of sessionMemo) if (e.user.id === userId) sessionMemo.delete(h); }

function cookie(value: string, maxAgeSec: number, secure: boolean): string {
  const parts = [`${SESSION_COOKIE}=${value}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAgeSec}`];
  if (maxAgeSec > 0) parts.push(`Expires=${new Date(Date.now() + maxAgeSec * 1000).toUTCString()}`);
  else parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

const isHttps = (ctx: Ctx) => ctx.url.protocol === 'https:';

async function startSession(ctx: Ctx, db: Db, userId: string, ttl = SESSION_TTL_MS) {
  const token = b64url(randomBytes(32));
  const now = Date.now();
  await db.batch([
    db.prep('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', await sha256Hex(token), userId, now, now + ttl),
    db.prep('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?', userId, now),
    db.prep(
      `DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN
       (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)`,
      userId, userId, MAX_SESSIONS_PER_USER,
    ),
  ]);
  ctx.headers.append('set-cookie', cookie(token, ttl / 1000, isHttps(ctx)));
}

function clearCookie(ctx: Ctx) {
  ctx.headers.append('set-cookie', cookie('', 0, isHttps(ctx)));
}

/** Expired sessions, and no-login profiles left without a session (and, by cascade, their data), are removed by the cron. */
export async function sweepSessions(db: Db) {
  const now = Date.now();
  await db.batch([
    db.prep('DELETE FROM sessions WHERE expires_at <= ?', now),
    db.prep('DELETE FROM users WHERE is_guest = 1 AND created_at <= ? AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id)', now - 3600_000),
  ]);
}

let dummyHash: Promise<string> | null = null;

async function authLimit(ctx: Ctx) {
  if (!(await limit(ctx.env, 'auth', ctx.ip))) throw new HttpError(429, 'rate_limited', 'Too many attempts, try again in a minute');
}

/** Called after an account is deleted, to close the user's live sockets. */
export type OnUserDeleted = (env: Env, userId: string, roomIds: string[]) => Promise<void>;

export function authRoutes(r: Router, onUserDeleted: OnUserDeleted) {
  r.public('GET', '/api/me', (ctx) => ({ user: ctx.user ? toSelfUser(ctx.user) : null }));

  r.public('POST', '/api/auth/register', async (ctx) => {
    await authLimit(ctx);
    const db = new Db(ctx.env.DB);
    const b = v.body(ctx.body);
    const handle = v.handle(b.handle);
    const displayName = v.text(b.displayName ?? handle, 'displayName', LIMITS.displayName);
    const pw = v.password(b.password);
    if (RESERVED_HANDLES.has(handle)) throw new HttpError(409, 'handle_taken', 'That handle is not available');
    if (pw.toLowerCase().includes(handle)) v.bad('Password must not contain your handle', 'weak_password');
    if (await userByHandle(db, handle)) throw new HttpError(409, 'handle_taken', 'That handle is not available');
    const hash = await hashSecret(pw, ctx.cfg.pbkdf2Iterations);
    const id = newId();
    try {
      await db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, handle, displayName, hash, Date.now());
    } catch (e) {
      if (String(e).includes('UNIQUE')) throw new HttpError(409, 'handle_taken', 'That handle is not available');
      throw e;
    }
    await startSession(ctx, db, id);
    ctx.status = 201;
    return { user: toSelfUser((await userById(db, id))!) };
  });

  // No login needed: a name is enough. This creates a profile tied to this browser (year-long session cookie)
  // with the same rights as an account. It can later be kept as an account with POST /api/auth/claim.
  r.public('POST', '/api/auth/guest', async (ctx) => {
    await authLimit(ctx);
    if (ctx.user) return { user: toSelfUser(ctx.user) };
    const db = new Db(ctx.env.DB);
    const b = v.body(ctx.body);
    const displayName = v.text(typeof b.displayName === 'string' && b.displayName.trim() ? b.displayName : 'Guest musician', 'displayName', LIMITS.displayName);
    const id = newId();
    const handle = 'guest_' + hex(randomBytes(6));
    await db.run('INSERT INTO users (id, handle, display_name, pw_hash, discoverable, show_region, is_guest, created_at) VALUES (?, ?, ?, ?, 0, 0, 1, ?)', id, handle, displayName, '!guest', Date.now());
    await startSession(ctx, db, id, GUEST_TTL_MS);
    ctx.status = 201;
    return { user: toSelfUser((await userById(db, id))!) };
  });

  // Turn this browser's no-login profile into an account (username + password), keeping everything.
  r.authed('POST', '/api/auth/claim', async (ctx) => {
    await authLimit(ctx);
    if (!ctx.user.is_guest) throw new HttpError(409, 'already_account', 'This profile already has a password');
    const db = new Db(ctx.env.DB);
    const b = v.body(ctx.body);
    const handle = v.handle(b.handle);
    const pw = v.password(b.password);
    if (RESERVED_HANDLES.has(handle) || handle.startsWith('guest_')) throw new HttpError(409, 'handle_taken', 'That handle is not available');
    if (pw.toLowerCase().includes(handle)) v.bad('Password must not contain your handle', 'weak_password');
    if (await userByHandle(db, handle)) throw new HttpError(409, 'handle_taken', 'That handle is not available');
    const hash = await hashSecret(pw, ctx.cfg.pbkdf2Iterations);
    try {
      await db.run('UPDATE users SET handle = ?, pw_hash = ?, is_guest = 0 WHERE id = ?', handle, hash, ctx.user.id);
    } catch (e) {
      if (String(e).includes('UNIQUE')) throw new HttpError(409, 'handle_taken', 'That handle is not available');
      throw e;
    }
    // Replace the year-long browser session with a normal account session.
    const token = parseCookies(ctx.request.headers.get('cookie'))[SESSION_COOKIE];
    if (token) { const h = await sha256Hex(token); forgetSession(h); await db.run('DELETE FROM sessions WHERE token_hash = ?', h); }
    await startSession(ctx, db, ctx.user.id);
    return { user: toSelfUser((await userById(db, ctx.user.id))!) };
  });

  r.public('POST', '/api/auth/login', async (ctx) => {
    await authLimit(ctx);
    const db = new Db(ctx.env.DB);
    const b = v.body(ctx.body);
    if (typeof b.handle !== 'string' || typeof b.password !== 'string' || b.password.length > LIMITS.password.max) {
      v.bad('handle and password are required');
    }
    const user = await userByHandle(db, b.handle.trim().toLowerCase().slice(0, 64));
    // Equalize timing for unknown handles.
    dummyHash ??= hashSecret(newId(16), ctx.cfg.pbkdf2Iterations);
    const ok = await verifySecret(b.password, user ? user.pw_hash : await dummyHash);
    if (!user || !ok) throw new HttpError(401, 'invalid_credentials', 'Wrong handle or password');
    // PBKDF2_ITERATIONS changed since this hash was made: re-hash with the current setting.
    if (hashIterations(user.pw_hash) !== ctx.cfg.pbkdf2Iterations) {
      const fresh = await hashSecret(b.password, ctx.cfg.pbkdf2Iterations);
      ctx.exec.waitUntil(db.run('UPDATE users SET pw_hash = ? WHERE id = ?', fresh, user.id).catch(() => {}));
    }
    await startSession(ctx, db, user.id);
    return { user: toSelfUser(user) };
  });

  r.public('POST', '/api/auth/logout', async (ctx) => {
    const token = parseCookies(ctx.request.headers.get('cookie'))[SESSION_COOKIE];
    if (token) { const h = await sha256Hex(token); forgetSession(h); await new Db(ctx.env.DB).run('DELETE FROM sessions WHERE token_hash = ?', h); }
    clearCookie(ctx);
    return undefined;
  });

  r.authed('PATCH', '/api/me', async (ctx) => {
    const db = new Db(ctx.env.DB);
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
    if (sets.length) await db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...vals, ctx.user.id);
    return { user: toSelfUser((await userById(db, ctx.user.id))!) };
  });

  r.authed('POST', '/api/me/delete', async (ctx: AuthedCtx) => {
    await authLimit(ctx);
    const db = new Db(ctx.env.DB);
    const b = v.body(ctx.body);
    // A no-login profile has no password; owning the browser session is the proof.
    if (!ctx.user.is_guest) {
      if (typeof b.password !== 'string' || b.password.length > LIMITS.password.max) v.bad('password is required');
      if (!(await verifySecret(b.password, ctx.user.pw_hash))) throw new HttpError(403, 'invalid_credentials', 'Wrong password');
    }
    const uid = ctx.user.id;
    // Rooms the user is connected to right now (history rows disappear with the account).
    const live = (await db.all<{ room_id: string }>('SELECT DISTINCT room_id FROM history WHERE user_id = ? AND left_at IS NULL', uid)).map((r) => r.room_id);
    await db.batch([
      // Reports filed *about* this user are kept for moderators; their own reports lose the reporter link.
      db.prep('UPDATE reports SET reporter_id = NULL WHERE reporter_id = ?', uid),
      db.prep("UPDATE rooms SET creator_name = 'Deleted user' WHERE creator_id = ?", uid), // creator_id is SET NULL by FK
      db.prep('DELETE FROM users WHERE id = ?', uid), // cascades: sessions, friend_requests, blocks, bands owned, band_members, history, room_bans
    ]);
    forgetUser(uid);
    await onUserDeleted(ctx.env, uid, live);
    log(ctx.env, { msg: 'account_deleted' });
    clearCookie(ctx);
    return undefined;
  });

  r.public('GET', '/api/users/:handle', async (ctx) => {
    const db = new Db(ctx.env.DB);
    const h = ctx.params.handle.toLowerCase();
    const u = LIMITS.handle.re.test(h) ? await userByHandle(db, h) : undefined;
    const viewer = ctx.user;
    const isSelf = !!viewer && !!u && viewer.id === u.id;
    const hidden = !u || (!isSelf && (!u.discoverable ||
      (viewer && await db.get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', u.id, viewer.id))));
    if (hidden) throw new HttpError(404, 'not_found', 'User not found');
    return { user: toPublicUser(u!) };
  });
}

