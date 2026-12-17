import { and, eq, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { AppError } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { applications, applySessions, coverLetters, files, jobs, resumeDeletions, resumeVersions, tasks } from '../../db/schema';
import type { UserRow } from '../auth';
import { audit } from '../auth';
import { getStorage } from '../storage';
import { assertProfileAccess, canAccessProfile } from './profiles';

type ResumeRow = typeof resumeVersions.$inferSelect;

/**
 * Delete resume versions completely: DB row, PDF + DOCX files (DB rows and files on disk) and the folder.
 * The finished tasks that made them are deleted too (with their log): otherwise the task stays
 * "ready" and the extension keeps showing "Resume ready" for a resume that is gone.
 * Links from applications are cleared first. No access check here (callers check).
 */
async function removeResumeRows(rows: ResumeRow[], counts?: { tasks: number }): Promise<number> {
  if (!rows.length) return 0;
  const db = getDb();
  const storage = getStorage();
  const ids = rows.map((r) => r.id);
  await db.update(applications).set({ resumeVersionId: null }).where(inArray(applications.resumeVersionId, ids));
  const taskIds = [...new Set(rows.map((r) => r.taskId).filter((x): x is string => !!x))];
  const madeBy = await db.select({ id: tasks.id }).from(tasks).where(inArray(tasks.resumeVersionId, ids));
  const allTaskIds = [...new Set([...taskIds, ...madeBy.map((t) => t.id)])];
  await db.update(tasks).set({ resumeVersionId: null }).where(inArray(tasks.resumeVersionId, ids));
  if (allTaskIds.length) {
    const gone = await db.delete(tasks).where(and(inArray(tasks.id, allTaskIds), ne(tasks.status, 'running'))).returning({ id: tasks.id }); // events cascade
    if (counts) counts.tasks += gone.length;
  }
  await db.delete(resumeVersions).where(inArray(resumeVersions.id, ids));
  // remember "resume deleted" for the Jobs list filter (gone with the job if the job is deleted)
  const pairs = [...new Map(rows.map((r) => [`${r.jobId}|${r.profileId}`, { jobId: r.jobId, profileId: r.profileId }])).values()];
  await db
    .insert(resumeDeletions)
    .values(pairs)
    .onConflictDoUpdate({ target: [resumeDeletions.jobId, resumeDeletions.profileId], set: { deletedAt: new Date() } });
  const fileIds = rows.flatMap((r) => [r.pdfFileId, r.docxFileId]).filter((x): x is string => !!x);
  if (fileIds.length) {
    const fileRows = await db.select().from(files).where(inArray(files.id, fileIds));
    await db.delete(files).where(inArray(files.id, fileIds));
    for (const f of fileRows) await storage.remove(f.key);
  }
  for (const r of rows) await storage.removeFolder(r.folder);
  return rows.length;
}

async function assertNotRunning(rows: ResumeRow[]) {
  const taskIds = rows.map((r) => r.taskId).filter((x): x is string => !!x);
  if (!taskIds.length) return;
  const running = await getDb()
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(inArray(tasks.id, taskIds), eq(tasks.status, 'running')));
  if (running.length) throw new AppError('CONFLICT', 'A resume is still being generated. Wait until it finishes, or cancel the task first.');
}

export const APPLIED_KEEP_MESSAGE = 'This job is applied: delete its application first (Applications page), then the job / resume can be deleted.';

/**
 * Resumes that belong to an application that is not deleted: the application uses them (linked), or
 * it is the same job + profile. They are kept until that application is deleted (Applications → Delete).
 */
async function appliedResumeIds(rows: ResumeRow[]): Promise<Set<string>> {
  if (!rows.length) return new Set();
  const apps = await getDb()
    .select({ resumeVersionId: applications.resumeVersionId, jobId: applications.jobId, profileId: applications.profileId })
    .from(applications)
    .where(and(isNull(applications.deletedAt), inArray(applications.jobId, [...new Set(rows.map((r) => r.jobId))])));
  const keep = new Set<string>();
  for (const r of rows) {
    if (apps.some((a) => a.resumeVersionId === r.id || (a.jobId === r.jobId && a.profileId === r.profileId))) keep.add(r.id);
  }
  return keep;
}

/**
 * Delete resumes chosen by a user (admin: any; bidder: only their assigned profiles).
 * Resumes of an applied job are kept (see appliedResumeIds) and counted in `keptApplied`.
 */
