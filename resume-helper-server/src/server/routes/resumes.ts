import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { AppError } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { jobs, profiles, resumeVersions } from '../../db/schema';
import { requireActive, type AppEnv } from '../auth';
import { assignedProfileIds, canAccessProfile } from '../services/profiles';
import { APPLIED_KEEP_MESSAGE, deleteResumes } from '../services/resumes';
import { readBody } from '../http';
import { bulkIdsInput, resumeFileBase } from 'resume-helper-shared';

/** Resumes: only their JSON is stored. The dashboard and the extension make the PDF and the DOCX from it. */
export const resumeRoutes = new Hono<AppEnv>();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Generated resumes (newest first). Bidders see only their assigned profiles. */
resumeRoutes.get('/resumes', requireActive, async (c) => {
  const user = c.get('user');
  const profileId = c.req.query('profileId');
  const where = [];
  if (profileId) where.push(eq(resumeVersions.profileId, profileId));
  if (user.role !== 'admin') {
    const ids = await assignedProfileIds(user.id);
    if (!ids.length) return c.json({ resumes: [] });
    where.push(inArray(resumeVersions.profileId, ids));
  }
  const rows = await getDb()
    .select({
      id: resumeVersions.id,
      createdAt: resumeVersions.createdAt,
      ready: sql<boolean>`${resumeVersions.pageCount} is not null`,
      pageCount: resumeVersions.pageCount,
      warnings: resumeVersions.warnings,
      needsReview: resumeVersions.needsReview,
      promptVersion: resumeVersions.promptVersion,
      taskId: resumeVersions.taskId,
      jobId: jobs.id,
      title: jobs.title,
      company: jobs.company,
      profileId: profiles.id,
      profileName: profiles.name,
      profileColor: profiles.color
    })
    .from(resumeVersions)
    .innerJoin(jobs, eq(jobs.id, resumeVersions.jobId))
    .innerJoin(profiles, eq(profiles.id, resumeVersions.profileId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(resumeVersions.createdAt))
    .limit(Math.min(Number(c.req.query('limit') ?? 200), 1000));
  return c.json({ resumes: rows });
});

/** One resume with its JSON: what the browser makes the PDF / DOCX from. `fileBase`: "First_Last_Resume" (no extension). */
resumeRoutes.get('/resumes/:id', requireActive, async (c) => {
  const id = c.req.param('id');
  const [rv] = UUID_RE.test(id) ? await getDb().select().from(resumeVersions).where(eq(resumeVersions.id, id)) : [];
  if (!rv) throw new AppError('NOT_FOUND', 'Resume not found.');
  if (!(await canAccessProfile(c.get('user'), rv.profileId))) throw new AppError('FORBIDDEN');
  const json = rv.json as { resume?: { contact?: { name?: string } } };
  return c.json({ resume: { ...rv, ready: rv.pageCount !== null }, fileBase: resumeFileBase(json.resume?.contact?.name) });
});

/** Delete one resume (its record). */
resumeRoutes.delete('/resumes/:id', requireActive, async (c) => {
  const r = await deleteResumes(c.get('user'), [c.req.param('id')]);
  if (r.keptApplied) throw new AppError('CONFLICT', APPLIED_KEEP_MESSAGE);
  return c.json(r);
});

/** Delete many resumes at once. */
resumeRoutes.post('/resumes/bulk-delete', requireActive, async (c) => {
  const { ids } = await readBody(c, bulkIdsInput);
  return c.json(await deleteResumes(c.get('user'), ids)); // { deleted, keptApplied }
});
