// Jamonline control plane on Cloudflare Workers: REST API (/api/*), WebSocket signaling entry (/ws ->
// Room Durable Object), static SPA (assets binding), and a cron for cleanup. Audio is peer-to-peer WebRTC.
import type { IceConfigResponse, RTCIceServerLike } from '@jam/protocol';
import { authRoutes, sessionUser, sweepSessions as sessionSweep } from './auth.ts';
import { turnCredentials } from './crypto.ts';
import { Db } from './db.ts';
import { config, log, type Env } from './env.ts';
import {
  HttpError, Router, clientIp, errorResponse, json, originOk, readJsonBody, withSecurityHeaders, type Ctx,
} from './http.ts';
import { isolateLimiter, limit } from './ratelimit.ts';
import { roomRoutes, roomStub } from './rooms.ts';
import { socialRoutes } from './social.ts';
import { ticketSecret, verifyTicket } from './tickets.ts';

export { Room } from './room.ts';
export { Store } from './store.ts';
import { ensureDb } from './store.ts';

const router = new Router();

authRoutes(router, async (env, userId, roomIds) => {
  // Close the deleted user's live sockets (code 4002), like the Node server did.
  await Promise.all(roomIds.map((id) => roomStub(env, id).disconnectUser(id, userId).catch((e) => {
    log(env, { level: 'error', msg: 'disconnect_failed', room: id, err: String(e) });
  })));
});
roomRoutes(router);
socialRoutes(router);

const CF_TURN_API = 'https://rtc.live.cloudflare.com/v1/turn/keys';

router.authed('GET', '/api/ice', async (ctx) => {
  const cfg = ctx.cfg;
  const iceServers: RTCIceServerLike[] = [];
  if (cfg.stunUrls.length) iceServers.push({ urls: cfg.stunUrls });
  if (cfg.turnSecret && cfg.turnUrls.length) {
    iceServers.push({ urls: cfg.turnUrls, ...(await turnCredentials(cfg.turnSecret, ctx.user.id, cfg.turnTtl)) });
  }
  if (cfg.cfTurnKeyId && cfg.cfTurnToken) {
    // Cloudflare Realtime TURN: short-lived credentials minted per request.
    try {
      const res = await fetch(`${CF_TURN_API}/${encodeURIComponent(cfg.cfTurnKeyId)}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { authorization: `Bearer ${cfg.cfTurnToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ttl: cfg.turnTtl }),
        // Never hold up a join: without TURN, direct connections still work for most people.
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error('status ' + res.status);
      const body = (await res.json()) as { iceServers?: RTCIceServerLike[] | RTCIceServerLike };
      const list = Array.isArray(body.iceServers) ? body.iceServers : body.iceServers ? [body.iceServers] : [];
      for (const s of list) {
        if (s && (typeof s.urls === 'string' || Array.isArray(s.urls))) {
          // Port 53 (alternate) is blocked by browsers and only causes ICE timeouts: drop it.
          const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => typeof u === 'string' && !/:53(\?|$)/.test(u));
          // Our own STUN list already covers stun: entries.
          if (!s.username && iceServers.length) continue;
          if (urls.length) iceServers.push({ urls, ...(s.username ? { username: s.username } : {}), ...(s.credential ? { credential: s.credential } : {}) });
        }
      }
    } catch (e) {
      log(ctx.env, { level: 'error', msg: 'cf_turn_failed', err: String(e) });
    }
  }
  const res: IceConfigResponse = { iceServers, ttl: cfg.turnTtl };
  return res;
});

router.public('GET', '/api/health', () => ({ ok: true }));

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function handleApi(request: Request, env: Env, exec: ExecutionContext, url: URL, ip: string): Promise<Response> {
  const cfg = config(env);
  const method = request.method;
  if (!isolateLimiter.take('api:' + ip, cfg.rates.api)) throw new HttpError(429, 'rate_limited', 'Too many requests');
  if (method !== 'GET' && method !== 'HEAD') {
    if (request.headers.get('x-jo') !== '1') throw new HttpError(403, 'csrf', 'Missing x-jo header');
    if (!originOk(request, cfg.trustProxy)) throw new HttpError(403, 'bad_origin', 'Cross-origin request rejected');
  }
  const m = router.match(method === 'HEAD' ? 'GET' : method, url.pathname);
  if (m === 'method') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
  if (!m) throw new HttpError(404, 'not_found', 'Not found');
  const user = await sessionUser(new Db(env.DB), request, cfg.sessionCacheMs, m.route.reuseSession === true);
  if (m.route.auth && !user) throw new HttpError(401, 'unauthorized', 'Please log in');
  const body = BODY_METHODS.has(method) ? await readJsonBody(request, cfg.bodyLimit) : undefined;
  const ctx: Ctx = {
    env, cfg, exec, request, url, method, params: m.params, query: url.searchParams, ip, body, user, status: 200, headers: new Headers(),
  };
  const result = await m.route.handler(ctx);
  ctx.headers.set('cache-control', 'no-store');
  if (result === undefined) return new Response(null, { status: 204, headers: ctx.headers });
  return json(ctx.status, result, ctx.headers);
}