export async function deleteResumes(user: UserRow, ids: string[]): Promise<{ deleted: number; keptApplied: number }> {
  const rows = await getDb().select().from(resumeVersions).where(inArray(resumeVersions.id, [...new Set(ids)]));
  if (!rows.length) throw new AppError('NOT_FOUND', 'Resume not found.');
  for (const r of rows) {
    if (!(await canAccessProfile(user, r.profileId))) throw new AppError('FORBIDDEN', 'One of these resumes belongs to a profile not assigned to you.');
  }
  const applied = await appliedResumeIds(rows);
  const target = rows.filter((r) => !applied.has(r.id));
  await assertNotRunning(target);
  const count = await removeResumeRows(target);
  await audit(user.id, 'resume.delete', 'resume', null, { ids: target.map((r) => r.id), keptApplied: applied.size });
  return { deleted: count, keptApplied: applied.size };
}

/**
 * Permanently delete trashed applications and everything that belongs only to them:
 * status history, the resume (PDF/DOCX files) and the task that made it (with its log).
 * Jobs are kept (they are shared). A resume still used by an active application is kept.
 */
async function destroyApplications(apps: Array<typeof applications.$inferSelect>): Promise<{ applications: number; resumes: number; tasks: number }> {
  if (!apps.length) return { applications: 0, resumes: 0, tasks: 0 };
  const db = getDb();
  const appIds = apps.map((a) => a.id);
  const rvIds = [...new Set(apps.map((a) => a.resumeVersionId).filter((x): x is string => !!x))];
  await db.delete(applications).where(inArray(applications.id, appIds)); // events cascade

  let resumes = 0;
  let taskCount = 0;
  if (rvIds.length) {
    const stillUsed = await db
      .select({ id: applications.resumeVersionId })
      .from(applications)
      .where(inArray(applications.resumeVersionId, rvIds));
    const keep = new Set(stillUsed.map((r) => r.id));
    const rows = (await db.select().from(resumeVersions).where(inArray(resumeVersions.id, rvIds))).filter((r) => !keep.has(r.id));
    const counts = { tasks: 0 };
    resumes = await removeResumeRows(rows, counts); // also deletes the tasks that made them
    taskCount = counts.tasks;
  }
  return { applications: apps.length, resumes, tasks: taskCount };
}

/** "Empty trash": admin empties everyone's trash, a bidder only their own. */
export async function emptyTrash(user: UserRow) {
  const where = [isNotNull(applications.deletedAt)];
  if (user.role !== 'admin') where.push(eq(applications.bidderId, user.id));
  const apps = await getDb().select().from(applications).where(and(...where));
  const result = await destroyApplications(apps);
  await audit(user.id, 'trash.empty', 'application', null, result);
  return result;
}

/** Automatic cleanup: trash older than `days`. */
export async function purgeOldTrash(days: number, now = new Date()) {
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const apps = await getDb()
    .select()
    .from(applications)
    .where(and(isNotNull(applications.deletedAt), lt(applications.deletedAt, cutoff)));
  return destroyApplications(apps);
}


/**
 * Delete jobs (admin). Always kept:
 *  - a job with an ACTIVE application (application history: delete the application first),
 *  - a job whose resume is being generated right now.
 * Kept unless `withResumes` is true (safe default):
 *  - a job that has a resume (PDF/DOCX) or a resume waiting in the queue.
 * Everything else of a deleted job goes: its trashed applications, resumes (files) and tasks.
 */
