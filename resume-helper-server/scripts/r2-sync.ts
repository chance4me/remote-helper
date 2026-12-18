/* Copies the local storage folder to Cloudflare R2 and checks that every file the database points to is there.

   The keys are the same on disk and in R2 ("resumes/<profile>/<folder>/<file>.pdf", "snapshots/…"), so the
   database's file references (files.key, snapshots.file_key) keep working without any change.

   Run from resume-helper-server, with the R2 S3 API credentials (Cloudflare dashboard → R2 → Manage API tokens):
     R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET   (environment or .env.local)
     DATABASE_URL  the database whose references are checked (Supabase after the data move)
     STORAGE_DIR   local folder to copy from (default ./storage)

     pnpm r2:sync              check only: what is referenced, what is on disk, what is in R2
     pnpm r2:sync --upload     upload the files that are on disk but not in R2 (existing objects are never overwritten)

   Exit code 1 while any file referenced by the database is missing from R2. */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { AwsClient } from 'aws4fetch';
import postgres from 'postgres';
import { loadEnv, requireEnv } from '../src/env';

export interface S3Like {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

export function bucketUrl(accountId: string, bucket: string): string {
  return `https://${accountId}.r2.cloudflarestorage.com/${encodeURIComponent(bucket)}`;
}

const encodeKey = (key: string) => key.split('/').map(encodeURIComponent).join('/');
const xmlText = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Every key in the bucket (ListObjectsV2, all pages). */
export async function listBucketKeys(s3: S3Like, base: string): Promise<Set<string>> {
  const keys = new Set<string>();
  let token: string | undefined;
  do {
    const q = new URLSearchParams({ 'list-type': '2', 'max-keys': '1000' });
    if (token) q.set('continuation-token', token);
    const res = await s3.fetch(`${base}?${q}`);
    const xml = await res.text();
    if (!res.ok) throw new Error(`R2 list failed (${res.status}): ${xml.slice(0, 300)}`);
    for (const m of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) keys.add(xmlText(m[1]!));
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlText(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '') : undefined;
  } while (token);
  return keys;
}

export async function putObject(s3: S3Like, base: string, key: string, body: Uint8Array): Promise<void> {
  // If-None-Match: * -> never overwrite an object that is already in the bucket
  const res = await s3.fetch(`${base}/${encodeKey(key)}`, { method: 'PUT', body: body as BodyInit, headers: { 'if-none-match': '*' } });
  if (!res.ok && res.status !== 412) throw new Error(`R2 upload of ${key} failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
}

/** Every file below `root`, as storage keys ("a/b/c.pdf"). */
export async function localKeys(root: string): Promise<Set<string>> {
  const out = new Set<string>();
  const walk = async (dir: string, prefix: string) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const key = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), key);
      else if (e.isFile()) out.add(key);
    }
  };
  await walk(root, '');
  return out;
}

export interface SyncReport {
  referenced: number;
  onDisk: number;
  inBucket: number;
  uploaded: string[];
  missingEverywhere: string[];
  missingInBucket: string[];
}

export async function sync(opts: { s3: S3Like; base: string; storageDir: string; referenced: string[]; upload: boolean; log?: (s: string) => void }): Promise<SyncReport> {
  const log = opts.log ?? (() => {});
  const disk = await localKeys(opts.storageDir);
  const bucket = await listBucketKeys(opts.s3, opts.base);
  const uploaded: string[] = [];
  if (opts.upload) {
    for (const key of [...disk].sort()) {
      if (bucket.has(key)) continue;
      await putObject(opts.s3, opts.base, key, await readFile(path.join(opts.storageDir, ...key.split('/'))));
      bucket.add(key);
      uploaded.push(key);
      if (uploaded.length % 50 === 0) log(`  uploaded ${uploaded.length} …`);
    }
  }
  const referenced = [...new Set(opts.referenced)];
  return {
    referenced: referenced.length,
    onDisk: disk.size,
    inBucket: bucket.size,
    uploaded,
    missingEverywhere: referenced.filter((k) => !bucket.has(k) && !disk.has(k)).sort(),
    missingInBucket: referenced.filter((k) => !bucket.has(k)).sort()
  };
}

async function main() {
  loadEnv();
  const upload = process.argv.includes('--upload');
  const base = bucketUrl(requireEnv('R2_ACCOUNT_ID'), requireEnv('R2_BUCKET'));
  const s3 = new AwsClient({ accessKeyId: requireEnv('R2_ACCESS_KEY_ID'), secretAccessKey: requireEnv('R2_SECRET_ACCESS_KEY'), service: 's3', region: 'auto' });
  const storageDir = path.resolve(process.cwd(), process.env.STORAGE_DIR || './storage');
  if (!(await stat(storageDir).catch(() => null))) console.log(`Note: local folder ${storageDir} does not exist (nothing to upload).`);

  const sql = postgres(requireEnv('DATABASE_URL'), { max: 1, onnotice: () => {} });
  let referenced: string[];
  try {
    const rows = await sql<{ key: string }[]>`select key from files union select file_key as key from snapshots`;
    referenced = rows.map((r) => r.key);
  } finally {
    await sql.end({ timeout: 5 });
  }

  console.log(`${upload ? 'Uploading to' : 'Checking'} R2 bucket "${process.env.R2_BUCKET}" from ${storageDir} …`);
  const r = await sync({ s3, base, storageDir, referenced, upload, log: console.log });
  console.log(`Referenced by the database: ${r.referenced}`);
  console.log(`Files on disk:              ${r.onDisk}`);
  console.log(`Objects in the bucket:      ${r.inBucket}${upload ? ` (uploaded now: ${r.uploaded.length})` : ''}`);
  if (r.missingEverywhere.length) {
    console.log(`\nReferenced but on neither disk nor R2 (already missing before the move): ${r.missingEverywhere.length}`);
    for (const k of r.missingEverywhere.slice(0, 20)) console.log(`  ${k}`);
  }
  const fixable = r.missingInBucket.filter((k) => !r.missingEverywhere.includes(k));
  if (fixable.length) {
    console.log(`\nOn disk but NOT in R2: ${fixable.length}${upload ? '' : '  -> run: pnpm r2:sync --upload'}`);
    for (const k of fixable.slice(0, 20)) console.log(`  ${k}`);
  }
  if (r.missingInBucket.length) process.exit(1);
  console.log('\nOK: every file the database references is in R2.');
}

const isMain = process.argv[1] && /r2-sync\.ts$/.test(process.argv[1]);
if (isMain) {
  main().catch((err) => {
    console.error('r2:sync failed:', err?.message ?? err);
    process.exit(1);
  });
}
