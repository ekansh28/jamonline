// Test harness: every start() boots a real `wrangler dev --local` (workerd + miniflare) on a random port
// with fresh local D1 / Durable Object state (a copy of a migrated template) and its own vars.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import type { ServerMsg } from '@jam/protocol';
import type { RateRules } from '../src/rates.ts';

const ROOT = resolve(import.meta.dirname, '..');
const WRANGLER = resolve(ROOT, '../../node_modules/wrangler/bin/wrangler.js');
const run = promisify(execFile);
const ENV = { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', CI: '1' };

export interface Overrides {
  rates?: Partial<RateRules>;
  ticketTtlMs?: number;
  idleUnlistMs?: number;
  trustProxy?: boolean;
  stunUrls?: string[];
  turnUrls?: string[];
  turnSecret?: string;
  /** serve this directory as the static assets instead of ../web/dist */
  assets?: string;
}

export interface TestServer {
  base: string;
  wsBase: string;
  /** run SQL against this instance's local D1 (read-only inspection in tests) */
  sql<T = any>(query: string): Promise<T[]>;
  close(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}

/** Migrated empty D1 state, shared by all test processes (keyed by the migrations' content). */
async function template(): Promise<string> {
  const h = createHash('sha256');
  for (const f of ['migrations/0001_init.sql']) h.update(readFileSync(join(ROOT, f)));
  const dir = join(tmpdir(), 'jo-d1-template-' + h.digest('hex').slice(0, 12));
  if (existsSync(dir)) return dir;
  const work = mkdtempSync(join(tmpdir(), 'jo-d1-build-'));
  await run(process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', work], { cwd: ROOT, env: ENV });
  try { renameSync(work, dir); } catch { rmSync(work, { recursive: true, force: true }); }
  return dir;
}

export async function start(o: Overrides = {}): Promise<TestServer> {
  const state = mkdtempSync(join(tmpdir(), 'jo-wd-'));
  const persist = join(state, 'p');
  cpSync(await template(), persist, { recursive: true });
  const rates: Partial<RateRules> = {
    auth: { capacity: 1000, windowMs: 60_000 }, join: { capacity: 1000, windowMs: 60_000 }, roomCreate: { capacity: 1000, windowMs: 60_000 },
    ...o.rates,
  };
  const vars: Record<string, string> = {
    SECRET: 'test-secret-' + Math.random(),
    PBKDF2_ITERATIONS: '1000',
    LOG: process.env.JO_LOG ?? '0',
    RATE_LIMITS: JSON.stringify(rates),
    TRUST_PROXY: o.trustProxy ? '1' : '0',
    STUN_URLS: (o.stunUrls ?? ['stun:stun.l.google.com:19302']).join(','),
    TURN_URLS: (o.turnUrls ?? []).join(','),
    TURN_SECRET: o.turnSecret ?? '',
    CF_TURN_KEY_ID: '',
    CF_TURN_KEY_API_TOKEN: '',
    ...(o.ticketTtlMs !== undefined ? { TICKET_TTL_MS: String(o.ticketTtlMs) } : {}),
    ...(o.idleUnlistMs !== undefined ? { IDLE_UNLIST_MS: String(o.idleUnlistMs) } : {}),
  };
  // An explicit env file means a developer's .dev.vars never leaks into tests.
  const envFile = join(state, 'test.env');
  writeFileSync(envFile, Object.entries(vars).map(([k, v]) => `${k}='${v}'`).join('\n') + '\n');
  const port = await freePort();
  const inspector = await freePort();
  const args = [WRANGLER, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspector),
    '--persist-to', persist, '--env-file', envFile, '--test-scheduled', '--show-interactive-dev-session=false', '--log-level', process.env.JO_TEST_LOG ? 'log' : 'warn'];
  if (o.assets) args.push('--assets', o.assets);
  const child: ChildProcess = spawn(process.execPath, args, { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout!.on('data', (d) => { output += d; });
  child.stderr!.on('data', (d) => { output += d; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('wrangler dev exited:\n' + output);
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) { child.kill('SIGKILL'); throw new Error('wrangler dev did not start:\n' + output); }
    await sleep(150);
  }
  if (process.env.JO_TEST_LOG) child.stdout!.pipe(process.stdout);
  return {
    base,
    wsBase: `ws://127.0.0.1:${port}`,
    async sql(query) {
      const { stdout } = await run(process.execPath, [WRANGLER, 'd1', 'execute', 'DB', '--local', '--persist-to', persist, '--json', '--command', query], { cwd: ROOT, env: ENV });
      const parsed = JSON.parse(stdout.slice(stdout.indexOf('[')));
      return parsed[0].results;
    },
    async close() {
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once('exit', r));
        child.kill('SIGTERM');
        await Promise.race([exited, sleep(5000)]);
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      rmSync(state, { recursive: true, force: true });
    },
  };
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
    const onClosed = (code: number, reason: string) => {
      if (this.closed) return;
      this.closed = { code, reason };
      this.closeWaiters.forEach((f) => f());
    };
    this.ws.on('close', (code, reason) => onClosed(code, reason.toString()));
    // Count the server's close frame as "closed": workerd only drops the TCP connection several seconds
    // after a server-initiated closing handshake, and `ws` waits for that before emitting 'close'.
    this.ws.once('open', () => {
      (this.ws as unknown as { _receiver?: { on(e: string, f: (code: number, reason: Buffer) => void): void } })._receiver
        ?.on('conclude', (code, reason) => onClosed(code, reason.toString()));
    });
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

  next<T extends ServerMsg['t']>(t: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true, timeout = 4000): Promise<Extract<ServerMsg, { t: T }>> {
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

  waitClose(timeout = 4000): Promise<{ code: number; reason: string }> {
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
