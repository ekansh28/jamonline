import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Role } from '@jam/protocol';

export interface TicketPayload {
  userId: string;
  roomId: string;
  role: Role;
  exp: number; // ms epoch
  nonce: string;
}

const ROLES: readonly string[] = ['host', 'mod', 'musician', 'spectator'];

/** HMAC-SHA256 signed, short-lived, single-use room tickets: base64url(json).base64url(mac) */
export class Tickets {
  private secret: Buffer;
  private ttlMs: number;
  private used = new Map<string, number>(); // nonce -> exp

  constructor(secret: Buffer, ttlMs: number) {
    this.secret = secret;
    this.ttlMs = ttlMs;
  }

  issue(userId: string, roomId: string, role: Role): string {
    const p: TicketPayload = { userId, roomId, role, exp: Date.now() + this.ttlMs, nonce: randomBytes(16).toString('base64url') };
    const body = Buffer.from(JSON.stringify(p)).toString('base64url');
    return `${body}.${this.mac(body).toString('base64url')}`;
  }

  /** Verifies signature + expiry and marks the ticket used. Returns null if invalid. */
  consume(ticket: string): TicketPayload | null {
    if (typeof ticket !== 'string' || ticket.length > 1024) return null;
    const dot = ticket.indexOf('.');
    if (dot <= 0) return null;
    const body = ticket.slice(0, dot);
    const sig = Buffer.from(ticket.slice(dot + 1), 'base64url');
    const expected = this.mac(body);
    if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
    let p: TicketPayload;
    try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
    if (typeof p !== 'object' || p === null || typeof p.userId !== 'string' || typeof p.roomId !== 'string' ||
        typeof p.nonce !== 'string' || typeof p.exp !== 'number' || !ROLES.includes(p.role)) return null;
    if (p.exp <= Date.now()) return null;
    if (this.used.has(p.nonce)) return null;
    this.used.set(p.nonce, p.exp);
    return p;
  }

  sweep() {
    const now = Date.now();
    for (const [n, exp] of this.used) if (exp <= now) this.used.delete(n);
  }

  private mac(body: string): Buffer {
    return createHmac('sha256', this.secret).update('jo-ticket-v1.').update(body).digest();
  }
}
