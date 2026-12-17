import path from 'node:path';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { loadEnv } from '../env';
import { closeDb, getDb } from './client';

loadEnv();

async function main() {
  const db = getDb();
  console.log('Applying migrations ...');
  await migrate(db as never, { migrationsFolder: path.resolve(process.cwd(), 'drizzle') });
  console.log('Database is up to date.');
  await closeDb();
}

main().catch(async (err) => {
  const cause = err?.cause;
  console.error('Migration failed:', err?.message ?? err);
  if (cause) console.error('Reason:', cause.message ?? cause, cause.code ? `(PostgreSQL code ${cause.code})` : '');
  if (cause?.code === '42501') {
    console.error('The database user has no permission. Fix (as postgres): ALTER DATABASE bidder OWNER TO app;');
  }
  if (['ECONNREFUSED', 'EACCES', 'ETIMEDOUT'].includes(cause?.code) || /ECONNREFUSED/.test(String(cause?.message ?? err?.message ?? err))) {
    console.error('Is PostgreSQL running? Check the Windows service "postgresql-x64-17".');
  }
  await closeDb();
  process.exit(1);
});
