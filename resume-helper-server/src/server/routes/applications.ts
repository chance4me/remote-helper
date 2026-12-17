import { Hono } from 'hono';
import { AppError, applicationInput, applicationPatch, bulkIdsInput, unapplyInput } from 'resume-helper-shared';
import { requireActive, type AppEnv } from '../auth';
import { readBody } from '../http';
import {
  bulkDelete,
  companyApplied,
  getApplication,
  listApplications,
  patchApplication,
  restoreApplication,
  unapply,
  upsertApplication
} from '../services/applications';
import { getStats } from '../services/stats';
import { emptyTrash } from '../services/resumes';

export const applicationRoutes = new Hono<AppEnv>();
for (const p of ['/applications', '/applications/*', '/stats']) applicationRoutes.use(p, requireActive);

applicationRoutes.get('/applications', async (c) => {
  const q = c.req.query();
  const rows = await listApplications(c.get('user'), {
    q: q.q,
    profileId: q.profileId,
    company: q.company,
    status: q.status,
    bidderId: q.bidderId,
    from: q.from,
    to: q.to,
    tz: q.tz,
    trash: q.trash === '1',
    limit: q.limit ? Number(q.limit) : undefined,
    offset: q.offset ? Number(q.offset) : undefined
  });
  return c.json({ applications: rows });
});

/** Auto bid: has this profile applied to this job's company already? (?profileId=&jobId=) */
applicationRoutes.get('/applications/company-check', async (c) => {
  const q = c.req.query();
  if (!q.profileId || !q.jobId) throw new AppError('VALIDATION', 'profileId and jobId are needed.');
  return c.json(await companyApplied(c.get('user'), q.profileId, q.jobId));
});

applicationRoutes.post('/applications', async (c) => {
  const input = await readBody(c, applicationInput);
  const result = await upsertApplication(c.get('user'), input);
  return c.json(result, result.created ? 201 : 200);
});

/** Undo "Mark applied" (job + profile). The resume stays. */
applicationRoutes.post('/applications/unapply', async (c) => c.json(await unapply(c.get('user'), await readBody(c, unapplyInput))));

applicationRoutes.post('/applications/bulk-delete', async (c) => {
  const { ids } = await readBody(c, bulkIdsInput);
  return c.json({ deleted: await bulkDelete(c.get('user'), ids) });
});

/** Permanently delete everything in the trash (with its resumes and history). */
applicationRoutes.post('/applications/empty-trash', async (c) => c.json(await emptyTrash(c.get('user'))));

applicationRoutes.get('/applications/:id', async (c) => c.json({ application: await getApplication(c.get('user'), c.req.param('id')) }));

applicationRoutes.patch('/applications/:id', async (c) => {
  const input = await readBody(c, applicationPatch);
  await patchApplication(c.get('user'), c.req.param('id'), input);
  return c.json({ application: await getApplication(c.get('user'), c.req.param('id')) });
});

applicationRoutes.post('/applications/:id/restore', async (c) => {
  await restoreApplication(c.get('user'), c.req.param('id'));
  return c.json({ ok: true });
});

applicationRoutes.get('/stats', async (c) => c.json(await getStats(c.get('user'), c.req.query())));
