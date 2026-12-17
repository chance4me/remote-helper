import { drizzle } from 'drizzle-orm/postgres-js';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const g = globalThis as unknown as { __rhDb?: Db; __rhSql?: ReturnType<typeof postgres> };

/** One shared connection pool (kept across Next.js hot reloads). */
export function getDb(): Db {
  if (!g.__rhDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env.local and fill it in.');
    g.__rhSql = postgres(url, { max: 10, onnotice: () => {} });
    g.__rhDb = drizzle(g.__rhSql, { schema }) as unknown as Db;
  }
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
