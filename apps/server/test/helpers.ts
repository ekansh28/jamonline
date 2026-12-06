import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import type { ServerMsg } from '@jam/protocol';
import type { ConfigOverrides } from '../src/config.ts';
import { createServer, type JamServer } from '../src/server.ts';

export interface TestServer { base: string; wsBase: string; jam: JamServer; close(): Promise<void> }

export async function start(overrides: ConfigOverrides = {}): Promise<TestServer> {
  const jam = createServer({
    dbPath: ':memory:', log: false, scryptN: 1024, host: '127.0.0.1',
    ...overrides,
    rates: { auth: { capacity: 1000, windowMs: 60_000 }, join: { capacity: 1000, windowMs: 60_000 }, roomCreate: { capacity: 1000, windowMs: 60_000 }, ...overrides.rates },
  });
  await new Promise<void>((r) => jam.server.listen(0, '127.0.0.1', r));
  const port = (jam.server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}`, jam, close: () => jam.close() };
}

export interface Res<T = any> { status: number; body: T; headers: Headers }

/** Minimal cookie-jar HTTP client. */
export class Client {
  base: string;
  cookie = '';
  user: any = null;
  constructor(base: string) { this.base = base; }

  async req<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res<T>> {
    const h: Record<string, string> = { 'x-jo': '1', ...headers };
    if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    if (this.cookie) h.cookie = this.cookie;
    const res = await fetch(this.base + path, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const sc = res.headers.getSetCookie();
    for (const c of sc) {
      const [kv] = c.split(';');
      const [, val] = kv.split('=');
      this.cookie = val ? kv : '';
    }
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined, headers: res.headers };
  }
  get<T = any>(p: string) { return this.req<T>('GET', p); }
  post<T = any>(p: string, b: unknown = {}) { return this.req<T>('POST', p, b); }
}

let seq = 0;
export async function newUser(base: string, profile?: Record<string, unknown>, handle?: string): Promise<Client> {
  const c = new Client(base);
  const h = handle ?? `user${process.pid % 1000}_${++seq}`;
  const r = await c.post('/api/auth/register', { handle: h, displayName: h.toUpperCase(), password: 'longpassword-123' });
  if (r.status !== 201) throw new Error('register failed ' + JSON.stringify(r.body));
  c.user = r.body.user;
  if (profile) {
    const p = await c.req('PATCH', '/api/me', profile);
    if (p.status !== 200) throw new Error('patch failed ' + JSON.stringify(p.body));
    c.user = p.body.user;
  }
  return c;
}

export const roomBody = (o: Record<string, unknown> = {}) => ({ name: 'Test Room', mode: 'live', visibility: 'public', capacity: 8, ...o });

/** WebSocket wrapper that buffers messages and lets tests await specific ones. */
export class WsClient {
  ws: WebSocket;
  msgs: ServerMsg[] = [];
  closed: { code: number; reason: string } | null = null;
  private waiters: { pred: (m: ServerMsg) => boolean; resolve: (m: ServerMsg) => void }[] = [];
  private closeWaiters: (() => void)[] = [];

  constructor(url: string, headers?: Record<string, string>) {
    this.ws = new WebSocket(url, { headers });
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerMsg;
      this.msgs.push(m);
      for (const w of [...this.waiters]) if (w.pred(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(m); }
    });
    this.ws.on('close', (code, reason) => { this.closed = { code, reason: reason.toString() }; this.closeWaiters.forEach((f) => f()); });
    this.ws.on('error', () => {});
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) return resolve();
      this.ws.once('open', () => resolve());
      this.ws.once('unexpected-response', (_req, res) => reject(new Error('status ' + res.statusCode)));
      this.ws.once('error', reject);
    });
  }

  next<T extends ServerMsg['t']>(t: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true, timeout = 2000): Promise<Extract<ServerMsg, { t: T }>> {
    const p = (m: ServerMsg) => m.t === t && pred(m as Extract<ServerMsg, { t: T }>);
    const found = this.msgs.find(p);
    if (found) { this.msgs.splice(this.msgs.indexOf(found), 1); return Promise.resolve(found as Extract<ServerMsg, { t: T }>); }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${t}`)), timeout);
      this.waiters.push({ pred: p, resolve: (m) => { clearTimeout(timer); this.msgs.splice(this.msgs.indexOf(m), 1); resolve(m as Extract<ServerMsg, { t: T }>); } });
    });
  }

  has(t: ServerMsg['t'], pred: (m: any) => boolean = () => true) { return this.msgs.some((m) => m.t === t && pred(m)); }

  send(m: unknown) { this.ws.send(JSON.stringify(m)); }

  waitClose(timeout = 2000): Promise<{ code: number; reason: string }> {
    if (this.closed) return Promise.resolve(this.closed);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for close')), timeout);
      this.closeWaiters.push(() => { clearTimeout(timer); resolve(this.closed!); });
    });
  }

  close() { this.ws.close(); }
}

export async function joinWs(s: TestServer, c: Client, roomId: string, body: Record<string, unknown> = {}) {
  const j = await c.post(`/api/rooms/${roomId}/join`, body);
  if (j.status !== 200) throw new Error('join failed ' + JSON.stringify(j.body));
  const w = new WsClient(`${s.wsBase}${j.body.wsUrl}?ticket=${encodeURIComponent(j.body.ticket)}`);
  await w.open();
  const welcome = await w.next('welcome');
  return { w, welcome, join: j.body };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
