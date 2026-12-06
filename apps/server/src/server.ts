import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { IceConfigResponse, RTCIceServerLike } from '@jam/protocol';
import { Auth } from './auth.ts';
import { resolveConfig, type Config, type ConfigOverrides } from './config.ts';
import type { AppCtx } from './context.ts';
import { Db } from './db.ts';
import {
  HttpError, Router, clientIp, makeLogger, originOk, readJsonBody, sendError, sendJson, setSecurityHeaders, truncateIp, type Ctx,
} from './http.ts';
import { RateLimiter } from './ratelimit.ts';
import { Rooms } from './rooms.ts';
import { Signaling } from './signaling.ts';
import { Social } from './social.ts';
import { serveStatic } from './static.ts';
import { Tickets } from './tickets.ts';

export interface JamServer {
  server: http.Server;
  config: Config;
  app: AppCtx;
  close(): Promise<void>;
}

/** coturn REST-API ("use-auth-secret") credentials. */
export function turnCredentials(secret: string, userId: string, ttlSec: number, nowMs = Date.now()) {
  const username = `${Math.floor(nowMs / 1000) + ttlSec}:${userId}`;
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential };
}

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createServer(overrides: ConfigOverrides = {}): JamServer {
  const config = resolveConfig(overrides);
  const db = new Db(config.dbPath);
  const limiter = new RateLimiter();
  const log = makeLogger(config.log);
  const app: AppCtx = { config, db, limiter, log };

  const tickets = new Tickets(config.secret, config.ticketTtlMs);
  const auth = new Auth(app);
  const rooms = new Rooms(app, tickets);
  const social = new Social(app, auth);
  const router = new Router();
  let signaling: Signaling | null = null;

  auth.routes(router, (userId) => signaling?.disconnectUser(userId));
  rooms.routes(router);
  social.routes(router);

  router.authed('GET', '/api/ice', (ctx) => {
    const iceServers: RTCIceServerLike[] = [];
    if (config.stunUrls.length) iceServers.push({ urls: config.stunUrls });
    if (config.turnSecret && config.turnUrls.length) {
      iceServers.push({ urls: config.turnUrls, ...turnCredentials(config.turnSecret, ctx.user.id, config.turnTtl) });
    }
    const res: IceConfigResponse = { iceServers, ttl: config.turnTtl };
    return res;
  });

  router.public('GET', '/api/health', () => ({ ok: true }));

  async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, method: string, url: URL, ip: string) {
    res.setHeader('cache-control', 'no-store');
    if (!limiter.take('api:' + ip, config.rates.api)) throw new HttpError(429, 'rate_limited', 'Too many requests');
    if (method !== 'GET' && method !== 'HEAD') {
      if (req.headers['x-jo'] !== '1') throw new HttpError(403, 'csrf', 'Missing x-jo header');
      if (!originOk(req, config.trustProxy)) throw new HttpError(403, 'bad_origin', 'Cross-origin request rejected');
    }
    const m = router.match(method === 'HEAD' ? 'GET' : method, url.pathname);
    if (m === 'method') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
    if (!m) throw new HttpError(404, 'not_found', 'Not found');
    const user = auth.sessionUser(req);
    if (m.route.auth && !user) throw new HttpError(401, 'unauthorized', 'Please log in');
    const body = BODY_METHODS.has(method) ? await readJsonBody(req, config.bodyLimit) : undefined;
    const ctx: Ctx = { req, res, method, path: url.pathname, params: m.params, query: url.searchParams, ip, body, user, status: 200 };
    const result = await m.route.handler(ctx);
    if (result === undefined) { res.statusCode = 204; res.end(); return; }
    sendJson(res, ctx.status, result);
  }

  const server = http.createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, async (req, res) => {
    const start = performance.now();
    const method = req.method ?? 'GET';
    const ip = clientIp(req, config.trustProxy);
    let path = '/';
    res.on('finish', () => {
      log({ msg: 'req', method, path, status: res.statusCode, ms: Math.round((performance.now() - start) * 10) / 10, ip: truncateIp(ip) });
    });
    setSecurityHeaders(res, config);
    try {
      let url: URL;
      try { url = new URL(req.url ?? '/', 'http://x'); } catch { throw new HttpError(400, 'bad_request', 'Bad URL'); }
      // never log query strings (tickets) or invite codes
      path = url.pathname.startsWith('/api/invites/') ? '/api/invites/:code' : url.pathname.slice(0, 200);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        await handleApi(req, res, method, url, ip);
      } else if (!(config.production && serveStatic(req, res, config.webDist, url.pathname))) {
        throw new HttpError(404, 'not_found', 'Not found');
      }
    } catch (e) {
      if (res.headersSent) { res.destroy(); return; }
      if (e instanceof HttpError) {
        if (e.status === 413) res.setHeader('connection', 'close');
        sendError(res, e.status, e.code, e.message);
      } else {
        log({ level: 'error', msg: 'unhandled', path, err: e instanceof Error ? e.stack : String(e) });
        sendError(res, 500, 'internal', 'Internal server error');
      }
    }
  });

  signaling = new Signaling(app, server, rooms, auth, tickets);

  const sweep = setInterval(() => {
    try {
      rooms.sweep();
      tickets.sweep();
      auth.sweepSessions();
      limiter.sweep(60 * 60_000);
    } catch (e) {
      log({ level: 'error', msg: 'sweep_failed', err: String(e) });
    }
  }, config.sweepMs);
  sweep.unref();

  let closed = false;
  return {
    server,
    config,
    app,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(sweep);
      await signaling?.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      db.close();
    },
  };
}
