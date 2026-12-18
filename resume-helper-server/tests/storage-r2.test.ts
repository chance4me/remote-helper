import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalDiskStorage, R2Storage, type FileStorage } from '../src/server/storage';
import { MemoryR2 } from './memory-r2';

const buf = (s: string) => Buffer.from(s, 'utf8');

const drivers: Array<[string, () => FileStorage]> = [
  ['local disk', () => new LocalDiskStorage(mkdtempSync(path.join(tmpdir(), 'rh-storage-')))],
  [
    'R2',
    () => {
      const bucket = new MemoryR2();
      return new R2Storage(() => bucket);
    }
  ]
];

describe.each(drivers)('file storage contract: %s', (_name, make) => {
  it('put / get / exists / remove', async () => {
    const s = make();
    expect(await s.get('resumes/a/one.pdf')).toBeNull();
    await s.put('resumes/a/one.pdf', buf('%PDF-1'));
    expect((await s.get('resumes/a/one.pdf'))?.toString()).toBe('%PDF-1');
    expect(await s.exists('resumes/a/one.pdf')).toBe(true);
    expect(await s.exists('resumes/a'), 'a folder with files exists').toBe(true);
    expect(await s.exists('resumes/b')).toBe(false);
    expect(await s.exists('resumes/a/on'), 'a key prefix is not a folder').toBe(false);
    await s.remove('resumes/a/one.pdf');
    expect(await s.get('resumes/a/one.pdf')).toBeNull();
    await s.remove('resumes/a/never.pdf'); // no error
  });

  it('accepts Windows-style keys and refuses unsafe ones', async () => {
    const s = make();
    await s.put('snapshots\\2026-01-01\\x.html', buf('<html>'));
    expect((await s.get('snapshots/2026-01-01/x.html'))?.toString()).toBe('<html>');
    await expect(s.put('../escape.txt', buf('x'))).rejects.toThrow(/Bad storage key/);
    // reads of an invalid key: "not there", like the disk driver always did
    expect(await s.get('a//b')).toBeNull();
    expect(await s.exists('../x')).toBe(false);
  });

  it('removeFolder removes everything under the folder, nothing else', async () => {
    const s = make();
    await s.put('resumes/p/job-1/a.pdf', buf('1'));
    await s.put('resumes/p/job-1/a.docx', buf('2'));
    await s.put('resumes/p/job-10/a.pdf', buf('3'));
    await s.removeFolder('resumes/p/job-1');
    expect(await s.exists('resumes/p/job-1')).toBe(false);
    expect(await s.get('resumes/p/job-1/a.pdf')).toBeNull();
    expect((await s.get('resumes/p/job-10/a.pdf'))?.toString()).toBe('3');
    await s.removeFolder('resumes/none'); // no error
  });

  it('moveFolder renames a folder; false when there is nothing to move', async () => {
    const s = make();
    expect(await s.moveFolder('resumes/old', 'resumes/new')).toBe(false);
    await s.put('resumes/old/j1/r.pdf', buf('pdf'));
    await s.put('resumes/old/j2/r.docx', buf('docx'));
    expect(await s.moveFolder('resumes/old', 'resumes/new')).toBe(true);
    expect(await s.exists('resumes/old')).toBe(false);
    expect((await s.get('resumes/new/j1/r.pdf'))?.toString()).toBe('pdf');
    expect((await s.get('resumes/new/j2/r.docx'))?.toString()).toBe('docx');
  });

  it('moveFolder merges into an existing folder without overwriting its files', async () => {
    const s = make();
    await s.put('resumes/old/j1/r.pdf', buf('from-old'));
    await s.put('resumes/old/j3/r.pdf', buf('only-old'));
    await s.put('resumes/new/j1/r.pdf', buf('kept'));
    expect(await s.moveFolder('resumes/old', 'resumes/new')).toBe(true);
    expect((await s.get('resumes/new/j1/r.pdf'))?.toString()).toBe('kept');
    expect((await s.get('resumes/new/j3/r.pdf'))?.toString()).toBe('only-old');
    expect(await s.exists('resumes/old')).toBe(false);
  });

  it('keeps binary data intact', async () => {
    const s = make();
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    await s.put('files/bin.dat', bytes);
    expect(Buffer.compare((await s.get('files/bin.dat'))!, bytes)).toBe(0);
  });
});

describe('R2 storage: large folders', () => {
  it('lists and deletes past one 1000-key page', async () => {
    const bucket = new MemoryR2();
    const s = new R2Storage(() => bucket);
    for (let i = 0; i < 2501; i++) await bucket.put(`snapshots/big/${String(i).padStart(5, '0')}.html`, buf('x'));
    await bucket.put('snapshots/other.html', buf('y'));
    await s.removeFolder('snapshots/big');
    expect([...bucket.data.keys()]).toEqual(['snapshots/other.html']);
  });
});
