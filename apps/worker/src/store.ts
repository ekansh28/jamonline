// Relational store backed by one SQLite-backed Durable Object ("Store"), exposed through the subset of
// the D1 API the app uses (prepare/bind/first/all/run, batch). Why not D1: a Durable Object needs no
// separate resource to create, no database id in the config and no migration step: a plain
// `wrangler deploy` (e.g. Cloudflare Workers Builds with its default token) is the whole deploy.
// Schema migrations run inside the object on first use. Single object = single writer, which also
// gives the batch() transactions D1 offered. Scale-out path: shard by key (docs/ARCHITECTURE.md).
import { DurableObject } from 'cloudflare:workers';
import m0001 from '../migrations/0001_init.sql';
import m0002 from '../migrations/0002_app_secrets.sql';
import m0003 from '../migrations/0003_usage.sql';
import m0004 from '../migrations/0004_latency.sql';
import type { Env } from './env.ts';

const MIGRATIONS: [string, string][] = [['0001_init', m0001], ['0002_app_secrets', m0002], ['0003_usage', m0003], ['0004_latency', m0004]];

type P = string | number | null;
type Mode = 'first' | 'all' | 'run';
interface Stmt { sql: string; params: P[] }
interface RunMeta { changes: number; last_row_id: number }
type Result = { rows: Record<string, unknown>[]; meta: RunMeta };

export class Store extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  private migrate() {
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
    const done = new Set(sql.exec<{ name: string }>('SELECT name FROM _migrations').toArray().map((r) => r.name));
    for (const [name, text] of MIGRATIONS) {
      if (done.has(name)) continue;
      this.ctx.storage.transactionSync(() => {
        for (const s of splitSql(text)) sql.exec(s);
        sql.exec('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)', name, Date.now());
      });
    }
  }

  private exec1(s: Stmt): Result {
    const cur = this.ctx.storage.sql.exec(s.sql, ...s.params);
    const rows = cur.toArray() as Record<string, unknown>[];
    const meta: RunMeta = { changes: cur.rowsWritten, last_row_id: 0 };
    if (/^\s*insert/i.test(s.sql)) {
      meta.last_row_id = Number(this.ctx.storage.sql.exec<{ id: number }>('SELECT last_insert_rowid() AS id').one().id);
    }
    return { rows, meta };
  }

  query(s: Stmt, mode: Mode): Result {
    const r = this.exec1(s);
    return mode === 'first' ? { rows: r.rows.slice(0, 1), meta: r.meta } : r;
  }

  /** All statements in one transaction (all or nothing), like D1 batch(). */
  batch(stmts: Stmt[]): Result[] {
    return this.ctx.storage.transactionSync(() => stmts.map((s) => this.exec1(s)));
  }

  /** Test-only raw SQL (the Worker only routes to this when TEST_SQL=1). */
  raw(sqlText: string): Record<string, unknown>[] {
    return this.ctx.storage.sql.exec(sqlText).toArray() as Record<string, unknown>[];
  }
}

/** Splits a migration file into statements (no semicolons inside our string literals). */
export function splitSql(text: string): string[] {
  return text.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------
// D1-compatible facade over the Store object.

/** RPC surface of the Store (typed by hand: SQL rows are not statically Serializable). */
interface StoreStub { query(s: Stmt, mode: Mode): Promise<Result>; batch(s: Stmt[]): Promise<Result[]> }

// Stubs are I/O objects bound to the request that created them, and env outlives requests, so the
// facade keeps only the namespace and makes a fresh stub for every call.
type GetStub = () => StoreStub;

class Prepared {
  readonly stub: GetStub;
  readonly sql: string;
  readonly params: P[];
  constructor(stub: GetStub, sql: string, params: P[] = []) { this.stub = stub; this.sql = sql; this.params = params; }
  bind(...params: unknown[]) { return new Prepared(this.stub, this.sql, params.map(toP)); }
  async first<T>(): Promise<T | null> {
    const r = await this.stub().query({ sql: this.sql, params: this.params }, 'first');
    return (r.rows[0] as T | undefined) ?? null;
  }
  async all<T>(): Promise<{ results: T[]; success: true; meta: RunMeta }> {
    const r = await this.stub().query({ sql: this.sql, params: this.params }, 'all');
    return { results: r.rows as T[], success: true, meta: r.meta };
  }
  async run(): Promise<{ results: unknown[]; success: true; meta: RunMeta }> {
    const r = await this.stub().query({ sql: this.sql, params: this.params }, 'run');
    return { results: r.rows, success: true, meta: r.meta };
  }
}

function toP(v: unknown): P {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string') return v;
  throw new TypeError('Unsupported SQL parameter type: ' + typeof v);
}

export function storeDb(ns: DurableObjectNamespace<Store>, delayMs = 0): D1Database {
  const real = () => ns.get(ns.idFromName('main')) as unknown as StoreStub;
  // DEV_STORE_DELAY_MS (local measuring only): pretend the Store sits far away, one delay per round trip.
  const wait = () => new Promise((r) => setTimeout(r, delayMs));
  const stub: GetStub = delayMs > 0
    ? () => { const s = real(); return { query: async (q, m) => { await wait(); return s.query(q, m); }, batch: async (b) => { await wait(); return s.batch(b); } }; }
    : real;
  const db = {
    prepare: (sql: string) => new Prepared(stub, sql),
    batch: async (stmts: Prepared[]) => {
      const rs = await stub().batch(stmts.map((s) => ({ sql: s.sql, params: s.params })));
      return rs.map((r) => ({ results: r.rows, success: true, meta: r.meta }));
    },
  };
  return db as unknown as D1Database;
}

/** Installs env.DB (the facade) unless a real D1 binding is present. Idempotent. */
export function ensureDb(env: Env): void {
  if (!env.DB && env.STORE) env.DB = storeDb(env.STORE, Number(env.DEV_STORE_DELAY_MS) || 0);
}
