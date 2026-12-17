import { and, desc, eq, isNull, like } from 'drizzle-orm';
import { Hono } from 'hono';
import { AppError } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { sessions } from '../../db/schema';
import { requireActive, type AppEnv } from '../auth';

export const deviceRoutes = new Hono<AppEnv>();
deviceRoutes.use('/devices', requireActive);
deviceRoutes.use('/devices/*', requireActive);

/** My extension logins (device tokens). The id shown is a short prefix of the token hash. */
deviceRoutes.get('/devices', async (c) => {
  const rows = await getDb()
    .select({ id: sessions.id, name: sessions.name, createdAt: sessions.createdAt, lastUsedAt: sessions.lastUsedAt })
    .from(sessions)
    .where(and(eq(sessions.userId, c.get('user').id), eq(sessions.kind, 'device'), isNull(sessions.revokedAt)))
    .orderBy(desc(sessions.lastUsedAt));
  return c.json({ devices: rows.map((r) => ({ ...r, id: r.id.slice(0, 16) })) });
});

deviceRoutes.delete('/devices/:prefix', async (c) => {
  const prefix = c.req.param('prefix');
  if (!/^[0-9a-f]{16}$/.test(prefix)) throw new AppError('VALIDATION', 'Bad device id.');
  const user = c.get('user');
  const rows = await getDb()
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(like(sessions.id, `${prefix}%`), user.role === 'admin' ? undefined : eq(sessions.userId, user.id), eq(sessions.kind, 'device')))
    .returning({ id: sessions.id });
  if (!rows.length) throw new AppError('NOT_FOUND', 'Device not found.');
  return c.json({ ok: true });
});
