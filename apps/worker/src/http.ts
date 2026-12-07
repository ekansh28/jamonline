import type { Config, Env } from './env.ts';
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
  env: Env;
  cfg: Config;
  exec: ExecutionContext;
  request: Request;
  url: URL;
  method: string;
  params: Record<string, string>;
  query: URLSearchParams;
  ip: string;
  body: unknown;
  user: UserRow | null;
  /** response status for non-empty results (default 200) */
  status: number;
  /** extra response headers (set-cookie) */
  headers: Headers;
}

/** Ctx after the router has enforced authentication. */
export type AuthedCtx = Ctx & { user: UserRow };

export type Handler = (ctx: Ctx) => unknown;
export type AuthedHandler = (ctx: AuthedCtx) => unknown;

/** `reuseSession`: this write may use a session lookup this instance made in the last SESSION_CACHE_MS
 *  (it changes nothing about the user, and a stale view is at most that old). */
interface Route { method: string; parts: string[]; auth: boolean; handler: Handler; reuseSession?: boolean }

export class Router {
  private routes: Route[] = [];

  /** Public route (no login required). */
  public(method: string, pattern: string, handler: Handler) {
    this.routes.push({ method, parts: split(pattern), auth: false, handler });
  }

  /** Route that requires a logged-in user. */
  authed(method: string, pattern: string, handler: AuthedHandler, opts: { reuseSession?: boolean } = {}) {
    this.routes.push({ method, parts: split(pattern), auth: true, handler: handler as Handler, reuseSession: opts.reuseSession });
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

export function parseCookies(header: string | null): Record<string, string> {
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

/** Client IP: Cloudflare's CF-Connecting-IP (cannot be spoofed through Cloudflare). With TRUST_PROXY=1
 *  (another proxy in front), the right-most X-Forwarded-For entry instead. */
export function clientIp(req: Request, trustProxy: boolean): string {
  if (trustProxy) {
    const v = req.headers.get('x-forwarded-for');
    if (v) {
      const parts = v.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length) return parts[parts.length - 1];
    }
  }
  return req.headers.get('cf-connecting-ip') ?? 'unknown';
}

/** Host as the client saw it (for Origin comparison). */
export function requestHost(req: Request, trustProxy: boolean): string {
  if (trustProxy) {
    const fh = req.headers.get('x-forwarded-host');
    if (fh) return fh.split(',')[0].trim();
  }
  return req.headers.get('host') ?? new URL(req.url).host;
}

/** True when there is no Origin header, or it matches the request host. */
export function originOk(req: Request, trustProxy: boolean): boolean {
  const origin = req.headers.get('origin');
  if (origin === null) return true;
  try {
    return new URL(origin).host === requestHost(req, trustProxy);
  } catch {
    return false; // includes "null"
  }
}

export async function readJsonBody(req: Request, limit: number): Promise<unknown> {
  const len = req.headers.get('content-length');
  if (len !== null && Number(len) > limit) throw new HttpError(413, 'body_too_large', 'Request body too large');
  if (!req.body) return undefined;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) { void reader.cancel(); throw new HttpError(413, 'body_too_large', 'Request body too large'); }
    chunks.push(value);
  }
  if (total === 0) return undefined;
  const ct = (req.headers.get('content-type') ?? '').toLowerCase();
  if (!ct.startsWith('application/json')) throw new HttpError(415, 'unsupported_media_type', 'Expected application/json');
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  try {
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    throw new HttpError(400, 'bad_json', 'Malformed JSON body');
  }
}

export function json(status: number, body: unknown, headers?: Headers): Response {
  const h = headers ?? new Headers();
  h.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers: h });
}

export function errorResponse(status: number, code: string, error: string): Response {
  return json(status, { error, code });
}

// Keep in sync with apps/web/public/_headers (which covers the static assets).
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

export const SECURITY_HEADERS: [string, string][] = [
  ['Content-Security-Policy', CSP],
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Permissions-Policy', 'microphone=(self), midi=(self), camera=(), geolocation=(), payment=(), usb=()'],
  ['Cross-Origin-Opener-Policy', 'same-origin'],
  ['Cross-Origin-Embedder-Policy', 'require-corp'],
  ['Cross-Origin-Resource-Policy', 'same-origin'],
  ['X-Frame-Options', 'DENY'],
];

/** Returns a copy of `res` with the security headers set (existing values win). */
export function withSecurityHeaders(res: Response, https: boolean): Response {
  if (res.status === 101) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of SECURITY_HEADERS) if (!out.headers.has(k)) out.headers.set(k, v);
  if (https && !out.headers.has('Strict-Transport-Security')) out.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  return out;
}

/** Guests (one-click invite identities) may join rooms, chat, block and report, nothing else. */