export async function deleteJobs(user: UserRow, ids: string[], opts: { withResumes?: boolean } = {}) {
  if (user.role !== 'admin') throw new AppError('FORBIDDEN', 'Only an admin can delete jobs.');
  const db = getDb();
  const unique = [...new Set(ids)];
  const active = await db
    .select({ jobId: applications.jobId })
    .from(applications)
    .where(and(inArray(applications.jobId, unique), isNull(applications.deletedAt)));
  const running = await db
    .select({ jobId: tasks.jobId })
    .from(tasks)
    .where(and(inArray(tasks.jobId, unique), inArray(tasks.status, ['running'])));
  const keep = new Set([...active.map((a) => a.jobId), ...running.map((r) => r.jobId)]);
  let keptWithResume = 0;
  if (!opts.withResumes) {
    const withResume = await db
      .select({ jobId: resumeVersions.jobId })
      .from(resumeVersions)
      .where(inArray(resumeVersions.jobId, unique));
    const queued = await db
      .select({ jobId: tasks.jobId })
      .from(tasks)
      .where(and(inArray(tasks.jobId, unique), inArray(tasks.status, ['queued'])));
    for (const id of new Set([...withResume.map((r) => r.jobId), ...queued.map((r) => r.jobId)])) {
      if (!keep.has(id)) {
        keep.add(id);
        keptWithResume++;
      }
    }
  }
  const target = unique.filter((id) => !keep.has(id));
  if (target.length) {
    const trashed = await db.select().from(applications).where(inArray(applications.jobId, target));
    await destroyApplications(trashed);
    const rvs = await db.select().from(resumeVersions).where(inArray(resumeVersions.jobId, target));
    await removeResumeRows(rvs);
    await db.delete(tasks).where(inArray(tasks.jobId, target)); // task events cascade
    await db.delete(jobs).where(inArray(jobs.id, target));
  }
  await audit(user.id, 'job.delete', 'job', null, { deleted: target.length, kept: keep.size, withResumes: !!opts.withResumes });
  return {
    deleted: target.length,
    keptWithResume,
    keptWithApplication: active.map((a) => a.jobId).filter((v, i, arr) => arr.indexOf(v) === i).length,
    keptRunning: running.length
  };
}

/**
 * "Delete" in the extension's Todo tab: I don't want to bid this job with this profile.
 * Removes this profile's resumes (PDF/DOCX), resume tasks, apply chat link and cover letter for the job.
 * The job itself is deleted too when nobody else uses it (no other profile's task, resume or application).
 * Refused while the resume is being generated or when the job is already applied.
 */
export async function discardTodo(user: UserRow, taskId: string) {
  const db = getDb();
  const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));
  if (!task) throw new AppError('NOT_FOUND', 'Task not found.');
  if (user.role !== 'admin' && task.createdBy !== user.id) throw new AppError('FORBIDDEN', 'This is another bidder\'s task.');
  return dismissJob(user, task.jobId, task.profileId);
}

/**
 * "Not bidding this job" for a profile (Todo / Auto bid Delete), also for a job that never had a resume task.
 * Same as `discardTodo`: resumes, tasks, apply chat and cover letter go; the job is kept, marked deleted.
 */
export async function dismissJob(user: UserRow, jobId: string, profileId: string) {
  const db = getDb();
  await assertProfileAccess(user, profileId);
  const [job] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new AppError('NOT_FOUND', 'Job not found.');
  const same = and(eq(tasks.jobId, jobId), eq(tasks.profileId, profileId));
  const running = await db.select({ id: tasks.id }).from(tasks).where(and(same, eq(tasks.status, 'running')));
  if (running.length) throw new AppError('CONFLICT', 'The resume is being generated right now. Cancel it first, then delete.');
  const [applied] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.jobId, jobId), eq(applications.profileId, profileId), isNull(applications.deletedAt)));
  if (applied) throw new AppError('CONFLICT', 'This job is marked applied. Cancel applied first, then delete.');

  const rvs = await db.select().from(resumeVersions).where(and(eq(resumeVersions.jobId, jobId), eq(resumeVersions.profileId, profileId)));
  const resumes = await removeResumeRows(rvs);
  const removedTasks = (await db.delete(tasks).where(same).returning({ id: tasks.id })).length;
  await db.delete(applySessions).where(and(eq(applySessions.jobId, jobId), eq(applySessions.profileId, profileId)));
  await db.delete(coverLetters).where(and(eq(coverLetters.jobId, jobId), eq(coverLetters.profileId, profileId)));

  // the job itself is KEPT, marked "deleted" for this profile: fetching it again does not bring it back as new,
  // and the Jobs list shows it as deleted (hidden with "hide resume deleted")
  await db
    .insert(resumeDeletions)
    .values({ jobId, profileId })
    .onConflictDoUpdate({ target: [resumeDeletions.jobId, resumeDeletions.profileId], set: { deletedAt: new Date() } });
  await audit(user.id, 'todo.delete', 'job', jobId, { profileId, resumes, tasks: removedTasks });
  return { resumes, tasks: removedTasks, jobDeleted: false, marked: true };
}

/**
 * "Delete" in the extension's Jobs tab: each selected job like the Todo tab's Delete (`dismissJob`) for this profile:
 * hidden from the Jobs list, not brought back as new by a fetch. Other jobs of the same company are not affected.
 * The ones that cannot be deleted (applied, resume being made) say why.
 */
