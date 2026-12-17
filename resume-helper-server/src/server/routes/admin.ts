import { and, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { AppError, approveInput, assignProfilesInput, USER_STATUSES, type UserStatus } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { auditLog, profileAssignments, sessions, users } from '../../db/schema';
import { audit, publicUser, requireActive, requireAdmin, revokeAllSessions, type AppEnv } from '../auth';
import { readBody } from '../http';
import { setAssignments } from '../services/profiles';

export const adminRoutes = new Hono<AppEnv>();
adminRoutes.use('/admin/*', requireActive, requireAdmin);

adminRoutes.get('/admin/users', async (c) => {
  const status = c.req.query('status');
  const db = getDb();
  const rows = await db
    .select()
    .from(users)
    .where(status && (USER_STATUSES as readonly string[]).includes(status) ? eq(users.status, status as UserStatus) : undefined)
    .orderBy(desc(users.createdAt));
  const assignments = rows.length
    ? await db.select().from(profileAssignments).where(inArray(profileAssignments.userId, rows.map((u) => u.id)))
    : [];
  return c.json({
    users: rows.map((u) => ({ ...publicUser(u), profileIds: assignments.filter((a) => a.userId === u.id).map((a) => a.profileId) }))
  });
});

async function setStatus(actorId: string, id: string, status: UserStatus, extra: Partial<typeof users.$inferInsert> = {}) {
  const [u] = await getDb().update(users).set({ status, ...extra }).where(eq(users.id, id)).returning();
  if (!u) throw new AppError('NOT_FOUND', 'User not found.');
  await audit(actorId, `user.${status}`, 'user', id, extra.role ? { role: extra.role } : undefined);
  return u;
}

adminRoutes.post('/admin/users/:id/approve', async (c) => {
  const actor = c.get('user');
  const input = await readBody(c, approveInput);
  const u = await setStatus(actor.id, c.req.param('id'), 'active', { role: input.role, approvedBy: actor.id, approvedAt: new Date() });
  if (input.profileIds) await setAssignments(actor, u.id, input.profileIds);
  return c.json({ user: publicUser(u) });
});

adminRoutes.post('/admin/users/:id/reject', async (c) => {
  const actor = c.get('user');
  const id = c.req.param('id');
  if (id === actor.id) throw new AppError('VALIDATION', 'You cannot reject yourself.');
  const u = await setStatus(actor.id, id, 'rejected');
  await revokeAllSessions(id);
  return c.json({ user: publicUser(u) });
});

adminRoutes.post('/admin/users/:id/suspend', async (c) => {
  const actor = c.get('user');
  const id = c.req.param('id');
  if (id === actor.id) throw new AppError('VALIDATION', 'You cannot suspend yourself.');
  const u = await setStatus(actor.id, id, 'suspended');
  await revokeAllSessions(id);
  return c.json({ user: publicUser(u) });
});

adminRoutes.post('/admin/users/:id/activate', async (c) => {
  const u = await setStatus(c.get('user').id, c.req.param('id'), 'active');
  return c.json({ user: publicUser(u) });
});

adminRoutes.put('/admin/users/:id/profiles', async (c) => {
  const input = await readBody(c, assignProfilesInput);
  await setAssignments(c.get('user'), c.req.param('id'), input.profileIds);
  return c.json({ ok: true });
});

adminRoutes.get('/admin/users/:id/devices', async (c) => {
  const rows = await getDb()
    .select({ id: sessions.id, kind: sessions.kind, name: sessions.name, createdAt: sessions.createdAt, lastUsedAt: sessions.lastUsedAt, revokedAt: sessions.revokedAt })
    .from(sessions)
    .where(and(eq(sessions.userId, c.req.param('id'))))
    .orderBy(desc(sessions.lastUsedAt));
  return c.json({ devices: rows.map((r) => ({ ...r, id: r.id.slice(0, 16) })) });
});

adminRoutes.get('/admin/audit', async (c) => {
  const rows = await getDb()
    .select({ id: auditLog.id, action: auditLog.action, entity: auditLog.entity, entityId: auditLog.entityId, data: auditLog.data, at: auditLog.at, actor: users.email })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .orderBy(desc(auditLog.at))
    .limit(300);
  return c.json({ entries: rows });
});
