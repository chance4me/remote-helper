import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sync, type S3Like } from '../scripts/r2-sync';

/** A fake R2 S3 endpoint: ListObjectsV2 (2 keys per page, to test paging) and conditional PUT. */
function fakeS3(initial: Record<string, string>) {
  const objects = new Map(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)]));
  const base = 'https://acc.r2.cloudflarestorage.com/bucket';
  const s3: S3Like = {
    async fetch(url, init) {
      const u = new URL(url);
      if (!init?.method || init.method === 'GET') {
        const keys = [...objects.keys()].sort();
        const start = Number(u.searchParams.get('continuation-token') || 0);
        const page = keys.slice(start, start + 2);
        const more = start + 2 < keys.length;
        const xml = `<ListBucketResult>${page.map((k) => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key></Contents>`).join('')}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ''}</ListBucketResult>`;
        return new Response(xml);
      }
      const key = decodeURIComponent(u.pathname.replace('/bucket/', ''));
      if ((init.headers as Record<string, string>)['if-none-match'] === '*' && objects.has(key)) return new Response('', { status: 412 });
      objects.set(key, Buffer.from(init.body as Uint8Array));
      return new Response('');
    }
  };
  return { s3, base, objects };
}

function disk(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'rh-r2sync-'));
  for (const [k, v] of Object.entries(files)) {
    const p = path.join(root, ...k.split('/'));
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, v);
  }
  return root;
}

describe('r2:sync (copy local storage to R2, check DB references)', () => {
  it('check only: reports what is missing in R2, uploads nothing', async () => {
    const { s3, base, objects } = fakeS3({ 'resumes/a/x.pdf': 'old' });
    const storageDir = disk({ 'resumes/a/x.pdf': 'old', 'resumes/a/y.docx': 'y', 'snapshots/2026-01-01/s.html': 's' });
    const r = await sync({ s3, base, storageDir, referenced: ['resumes/a/x.pdf', 'resumes/a/y.docx', 'resumes/gone.pdf'], upload: false });
    expect(r.uploaded).toEqual([]);
    expect(r.missingInBucket).toEqual(['resumes/a/y.docx', 'resumes/gone.pdf']);
    expect(r.missingEverywhere).toEqual(['resumes/gone.pdf']);
    expect(objects.size).toBe(1);
  });

  it('--upload: copies missing files with the same keys, never overwrites, pages through the listing', async () => {
    const { s3, base, objects } = fakeS3({ 'a/1': 'r2-version', 'a/2': '2', 'a/3': '3' });
    const storageDir = disk({ 'a/1': 'disk-version', 'resumes/p & q/r.pdf': 'pdf', 'snapshots/d/s.html': 'html' });
    const r = await sync({ s3, base, storageDir, referenced: ['a/1', 'resumes/p & q/r.pdf', 'snapshots/d/s.html'], upload: true });
    expect(r.uploaded.sort()).toEqual(['resumes/p & q/r.pdf', 'snapshots/d/s.html']);
    expect(r.missingInBucket).toEqual([]);
    expect(objects.get('a/1')!.toString()).toBe('r2-version');
    expect(objects.get('resumes/p & q/r.pdf')!.toString()).toBe('pdf');
    // running again uploads nothing
    const again = await sync({ s3, base, storageDir, referenced: [], upload: true });
    expect(again.uploaded).toEqual([]);
  });
});
