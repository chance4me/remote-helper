import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { AppError } from 'resume-helper-shared';
import { getDb } from '../db/client';
import { auditLog, sessions, users } from '../db/schema';
import { sha256 } from './crypto';

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type AppEnv = { Variables: { user: UserRow; session: SessionRow } };

export const SESSION_COOKIE = 'rh_session';
const WEB_DAYS = 30;
const DEVICE_DAYS = 180;

function scrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, saltB64, keyB64] = stored.split('$');
  if (algo !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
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

export async function audit(actorId: string | null, action: string, entity: string, entityId: string | null, data?: unknown) {
  await getDb().insert(auditLog).values({ actorId, action, entity, entityId, data: data ?? null });
}

export function publicUser(u: UserRow) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, status: u.status, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt };
}
