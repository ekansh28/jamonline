import type { Role } from '@jam/protocol';
import { b64url, bytesEqual, fromB64url, newId } from './crypto.ts';

export interface TicketPayload {
  userId: string;
  roomId: string;
  role: Role;
  exp: number; // ms epoch
  nonce: string;
}

const ROLES: readonly string[] = ['host', 'mod', 'musician', 'spectator'];
const enc = new TextEncoder();
let keyCache: { secret: string; key: Promise<CryptoKey> } | null = null;
// Without SECRET, tickets are signed with a random per-isolate key: fine for single-isolate local dev,
// but in production the issuing and verifying isolates differ, so SECRET is required there.
let fallbackSecret: string | null = null;

function key(secret: string | undefined): Promise<CryptoKey> {
  const s = secret || (fallbackSecret ??= newId(32));
  if (keyCache?.secret === s) return keyCache.key;
  const k = crypto.subtle.digest('SHA-256', enc.encode(s))
    .then((raw) => crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
  keyCache = { secret: s, key: k };
  return k;
}

async function mac(secret: string | undefined, body: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', await key(secret), enc.encode('jo-ticket-v1.' + body)));
}

/** HMAC-SHA256 signed, short-lived room tickets: base64url(json).base64url(mac).
 *  Single use is enforced by the Room Durable Object (it remembers consumed nonces until expiry). */
export async function issueTicket(secret: string | undefined, ttlMs: number, userId: string, roomId: string, role: Role): Promise<string> {
  const p: TicketPayload = { userId, roomId, role, exp: Date.now() + ttlMs, nonce: newId(16) };
  const body = b64url(enc.encode(JSON.stringify(p)));
  return `${body}.${b64url(await mac(secret, body))}`;
}

/** Verifies signature + expiry. Returns null if invalid (does not check single use). */
export async function verifyTicket(secret: string | undefined, ticket: string): Promise<TicketPayload | null> {
  if (typeof ticket !== 'string' || ticket.length > 1024) return null;
  const dot = ticket.indexOf('.');
  if (dot <= 0) return null;
  const body = ticket.slice(0, dot);
  const sig = fromB64url(ticket.slice(dot + 1));
  if (!sig || !bytesEqual(sig, await mac(secret, body))) return null;
  const raw = fromB64url(body);
  if (!raw) return null;
  let p: TicketPayload;
  try { p = JSON.parse(new TextDecoder().decode(raw)); } catch { return null; }
  if (typeof p !== 'object' || p === null || typeof p.userId !== 'string' || typeof p.roomId !== 'string' ||
      typeof p.nonce !== 'string' || typeof p.exp !== 'number' || !ROLES.includes(p.role)) return null;
  if (p.exp <= Date.now()) return null;
  return p;
}
