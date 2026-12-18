import { getCloudflareContext } from '@opennextjs/cloudflare';

/**
 * Where the server runs. Locally (Windows / `pnpm dev` / `pnpm start` / tests) it is Node.js; in production it is
 * Cloudflare Workers (built with OpenNext). Only Workers-specific code paths ask this.
 */
export function onCloudflareWorkers(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
}

/** The subset of the Cloudflare R2 binding the file storage uses (see src/server/storage.ts). */
export interface R2ObjectLike {
  key: string;
}
export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | ArrayBufferView): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  head(key: string): Promise<unknown | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options: { prefix?: string; cursor?: string; limit?: number }): Promise<{ objects: R2ObjectLike[]; truncated: boolean; cursor?: string }>;
}

/** Bindings declared in wrangler.jsonc. Secrets and plain vars arrive in process.env (OpenNext copies them). */
export interface CloudflareBindings {
  /** R2 bucket with resume PDFs / DOCX files, snapshots and other stored files. */
  FILES?: R2BucketLike;
  /** Optional Hyperdrive config in front of Supabase PostgreSQL. */
  HYPERDRIVE?: { connectionString: string };
}

export interface RequestContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

/** The Cloudflare env + per-request execution context (only valid while a Workers request is being handled). */
export function cloudflare(): { env: CloudflareBindings; ctx: RequestContextLike } {
  const c = getCloudflareContext();
  return { env: c.env as unknown as CloudflareBindings, ctx: c.ctx as unknown as RequestContextLike };
}
