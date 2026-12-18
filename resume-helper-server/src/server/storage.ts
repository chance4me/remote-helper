import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { cloudflare, type R2BucketLike } from './platform';

/**
 * Storage interface: local disk for development (STORAGE_DRIVER=local, the default) and Cloudflare R2 in
 * production (STORAGE_DRIVER=r2). Same keys either way ("resumes/<profile>/<folder>/<file>", "snapshots/…"),
 * so the database's file references stay valid when files are copied from disk to the bucket.
 */
export interface FileStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  exists(key: string): Promise<boolean>;
  remove(key: string): Promise<void>;
  /** Remove a folder and everything in it (no error if it does not exist). */
  removeFolder(prefix: string): Promise<void>;
  /** Move a folder to a new name (merged into the target when it exists). False when there was nothing to move. */
  moveFolder(from: string, to: string): Promise<boolean>;
}

export function safeKey(key: string): string {
  const clean = key.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some((p) => p === '..' || p === '')) throw new Error(`Bad storage key: ${key}`);
  return clean;
}

export class LocalDiskStorage implements FileStorage {
  constructor(private readonly root: string) {}

  private full(key: string): string {
    return path.join(this.root, ...safeKey(key).split('/'));
  }

  async put(key: string, data: Buffer): Promise<void> {
    const file = this.full(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.full(key));
    } catch {
      return null;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.full(key));
      return true;
    } catch {
      return false;
    }
  }

  async remove(key: string): Promise<void> {
    await rm(this.full(key), { force: true });
  }

  async removeFolder(prefix: string): Promise<void> {
    await rm(this.full(prefix), { recursive: true, force: true });
  }

  async moveFolder(from: string, to: string): Promise<boolean> {
    const src = this.full(from);
    const dst = this.full(to);
    if (!(await this.exists(from))) return false;
    await mkdir(path.dirname(dst), { recursive: true });
    try {
      await rename(src, dst);
    } catch {
      // the target exists already (or the folder is on another drive): copy into it, then remove the old one
      await cp(src, dst, { recursive: true, force: false, errorOnExist: false });
      await rm(src, { recursive: true, force: true });
    }
    return true;
  }
}

function validKey(key: string): string | null {
  try {
    return safeKey(key);
  } catch {
    return null;
  }
}

/**
 * Cloudflare R2 (Workers binding). Object keys are the same keys the local disk uses as paths; a "folder" is a key
 * prefix ending in "/". Behaves like LocalDiskStorage: exists() is true for a file or a non-empty folder,
 * moveFolder() merges into an existing target without overwriting files there.
 */
export class R2Storage implements FileStorage {
  /** `bucket` is a getter: the binding comes from the Workers env of the current request. */
  constructor(private readonly bucket: () => R2BucketLike) {}

  async put(key: string, data: Buffer): Promise<void> {
    await this.bucket().put(safeKey(key), data);
  }

  // An invalid key reads as "not there" (like the disk driver). R2 errors are NOT swallowed: a hiccup must never
  // look like a missing file (dropMissingResumes() removes resumes whose PDF is missing).
  async get(key: string): Promise<Buffer | null> {
    const k = validKey(key);
    if (!k) return null;
    const obj = await this.bucket().get(k);
    return obj ? Buffer.from(await obj.arrayBuffer()) : null;
  }

  async exists(key: string): Promise<boolean> {
    const k = validKey(key);
    if (!k) return false;
    if (await this.bucket().head(k)) return true;
    const { objects } = await this.bucket().list({ prefix: `${k}/`, limit: 1 });
    return objects.length > 0;
  }

  async remove(key: string): Promise<void> {
    await this.bucket().delete(safeKey(key));
  }

  /** All keys under a folder (every page of the listing). */
  private async keysUnder(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket().list({ prefix: `${safeKey(prefix)}/`, cursor, limit: 1000 });
      keys.push(...page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return keys;
  }

  async removeFolder(prefix: string): Promise<void> {
    const keys = await this.keysUnder(prefix);
    keys.push(safeKey(prefix)); // like `rm -r`: a file at that exact path goes too
    for (let i = 0; i < keys.length; i += 1000) await this.bucket().delete(keys.slice(i, i + 1000));
  }

  async moveFolder(from: string, to: string): Promise<boolean> {
    const src = safeKey(from);
    const dst = safeKey(to);
    const keys = await this.keysUnder(src);
    if (!keys.length) return false;
    for (const key of keys) {
      const target = `${dst}${key.slice(src.length)}`;
      // merge like the disk copy (force: false): a file already in the target folder is kept
      if (!(await this.bucket().head(target))) {
        const obj = await this.bucket().get(key);
        if (obj) await this.bucket().put(target, await obj.arrayBuffer());
      }
    }
    for (let i = 0; i < keys.length; i += 1000) await this.bucket().delete(keys.slice(i, i + 1000));
    return true;
  }
}

/** The R2 binding of the current Workers request (named FILES in wrangler.jsonc). */
function workersBucket(): R2BucketLike {
  const bucket = cloudflare().env.FILES;
  if (!bucket) throw new Error('STORAGE_DRIVER=r2 but the R2 binding "FILES" is missing (see wrangler.jsonc).');
  return bucket;
}

const g = globalThis as unknown as { __rhStorage?: FileStorage };

/** STORAGE_DRIVER: "local" (default; folder STORAGE_DIR) or "r2" (Cloudflare Workers, binding FILES). */
export function getStorage(): FileStorage {
  if (!g.__rhStorage) {
    const driver = (process.env.STORAGE_DRIVER || 'local').trim().toLowerCase();
    if (driver === 'r2') g.__rhStorage = new R2Storage(workersBucket);
    else if (driver === 'local') g.__rhStorage = new LocalDiskStorage(path.resolve(process.cwd(), process.env.STORAGE_DIR || './storage'));
    else throw new Error(`STORAGE_DRIVER must be "local" or "r2" (got "${driver}").`);
  }
  return g.__rhStorage;
}

export function setStorage(storage: FileStorage): void {
  g.__rhStorage = storage;
}
