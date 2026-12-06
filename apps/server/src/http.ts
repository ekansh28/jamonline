import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Config } from './config.ts';
import type { UserRow } from './db.ts';

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  ip: string;
  body: unknown;
  user: UserRow | null;
  /** response status for non-empty results (default 200) */
  status: number;
}

/** Ctx after the router has enforced authentication. */
export type AuthedCtx = Ctx & { user: UserRow };

export type Handler = (ctx: Ctx) => unknown;
export type AuthedHandler = (ctx: AuthedCtx) => unknown;

interface Route { method: string; parts: string[]; auth: boolean; handler: Handler }

export class Router {
  private routes: Route[] = [];

  /** Public route (no login required). */
  public(method: string, pattern: string, handler: Handler) {
    this.routes.push({ method, parts: split(pattern), auth: false, handler });
  }

  /** Route that requires a logged-in user. */
  authed(method: string, pattern: string, handler: AuthedHandler) {
    this.routes.push({ method, parts: split(pattern), auth: true, handler: handler as Handler });
  }

  match(method: string, path: string): { route: Route; params: Record<string, string> } | 'method' | null {
    const segs = split(path);
    let methodMismatch = false;
    for (const r of this.routes) {
      if (r.parts.length !== segs.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < segs.length; i++) {
        const p = r.parts[i];
        if (p.startsWith(':')) {
          let v: string;
          try { v = decodeURIComponent(segs[i]); } catch { ok = false; break; }
          if (!v || v.length > 128) { ok = false; break; }
          params[p.slice(1)] = v;
        } else if (p !== segs[i]) { ok = false; break; }
      }
      if (!ok) continue;
      if (r.method !== method) { methodMismatch = true; continue; }
      return { route: r, params };
    }
    return methodMismatch ? 'method' : null;
  }
}

function split(p: string): string[] {
  return p.split('/').filter(Boolean);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    out[k] = part.slice(i + 1).trim();
  }
  return out;
}

export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const v = Array.isArray(xff) ? xff.join(',') : xff;
    if (v) {
      // The right-most entry is the one appended by our own (trusted) proxy;
      // left-most entries are client-controlled and spoofable.
      const parts = v.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length) return parts[parts.length - 1];
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/** Host as the client saw it (for Origin comparison). */
export function requestHost(req: IncomingMessage, trustProxy: boolean): string | undefined {
  if (trustProxy) {
    const fh = req.headers['x-forwarded-host'];
    if (typeof fh === 'string' && fh) return fh.split(',')[0].trim();
  }
  return req.headers.host;
}

/** True when there is no Origin header, or it matches the request host. */
export function originOk(req: IncomingMessage, trustProxy: boolean): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === requestHost(req, trustProxy);
  } catch {
    return false; // includes "null"
  }
}

export async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const len = req.headers['content-length'];
  if (len !== undefined && Number(len) > limit) throw new HttpError(413, 'body_too_large', 'Request body too large');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > limit) throw new HttpError(413, 'body_too_large', 'Request body too large');
    chunks.push(chunk);
  }
  if (total === 0) return undefined;
  const ct = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!ct.startsWith('application/json')) throw new HttpError(415, 'unsupported_media_type', 'Expected application/json');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'bad_json', 'Malformed JSON body');
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-length', Buffer.byteLength(data));
  res.end(data);
}

export function sendError(res: ServerResponse, status: number, code: string, error: string) {
  sendJson(res, status, { error, code });
}

export const CSP = [
  "default-src 'self'",
  "connect-src 'self' ws: wss:",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

export function setSecurityHeaders(res: ServerResponse, config: Config) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'microphone=(self), midi=(self), camera=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  if (config.cookieSecure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

/** Truncate an IP for logging: zero last IPv4 octet, keep first 3 IPv6 hextets. */
export function truncateIp(ip: string): string {
  const v4 = ip.replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4.replace(/\.\d+$/, '.0');
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + '::';
  return 'unknown';
}

export function makeLogger(enabled: boolean) {
  return (entry: Record<string, unknown>) => {
    if (!enabled) return;
    process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  };
}
export type Logger = ReturnType<typeof makeLogger>;

/** Guests (one-click invite identities) may join rooms, chat, block and report, nothing else. */
export function noGuest(ctx: AuthedCtx) {
  if (ctx.user.is_guest) throw new HttpError(403, 'guest_forbidden', 'Create a free account to use this feature');
}
