import type { R2BucketLike } from '../src/server/platform';

/** In-memory stand-in for a Cloudflare R2 binding (sorted keys, prefix listing with cursor pages, batch delete). */
export class MemoryR2 implements R2BucketLike {
  readonly data = new Map<string, Uint8Array>();
  async put(key: string, value: ArrayBuffer | ArrayBufferView) {
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    this.data.set(key, new Uint8Array(bytes)); // copy, like a real upload
  }
  async get(key: string) {
    const v = this.data.get(key);
    return v ? { arrayBuffer: async () => v.slice().buffer as ArrayBuffer } : null;
  }
  async head(key: string) {
    return this.data.has(key) ? { key } : null;
  }
  async delete(keys: string | string[]) {
    const list = Array.isArray(keys) ? keys : [keys];
    if (list.length > 1000) throw new Error('R2 deletes at most 1000 keys at once');
    for (const k of list) this.data.delete(k);
  }
  async list({ prefix = '', cursor, limit = 1000 }: { prefix?: string; cursor?: string; limit?: number }) {
    const all = [...this.data.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const page = all.slice(start, start + limit);
    const truncated = start + limit < all.length;
    return { objects: page.map((key) => ({ key })), truncated, cursor: truncated ? String(start + limit) : undefined };
  }
}
