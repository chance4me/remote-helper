import type { Context } from 'hono';
import { AppError, ERRORS, type ErrorCode } from 'resume-helper-shared';
import type { ZodType } from 'zod';
import { isDbConnectionError } from '../db/client';

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const first = issues[0];
    throw new AppError('VALIDATION', first ? `${first.path ? `${first.path}: ` : ''}${first.message}` : undefined, issues);
  }
  return result.data;
}

export async function readBody<T>(c: Context, schema: ZodType<T>): Promise<T> {
  let json: unknown;
  try {
    json = await c.req.json();
  } catch {
    throw new AppError('VALIDATION', 'The request body must be JSON.');
  }
  return parse(schema, json);
}

export function errorBody(code: ErrorCode, message?: string, detail?: unknown) {
  return { error: { code, message: message || ERRORS[code].message, ...(detail !== undefined ? { detail } : {}) } };
}

export function handleError(err: unknown, c: Context): Response {
  if (err instanceof AppError) {
    return c.json(errorBody(err.code, err.message, err.detail), err.http as 400);
  }
  if (isDbConnectionError(err)) {
    // the database connection broke (or the pool is full): the extension waits and tries again by itself
    const cause = (err as { cause?: { code?: string } }).cause?.code ?? (err as { code?: string }).code ?? '';
    console.warn(`[api] database connection problem on ${c.req.method} ${c.req.path}${cause ? ` (${cause})` : ''}`);
    return c.json(errorBody('SERVER_OFFLINE', 'The server lost its database connection for a moment. Try again.'), 503);
  }
  console.error('[api] unexpected error', err);
  return c.json(errorBody('UNKNOWN'), 500);
}

/** Simple in-memory limiter (per server process). */
const hits = new Map<string, number[]>();
export function rateLimit(key: string, max: number, windowMs: number): void {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  if (list.length > max) throw new AppError('RATE_LIMITED');
}

export function clientIp(c: Context): string {
  // cf-connecting-ip: the real client address on Cloudflare (Workers, or a Cloudflare tunnel)
  return c.req.header('cf-connecting-ip')?.trim() || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local';
}

/**
 * The address the caller used to reach this server: PUBLIC_URL when it is set; else the host a tunnel / proxy
 * forwarded (ngrok, Cloudflare, nginx: X-Forwarded-Host / -Proto); else the Host header. Never a hard-coded
 * "localhost": behind ngrok the request itself says http://localhost:3000.
 */
export function publicOrigin(c: Context): string {
  const env = (process.env.PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  if (env) return env;
  const first = (h: string | undefined) => h?.split(',')[0]?.trim() || '';
  const own = new URL(c.req.url);
  const host = first(c.req.header('x-forwarded-host')) || first(c.req.header('host')) || own.host;
  const proto = first(c.req.header('x-forwarded-proto')) || own.protocol.replace(/:$/, '');
  return `${proto}://${host}`;
}
