import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { AppError, LIMITS, type AppStatus } from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { applicationEvents, applications, companies, jobs, profiles, resumeVersions, users } from '../../db/schema';
import { audit, type UserRow } from '../auth';
import { markHistory } from './history';
import { assertProfileAccess } from './profiles';
import { companyHits, hitKey } from './company-applied';

export type ApplicationRow = typeof applications.$inferSelect;

async function loadForUser(user: UserRow, id: string): Promise<ApplicationRow> {
  const [a] = await getDb().select().from(applications).where(eq(applications.id, id));
  if (!a) throw new AppError('NOT_FOUND', 'Application not found.');
  if (user.role !== 'admin' && a.bidderId !== user.id) throw new AppError('FORBIDDEN');
  return a;
}

async function changeStatus(app: ApplicationRow, to: AppStatus, actorId: string, note = '') {
  if (app.status === to) return;
  const db = getDb();
  const set: Partial<typeof applications.$inferInsert> = { status: to, updatedAt: new Date() };
  if (!app.appliedAt && to !== 'saved') set.appliedAt = new Date();
  await db.update(applications).set(set).where(eq(applications.id, app.id));
  await db.insert(applicationEvents).values({ applicationId: app.id, fromStatus: app.status, toStatus: to, note, actorId });
  if (to !== 'saved') await markHistory(app.jobId, app.profileId, 'applied');
}

/**
 * The resume of an application: the one it is linked to, else the newest resume made for the same
 * job + profile (applications marked from the Apply tab, a site's "thank you" page or an old Todo row
 * were saved without a link). Resumes with a PDF come first.
 */
const resumeOfApp = sql`coalesce(${applications.resumeVersionId}, (
  select rv.id from resume_versions rv
  where rv.job_id = ${applications.jobId} and rv.profile_id = ${applications.profileId}
  order by (rv.pdf_file_id is null), rv.created_at desc
  limit 1
))`;

/** The newest resume (with a PDF first) made for this job + profile, if any. */
async function newestResumeId(jobId: string, profileId: string): Promise<string | null> {
  const [r] = await getDb()
    .select({ id: resumeVersions.id })
    .from(resumeVersions)
    .where(and(eq(resumeVersions.jobId, jobId), eq(resumeVersions.profileId, profileId)))
    .orderBy(sql`(${resumeVersions.pdfFileId} is null)`, desc(resumeVersions.createdAt))
    .limit(1);
  return r?.id ?? null;
}

export async function upsertApplication(
  user: UserRow,
  input: { jobId: string; profileId: string; status: AppStatus; resumeVersionId?: string | null; notes?: string; overview?: string }
) {
  await assertProfileAccess(user, input.profileId);
  const db = getDb();
  const [job] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, input.jobId));
  if (!job) throw new AppError('NOT_FOUND', 'Job not found.');
  const [existing] = await db
    .select()
    .from(applications)
    .where(and(eq(applications.jobId, input.jobId), eq(applications.profileId, input.profileId), isNull(applications.deletedAt)));
  // no resume given (Apply tab, "thank you" page…): link the resume made for this job + profile
  const resumeVersionId = input.resumeVersionId || (await newestResumeId(input.jobId, input.profileId));
  if (existing) {
    await changeStatus(existing, input.status, user.id);
    if (resumeVersionId && !existing.resumeVersionId) {
      await db.update(applications).set({ resumeVersionId }).where(eq(applications.id, existing.id));
    }
    return { id: existing.id, created: false };
  }
  const [row] = await db
    .insert(applications)
    .values({
      jobId: input.jobId,
      profileId: input.profileId,
      bidderId: user.id,
      resumeVersionId: resumeVersionId ?? null,
      status: input.status,
      appliedAt: input.status === 'saved' ? null : new Date(),
      notes: input.notes ?? '',
      overview: input.overview ?? ''
    })
    .returning();
  await db.insert(applicationEvents).values({ applicationId: row!.id, fromStatus: null, toStatus: input.status, actorId: user.id });
  if (input.status !== 'saved') await markHistory(input.jobId, input.profileId, 'applied');
  return { id: row!.id, created: true };
}

