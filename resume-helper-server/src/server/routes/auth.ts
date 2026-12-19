import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { AppError, loginInput, saltInput, signupInput } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { users } from '../../db/schema';
import {
  SESSION_COOKIE,
  createSession,
  fakePasswordSalt,
  passwordSaltOf,
  publicUser,
  requireUser,
  revokeSession,
  statusError,
  storedPasswordHash,
  verifyPasswordKey,
  type AppEnv
} from '../auth';
import { clientIp, publicOrigin, rateLimit, readBody } from '../http';
import { profileSummary, listProfiles } from '../services/profiles';

export const authRoutes = new Hono<AppEnv>();

/** Step 1 of a login: the salt the browser hashes the password with. Unknown emails get a fake, stable one. */
authRoutes.post('/auth/salt', async (c) => {
  const { email } = await readBody(c, saltInput);
  rateLimit(`salt:${clientIp(c)}`, 30, 60_000);
  const [user] = await getDb().select({ passwordHash: users.passwordHash }).from(users).where(eq(users.email, email));
  return c.json({ salt: (user && passwordSaltOf(user.passwordHash)) || fakePasswordSalt(email) });
});

authRoutes.post('/auth/signup', async (c) => {
  const input = await readBody(c, signupInput);
  rateLimit(`signup:${clientIp(c)}`, 10, 60 * 60_000);
  const db = getDb();
  const [exists] = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email));
  if (exists) throw new AppError('EMAIL_TAKEN');
  const [user] = await db
    .insert(users)
    .values({ email: input.email, name: input.name, passwordHash: storedPasswordHash(input.salt, input.key) })
    .returning();
  const { token, expiresAt } = await createSession(user!.id, 'web', 'browser');
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', expires: expiresAt, secure: publicOrigin(c).startsWith('https') });
  return c.json({ user: publicUser(user!) }, 201);
});

authRoutes.post('/auth/login', async (c) => {
  const input = await readBody(c, loginInput);
  rateLimit(`login:${clientIp(c)}:${input.email}`, 8, 60_000);
  const [user] = await getDb().select().from(users).where(eq(users.email, input.email));
  if (!user) throw new AppError('INVALID_LOGIN');
  const check = verifyPasswordKey(input.key, user.passwordHash);
  if (!check.ok) throw new AppError('INVALID_LOGIN');
  if (check.upgrade) await getDb().update(users).set({ passwordHash: check.upgrade }).where(eq(users.id, user.id));
  if (user.status === 'rejected' || user.status === 'suspended') throw statusError(user.status)!;
  if (input.device && user.status !== 'active') throw statusError(user.status)!;

  await getDb().update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
  if (input.device) {
    const { token } = await createSession(user.id, 'device', input.deviceName || 'Chrome extension');
    return c.json({ token, user: publicUser(user) });
  }
  const { token, expiresAt } = await createSession(user.id, 'web', 'browser');
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', expires: expiresAt, secure: publicOrigin(c).startsWith('https') });
  return c.json({ user: publicUser(user) });
});

authRoutes.post('/auth/logout', async (c) => {
  const header = c.req.header('authorization');
  const token = header?.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : getCookie(c, SESSION_COOKIE);
  if (token) await revokeSession(token);
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

authRoutes.get('/me', requireUser, async (c) => {
  const user = c.get('user');
  const profiles = user.status === 'active' ? (await listProfiles(user)).map(profileSummary) : [];
  return c.json({ user: publicUser(user), profiles });
});
