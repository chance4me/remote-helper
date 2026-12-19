import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { AppError } from 'resume-helper-shared';
import { getDb } from '../db/client';
import { sessions, users } from '../db/schema';
import { requireEnv } from '../env';
import { sha256 } from './crypto';

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type AppEnv = { Variables: { user: UserRow; session: SessionRow } };

export const SESSION_COOKIE = 'rh_session';
const WEB_DAYS = 30;
const DEVICE_DAYS = 180;

/*
 * Passwords: the browser sends key = scrypt(password, salt) (resume-helper-shared/password: N=16384, r=8, p=1,
 * 64 bytes). Stored: "scrypt2$<salt>$<sha256(key)>" (base64). A login is one SHA-256 here, so it fits the
 * Workers Free CPU limit, and the stored value cannot be sent back as a key.
 * "scrypt$<salt>$<key>" is the old form (the server hashed the password); migration 0013 converts it, and a login
 * with an old one converts it too.
 */

/** Stored form of a password key. */
export function storedPasswordHash(saltB64: string, keyB64: string): string {
  return `scrypt2$${saltB64}$${createHash('sha256').update(Buffer.from(keyB64, 'base64')).digest('base64')}`;
}

/** Node only (db:seed, tests): what the browser does, then the stored form. Never called by a request. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await new Promise<Buffer>((resolve, reject) => {
    scryptCb(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, k) => (err ? reject(err) : resolve(k)));
  });
  return storedPasswordHash(salt.toString('base64'), key.toString('base64'));
}

/** The salt of a stored hash (for POST /auth/salt). */
export function passwordSaltOf(stored: string): string | null {
  const [algo, salt] = stored.split('$');
  return (algo === 'scrypt2' || algo === 'scrypt') && salt ? salt : null;
}

/** For an email with no account: a salt that looks real and is always the same (no way to tell who has one). */
export function fakePasswordSalt(email: string): string {
  return createHmac('sha256', requireEnv('AUTH_SECRET')).update(`password-salt:${email}`).digest().subarray(0, 16).toString('base64');
}

/** Checks the key the browser sent. `upgrade`: the new stored form when the stored one is old. */
export function verifyPasswordKey(keyB64: string, stored: string): { ok: boolean; upgrade?: string } {
  const [algo, saltB64, hashB64] = stored.split('$');
  if (!saltB64 || !hashB64) return { ok: false };
  const key = Buffer.from(keyB64, 'base64');
  const expected = Buffer.from(hashB64, 'base64');
  if (algo === 'scrypt2') {
    const actual = createHash('sha256').update(key).digest();
    return { ok: actual.length === expected.length && timingSafeEqual(actual, expected) };
  }
  if (algo === 'scrypt') {
    const ok = key.length === expected.length && timingSafeEqual(key, expected);
    return ok ? { ok, upgrade: storedPasswordHash(saltB64, keyB64) } : { ok };
  }
  return { ok: false };
}

export async function createSession(userId: string, kind: 'web' | 'device', name = ''): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const days = kind === 'web' ? WEB_DAYS : DEVICE_DAYS;
  const expiresAt = new Date(Date.now() + days * 86_400_000);
  await getDb().insert(sessions).values({ id: sha256(token), userId, kind, name, expiresAt });
  return { token, expiresAt };
}

export async function revokeSession(token: string): Promise<void> {
  await getDb().update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sha256(token)));
}

export async function revokeAllSessions(userId: string): Promise<void> {
  await getDb()
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

function tokenFrom(c: Context): string | null {
  const header = c.req.header('authorization');
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim() || null;
  return getCookie(c, SESSION_COOKIE) ?? null;
}

/** Find the logged-in user (any status). */
export async function findAuth(c: Context): Promise<{ user: UserRow; session: SessionRow } | null> {
  const token = tokenFrom(c);
  if (!token) return null;
  const db = getDb();
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sha256(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())));
  if (!row) return null;
  if (Date.now() - row.session.lastUsedAt.getTime() > 5 * 60_000) {
    await db.update(sessions).set({ lastUsedAt: new Date() }).where(eq(sessions.id, row.session.id));
  }
  return row;
}

export function statusError(status: UserRow['status']): AppError | null {
  if (status === 'pending') return new AppError('ACCOUNT_PENDING');
  if (status === 'rejected') return new AppError('ACCOUNT_REJECTED');
  if (status === 'suspended') return new AppError('ACCOUNT_SUSPENDED');
  return null;
}

/** Logged in, any status (used by /me). */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = await findAuth(c);
  if (!auth) throw new AppError('UNAUTHORIZED');
  c.set('user', auth.user);
  c.set('session', auth.session);
  await next();
};

/** Logged in and approved. */
export const requireActive: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = await findAuth(c);
  if (!auth) throw new AppError('UNAUTHORIZED');
  const err = statusError(auth.user.status);
  if (err) throw err;
  c.set('user', auth.user);
  c.set('session', auth.session);
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user || user.role !== 'admin') throw new AppError('FORBIDDEN');
  await next();
};

export function publicUser(u: UserRow) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, status: u.status, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt };
}