export interface ApplicationFilters {
  q?: string;
  profileId?: string;
  company?: string;
  status?: string;
  bidderId?: string;
  from?: string; // YYYY-MM-DD (local day)
  to?: string;
  tz?: string;
  trash?: boolean;
  limit?: number;
  offset?: number;
}

export function safeTz(tz: string | undefined): string {
  return tz && /^[A-Za-z0-9_+\-/]{1,64}$/.test(tz) ? tz : 'UTC';
}

const dayRe = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Auto bid: did this profile already apply to this job's company (this job or another one of it)? Applications in
 * the trash and ones only "saved" do not count. "The same company" is `companyHits` (case, punctuation and endings
 * like Inc / LLC do not count; "Unknown company" / "Confidential" jobs never match each other).
 */
export async function companyApplied(user: UserRow, profileId: string, jobId: string) {
  await assertProfileAccess(user, profileId);
  const db = getDb();
  const [job] = await db.select({ title: jobs.title, company: jobs.company }).from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new AppError('NOT_FOUND', 'Job not found.');
  const [own] = await db
    .select({ status: applications.status, appliedAt: applications.appliedAt })
    .from(applications)
    .where(and(eq(applications.jobId, jobId), eq(applications.profileId, profileId), isNull(applications.deletedAt), sql`${applications.status} <> 'saved'`))
    .limit(1);
  if (own) return { applied: true as const, sameJob: true, title: job.title, company: job.company, status: own.status, appliedAt: own.appliedAt };
  const hit = (await companyHits([{ profileId, jobId, company: job.company }])).get(hitKey(profileId, jobId));
  if (!hit) return { applied: false as const };
  return { applied: true as const, sameJob: false, title: hit.title, company: hit.company, status: hit.status, appliedAt: hit.appliedAt, count: hit.count };
}

