// WebCrypto helpers (no node:crypto in the Worker).
import { PBKDF2_MAX } from './env.ts';

const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromB64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

export function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** URL-safe random id; 9 bytes -> 12 chars, 12 bytes -> 16 chars. */
export function newId(bytes = 12): string {
  return b64url(randomBytes(bytes));
}

export function hex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

export async function sha256Hex(s: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
}

/** Constant-time comparison (length is not secret). */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export function safeEq(a: string, b: string): boolean {
  return bytesEqual(enc.encode(a), enc.encode(b));
}

export async function hmac(hash: 'SHA-1' | 'SHA-256', key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, { name: 'HMAC', hash }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}

/** coturn REST-API ("use-auth-secret") credentials. */
export async function turnCredentials(secret: string, userId: string, ttlSec: number, nowMs = Date.now()) {
  const username = `${Math.floor(nowMs / 1000) + ttlSec}:${userId}`;
  return { username, credential: b64(await hmac('SHA-1', secret, username)) };
}

// ---------- password hashing ----------
// Workers has no scrypt; PBKDF2-SHA256 runs natively in WebCrypto. 100k iterations cost roughly
// 30-60 ms of CPU, which exceeds the Free plan's 10 ms CPU budget per request: on Free, set
// PBKDF2_ITERATIONS lower (e.g. 10000) or use the Paid plan (30 s default CPU limit). Stored hashes keep
// their own iteration count, and login transparently re-hashes to the current setting, so the value can be
// changed at any time without locking anyone out.

const KEYLEN = 32;

async function pbkdf2(secret: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, KEYLEN * 8);
  return new Uint8Array(bits);
}

/** Format: p1$iterations$salt(b64)$hash(b64) */
export async function hashSecret(secret: string, iterations: number): Promise<string> {
  const iter = Math.min(PBKDF2_MAX, Math.max(1000, Math.floor(iterations)));
  const salt = randomBytes(16);
  return `p1$${iter}$${b64(salt)}$${b64(await pbkdf2(secret, salt, iter))}`;
}

export function hashIterations(stored: string): number | null {
  const p = stored.split('$');
  return p.length === 4 && p[0] === 'p1' ? Number(p[1]) : null;
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'p1') return false;
  const iter = Number(parts[1]);
  if (!Number.isInteger(iter) || iter < 1 || iter > PBKDF2_MAX) return false;
  const salt = fromB64(parts[2]);
  const expected = fromB64(parts[3]);
  if (!salt || !expected || expected.length !== KEYLEN) return false;
  return bytesEqual(await pbkdf2(secret, salt, iter), expected);
}