export async function dismissJobs(user: UserRow, jobIds: string[], profileId: string) {
  await assertProfileAccess(user, profileId);
  let deleted = 0;
  let resumes = 0;
  const failed: Array<{ jobId: string; message: string }> = [];
  for (const id of [...new Set(jobIds)]) {
    try {
      const r = await dismissJob(user, id, profileId);
      deleted++;
      resumes += r.resumes;
    } catch (e) {
      failed.push({ jobId: id, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { deleted, resumes, failed };
}

/** "Show again" in the Jobs tab's deleted list: the jobs lose their "deleted" mark for this profile and are listed again. */
export async function restoreJobs(user: UserRow, jobIds: string[], profileId: string) {
  await assertProfileAccess(user, profileId);
  const ids = [...new Set(jobIds)];
  if (!ids.length) return { restored: 0 };
  const rows = await getDb()
    .delete(resumeDeletions)
    .where(and(eq(resumeDeletions.profileId, profileId), inArray(resumeDeletions.jobId, ids)))
    .returning({ jobId: resumeDeletions.jobId });
  await audit(user.id, 'job.restore', 'job', null, { profileId, restored: rows.length });
  return { restored: rows.length };
}

/** "Delete selected" in the Todo tab: each one like `discardTodo`; the ones that cannot be deleted say why. */
export async function discardTodos(user: UserRow, taskIds: string[]) {
  let deleted = 0;
  let resumes = 0;
  const failed: Array<{ taskId: string; message: string }> = [];
  for (const id of [...new Set(taskIds)]) {
    try {
      const r = await discardTodo(user, id);
      deleted++;
      resumes += r.resumes;
    } catch (e) {
      failed.push({ taskId: id, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { deleted, resumes, failed };
}

/** Is the resume's PDF really on disk? (files deleted by hand from the storage folder) */
export async function resumePdfMissing(pdfFileIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(pdfFileIds.filter(Boolean))];
  if (!ids.length) return new Set();
  const rows = await getDb().select({ id: files.id, key: files.key }).from(files).where(inArray(files.id, ids));
  const storage = getStorage();
  const missing = new Set(ids.filter((id) => !rows.some((r) => r.id === id)));
  for (const r of rows) if (!(await storage.exists(r.key))) missing.add(r.id);
  return missing;
}

/**
 * Resume versions of this job + profile whose PDF is gone from disk: their rows (and the tasks that made them)
 * are removed, so the job is "no resume" again and a new one is made. Returns how many were removed.
 */
export async function dropMissingResumes(jobId: string, profileId: string): Promise<number> {
  const rows = await getDb().select().from(resumeVersions).where(and(eq(resumeVersions.jobId, jobId), eq(resumeVersions.profileId, profileId)));
  const withPdf = rows.filter((r) => r.pdfFileId);
  const missing = await resumePdfMissing(withPdf.map((r) => r.pdfFileId!));
  const stale = withPdf.filter((r) => missing.has(r.pdfFileId!));
  if (!stale.length) return 0;
  // the application keeps its row; only its link to the gone resume is cleared (inside removeResumeRows)
  const n = await removeResumeRows(stale);
  await getDb().delete(resumeDeletions).where(and(eq(resumeDeletions.jobId, jobId), eq(resumeDeletions.profileId, profileId)));
  return n;
}

/**
 * Remove old, untouched jobs from the pool: posted (or saved, if the posted date is unknown)
 * more than `maxAgeHours` ago, with no resume task and no application. Run by the worker.
 */
export async function cleanupOldJobs(maxAgeHours: number, now = new Date()): Promise<number> {
  if (!maxAgeHours || maxAgeHours <= 0) return 0;
  const cutoff = new Date(now.getTime() - maxAgeHours * 3_600_000);
  const rows = await getDb()
    .delete(jobs)
    .where(
      and(
        sql`coalesce(${jobs.postedAt}, ${jobs.createdAt}) < ${cutoff.toISOString()}::timestamptz`,
        sql`not exists (select 1 from ${tasks} t where t.job_id = ${jobs.id})`,
        sql`not exists (select 1 from ${applications} a where a.job_id = ${jobs.id})`
      )
    )
    .returning({ id: jobs.id });
  return rows.length;
}
