// Room Durable Object: one instance per room (idFromName(roomId)). Owns the live session: peers, roles,
// colors, chat ring, room state, moderation (per-room bans), host handover, reconnect grace, single-use
// tickets, signaling relay and flood limits. Uses the WebSocket Hibernation API, so an idle room costs
// nothing while sockets stay open; everything needed after a wake-up is in socket attachments or storage.
import { DurableObject } from 'cloudflare:workers';
import {
  INSTRUMENTS, LIMITS,
  type ChatLine, type Peer, type Role, type RoomState, type ServerMsg, type SessionMode, type SignalData,
} from '@jam/protocol';
import { newId } from './crypto.ts';
import { ensureDb } from './store.ts';
import { Db, ROOM_COLS, type RoomRow, type UserRow } from './db.ts';
import { config, log, type Env } from './env.ts';
import { RateLimiter } from './ratelimit.ts';
import type { TicketPayload } from './tickets.ts';
import { TS_DENOMS, isObj, sanitize } from './validate.ts';
import { assignFeed, type FeedCaps } from './feed.ts';

/** Restrained accent palette for channel strips, assigned by join order. */
export const PEER_COLORS = ['#6f9bd1', '#d18f6f', '#7fb38a', '#b08fd1', '#cdb46a', '#6fbfb8', '#d17f9e', '#9aa3b5'];
export const CHAT_HISTORY = 50;
const MAX_SDP = 32 * 1024;
const MAX_MESSAGE = 64 * 1024;

export const isMusicianRole = (r: Role) => r !== 'spectator';



/** Per-socket state, kept in the socket's attachment so it survives hibernation. */
interface Attachment { peer: Peer; joinSeq: number; caps?: FeedCaps; detached?: boolean }
interface Conn { ws: WebSocket; att: Attachment }
interface StoredChat { line: ChatLine; userId: string }
interface LinkStats { rttMs: number; jitterMs: number; lossPct: number; relayed: boolean; at: number }
interface Meta { roomId: string; capacity: number }
interface Reservation { role: Role; until: number }

export type AdmitResult = { ok: true; role: Role } | { ok: false; status: number; code: string; message: string };
export interface AdmitRequest {
  roomId: string;
  userId: string;
  asSpectator: boolean;
  /** password / invite verdict computed by the Worker; null = allowed */
  access: { status: number; code: string; message: string } | null;
  /** The room's row, already loaded by the Worker, so a fresh room object needs no Store lookup. */
  room?: RoomRow;
  /** The room's bans, loaded in the same Store trip as `room`. */
  bans?: string[];
  /** Who is joining, so the socket that follows needs no Store lookup before its welcome. */
  joiner?: Joiner;
}
export interface Joiner { id: string; display_name: string; instruments: string; blocked: string[] }
/** How long an admitted joiner's details stay usable for their socket. */
const JOINER_TTL_MS = 60_000;

class MsgError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

function finite(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
}

/** Rebuild signal payloads from known fields only; anything else is dropped. */
function sanitizeSignal(d: unknown): SignalData {
  if (!isObj(d)) throw new MsgError('bad_signal', 'Invalid signal');
  if (d.kind === 'offer' || d.kind === 'answer') {
    if (typeof d.sdp !== 'string' || d.sdp.length > MAX_SDP) throw new MsgError('bad_signal', 'Invalid sdp');
    if (d.transport !== 'track' && d.transport !== 'codec') throw new MsgError('bad_signal', 'Invalid transport');
    return { kind: d.kind, sdp: d.sdp, transport: d.transport };
  }
  if (d.kind === 'candidate') {
    if (d.candidate === null) return { kind: 'candidate', candidate: null };
    const c = d.candidate;
    if (!isObj(c) || typeof c.candidate !== 'string' || c.candidate.length > 2048) throw new MsgError('bad_signal', 'Invalid candidate');
    const out: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } = { candidate: c.candidate };
    if (c.sdpMid !== undefined) {
      if (c.sdpMid !== null && (typeof c.sdpMid !== 'string' || c.sdpMid.length > 64)) throw new MsgError('bad_signal', 'Invalid sdpMid');
      out.sdpMid = c.sdpMid;
    }
    if (c.sdpMLineIndex !== undefined) {
      if (c.sdpMLineIndex !== null && (typeof c.sdpMLineIndex !== 'number' || !Number.isInteger(c.sdpMLineIndex) || c.sdpMLineIndex < 0 || c.sdpMLineIndex > 64)) {
        throw new MsgError('bad_signal', 'Invalid sdpMLineIndex');
      }
      out.sdpMLineIndex = c.sdpMLineIndex;
    }
    return { kind: 'candidate', candidate: out };
  }
  if (d.kind === 'restart') return { kind: 'restart' };
  throw new MsgError('bad_signal', 'Unknown signal kind');
}

