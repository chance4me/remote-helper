import { and, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { AppError } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { jobs, profiles, resumeVersions } from '../../db/schema';
import { findAuth, requireActive, statusError, type AppEnv } from '../auth';
import { signFileLink, verifyFileLink } from '../crypto';
import { getFileRow } from '../services/files';
import { assignedProfileIds, canAccessProfile } from '../services/profiles';
import { APPLIED_KEEP_MESSAGE, deleteResumes } from '../services/resumes';
import { publicOrigin, readBody } from '../http';
import { bulkIdsInput } from 'resume-helper-shared';
import { getStorage } from '../storage';

export const fileRoutes = new Hono<AppEnv>();

/** Download: with a session, or with a short-lived signed link (?exp&sig). */
fileRoutes.get('/files/:id', async (c) => {
  const id = c.req.param('id');
  const file = await getFileRow(id);
  if (!file) throw new AppError('NOT_FOUND', 'File not found.');
  const signed = verifyFileLink(id, c.req.query('exp'), c.req.query('sig'));
  if (!signed) {
    const auth = await findAuth(c);
    if (!auth) throw new AppError('UNAUTHORIZED');
    const err = statusError(auth.user.status);
    if (err) throw err;
    if (file.profileId && !(await canAccessProfile(auth.user, file.profileId))) throw new AppError('FORBIDDEN');
  }
  const data = await getStorage().get(file.key);
  if (!data) throw new AppError('NOT_FOUND', 'The file is missing from storage.');
  const download = c.req.query('download') === '1';
  return new Response(new Uint8Array(data), {
    headers: {
      'content-type': file.mime,
      'content-length': String(data.length),
      'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${file.fileName.replace(/"/g, '')}"`,
      'cache-control': 'private, max-age=60'
    }
  });
});

fileRoutes.get('/files/:id/link', requireActive, async (c) => {
  const id = c.req.param('id');
  const file = await getFileRow(id);
  if (!file) throw new AppError('NOT_FOUND', 'File not found.');
  if (file.profileId && !(await canAccessProfile(c.get('user'), file.profileId))) throw new AppError('FORBIDDEN');
  const { exp, sig } = signFileLink(id);
  // `path` is what callers should use (the extension adds its own server address); `url` for a browser tab here
  const path = `/api/files/${id}?exp=${exp}&sig=${sig}`;
  return c.json({ url: `${publicOrigin(c)}${path}`, path, fileName: file.fileName });
});

/** Generated resumes (newest first). Bidders see only their assigned profiles. */
fileRoutes.get('/resumes', requireActive, async (c) => {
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
      folder: resumeVersions.folder,
      pdfFileId: resumeVersions.pdfFileId,
      docxFileId: resumeVersions.docxFileId,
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

fileRoutes.get('/resumes/:id', requireActive, async (c) => {
  const [rv] = await getDb().select().from(resumeVersions).where(eq(resumeVersions.id, c.req.param('id')));
  if (!rv) throw new AppError('NOT_FOUND', 'Resume not found.');
  if (!(await canAccessProfile(c.get('user'), rv.profileId))) throw new AppError('FORBIDDEN');
  return c.json({ resume: rv });
});

/** Delete one resume (PDF + DOCX files and the record). */
fileRoutes.delete('/resumes/:id', requireActive, async (c) => {
  const r = await deleteResumes(c.get('user'), [c.req.param('id')]);
  if (r.keptApplied) throw new AppError('CONFLICT', APPLIED_KEEP_MESSAGE);
  return c.json(r);
});

/** Delete many resumes at once. */
fileRoutes.post('/resumes/bulk-delete', requireActive, async (c) => {
  const { ids } = await readBody(c, bulkIdsInput);
  return c.json(await deleteResumes(c.get('user'), ids)); // { deleted, keptApplied }
});
