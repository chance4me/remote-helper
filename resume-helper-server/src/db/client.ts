import { drizzle } from 'drizzle-orm/postgres-js';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { cloudflare, onCloudflareWorkers, type CloudflareBindings, type RequestContextLike } from '../server/platform';
import * as schema from './schema';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const g = globalThis as unknown as { __rhDb?: Db; __rhSql?: ReturnType<typeof postgres> };

/**
 * Cloudflare Workers: one client per request (a Worker cannot reuse a socket across requests). The Workers runtime
 * closes the request's sockets when the request ends; an explicit sql.end() is not used because postgres.js's
 * Workers socket then logs "This socket has been closed" for every request.
 */
const perRequest = new WeakMap<RequestContextLike, Db>();

/** Hyperdrive when it is bound (recommended in front of Supabase), else the DATABASE_URL secret. */
function workersConnectionString(env: CloudflareBindings): string {
  const url = env.HYPERDRIVE?.connectionString || process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set (wrangler secret put DATABASE_URL) and no HYPERDRIVE binding exists.');
  return url;
}

function workersDb(): Db {
  const { env, ctx } = cloudflare();
  const existing = perRequest.get(ctx);
  if (existing) return existing;
  const url = workersConnectionString(env);
  const sql = postgres(url, {
    max: 5,
    onnotice: () => {},
    // Supabase's transaction pooler (port 6543) does not support prepared statements.
    prepare: !env.HYPERDRIVE && new URL(url).port === '6543' ? false : undefined,
    // No PostgreSQL array columns in this schema: skip the per-connection type lookup (one round trip per request).
    fetch_types: false
  });
  const db = drizzle(sql, { schema }) as unknown as Db;
  perRequest.set(ctx, db);
  return db;
}

/**
 * Connection pool settings for a long-running process (next dev / next start, the worker):
 * - idle connections close after 20 s: a pooler (Supabase Supavisor) or the network (router, VPN) drops idle sockets
 *   silently, and a query on such a socket hangs ~20 s and fails with "read ECONNRESET";
 * - each connection lives at most 30 min, and a new one gives up after 10 s instead of hanging;
 * - at most DB_POOL_MAX (default 5) connections per process: `pnpm dev` runs two processes (server + worker) and
 *   Supabase's session pooler allows 15 clients in all ("max clients reached in session mode").
 */
export const POOL_OPTIONS = {
  max: Number(process.env.DB_POOL_MAX) || 5,
  idle_timeout: 20,
  max_lifetime: 30 * 60,
  connect_timeout: 10
} as const;

const CONNECTION_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'CONNECTION_CLOSED', 'CONNECTION_ENDED', 'CONNECTION_DESTROYED', 'CONNECT_TIMEOUT']);

/** The database connection broke or could not be made (not a wrong query): worth trying again. */
export function isDbConnectionError(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof code === 'string' && CONNECTION_CODES.has(code)) return true;
    if (typeof message === 'string' && /EMAXCONNSESSION|max clients reached|Connection terminated|server closed the connection/i.test(message)) return true;
  }
  return false;
}

/** One shared connection pool (kept across Next.js hot reloads). On Cloudflare Workers: per request. */
export function getDb(): Db {
  if (g.__rhDb) return g.__rhDb;
  if (onCloudflareWorkers()) return workersDb();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env.local and fill it in.');
  g.__rhSql = postgres(url, { ...POOL_OPTIONS, onnotice: () => {} });
  g.__rhDb = drizzle(g.__rhSql, { schema }) as unknown as Db;
  return g.__rhDb;
}

/** Tests use an in-memory database (PGlite). */
export function setDb(db: Db): void {
  g.__rhDb = db;
}

export async function closeDb(): Promise<void> {
  await g.__rhSql?.end({ timeout: 5 });
  g.__rhSql = undefined;
  g.__rhDb = undefined;
}

export { schema };