function send(ws: WebSocket, msg: ServerMsg | string) {
  try { ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); } catch { /* socket closing */ }
}

function closeWs(ws: WebSocket, code: number, reason: string) {
  try { ws.close(code, reason); } catch { /* already closed */ }
}

export class Room extends DurableObject<Env> {
  private db: Db;
  private meta: Meta | null = null;
  private state: RoomState | null = null;
  private peers = new Map<string, Conn>();
  private chat: StoredChat[] = [];
  private bans = new Set<string>();
  private joiners = new Map<string, { joiner: Joiner; until: number }>();
  private historyChain: Promise<void> = Promise.resolve();
  private reservations = new Map<string, Reservation>();
  private nonces = new Map<string, number>(); // consumed ticket nonce -> exp
  private seq = 0;
  /** latest network stats per directed pair "fromPeer>toPeer" (in memory; for network-aware matchmaking) */
  private stats = new Map<string, LinkStats>();
  private limiter = new RateLimiter();
  private lastMirror = '';
  /** Serializes every event (RPC, connect, message, close) so D1 awaits never interleave handlers. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ensureDb(env);
    this.db = new Db(env.DB);
    // Lets clients keep a socket warm without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    void ctx.blockConcurrencyWhile(async () => {
      const got = await ctx.storage.get<unknown>(['meta', 'state', 'chat', 'bans', 'res', 'nonces', 'seq']);
      this.meta = (got.get('meta') as Meta | undefined) ?? null;
      this.state = (got.get('state') as RoomState | undefined) ?? null;
      this.chat = (got.get('chat') as StoredChat[] | undefined) ?? [];
      this.bans = new Set((got.get('bans') as string[] | undefined) ?? []);
      this.reservations = new Map(Object.entries((got.get('res') as Record<string, Reservation> | undefined) ?? {}));
      this.nonces = new Map(Object.entries((got.get('nonces') as Record<string, number> | undefined) ?? {}));
      this.seq = (got.get('seq') as number | undefined) ?? 0;
      // Woken from hibernation: rebuild the peer table from the sockets that are still open.
      for (const ws of ctx.getWebSockets()) {
        const att = ws.deserializeAttachment() as Attachment | null;
        if (att && !att.detached) this.peers.set(att.peer.id, { ws, att });
      }
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => {});
    return p;
  }

  private get cfg() { return config(this.env); }

  // ---------- persistence ----------

  /** Loads the room's D1 row on first use. Returns false if the room does not exist. */
  private async ensure(roomId: string, known?: RoomRow, knownBans?: string[]): Promise<boolean> {
    if (this.meta && this.state) return true;
    const row = known?.id === roomId ? known : await this.db.get<RoomRow>(`SELECT ${ROOM_COLS} FROM rooms WHERE id = ?`, roomId);
    if (!row) return false;
    this.meta = { roomId, capacity: row.capacity };
    this.state = {
      id: roomId,
      name: row.name,
      mode: row.mode as SessionMode,
      locked: !!row.locked,
      bpm: row.bpm,
      timeSig: [row.ts_num, row.ts_den],
      intervalBars: row.interval_bars,
      metronome: { running: false, startAt: 0 },
      recording: { active: false, by: null, startAt: 0 },
    };
    const bans = known?.id === roomId && knownBans
      ? knownBans
      : (await this.db.all<{ user_id: string }>('SELECT user_id FROM room_bans WHERE room_id = ?', roomId)).map((b) => b.user_id);
    for (const b of bans) this.bans.add(b);
    await this.ctx.storage.put({ meta: this.meta, state: this.state, bans: [...this.bans] });
    return true;
  }

  private saveState() { return this.ctx.storage.put('state', this.state); }
  private saveReservations() { return this.ctx.storage.put('res', Object.fromEntries(this.reservations)); }

  private setAttachment(c: Conn) {
    try { c.ws.serializeAttachment(c.att); } catch { /* closed */ }
  }

