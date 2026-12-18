import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { setDb, type Db } from '../src/db/client';
import * as schema from '../src/db/schema';
import { hashPassword } from '../src/server/auth';
import { LocalDiskStorage, R2Storage, setStorage, type FileStorage } from '../src/server/storage';
import { MemoryR2 } from './memory-r2';

process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.AUTH_SECRET = 'test-auth-secret';
process.env.CRON_SECRET = 'test-cron-secret';

const here = path.dirname(fileURLToPath(import.meta.url));

export const SAMPLE_RESUME = JSON.parse(readFileSync(path.join(here, '../../resume-helper-shared/test/fixtures/sample-resume.json'), 'utf8'));

/** A tiny but well-formed-looking PDF (page tree says 1 page). */
export function fakePdfBase64(pages = 1): string {
  const body = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count ${pages} >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`;
  return Buffer.from(body.padEnd(400, ' '), 'latin1').toString('base64');
}

export interface TestCtx {
  db: Db;
  client: PGlite;
  storageDir: string;
  /** The file storage the API uses: local disk, or (TEST_STORAGE=r2) the R2 driver on an in-memory bucket. */
  storage: FileStorage;
  call: (method: string, url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) => Promise<{ status: number; json: any; headers: Headers }>;
}

export async function setupTest(): Promise<TestCtx> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: path.join(here, '../drizzle') });
  setDb(db as unknown as Db);
  const storageDir = mkdtempSync(path.join(tmpdir(), 'rh-test-'));
  const storage: FileStorage =
    process.env.TEST_STORAGE === 'r2' ? new R2Storage(((bucket) => () => bucket)(new MemoryR2())) : new LocalDiskStorage(storageDir);
  setStorage(storage);
  const { app } = await import('../src/server/app');

  const call: TestCtx['call'] = async (method, url, opts = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.request(`http://localhost${url}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json, headers: res.headers };
  };

  return { db: db as unknown as Db, client, storageDir, storage, call };
}

let userSeq = 0;

/** Create a user directly in the DB and log in with a device token. */
export async function makeUser(
  ctx: TestCtx,
  opts: { role?: 'admin' | 'bidder'; status?: 'pending' | 'active' | 'suspended' | 'rejected'; email?: string } = {}
): Promise<{ id: string; email: string; token: string; password: string }> {
  userSeq += 1;
  const email = opts.email ?? `user${userSeq}-${Date.now()}@test.local`;
  const password = 'correct-horse-battery';
  const [u] = await ctx.db
    .insert(schema.users)
    .values({ email, name: `User ${userSeq}`, passwordHash: await hashPassword(password), role: opts.role ?? 'bidder', status: opts.status ?? 'active' })
    .returning();
  let token = '';
  if ((opts.status ?? 'active') === 'active') {
    const r = await ctx.call('POST', '/api/auth/login', { body: { email, password, device: true, deviceName: 'test' } });
    token = r.json.token;
  }
  return { id: u!.id, email, token, password };
}

export async function makeProfile(ctx: TestCtx, adminToken: string, extra: Record<string, unknown> = {}) {
  const r = await ctx.call('POST', '/api/profiles', {
    token: adminToken,
    body: {
      name: 'Jane Example',
      email: 'jane@example.com',
      prompt: 'Tailor my resume.\nTITLE: {{JOB_TITLE}}\nCOMPANY: {{COMPANY}}\nJD:\n{{JOB_DESCRIPTION}}',
      fields: { phone: '+1 555 000 1111', city: 'Austin', state: 'TX' },
      ...extra
    }
  });
  if (r.status !== 201) throw new Error(`profile create failed: ${JSON.stringify(r.json)}`);
  return r.json.profile as { id: string; slug: string; name: string };
}

let jobSeq = 0;

/**
 * A Jobright job. Each one is at its own company ("Acme Research 3-7, Inc."): one application per company per
 * profile (V5-177) would skip a second job of one company. `company` puts it at that company.
 */
export async function makeJob(ctx: TestCtx, token: string, n = 1, opts: { company?: string } = {}) {
  const company = opts.company ?? `Acme Research ${n}-${++jobSeq}, Inc.`;
  const r = await ctx.call('POST', '/api/jobs/capture', {
    token,
    body: {
      source: 'jobright',
      url: `https://jobright.ai/jobs/info/job${n}x${Date.now()}`,
      title: `Program Analyst ${n}`,
      company,
      description: `Job description number ${n}. Needs PPBE and Power BI.`,
      companyInfo: { name: company, foundedYear: 2016, employeeMin: 51, employeeMax: 200, sizeRaw: '51-200' }
    }
  });
  if (r.status !== 201 && r.status !== 200) throw new Error(`job capture failed: ${JSON.stringify(r.json)}`);
  return r.json.job as { id: string; title: string };
}
