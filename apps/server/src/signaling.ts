import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { INSTRUMENTS, LIMITS, type ChatLine, type Peer, type Role, type ServerMsg, type SignalData } from '@jam/protocol';
import type { Auth } from './auth.ts';
import type { AppCtx } from './context.ts';
import { clientIp, originOk } from './http.ts';
import { newId } from './ids.ts';
import { CHAT_HISTORY, isMusicianRole, type LiveRoom, type PeerConn, type Rooms } from './rooms.ts';
import type { TicketPayload, Tickets } from './tickets.ts';
import { TS_DENOMS, isObj, sanitize } from './validate.ts';

/** Restrained accent palette for channel strips, assigned by join order. */
export const PEER_COLORS = ['#6f9bd1', '#d18f6f', '#7fb38a', '#b08fd1', '#cdb46a', '#6fbfb8', '#d17f9e', '#9aa3b5'];

const MAX_SDP = 32 * 1024;
const MAX_BUFFERED = 4 * 1024 * 1024;

class MsgError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

function send(ws: WebSocket, msg: ServerMsg) {
  if (ws.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > MAX_BUFFERED) { ws.terminate(); return; } // slow consumer
  ws.send(JSON.stringify(msg));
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

export class Signaling {
  wss: WebSocketServer;
  private app: AppCtx;
  private rooms: Rooms;
  private auth: Auth;
  private tickets: Tickets;
  private heartbeat: NodeJS.Timeout;
  private conns = new Set<{ conn: PeerConn; lr: LiveRoom }>();

  constructor(app: AppCtx, server: Server, rooms: Rooms, auth: Auth, tickets: Tickets) {
    this.app = app;
    this.rooms = rooms;
    this.auth = auth;
    this.tickets = tickets;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
    server.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head));
    this.heartbeat = setInterval(() => this.beat(), app.config.heartbeatMs);
    this.heartbeat.unref();
  }

  private reject(socket: Duplex, status: number, text: string) {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => socket.destroy());
    const { config, limiter } = this.app;
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://x'); } catch { return this.reject(socket, 400, 'Bad Request'); }
    if (url.pathname !== '/ws') return this.reject(socket, 404, 'Not Found');
    if (!originOk(req, config.trustProxy)) return this.reject(socket, 403, 'Forbidden');
    const ip = clientIp(req, config.trustProxy);
    if (!limiter.take('wsup:' + ip, config.rates.wsUpgrade)) return this.reject(socket, 429, 'Too Many Requests');
    const ticket = this.tickets.consume(url.searchParams.get('ticket') ?? '');
    if (!ticket) return this.reject(socket, 401, 'Unauthorized');
    this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(ws, ticket));
  }

  private broadcast(lr: LiveRoom, msg: ServerMsg, exceptPeerId?: string) {
    const data = JSON.stringify(msg);
    for (const c of lr.peers.values()) {
      if (c.peer.id === exceptPeerId || c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.ws.bufferedAmount > MAX_BUFFERED) { c.ws.terminate(); continue; }
      c.ws.send(data);
    }
  }

  private pickColor(lr: LiveRoom): string {
    const used = new Set([...lr.peers.values()].map((c) => c.peer.color));
    return PEER_COLORS.find((c) => !used.has(c)) ?? PEER_COLORS[lr.seq % PEER_COLORS.length];
  }

  private fail(ws: WebSocket, code: string, message: string, closeCode = 4003) {
    send(ws, { t: 'error', code, message });
    ws.close(closeCode, code);
  }

  private attach(ws: WebSocket, t: TicketPayload) {
    const { db } = this.app;
    const user = this.auth.userById(t.userId);
    const lr = this.rooms.getLive(t.roomId);
    if (!user || !lr) return this.fail(ws, 'not_found', 'Room or user no longer exists');
    if (lr.bans.has(user.id)) return this.fail(ws, 'banned', 'You were removed from this room');

    const replaced = this.rooms.peerByUser(lr, user.id);
    let role: Role = t.role;
    let instrument: Peer['instrument'] = null;
    try { const a = JSON.parse(user.instruments); if (Array.isArray(a) && a.length) instrument = a[0]; } catch { /* ignore */ }

    if (replaced) {
      // Same user joining again: the new socket takes over the old peer's role.
      role = replaced.peer.role;
      instrument = replaced.peer.instrument;
      replaced.detached = true;
      lr.peers.delete(replaced.peer.id);
      this.broadcast(lr, { t: 'peer-leave', peerId: replaced.peer.id });
      this.dropStats(lr, replaced.peer.id);
      send(replaced.ws, { t: 'error', code: 'replaced', message: 'You joined from another tab or device' });
      replaced.ws.close(4000, 'replaced');
    } else {
      const reservation = this.rooms.validReservation(lr, user.id);
      if (reservation) {
        lr.reservations.delete(user.id);
        role = reservation.role === 'host' && this.rooms.host(lr) ? 'mod' : reservation.role;
      } else {
        if (lr.peers.size >= lr.capacity) return this.fail(ws, 'room_full', 'This room is full');
        if (isMusicianRole(role) && (lr.state.locked || this.rooms.musicianCount(lr) >= this.rooms.musicianCap(lr))) role = 'spectator';
        if (role === 'host' || role === 'mod') role = 'musician'; // privileged roles only via reservation/replacement
      }
    }
    if (isMusicianRole(role) && role !== 'host' && !this.rooms.host(lr)) role = 'host';

    lr.seq++;
    const peer: Peer = {
      id: newId(6), userId: user.id, name: user.display_name, role, instrument,
      color: replaced ? replaced.peer.color : this.pickColor(lr), ready: false, muted: false,
    };
    const ins = db.run('INSERT INTO history (user_id, room_id, room_name, joined_at) VALUES (?, ?, ?, ?)', user.id, lr.id, lr.state.name, Date.now());
    const conn: PeerConn = { peer, ws, joinSeq: lr.seq, historyId: Number(ins.lastInsertRowid), alive: true, detached: false };
    lr.peers.set(peer.id, conn);
    lr.lastActive = Date.now();
    this.rooms.touch(lr.id);
    const entry = { conn, lr };
    this.conns.add(entry);

    const blockedByMe = new Set(db.all<{ blocked_id: string }>('SELECT blocked_id FROM blocks WHERE blocker_id = ?', user.id).map((r) => r.blocked_id));
    send(ws, {
      t: 'welcome',
      self: peer,
      peers: [...lr.peers.values()].filter((c) => c !== conn).map((c) => c.peer),
      room: lr.state,
      chat: lr.chat.filter((c) => !blockedByMe.has(c.userId)).map((c) => c.line),
    });
    this.broadcast(lr, { t: 'peer-join', peer }, peer.id);
    this.app.log({ msg: 'ws_join', room: lr.id, peer: peer.id, role });

    ws.on('pong', () => { conn.alive = true; });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      try {
        this.onMessage(conn, lr, data);
      } catch (e) {
        if (e instanceof MsgError) send(ws, { t: 'error', code: e.code, message: e.message });
        else { this.app.log({ level: 'error', msg: 'ws_handler_error', err: String(e) }); send(ws, { t: 'error', code: 'internal', message: 'Internal error' }); }
      }
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      this.conns.delete(entry);
      try {
        db.run('UPDATE history SET left_at = ? WHERE id = ? AND left_at IS NULL', Date.now(), conn.historyId);
      } catch { /* row may be gone */ }
      try {
        this.detach(conn, lr);
      } catch (e) {
        this.app.log({ level: 'error', msg: 'ws_close_error', err: String(e) });
      }
    });
  }

  private dropStats(lr: LiveRoom, peerId: string) {
    for (const k of lr.stats.keys()) {
      const [a, b] = k.split('>');
      if (a === peerId || b === peerId) lr.stats.delete(k);
    }
  }

  private detach(conn: PeerConn, lr: LiveRoom) {
    if (conn.detached) return;
    conn.detached = true;
    if (!lr.peers.delete(conn.peer.id)) return;
    this.dropStats(lr, conn.peer.id);
    this.broadcast(lr, { t: 'peer-leave', peerId: conn.peer.id });
    const role = conn.peer.role;
    if ((role === 'host' || role === 'mod') && !lr.bans.has(conn.peer.userId)) {
      lr.reservations.set(conn.peer.userId, { role, until: Date.now() + this.app.config.reconnectGraceMs });
    }
    if (role === 'host') this.handover(lr);
    lr.lastActive = Date.now();
    if (lr.peers.size === 0) {
      lr.state.metronome = { running: false, startAt: 0 };
      lr.state.recording = { active: false, by: null, startAt: 0 };
      this.rooms.touch(lr.id);
    }
    this.app.log({ msg: 'ws_leave', room: lr.id, peer: conn.peer.id });
  }

  /** Host left: oldest mod, else oldest musician, becomes host. */
  private handover(lr: LiveRoom) {
    if (this.rooms.host(lr)) return;
    const byAge = [...lr.peers.values()].sort((a, b) => a.joinSeq - b.joinSeq);
    const next = byAge.find((c) => c.peer.role === 'mod') ?? byAge.find((c) => c.peer.role === 'musician');
    if (!next) return;
    next.peer.role = 'host';
    this.broadcast(lr, { t: 'peer-update', peer: next.peer });
  }

  private onMessage(conn: PeerConn, lr: LiveRoom, data: RawData) {
    if (conn.detached) return;
    const { limiter, config } = this.app;
    if (!limiter.take('wsany:' + conn.peer.id, config.rates.wsAny)) {
      conn.ws.close(1008, 'flood');
      return;
    }
    let msg: unknown;
    try { msg = JSON.parse(data.toString()); } catch { throw new MsgError('bad_json', 'Malformed message'); }
    if (!isObj(msg) || typeof msg.t !== 'string') throw new MsgError('bad_message', 'Malformed message');
    const me = conn.peer;
    const privileged = me.role === 'host' || me.role === 'mod';

    switch (msg.t) {
      case 'clock': {
        const c0 = finite(msg.c0, -1e15, 1e15);
        if (c0 === null) throw new MsgError('bad_message', 'c0 must be a number');
        send(conn.ws, { t: 'clock', c0, s: Date.now() });
        return;
      }
      case 'signal': {
        if (!limiter.take('signal:' + me.id, config.rates.signal)) throw new MsgError('rate_limited', 'Too many signaling messages');
        if (typeof msg.to !== 'string') throw new MsgError('bad_message', 'to is required');
        const target = lr.peers.get(msg.to);
        if (!target || target === conn) throw new MsgError('no_such_peer', 'Peer is not in this room');
        send(target.ws, { t: 'signal', from: me.id, data: sanitizeSignal(msg.data) });
        return;
      }
      case 'chat': {
        if (typeof msg.text !== 'string' || msg.text.length > LIMITS.chat.max * 4) throw new MsgError('bad_message', 'Invalid chat text');
        const text = sanitize(msg.text, false);
        if (!text) return;
        if (text.length > LIMITS.chat.max) throw new MsgError('too_long', `Chat messages are limited to ${LIMITS.chat.max} characters`);
        if (!limiter.take('chat:' + me.userId, config.rates.chat)) throw new MsgError('rate_limited', 'You are sending messages too quickly');
        const line: ChatLine = { id: newId(8), from: me.id, name: me.name, text, ts: Date.now() };
        lr.chat.push({ line, userId: me.userId });
        if (lr.chat.length > CHAT_HISTORY) lr.chat.splice(0, lr.chat.length - CHAT_HISTORY);
        const blockers = new Set(this.app.db.all<{ blocker_id: string }>('SELECT blocker_id FROM blocks WHERE blocked_id = ?', me.userId).map((r) => r.blocker_id));
        for (const c of lr.peers.values()) {
          if (blockers.has(c.peer.userId)) continue; // recipient blocked the sender
          send(c.ws, { t: 'chat', line });
        }
        return;
      }
      case 'state': {
        let changed = false;
        if (msg.ready !== undefined) { if (typeof msg.ready !== 'boolean') throw new MsgError('bad_message', 'ready must be boolean'); me.ready = msg.ready; changed = true; }
        if (msg.muted !== undefined) { if (typeof msg.muted !== 'boolean') throw new MsgError('bad_message', 'muted must be boolean'); me.muted = msg.muted; changed = true; }
        if (msg.instrument !== undefined) {
          if (msg.instrument !== null && !(INSTRUMENTS as readonly unknown[]).includes(msg.instrument)) throw new MsgError('bad_message', 'Unknown instrument');
          me.instrument = msg.instrument as Peer['instrument'];
          changed = true;
        }
        if (changed) this.broadcast(lr, { t: 'peer-update', peer: me });
        return;
      }
      case 'room': {
        if (!privileged) throw new MsgError('forbidden', 'Only the host or a moderator can change room settings');
        const s = lr.state;
        const next = { bpm: s.bpm, timeSig: s.timeSig, locked: s.locked, intervalBars: s.intervalBars };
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
        Object.assign(s, next);
        this.rooms.persistState(lr);
        this.broadcast(lr, { t: 'room', room: s });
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
          lr.state.metronome = { running: true, startAt };
        } else {
          lr.state.metronome = { running: false, startAt: 0 };
        }
        this.broadcast(lr, { t: 'room', room: lr.state });
        return;
      }
      case 'rec': {
        if (!privileged) throw new MsgError('forbidden', 'Only the host or a moderator can control recording');
        if (typeof msg.active !== 'boolean') throw new MsgError('bad_message', 'active must be boolean');
        lr.state.recording = msg.active ? { active: true, by: me.id, startAt: Date.now() } : { active: false, by: null, startAt: 0 };
        this.app.log({ msg: 'recording', room: lr.id, active: msg.active, by: me.userId });
        this.broadcast(lr, { t: 'room', room: lr.state });
        return;
      }
      case 'mod': {
        if (!privileged) throw new MsgError('forbidden', 'Only the host or a moderator can do that');
        if (typeof msg.peerId !== 'string') throw new MsgError('bad_message', 'peerId is required');
        const target = lr.peers.get(msg.peerId);
        if (!target) throw new MsgError('no_such_peer', 'Peer is not in this room');
        if (target === conn) throw new MsgError('forbidden', 'You cannot moderate yourself');
        const tr = target.peer.role;
        const isHost = me.role === 'host';
        // Mods may only act on musicians/spectators; nobody can act on the host.
        if (tr === 'host' || (!isHost && tr === 'mod')) throw new MsgError('forbidden', 'Not allowed on that peer');
        switch (msg.action) {
          case 'kick': {
            this.rooms.ban(lr, target.peer.userId);
            send(target.ws, { t: 'kicked', reason: 'Removed by ' + (isHost ? 'the host' : 'a moderator') });
            this.detach(target, lr);
            target.ws.close(4001, 'kicked');
            this.app.log({ msg: 'kick', room: lr.id, by: me.userId, target: target.peer.userId });
            return;
          }
          case 'promote': {
            if (!isHost) throw new MsgError('forbidden', 'Only the host can promote');
            if (tr === 'spectator' && this.rooms.musicianCount(lr) >= this.rooms.musicianCap(lr)) throw new MsgError('room_full', 'No musician slots left');
            target.peer.role = 'mod';
            break;
          }
          case 'demote': {
            if (!isHost) throw new MsgError('forbidden', 'Only the host can demote');
            if (tr !== 'mod') throw new MsgError('bad_message', 'Peer is not a moderator');
            target.peer.role = 'musician';
            break;
          }
          case 'spectate': {
            target.peer.role = 'spectator';
            break;
          }
          default:
            throw new MsgError('bad_message', 'Unknown action');
        }
        this.broadcast(lr, { t: 'peer-update', peer: target.peer });
        return;
      }
      case 'stats': {
        if (typeof msg.peerId !== 'string' || !lr.peers.has(msg.peerId)) return;
        const rtt = finite(msg.rttMs, 0, 60_000), jit = finite(msg.jitterMs, 0, 60_000), loss = finite(msg.lossPct, 0, 100);
        if (rtt === null || jit === null || loss === null || typeof msg.relayed !== 'boolean') throw new MsgError('bad_message', 'Invalid stats');
        lr.stats.set(`${me.id}>${msg.peerId}`, { rttMs: rtt, jitterMs: jit, lossPct: loss, relayed: msg.relayed, at: Date.now() });
        return;
      }
      default:
        throw new MsgError('bad_message', 'Unknown message type');
    }
  }

  private beat() {
    for (const { conn } of this.conns) {
      if (!conn.alive) { conn.ws.terminate(); continue; }
      conn.alive = false;
      try { conn.ws.ping(); } catch { /* closed */ }
    }
  }

  /** Close every socket a user has open (account deletion). */
  disconnectUser(userId: string) {
    for (const { conn } of this.conns) {
      if (conn.peer.userId === userId) {
        send(conn.ws, { t: 'error', code: 'account_deleted', message: 'Account deleted' });
        conn.ws.close(4002, 'account_deleted');
      }
    }
  }

  /** Terminate all sockets and wait for their close handlers to finish. */
  async close() {
    clearInterval(this.heartbeat);
    const pending = [...this.conns].map(({ conn }) => new Promise<void>((resolve) => {
      if (conn.ws.readyState === WebSocket.CLOSED) return resolve();
      conn.ws.once('close', () => resolve());
      conn.ws.terminate();
    }));
    await Promise.all(pending);
    this.wss.close();
  }
}