  /** Coalesces listing updates: the first change arms an alarm, later changes in the window ride along. */
  private async scheduleMirror() {
    const delay = this.cfg.mirrorDelayMs;
    if (delay <= 0) return this.mirror();
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + delay);
  }

  override alarm(): Promise<void> {
    return this.serial(async () => {
      if (!this.meta) {
        const got = await this.ctx.storage.get<Meta>('meta');
        if (!got) return;
        this.meta = got;
      }
      await this.mirror(); // skipped when nothing the listing shows has changed
    });
  }

  /** Writes what the room listing needs (occupancy, live host, musicians' instruments) to D1. */
  private async mirror(force = false) {
    if (!this.meta) return;
    let host: string | null = null;
    const instruments = new Set<string>();
    for (const c of this.peers.values()) {
      if (c.att.peer.role === 'host') host = c.att.peer.name;
      if (isMusicianRole(c.att.peer.role) && c.att.peer.instrument) instruments.add(c.att.peer.instrument);
    }
    const key = JSON.stringify([this.peers.size, host, [...instruments].sort()]);
    if (!force && key === this.lastMirror) return;
    this.lastMirror = key;
    try {
      await this.db.run('UPDATE rooms SET occupancy = ?, live_host = ?, live_instruments = ?, last_active_at = ? WHERE id = ?',
        this.peers.size, host, JSON.stringify([...instruments].sort()), Date.now(), this.meta.roomId);
    } catch (e) {
      this.lastMirror = '';
      log(this.env, { level: 'error', msg: 'mirror_failed', err: String(e) });
    }
  }

  // ---------- helpers ----------

  private host(): Conn | undefined {
    for (const c of this.peers.values()) if (c.att.peer.role === 'host') return c;
    return undefined;
  }

  private musicianCount(): number {
    let n = 0;
    for (const c of this.peers.values()) if (isMusicianRole(c.att.peer.role)) n++;
    return n;
  }

  private musicianCap(): number {
    return Math.min(LIMITS.meshMusicians, this.meta!.capacity);
  }

  private peerByUser(userId: string): Conn | undefined {
    for (const c of this.peers.values()) if (c.att.peer.userId === userId) return c;
    return undefined;
  }

  private validReservation(userId: string): Reservation | undefined {
    const r = this.reservations.get(userId);
    if (r && r.until > Date.now()) return r;
    if (r) this.reservations.delete(userId);
    return undefined;
  }

  private broadcast(msg: ServerMsg, exceptPeerId?: string) {
    const data = JSON.stringify(msg);
    for (const c of this.peers.values()) if (c.att.peer.id !== exceptPeerId) send(c.ws, data);
  }

  private pickColor(): string {
    const used = new Set([...this.peers.values()].map((c) => c.att.peer.color));
    return PEER_COLORS.find((c) => !used.has(c)) ?? PEER_COLORS[this.seq % PEER_COLORS.length];
  }

  private dropStats(peerId: string) {
    for (const k of this.stats.keys()) {
      const [a, b] = k.split('>');
      if (a === peerId || b === peerId) this.stats.delete(k);
    }
  }

  // ---------- RPC (called by the Worker) ----------

  /** Decides whether `userId` may enter and with which role (before a ticket is issued). */
  admit(req: AdmitRequest): Promise<AdmitResult> {
    return this.serial(async () => {
      if (!(await this.ensure(req.roomId, req.room, req.bans))) return { ok: false, status: 404, code: 'not_found', message: 'Room not found' };
      if (this.bans.has(req.userId)) return { ok: false, status: 403, code: 'banned', message: 'You were removed from this room' };
      if (req.joiner?.id === req.userId) {
        const now = Date.now();
        for (const [k, j] of this.joiners) if (j.until <= now) this.joiners.delete(k);
        this.joiners.set(req.userId, { joiner: req.joiner, until: now + JOINER_TTL_MS });
      }
      const existing = this.peerByUser(req.userId);
      const reservation = this.validReservation(req.userId);
      if (existing) return { ok: true, role: existing.att.peer.role };
      if (reservation) return { ok: true, role: reservation.role };
      if (req.access) return { ok: false, ...req.access };
      if (this.peers.size >= this.meta!.capacity) return { ok: false, status: 403, code: 'room_full', message: 'This room is full' };
      if (req.asSpectator) return { ok: true, role: 'spectator' };
      if (this.state!.locked) return { ok: false, status: 403, code: 'room_locked', message: 'This room is locked; you can join as a spectator' };
      return { ok: true, role: this.musicianCount() >= this.musicianCap() ? 'spectator' : 'musician' };
    });
  }

  /** Current role of a user in the room, or null. */
  roleOf(roomId: string, userId: string): Promise<Role | null> {
    return this.serial(async () => {
      if (!(await this.ensure(roomId))) return null;
      return this.peerByUser(userId)?.att.peer.role ?? null;
    });
  }

  /** Close every socket a user has open (account deletion). */
  disconnectUser(roomId: string, userId: string): Promise<number> {
    return this.serial(async () => {
      if (!(await this.ensure(roomId))) return 0;
      let n = 0;
      for (const c of [...this.peers.values()]) {
        if (c.att.peer.userId !== userId) continue;
        send(c.ws, { t: 'error', code: 'account_deleted', message: 'Account deleted' });
        await this.detach(c, false);
        this.reservations.delete(userId);
        closeWs(c.ws, 4002, 'account_deleted');
        n++;
      }
      await this.saveReservations();
      return n;
    });
  }

  /** Reconcile the D1 mirror with the sockets actually open (cron; e.g. after a deploy dropped sockets). */
  sync(roomId: string): Promise<number> {
    return this.serial(async () => {
      if (!(await this.ensure(roomId))) return 0;
      const open = new Set<string>();
      for (const ws of this.ctx.getWebSockets()) {
        const att = ws.deserializeAttachment() as Attachment | null;
        if (att && !att.detached) open.add(att.peer.id);
      }
      for (const [id, c] of [...this.peers]) if (!open.has(id)) await this.detach(c, true);
      const now = Date.now();
      for (const [n, exp] of this.nonces) if (exp <= now) this.nonces.delete(n);
      for (const [u, r] of this.reservations) if (r.until <= now) this.reservations.delete(u);
      await this.ctx.storage.put({ nonces: Object.fromEntries(this.nonces), res: Object.fromEntries(this.reservations) });
      await this.mirror(true);
      return this.peers.size;
    });
  }

  // ---------- WebSocket connect ----------

  /** The Worker forwards the upgrade request here with the verified ticket payload in x-jo-ticket. */
  override async fetch(request: Request): Promise<Response> {
    let t: TicketPayload;
    try { t = JSON.parse(request.headers.get('x-jo-ticket') ?? ''); } catch { return new Response(null, { status: 401 }); }
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response(null, { status: 426 });
    return this.serial(async () => {
      // single use: remember consumed nonces until the ticket would have expired anyway
      const now = Date.now();
      if (this.nonces.has(t.nonce)) return new Response(null, { status: 401 });
      for (const [n, exp] of this.nonces) if (exp <= now) this.nonces.delete(n);
      this.nonces.set(t.nonce, t.exp);
      await this.ctx.storage.put('nonces', Object.fromEntries(this.nonces));

      const capsParam = new URL(request.url).searchParams.get('caps') ?? '';
      const caps: FeedCaps = { decode: capsParam.includes('d'), encode: capsParam.includes('e') };
      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1]];
      this.ctx.acceptWebSocket(server);
      await this.attach(server, t, caps);
      return new Response(null, { status: 101, webSocket: client });
    });
  }

  private fail(ws: WebSocket, code: string, message: string, closeCode = 4003) {
    send(ws, { t: 'error', code, message });
    closeWs(ws, closeCode, code);
  }

  private async attach(ws: WebSocket, t: TicketPayload, caps: FeedCaps = { decode: false, encode: false }) {
    const roomOk = await this.ensure(t.roomId);
    if (!roomOk) return this.fail(ws, 'not_found', 'Room or user no longer exists');
    if (this.bans.has(t.userId)) return this.fail(ws, 'banned', 'You were removed from this room');
    // Usually the join API already sent who this is (see admit), so the welcome waits on no Store trip.
    // Otherwise (the room object restarted in between, or a reconnect) one trip fetches it.
    const pre = this.joiners.get(t.userId);
    this.joiners.delete(t.userId);
    let user: Pick<UserRow, 'id' | 'display_name' | 'instruments'> | undefined;
    let blocked: string[];
    if (pre && pre.until > Date.now()) {
      user = pre.joiner;
      blocked = pre.joiner.blocked;
    } else {
      const [userRes, blockRes] = await this.db.batch([
        this.db.prep('SELECT id, display_name, instruments FROM users WHERE id = ?', t.userId),
        this.db.prep('SELECT blocked_id FROM blocks WHERE blocker_id = ?', t.userId),
      ]);
      user = (userRes.results as Pick<UserRow, 'id' | 'display_name' | 'instruments'>[])[0];
      blocked = (blockRes.results as { blocked_id: string }[]).map((r) => r.blocked_id);
    }
    if (!user) return this.fail(ws, 'not_found', 'Room or user no longer exists');
    const blockedByMe = new Set(blocked);

    const replaced = this.peerByUser(user.id);
    let role: Role = t.role;
    let instrument: Peer['instrument'] = null;
    try { const a = JSON.parse(user.instruments); if (Array.isArray(a) && a.length) instrument = a[0]; } catch { /* ignore */ }

    if (replaced) {
      // Same user joining again: the new socket takes over the old peer's role.
      role = replaced.att.peer.role;
      instrument = replaced.att.peer.instrument;
      send(replaced.ws, { t: 'error', code: 'replaced', message: 'You joined from another tab or device' });
      this.leaveHistory(replaced);
      replaced.att.detached = true;
      this.setAttachment(replaced);
      this.peers.delete(replaced.att.peer.id);
      this.broadcast({ t: 'peer-leave', peerId: replaced.att.peer.id });
      this.dropStats(replaced.att.peer.id);
      closeWs(replaced.ws, 4000, 'replaced');
    } else {
      const reservation = this.validReservation(user.id);
      if (reservation) {
        this.reservations.delete(user.id);
        await this.saveReservations();
        role = reservation.role === 'host' && this.host() ? 'mod' : reservation.role;
      } else {
        if (this.peers.size >= this.meta!.capacity) return this.fail(ws, 'room_full', 'This room is full');
        if (isMusicianRole(role) && (this.state!.locked || this.musicianCount() >= this.musicianCap())) role = 'spectator';
        if (role === 'host' || role === 'mod') role = 'musician'; // privileged roles only via reservation/replacement
      }
    }
    if (isMusicianRole(role) && role !== 'host' && !this.host()) role = 'host';

    this.seq++;
    const peer: Peer = {
      id: newId(6), userId: user.id, name: user.display_name, role, instrument,
      color: replaced ? replaced.att.peer.color : this.pickColor(), ready: false, muted: false,
    };
    const conn: Conn = { ws, att: { peer, joinSeq: this.seq, caps } };
    if (role === 'spectator') peer.up = null;
    this.peers.set(peer.id, conn);
    this.updateFeed(conn);
    this.setAttachment(conn);
    await this.ctx.storage.put('seq', this.seq);
    await this.scheduleMirror();

    send(ws, {
      t: 'welcome',
      self: peer,
      peers: [...this.peers.values()].filter((c) => c !== conn).map((c) => c.att.peer),
      room: this.state!,
      chat: this.chat.filter((c) => !blockedByMe.has(c.userId)).map((c) => c.line),
    });
    this.broadcast({ t: 'peer-join', peer }, peer.id);
    // Listening history is written after the welcome, in order with every other history write.
    const roomName = this.state!.name;
    this.history(() => this.db.run(
      'INSERT INTO history (user_id, room_id, room_name, joined_at) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)',
      user.id, t.roomId, roomName, Date.now(), user.id));
    log(this.env, { msg: 'ws_join', room: t.roomId, peer: peer.id, role });
  }

  /** Runs history writes one after another (a leave never overtakes its join), off the join's path. */
  private history(write: () => Promise<unknown>): Promise<void> {
    this.historyChain = this.historyChain.then(write).then(() => {}, () => { /* row may be gone */ });
    return this.historyChain;
  }

  private leaveHistory(c: Conn) {
    const { userId } = c.att.peer;
    const roomId = this.meta?.roomId;
    if (!roomId) return Promise.resolve();
    return this.history(() => this.db.run(
      'UPDATE history SET left_at = ? WHERE user_id = ? AND room_id = ? AND left_at IS NULL', Date.now(), userId, roomId));
  }

  /** Removes a peer: history, peer-leave, reconnect reservation, host handover, D1 mirror. */
  private async detach(c: Conn, recordHistory = true) {
    if (c.att.detached) return;
    c.att.detached = true;
    this.setAttachment(c);
    if (recordHistory) this.leaveHistory(c);
    const peer = c.att.peer;
    if (!this.peers.delete(peer.id)) return;
    this.dropStats(peer.id);
    this.broadcast({ t: 'peer-leave', peerId: peer.id });
    const role = peer.role;
    if ((role === 'host' || role === 'mod') && !this.bans.has(peer.userId)) {
      this.reservations.set(peer.userId, { role, until: Date.now() + this.cfg.reconnectGraceMs });
      await this.saveReservations();
    }
    if (role === 'host') this.handover();
    if (role === 'spectator') this.updateFeed();
    if (this.peers.size === 0 && this.state) {
      this.state.metronome = { running: false, startAt: 0 };
      this.state.recording = { active: false, by: null, startAt: 0 };
      await this.saveState();
    }
    await this.scheduleMirror();
    log(this.env, { msg: 'ws_leave', room: this.meta?.roomId, peer: peer.id });
  }

  /** Host left: oldest mod, else oldest musician, becomes host. */
  private handover() {
    if (this.host()) return;
    const byAge = [...this.peers.values()].sort((a, b) => a.att.joinSeq - b.att.joinSeq);
    const next = byAge.find((c) => c.att.peer.role === 'mod') ?? byAge.find((c) => c.att.peer.role === 'musician');
    if (!next) return;
    next.att.peer.role = 'host';
    this.setAttachment(next);
    this.broadcast({ t: 'peer-update', peer: next.att.peer });
  }

  /** Re-plans the listener broadcast tree and announces every listener whose feed changed.
   *  `quiet` is a peer whose own join/update message will carry the new values (no extra update). */
  private updateFeed(quiet?: Conn) {
    const listeners = [...this.peers.values()].filter((c) => c.att.peer.role === 'spectator');
    const plan = assignFeed(listeners.map((c) => ({
      id: c.att.peer.id, joinSeq: c.att.joinSeq, caps: c.att.caps ?? { decode: false, encode: false },
      up: c.att.peer.up, mix: !!c.att.peer.mix,
    })), LIMITS.feedFanout);
    for (const c of listeners) {
      const a = plan.get(c.att.peer.id)!;
      if (c.att.peer.up === a.up && !!c.att.peer.mix === a.mix) continue;
      c.att.peer.up = a.up;
      if (a.mix) c.att.peer.mix = true; else delete c.att.peer.mix;
      this.setAttachment(c);
      // The quiet peer (just joining) learns everything from its welcome, so it is skipped as a recipient too.
      if (c !== quiet) this.broadcast({ t: 'peer-update', peer: c.att.peer }, quiet?.att.peer.id);
    }
  }

  // ---------- Hibernation API handlers ----------

  private connFor(ws: WebSocket): Conn | undefined {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att || att.detached) return undefined;
    const c = this.peers.get(att.peer.id);
    return c && !c.att.detached ? c : undefined;
  }

  override webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    return this.serial(async () => {
      if (typeof data !== 'string') return; // binary frames are ignored
      const conn = this.connFor(ws);
      if (!conn) return;
      if (data.length > MAX_MESSAGE) { closeWs(ws, 1009, 'too_big'); await this.detach(conn); return; }
      try {
        await this.onMessage(conn, data);
      } catch (e) {
        if (e instanceof MsgError) send(ws, { t: 'error', code: e.code, message: e.message });
        else { log(this.env, { level: 'error', msg: 'ws_handler_error', err: String(e) }); send(ws, { t: 'error', code: 'internal', message: 'Internal error' }); }
      }
    });
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    return this.serial(async () => {
      const conn = this.connFor(ws);
      if (!conn) return; // we closed it ourselves (kick/replace/delete): handshake already complete
      // Client-initiated: complete the closing handshake (no-op if the runtime already did).
      closeWs(ws, code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 && code !== 1015 ? code : 1000, reason.slice(0, 120));
      await this.detach(conn);
    });
  }

  override webSocketError(ws: WebSocket): Promise<void> {
    return this.serial(async () => {
      const conn = this.connFor(ws);
      if (conn) await this.detach(conn);
      closeWs(ws, 1011, 'error');
    });
  }

  private async onMessage(conn: Conn, data: string) {
    const rates = this.cfg.rates;
    const me = conn.att.peer;
    if (!this.limiter.take('wsany:' + me.id, rates.wsAny)) {
      closeWs(conn.ws, 1008, 'flood');
      await this.detach(conn);
      return;
    }
    let msg: unknown;
    try { msg = JSON.parse(data); } catch { throw new MsgError('bad_json', 'Malformed message'); }
    if (!isObj(msg) || typeof msg.t !== 'string') throw new MsgError('bad_message', 'Malformed message');
    const privileged = me.role === 'host' || me.role === 'mod';
    const state = this.state!;

    switch (msg.t) {
      case 'clock': {
        const c0 = finite(msg.c0, -1e15, 1e15);
        if (c0 === null) throw new MsgError('bad_message', 'c0 must be a number');
        // Date.now() in Workers advances with I/O and reflects when this message event started.
        send(conn.ws, { t: 'clock', c0, s: Date.now() });
        return;
      }
      case 'signal': {
        if (!this.limiter.take('signal:' + me.id, rates.signal)) throw new MsgError('rate_limited', 'Too many signaling messages');
        if (typeof msg.to !== 'string') throw new MsgError('bad_message', 'to is required');
        const target = this.peers.get(msg.to);
        if (!target || target === conn) throw new MsgError('no_such_peer', 'Peer is not in this room');
        send(target.ws, { t: 'signal', from: me.id, data: sanitizeSignal(msg.data) });
        return;
      }
      case 'chat': {
        if (typeof msg.text !== 'string' || msg.text.length > LIMITS.chat.max * 4) throw new MsgError('bad_message', 'Invalid chat text');
        const text = sanitize(msg.text, false);
        if (!text) return;
        if (text.length > LIMITS.chat.max) throw new MsgError('too_long', `Chat messages are limited to ${LIMITS.chat.max} characters`);
        if (!this.limiter.take('chat:' + me.userId, rates.chat)) throw new MsgError('rate_limited', 'You are sending messages too quickly');
        const line: ChatLine = { id: newId(8), from: me.id, name: me.name, text, ts: Date.now() };
        this.chat.push({ line, userId: me.userId });
        if (this.chat.length > CHAT_HISTORY) this.chat.splice(0, this.chat.length - CHAT_HISTORY);
        void this.ctx.storage.put('chat', this.chat);
        const blockers = new Set((await this.db.all<{ blocker_id: string }>('SELECT blocker_id FROM blocks WHERE blocked_id = ?', me.userId)).map((r) => r.blocker_id));
        for (const c of this.peers.values()) {
          if (blockers.has(c.att.peer.userId)) continue; // recipient blocked the sender
          send(c.ws, { t: 'chat', line });
        }
        return;
      }
      case 'state': {
        let changed = false;
        if (msg.ready !== undefined) { if (typeof msg.ready !== 'boolean') throw new MsgError('bad_message', 'ready must be boolean'); me.ready = msg.ready; changed = true; }
        if (msg.muted !== undefined) { if (typeof msg.muted !== 'boolean') throw new MsgError('bad_message', 'muted must be boolean'); me.muted = msg.muted; changed = true; }
        if (msg.noRecord !== undefined) { if (typeof msg.noRecord !== 'boolean') throw new MsgError('bad_message', 'noRecord must be boolean'); me.noRecord = msg.noRecord; changed = true; }
        if (msg.instrument !== undefined) {
          if (msg.instrument !== null && !(INSTRUMENTS as readonly unknown[]).includes(msg.instrument)) throw new MsgError('bad_message', 'Unknown instrument');
          me.instrument = msg.instrument as Peer['instrument'];
          changed = true;
        }
        if (changed) {
          this.setAttachment(conn);
          this.broadcast({ t: 'peer-update', peer: me });
          await this.scheduleMirror();
        }
        return;
      }
      case 'room': {
        if (!privileged) throw new MsgError('forbidden', 'Only the host or a moderator can change room settings');
        const next = { bpm: state.bpm, timeSig: state.timeSig, locked: state.locked, intervalBars: state.intervalBars };
        if (msg.bpm !== undefined) {
          const b = finite(msg.bpm, LIMITS.bpm.min, LIMITS.bpm.max);
          if (b === null) throw new MsgError('bad_message', `bpm must be ${LIMITS.bpm.min}..${LIMITS.bpm.max}`);
          next.bpm = Math.round(b * 10) / 10;
        }
        if (msg.timeSig !== undefined) {
          const ts = msg.timeSig;
          if (!Array.isArray(ts) || ts.length !== 2 || !Number.isInteger(ts[0]) || ts[0] < 1 || ts[0] > 16 || !TS_DENOMS.includes(ts[1])) {
            throw new MsgError('bad_message', 'timeSig must be [1..16, 2|4|8|16]');
          }
          next.timeSig = [ts[0], ts[1]];
        }
        if (msg.locked !== undefined) {
          if (typeof msg.locked !== 'boolean') throw new MsgError('bad_message', 'locked must be boolean');
          next.locked = msg.locked;
        }
        if (msg.intervalBars !== undefined) {
          if (!Number.isInteger(msg.intervalBars) || (msg.intervalBars as number) < 1 || (msg.intervalBars as number) > 16) {
            throw new MsgError('bad_message', 'intervalBars must be 1..16');
          }
          next.intervalBars = msg.intervalBars as number;
        }
        Object.assign(state, next);
        await this.saveState();
        await this.db.run('UPDATE rooms SET bpm = ?, ts_num = ?, ts_den = ?, interval_bars = ?, locked = ? WHERE id = ?',
          state.bpm, state.timeSig[0], state.timeSig[1], state.intervalBars, state.locked ? 1 : 0, this.meta!.roomId);
        this.broadcast({ t: 'room', room: state });
        return;
      }
      case 'metro': {
        if (!privileged) throw new MsgError('forbidden', 'Only the host or a moderator can control the metronome');
        if (typeof msg.running !== 'boolean') throw new MsgError('bad_message', 'running must be boolean');
        const now = Date.now();
        if (msg.running) {
          let startAt = now + 1500;
          if (msg.startAt !== undefined) {
            const sa = finite(msg.startAt, now - 10_000, now + 60_000);
            if (sa === null) throw new MsgError('bad_message', 'startAt must be a server-clock time within the next minute');
            startAt = sa;
          }
          const countIn = msg.countIn === undefined ? 0 : finite(msg.countIn, 0, 2);
          if (countIn === null || !Number.isInteger(countIn)) throw new MsgError('bad_message', 'countIn must be 0, 1 or 2 bars');
          if (msg.clickAfter !== undefined && typeof msg.clickAfter !== 'boolean') throw new MsgError('bad_message', 'clickAfter must be boolean');
          state.metronome = countIn > 0 ? { running: true, startAt, countIn, clickAfter: msg.clickAfter ?? true } : { running: true, startAt };
        } else {
          state.metronome = { running: false, startAt: 0 };
        }
        void this.saveState();
        this.broadcast({ t: 'room', room: state });
        return;
      }
      case 'rec': {
        if (!privileged) throw new MsgError('forbidden', 'Only the host or a moderator can control recording');
        if (typeof msg.active !== 'boolean') throw new MsgError('bad_message', 'active must be boolean');
        state.recording = msg.active ? { active: true, by: me.id, startAt: Date.now() } : { active: false, by: null, startAt: 0 };
        void this.saveState();
        log(this.env, { msg: 'recording', room: this.meta!.roomId, active: msg.active, by: me.userId });
        this.broadcast({ t: 'room', room: state });
        return;
      }
      case 'mod': {
        if (!privileged) throw new MsgError('forbidden', 'Only the host or a moderator can do that');
        if (typeof msg.peerId !== 'string') throw new MsgError('bad_message', 'peerId is required');
        const target = this.peers.get(msg.peerId);
        if (!target) throw new MsgError('no_such_peer', 'Peer is not in this room');
        if (target === conn) throw new MsgError('forbidden', 'You cannot moderate yourself');
        const tr = target.att.peer.role;
        const isHost = me.role === 'host';
        // Mods may only act on musicians/spectators; nobody can act on the host.
        if (tr === 'host' || (!isHost && tr === 'mod')) throw new MsgError('forbidden', 'Not allowed on that peer');
        switch (msg.action) {
          case 'kick': {
            const uid = target.att.peer.userId;
            this.bans.add(uid);
            this.reservations.delete(uid);
            await this.ctx.storage.put({ bans: [...this.bans], res: Object.fromEntries(this.reservations) });
            await this.db.run('INSERT OR IGNORE INTO room_bans (room_id, user_id, created_at) VALUES (?, ?, ?)', this.meta!.roomId, uid, Date.now())
              .catch(() => {}); // user may have been deleted meanwhile
            send(target.ws, { t: 'kicked', reason: 'Removed by ' + (isHost ? 'the host' : 'a moderator') });
            await this.detach(target);
            closeWs(target.ws, 4001, 'kicked');
            log(this.env, { msg: 'kick', room: this.meta!.roomId, by: me.userId, target: uid });
            return;
          }
          case 'promote': {
            if (!isHost) throw new MsgError('forbidden', 'Only the host can promote');
            if (tr === 'spectator' && this.musicianCount() >= this.musicianCap()) throw new MsgError('room_full', 'No musician slots left');
            target.att.peer.role = 'mod';
            break;
          }
          case 'demote': {
            if (!isHost) throw new MsgError('forbidden', 'Only the host can demote');
            if (tr !== 'mod') throw new MsgError('bad_message', 'Peer is not a moderator');
            target.att.peer.role = 'musician';
            break;
          }
          case 'spectate': {
            target.att.peer.role = 'spectator';
            break;
          }
          default:
            throw new MsgError('bad_message', 'Unknown action');
        }
        if (target.att.peer.role === 'spectator') target.att.peer.up ??= null;
        else { delete target.att.peer.up; delete target.att.peer.mix; }
        this.setAttachment(target);
        this.broadcast({ t: 'peer-update', peer: target.att.peer });
        this.updateFeed(target);
        await this.scheduleMirror();
        return;
      }
      case 'stats': {
        if (typeof msg.peerId !== 'string' || !this.peers.has(msg.peerId)) return;
        const rtt = finite(msg.rttMs, 0, 60_000), jit = finite(msg.jitterMs, 0, 60_000), loss = finite(msg.lossPct, 0, 100);
        if (rtt === null || jit === null || loss === null || typeof msg.relayed !== 'boolean') throw new MsgError('bad_message', 'Invalid stats');
        this.stats.set(`${me.id}>${msg.peerId}`, { rttMs: rtt, jitterMs: jit, lossPct: loss, relayed: msg.relayed, at: Date.now() });
        return;
      }
      default:
        throw new MsgError('bad_message', 'Unknown message type');
    }
  }
}