async function handleWs(request: Request, env: Env, url: URL, ip: string): Promise<Response> {
  const cfg = config(env);
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 });
  // Cross-site WebSocket hijacking guard
  if (!originOk(request, cfg.trustProxy)) return new Response(null, { status: 403 });
  if (!(await limit(env, 'wsUpgrade', ip))) return new Response(null, { status: 429 });
  const t = await verifyTicket(await ticketSecret(env), url.searchParams.get('ticket') ?? '');
  if (!t) return new Response(null, { status: 401 });
  const headers = new Headers(request.headers);
  headers.set('x-jo-ticket', JSON.stringify(t));
  return roomStub(env, t.roomId).fetch(new Request(request.url, { headers }));
}

/** Only reached for requests the assets layer did not answer: non-navigation requests for missing
 *  files (404, like the Node server) and client routes fetched without Sec-Fetch-Mode (SPA fallback). */
async function handleStatic(request: Request, env: Env, url: URL): Promise<Response> {
  const notFound = () => errorResponse(404, 'not_found', 'Not found');
  if (request.method !== 'GET' && request.method !== 'HEAD') return notFound();
  if (request.headers.get('upgrade')) return notFound();
  let rel: string;
  try { rel = decodeURIComponent(url.pathname); } catch { return notFound(); }
  const last = rel.slice(rel.lastIndexOf('/') + 1);
  if (rel.startsWith('/assets/') || last.includes('.') || rel.includes('\0')) return notFound();
  const res = await env.ASSETS.fetch(new Request(new URL('/', url), { method: request.method, headers: request.headers }));
  const out = new Response(res.body, res);
  out.headers.set('cache-control', 'no-cache');
  return out;
}

export default {
  async fetch(request, env, exec): Promise<Response> {
    ensureDb(env);
    const start = Date.now();
    const cfg = config(env);
    let url: URL;
    try { url = new URL(request.url); } catch { return errorResponse(400, 'bad_request', 'Bad URL'); }
    const ip = clientIp(request, cfg.trustProxy);
    const https = url.protocol === 'https:';
    // never log query strings (tickets) or invite codes
    const path = url.pathname.startsWith('/api/invites/') ? '/api/invites/:code' : url.pathname.slice(0, 200);
    let res: Response;
    try {
      if (url.pathname === '/ws') return await handleWs(request, env, url, ip);
      // Test-only raw SQL against the Store (never enabled in production: TEST_SQL is not a deployed var).
      if (url.pathname === '/api/__test/sql' && env.TEST_SQL === '1' && env.STORE) {
        const q = await request.text();
        const stub = env.STORE.get(env.STORE.idFromName('main')) as unknown as { raw(q: string): Promise<unknown> };
        return Response.json(await stub.raw(q));
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) res = await handleApi(request, env, exec, url, ip);
      else res = await handleStatic(request, env, url);
    } catch (e) {
      if (e instanceof HttpError) res = errorResponse(e.status, e.code, e.message);
      else {
        log(env, { level: 'error', msg: 'unhandled', path, err: e instanceof Error ? e.stack : String(e) });
        res = errorResponse(500, 'internal', 'Internal server error');
      }
      if (path.startsWith('/api')) res.headers.set('cache-control', 'no-store');
    }
    if (cfg.log && path.startsWith('/api')) log(env, { msg: 'req', method: request.method, path, status: res.status, ms: Date.now() - start });
    return withSecurityHeaders(res, https);
  },

  /** Cron: expired sessions, stale guests, and occupancy reconciliation for rooms whose sockets may
   *  have been dropped without a close event (e.g. during a deploy). */
  async scheduled(_event, env): Promise<void> {
    ensureDb(env);
    const db = new Db(env.DB);
    await sessionSweep(db);
    isolateLimiter.sweep(60 * 60_000);
    const stale = await db.all<{ id: string }>('SELECT id FROM rooms WHERE occupancy > 0 AND last_active_at < ? LIMIT 500', Date.now() - 10 * 60_000);
    for (const r of stale) {
      try { await roomStub(env, r.id).sync(r.id); } catch (e) { log(env, { level: 'error', msg: 'room_sync_failed', room: r.id, err: String(e) }); }
    }
  },
} satisfies ExportedHandler<Env>;