export async function listApplications(user: UserRow, f: ApplicationFilters) {
  const tz = safeTz(f.tz);
  const when = sql`coalesce(${applications.appliedAt}, ${applications.createdAt})`;
  const where: SQL[] = [f.trash ? isNotNull(applications.deletedAt) : isNull(applications.deletedAt)];
  if (user.role !== 'admin') where.push(eq(applications.bidderId, user.id));
  else if (f.bidderId) where.push(eq(applications.bidderId, f.bidderId));
  if (f.profileId) where.push(eq(applications.profileId, f.profileId));
  if (f.status) where.push(inArray(applications.status, f.status.split(',') as AppStatus[]));
  if (f.company) where.push(ilike(jobs.company, `%${f.company.trim()}%`));
  if (f.q) {
    const like = `%${f.q.trim()}%`;
    where.push(or(ilike(jobs.title, like), ilike(jobs.company, like), ilike(applications.overview, like), ilike(jobs.description, like))!);
  }
  if (f.from && dayRe.test(f.from)) where.push(sql`${when} >= (${f.from}::timestamp at time zone ${tz})`);
  if (f.to && dayRe.test(f.to)) where.push(sql`${when} < ((${f.to}::date + 1)::timestamp at time zone ${tz})`);

  return getDb()
    .select({
      id: applications.id,
      status: applications.status,
      appliedAt: applications.appliedAt,
      createdAt: applications.createdAt,
      updatedAt: applications.updatedAt,
      deletedAt: applications.deletedAt,
      overview: applications.overview,
      jobId: jobs.id,
      title: jobs.title,
      company: jobs.company,
      jobUrl: jobs.url,
      profileId: profiles.id,
      profileName: profiles.name,
      profileColor: profiles.color,
      bidderEmail: users.email,
      pdfFileId: resumeVersions.pdfFileId,
      docxFileId: resumeVersions.docxFileId
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(profiles, eq(profiles.id, applications.profileId))
    .innerJoin(users, eq(users.id, applications.bidderId))
    .leftJoin(resumeVersions, sql`${resumeVersions.id} = ${resumeOfApp}`)
    .where(and(...where))
    .orderBy(desc(when))
    .limit(Math.min(f.limit ?? 200, 1000))
    .offset(f.offset ?? 0);
}

export async function getApplication(user: UserRow, id: string) {
  await loadForUser(user, id);
  const db = getDb();
  const [row] = await db
    .select({ app: applications, job: jobs, company: companies, profileName: profiles.name, profileColor: profiles.color, bidderEmail: users.email, resume: resumeVersions })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(companies, eq(companies.id, jobs.companyId))
    .innerJoin(profiles, eq(profiles.id, applications.profileId))
    .innerJoin(users, eq(users.id, applications.bidderId))
    .leftJoin(resumeVersions, sql`${resumeVersions.id} = ${resumeOfApp}`)
    .where(eq(applications.id, id));
  const events = await db
    .select({ id: applicationEvents.id, fromStatus: applicationEvents.fromStatus, toStatus: applicationEvents.toStatus, note: applicationEvents.note, at: applicationEvents.at, actor: users.email })
    .from(applicationEvents)
    .leftJoin(users, eq(users.id, applicationEvents.actorId))
    .where(eq(applicationEvents.applicationId, id))
    .orderBy(asc(applicationEvents.at), asc(applicationEvents.id));
  const r = row!;
  return {
    ...r.app,
    job: r.job,
    company: r.company,
    profileName: r.profileName,
    profileColor: r.profileColor,
    bidderEmail: r.bidderEmail,
    resume: r.resume ? { id: r.resume.id, pdfFileId: r.resume.pdfFileId, docxFileId: r.resume.docxFileId, pageCount: r.resume.pageCount, warnings: r.resume.warnings } : null,
    events
  };
}

export async function patchApplication(
  user: UserRow,
  id: string,
  patch: { status?: AppStatus; notes?: string; overview?: string; salaryRange?: string; contactName?: string; contactEmail?: string; contactPhone?: string; statusNote?: string }
) {
  const app = await loadForUser(user, id);
  if (app.deletedAt) throw new AppError('CONFLICT', 'Restore the application from the trash first.');
  const { status, statusNote, ...fields } = patch;
  const set: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) set[k] = v;
  if (Object.keys(set).length) await getDb().update(applications).set({ ...set, updatedAt: new Date() }).where(eq(applications.id, id));
  if (status) await changeStatus(app, status, user.id, statusNote ?? '');
}

/**
 * "Cancel applied" (toggle in the extension's Todo tab): removes the active application of this
 * job + profile for good (no trash), so the job is "not applied" again. The resume is NOT touched.
 * Only an application still at "applied"/"saved" can be undone; later stages are changed on the dashboard.
 */
export async function unapply(user: UserRow, input: { jobId: string; profileId: string }) {
  await assertProfileAccess(user, input.profileId);
  const db = getDb();
  const [app] = await db
    .select()
    .from(applications)
    .where(and(eq(applications.jobId, input.jobId), eq(applications.profileId, input.profileId), isNull(applications.deletedAt)));
  if (!app) return { removed: false };
  if (user.role !== 'admin' && app.bidderId !== user.id) throw new AppError('FORBIDDEN', 'Another bidder marked this job applied.');
  if (app.status !== 'applied' && app.status !== 'saved') {
    throw new AppError('CONFLICT', `This application is already at "${app.status}". Change it on the dashboard.`);
  }
  await db.delete(applications).where(eq(applications.id, app.id)); // its events cascade
  await audit(user.id, 'application.unapply', 'application', app.id, { jobId: app.jobId, profileId: app.profileId });
  return { removed: true };
}

export async function bulkDelete(user: UserRow, ids: string[]) {
  const where = [inArray(applications.id, ids), isNull(applications.deletedAt)];
  if (user.role !== 'admin') where.push(eq(applications.bidderId, user.id));
  const rows = await getDb().update(applications).set({ deletedAt: new Date() }).where(and(...where)).returning({ id: applications.id });
  return rows.length;
}

export async function restoreApplication(user: UserRow, id: string) {
  const app = await loadForUser(user, id);
  if (!app.deletedAt) return;
  const [clash] = await getDb()
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.jobId, app.jobId), eq(applications.profileId, app.profileId), isNull(applications.deletedAt)));
  if (clash) throw new AppError('CONFLICT', 'There is already an active application for this job and profile.');
  await getDb().update(applications).set({ deletedAt: null }).where(eq(applications.id, id));
}

export async function purgeTrash(now = new Date()) {
  const { purgeOldTrash } = await import('./resumes');
  const r = await purgeOldTrash(LIMITS.trashDays, now);
  return r.applications;
}
