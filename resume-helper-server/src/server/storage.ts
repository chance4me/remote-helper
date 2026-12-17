import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Storage interface: local disk now, Vercel Blob / R2 later (same methods). */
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

function safeKey(key: string): string {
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

const g = globalThis as unknown as { __rhStorage?: FileStorage };

export function getStorage(): FileStorage {
  if (!g.__rhStorage) {
    g.__rhStorage = new LocalDiskStorage(path.resolve(process.cwd(), process.env.STORAGE_DIR || './storage'));
  }
  return g.__rhStorage;
}

export function setStorage(storage: FileStorage): void {
  g.__rhStorage = storage;
}
