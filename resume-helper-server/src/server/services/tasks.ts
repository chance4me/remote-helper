import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql, type SQL } from 'drizzle-orm';
import {
  AppError,
  FIX_JSON_PROMPT,
  LIMITS,
  checkFacts,
  cleanResume,
  errorMessage,
  extractResumeJson,
  isErrorCode,
  isRetryable,
  joinPrompt,
  overrideContact,
  resumeFileBase,
  resumeFolder,
  uniqueName,
  validateResume,
  type ErrorCode,
  type ResumeData,
  type TaskStatus
} from 'resume-helper-shared';
import { getDb } from '../../db/client';
import { applications, jobs, profileAssignments, profiles, resumeDeletions, resumeVersions, runners, taskEvents, tasks } from '../../db/schema';
import { buildResumeDocx } from '../../render/docx';
import { renderResumeHtml } from '../../render/html';
import type { UserRow } from '../auth';
import { getStorage } from '../storage';
import { MIME, countPdfPages, saveFile } from './files';
import { assertProfileAccess, canAccessProfile, profileContact } from './profiles';
import { markHistory } from './history';
import { companyHits, hitKey, type CompanyHit } from './company-applied';
import { dropMissingResumes, resumePdfMissing } from './resumes';

export type TaskRow = typeof tasks.$inferSelect;
type RunnerEventIn = { at: number; step: string; message?: string };

const leaseUntil = () => new Date(Date.now() + LIMITS.leaseMs);

export async function addEvent(taskId: string, step: string, message = '', source: 'server' | 'runner' = 'server', at?: Date) {
  await getDb()
    .insert(taskEvents)
    .values({ taskId, step, message: message.slice(0, 2000), source, at: at ?? new Date() });
}

async function addRunnerEvents(taskId: string, events: RunnerEventIn[] | undefined) {
  if (!events?.length) return;
  await getDb()
    .insert(taskEvents)
    .values(events.map((e) => ({ taskId, step: e.step, message: (e.message ?? '').slice(0, 1000), source: 'runner', at: new Date(e.at) })));
}

// ================================================================= create / list

export type SkipReason = 'ready' | 'applied' | 'company_applied';
export interface SkippedJob {
  jobId: string;
  title: string;
  reason: SkipReason;
  /** The task that made the existing resume (reason 'ready'; 'company_applied' when one is ready too). */
  taskId: string | null;
  resumeVersionId: string | null;
  /** 'company_applied': the company and the job applied to there. */
  company?: string;
  appliedTitle?: string;
}

/**
 * Why a new resume is not needed for this job + profile:
 *  - 'applied': the profile already applied to it (an application that is not deleted and not only "saved"),
 *  - 'ready':   a finished resume (with its PDF) made by this user is already on the server (it is in their
 *               Todo list; a resume another bidder made is not visible to this one, so a new one is made).
 * null = make one (nothing yet, it failed / was cancelled, or its resume was deleted).
 */
async function existingResume(user: UserRow, jobId: string, profileId: string): Promise<Omit<SkippedJob, 'jobId' | 'title'> | null> {
  const db = getDb();
  const [app] = await db
    .select({ status: applications.status, resumeVersionId: applications.resumeVersionId })
    .from(applications)
    .where(and(eq(applications.jobId, jobId), eq(applications.profileId, profileId), isNull(applications.deletedAt)))
    .limit(1);
  const [done] = await db
    .select({ taskId: tasks.id, resumeVersionId: tasks.resumeVersionId })
    .from(tasks)
    .innerJoin(resumeVersions, eq(resumeVersions.id, tasks.resumeVersionId))
    .where(and(eq(tasks.jobId, jobId), eq(tasks.profileId, profileId), eq(tasks.createdBy, user.id), inArray(tasks.status, ['ready', 'needs_review']), isNotNull(resumeVersions.pdfFileId)))
    .orderBy(desc(tasks.createdAt))
    .limit(1);
  if (app && app.status !== 'saved') return { reason: 'applied', taskId: done?.taskId ?? null, resumeVersionId: app.resumeVersionId ?? done?.resumeVersionId ?? null };
  if (done) return { reason: 'ready', taskId: done.taskId, resumeVersionId: done.resumeVersionId };
  return null;
}

/**
 * Queue resume tasks. Per job + profile:
 *  - already waiting / being made     -> `duplicates` (never queued twice, even with force),
 *  - already applied, or resume ready -> `skipped` with the reason (the existing resume is reused),
 *    unless `force` ("Make again": a new version is made),
 *  - the profile applied to the job's company with another job -> `skipped` 'company_applied' (one application per
 *    company: no DeepSeek time spent on it), unless `force`,
 *  - otherwise (new, failed, cancelled, resume deleted) -> queued.
 */
/**
 * `originRunnerId`: the runner of the Chrome that asked (header X-Runner-Id). Kept only when it is one of this
 * user's runners: that computer's DeepSeek then makes the resume (see `claimTask`).
 */
export async function createTasks(user: UserRow, input: { profileId: string; jobIds: string[]; force?: boolean; batchId?: string }, originRunnerId?: string | null) {
  const db = getDb();
  let origin: string | null = null;
  if (originRunnerId && /^[0-9a-f-]{36}$/i.test(originRunnerId)) {
    const [r] = await db.select({ id: runners.id }).from(runners).where(and(eq(runners.id, originRunnerId), eq(runners.userId, user.id))).limit(1);
    origin = r?.id ?? null;
  }
  const profile = await assertProfileAccess(user, input.profileId);
  if (!profile.prompt.trim()) throw new AppError('PROMPT_MISSING');
  if (profile.status === 'paused') throw new AppError('VALIDATION', 'This profile is paused. Activate it in the dashboard first.');

  const jobIds = [...new Set(input.jobIds)];
  if (jobIds.length > LIMITS.batchMax) throw new AppError('BATCH_TOO_LARGE');
  const jobRows = await db.select().from(jobs).where(inArray(jobs.id, jobIds));
  const byId = new Map(jobRows.map((j) => [j.id, j]));
  const missing = jobIds.filter((id) => !byId.has(id));
  if (missing.length) throw new AppError('NOT_FOUND', `Job not found: ${missing.join(', ')}`);

  const batchId = input.batchId ?? (jobIds.length > 1 ? `b_${randomUUID().slice(0, 8)}` : null);
  // one application per company: the profile's applications to these jobs' companies (with other jobs)
  const companyApplied = input.force ? new Map<string, CompanyHit>() : await companyHits(jobRows.map((j) => ({ profileId: profile.id, jobId: j.id, company: j.company })));
  const created: TaskRow[] = [];
  const duplicates: Array<{ jobId: string; title: string; taskId: string; status: TaskStatus }> = [];
  const skipped: SkippedJob[] = [];
  for (const jobId of jobIds) {
    const job = byId.get(jobId)!;
    // the same job + profile waiting or being made right now: never twice
    const [existing] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.jobId, jobId), eq(tasks.profileId, profile.id), inArray(tasks.status, ['queued', 'running'])))
      .orderBy(desc(tasks.createdAt))
      .limit(1);
    if (existing) {
      duplicates.push({ jobId, title: job.title, taskId: existing.id, status: existing.status });
      continue;
    }
    // resume files deleted by hand from the storage folder: that resume does not count any more (a new one is made)
    await dropMissingResumes(jobId, profile.id);
    if (!input.force) {
      const have = await existingResume(user, jobId, profile.id);
      if (have?.reason === 'applied') {
        skipped.push({ jobId, title: job.title, ...have });
        continue;
      }
      const hit = companyApplied.get(hitKey(profile.id, jobId));
      if (hit) {
        // a resume ready for it is named (Auto bid's "Again" bids with it instead of making one more)
        skipped.push({ jobId, title: job.title, reason: 'company_applied', taskId: have?.taskId ?? null, resumeVersionId: have?.resumeVersionId ?? null, company: job.company, appliedTitle: hit.title });
        continue;
      }
      if (have) {
        skipped.push({ jobId, title: job.title, ...have });
        continue;
      }
    }
    const prompt = joinPrompt(profile.prompt, { title: job.title, company: job.company, description: job.description, url: job.url });
    const [row] = await db
      .insert(tasks)
      .values({
        jobId,
        profileId: profile.id,
        createdBy: user.id,
        originRunnerId: origin,
        batchId,
        prompt,
        promptVersion: profile.promptVersion,
        maxAttempts: LIMITS.maxAttempts
      })
      .returning();
    await addEvent(row!.id, 'queued', `Created by ${user.email}`);
    await db.delete(resumeDeletions).where(and(eq(resumeDeletions.jobId, jobId), eq(resumeDeletions.profileId, profile.id)));
    created.push(row!);
  }
  return { batchId, created: created.map((t) => ({ id: t.id, jobId: t.jobId, status: t.status })), duplicates, skipped };
}

const taskListColumns = {
  id: tasks.id,
  status: tasks.status,
  step: tasks.step,
  attempt: tasks.attempt,
  maxAttempts: tasks.maxAttempts,
  batchId: tasks.batchId,
  jobId: tasks.jobId,
  profileId: tasks.profileId,
  createdBy: tasks.createdBy,
  lastErrorCode: tasks.lastErrorCode,
  lastError: tasks.lastError,
  warnings: tasks.warnings,
  createdAt: tasks.createdAt,
  startedAt: tasks.startedAt,
  finishedAt: tasks.finishedAt,
  runnerId: tasks.runnerId,
  resumeVersionId: tasks.resumeVersionId,
  title: jobs.title,
  company: jobs.company,
  jobUrl: jobs.url,
  applyUrl: jobs.applyUrl,
  applicationStatus: sql<string | null>`(select a.status from applications a where a.job_id = ${tasks.jobId} and a.profile_id = ${tasks.profileId} and a.deleted_at is null limit 1)`,
  profileName: profiles.name,
  profileColor: profiles.color,
  pdfFileId: resumeVersions.pdfFileId,
  docxFileId: resumeVersions.docxFileId,
  pageCount: resumeVersions.pageCount
};

export async function listTasks(
  user: UserRow,
  f: { status?: string; profileId?: string; batchId?: string; mine?: boolean; todo?: boolean; limit?: number; offset?: number }
) {
  const where: SQL[] = [];
  if (f.todo) {
    // To do = resumes waiting, being made, ready or failed, for jobs not applied yet with that profile.
    // Jobs applied in the last 24 h stay listed (shown as applied) so "Mark applied" can be undone.
    where.push(inArray(tasks.status, ['queued', 'running', 'ready', 'needs_review', 'failed'] as TaskStatus[]));
    where.push(sql`(${tasks.status} in ('queued','running','failed') or ${tasks.resumeVersionId} is not null)`);
    where.push(
      sql`not exists (select 1 from applications a where a.job_id = ${tasks.jobId} and a.profile_id = ${tasks.profileId} and a.deleted_at is null
        and not (a.status = 'applied' and a.applied_at > now() - interval '24 hours'))`
    );
  }
  if (user.role !== 'admin' || f.mine) where.push(eq(tasks.createdBy, user.id));
  if (f.status) where.push(inArray(tasks.status, f.status.split(',') as TaskStatus[]));
  if (f.profileId) where.push(eq(tasks.profileId, f.profileId));
  if (f.batchId) where.push(eq(tasks.batchId, f.batchId));
  const rows = await getDb()
    .select(taskListColumns)
    .from(tasks)
    .innerJoin(jobs, eq(jobs.id, tasks.jobId))
    .innerJoin(profiles, eq(profiles.id, tasks.profileId))
    .leftJoin(resumeVersions, eq(resumeVersions.id, tasks.resumeVersionId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(tasks.createdAt))
    .limit(Math.min(f.limit ?? 100, 500))
    .offset(f.offset ?? 0);
  return withCompanyApplied(await markMissingFiles(rows));
}

/**
 * `companyApplied`: this profile already applied to this job's company with ANOTHER job (the Todo tab's orange
 * mark): the newest such application and how many there are. Null = none. "The same company" and what counts are
 * `companyHits` (the same rule as Auto bid's company check and the resume queue).
 */
async function withCompanyApplied<T extends { jobId: string; profileId: string; company: string }>(
  rows: T[]
): Promise<Array<T & { companyApplied: { jobId: string; title: string; status: string; appliedAt: string | null; count: number } | null }>> {
  const hits = await companyHits(rows.map((r) => ({ profileId: r.profileId, jobId: r.jobId, company: r.company })));
  return rows.map((r) => {
    const h = hits.get(hitKey(r.profileId, r.jobId));
    return { ...r, companyApplied: h ? { jobId: h.jobId, title: h.title, status: h.status, appliedAt: h.appliedAt?.toISOString() ?? null, count: h.count } : null };
  });
}

/**
 * A resume whose PDF is gone from disk (deleted by hand from the storage folder) is shown as "no resume":
 * no file ids, `resumeMissing: true`. The extension then makes it again instead of trying to upload nothing.
 */
async function markMissingFiles<T extends { pdfFileId: string | null; docxFileId: string | null }>(rows: T[]): Promise<Array<T & { resumeMissing: boolean }>> {
  const missing = await resumePdfMissing(rows.map((r) => r.pdfFileId).filter((x): x is string => !!x));
  return rows.map((r) => (r.pdfFileId && missing.has(r.pdfFileId) ? { ...r, pdfFileId: null, docxFileId: null, resumeMissing: true } : { ...r, resumeMissing: false }));
}

async function loadTaskForUser(user: UserRow, id: string): Promise<TaskRow> {
  const [t] = await getDb().select().from(tasks).where(eq(tasks.id, id));
  if (!t) throw new AppError('NOT_FOUND', 'Task not found.');
  if (user.role !== 'admin' && t.createdBy !== user.id && !(await canAccessProfile(user, t.profileId))) {
    throw new AppError('FORBIDDEN');
  }
  return t;
}

export async function getTaskDetail(user: UserRow, id: string) {
  await loadTaskForUser(user, id);
  const db = getDb();
  const [row] = await db
    .select({ ...taskListColumns, prompt: tasks.prompt, lastAnswer: tasks.lastAnswer, promptVersion: tasks.promptVersion })
    .from(tasks)
    .innerJoin(jobs, eq(jobs.id, tasks.jobId))
    .innerJoin(profiles, eq(profiles.id, tasks.profileId))
    .leftJoin(resumeVersions, eq(resumeVersions.id, tasks.resumeVersionId))
    .where(eq(tasks.id, id));
  const events = await db.select().from(taskEvents).where(eq(taskEvents.taskId, id)).orderBy(asc(taskEvents.at), asc(taskEvents.id));
  const [checked] = await withCompanyApplied(await markMissingFiles([row!]));
  return { ...checked!, events };
}

export async function cancelTask(user: UserRow, id: string) {
  const t = await loadTaskForUser(user, id);
  if (t.status !== 'queued' && t.status !== 'running') throw new AppError('CONFLICT', `Task is already ${t.status}.`);
  await getDb().update(tasks).set({ status: 'cancelled', step: 'cancelled', finishedAt: new Date(), leaseUntil: null }).where(eq(tasks.id, id));
  await addEvent(id, 'cancelled', `Cancelled by ${user.email}`);
}

export async function cancelBatch(user: UserRow, batchId: string) {
  const where = [eq(tasks.batchId, batchId), inArray(tasks.status, ['queued', 'running'] as TaskStatus[])];
  if (user.role !== 'admin') where.push(eq(tasks.createdBy, user.id));
  const rows = await getDb()
    .update(tasks)
    .set({ status: 'cancelled', step: 'cancelled', finishedAt: new Date(), leaseUntil: null })
    .where(and(...where))
    .returning({ id: tasks.id });
  for (const r of rows) await addEvent(r.id, 'cancelled', `Batch stopped by ${user.email}`);
  return rows.length;
}

export async function retryTask(user: UserRow, id: string) {
  const t = await loadTaskForUser(user, id);
  if (t.status === 'queued' || t.status === 'running') throw new AppError('CONFLICT', 'Task is still open.');
  await getDb()
    .update(tasks)
    .set({ status: 'queued', step: 'queued', attempt: 0, fixUsed: false, runnerId: null, leaseUntil: null, finishedAt: null, lastErrorCode: null, lastError: null })
    .where(eq(tasks.id, id));
  await addEvent(id, 'queued', `Retry requested by ${user.email}`);
}

// ================================================================= runner protocol

async function requireRunner(user: UserRow, runnerId: string) {
  const [r] = await getDb().select().from(runners).where(eq(runners.id, runnerId));
  if (!r || r.userId !== user.id) throw new AppError('FORBIDDEN', 'Unknown runner. Register first.');
  return r;
}

/** Tasks left "running" by a runner that restarted go back to the queue (or fail after the last attempt). */
async function releaseRunnerTasks(runnerId: string, code: ErrorCode) {
  const db = getDb();
  const stale = await db.select().from(tasks).where(and(eq(tasks.runnerId, runnerId), eq(tasks.status, 'running')));
  for (const t of stale) await requeueOrFail(t, code, errorMessage(code));
}

async function requeueOrFail(t: TaskRow, code: ErrorCode, message: string): Promise<'requeued' | 'failed'> {
  const db = getDb();
  if (isRetryable(code) && t.attempt < t.maxAttempts) {
    await db
      .update(tasks)
      .set({ status: 'queued', step: 'requeued', runnerId: null, leaseUntil: null, lastErrorCode: code, lastError: message })
      .where(eq(tasks.id, t.id));
    await addEvent(t.id, 'requeued', `${code}: ${message}`);
    return 'requeued';
  }
  await db
    .update(tasks)
    .set({ status: 'failed', step: 'failed', leaseUntil: null, finishedAt: new Date(), lastErrorCode: code, lastError: message })
    .where(eq(tasks.id, t.id));
  await addEvent(t.id, 'failed', `${code}: ${message}`);
  return 'failed';
}

export async function registerRunner(user: UserRow, input: { runnerId: string; name: string }) {
  const db = getDb();
  const [existing] = await db.select().from(runners).where(eq(runners.id, input.runnerId));
  if (existing) {
    await db
      .update(runners)
      .set({ userId: user.id, name: input.name, state: 'idle', currentTaskId: null, lastSeenAt: new Date() })
      .where(eq(runners.id, input.runnerId));
  } else {
    await db.insert(runners).values({ id: input.runnerId, userId: user.id, name: input.name });
  }
  await releaseRunnerTasks(input.runnerId, 'RUNNER_RESTARTED');
  return { ok: true };
}

/** Conditions for taking a task created by someone else (only when they have no runner online). */
/**
 * My tasks this runner may take: the ones ITS computer queued (that computer's DeepSeek makes them, never another
 * computer's), and the ones queued from no computer (the dashboard).
 */
function mineForRunner(user: UserRow, runnerId: string): SQL[] {
  return [eq(tasks.createdBy, user.id), sql`(${tasks.originRunnerId} is null or ${tasks.originRunnerId} = ${runnerId})`];
}

/** Tasks of other users queued from the dashboard (no computer) while their user has no runner online. */
function claimableForOthers(user: UserRow, runnerId: string): SQL[] {
  const onlineSince = new Date(Date.now() - LIMITS.runnerOfflineMs).toISOString();
  const conds: SQL[] = [
    sql`${tasks.createdBy} <> ${user.id}`,
    sql`${tasks.originRunnerId} is null`,
    sql`not exists (select 1 from ${runners} r where r.user_id = ${tasks.createdBy} and r.id <> ${runnerId} and r.last_seen_at > ${onlineSince}::timestamptz)`
  ];
  if (user.role !== 'admin') {
    conds.push(sql`exists (select 1 from ${profileAssignments} pa where pa.profile_id = ${tasks.profileId} and pa.user_id = ${user.id})`);
  }
  return conds;
}

/** What this runner would work on: waiting tasks it may take, plus the task it is running. */
export async function runnerQueue(user: UserRow, runnerId: string) {
  await requireRunner(user, runnerId);
  const cols = { id: tasks.id, status: tasks.status, step: tasks.step, title: jobs.title, company: jobs.company, profileName: profiles.name, createdAt: tasks.createdAt, mine: sql<boolean>`${tasks.createdBy} = ${user.id}` };
  const base = () => getDb().select(cols).from(tasks).innerJoin(jobs, eq(jobs.id, tasks.jobId)).innerJoin(profiles, eq(profiles.id, tasks.profileId));
  const mine = await base()
    .where(and(eq(tasks.createdBy, user.id), sql`(${tasks.status} = 'running' and ${tasks.runnerId} = ${runnerId} or ${tasks.status} = 'queued' and ${and(...mineForRunner(user, runnerId))})`))
    .orderBy(asc(tasks.createdAt))
    .limit(100);
  const others = await base().where(and(eq(tasks.status, 'queued'), ...claimableForOthers(user, runnerId))).orderBy(asc(tasks.createdAt)).limit(100);
  return { tasks: [...mine, ...others], waiting: mine.filter((t) => t.status === 'queued').length + others.length };
}

export async function claimTask(user: UserRow, runnerId: string) {
  await requireRunner(user, runnerId);
  await releaseRunnerTasks(runnerId, 'RUNNER_RESTARTED');
  const db = getDb();
  const claimed = await db.transaction(async (tx) => {
    // 1) my own tasks first
    let [t] = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.status, 'queued'), ...mineForRunner(user, runnerId)))
      // the ones queued on this computer first; tasks never tried come first; a task that failed and went back
      // to the queue waits behind them
      .orderBy(desc(sql`coalesce(${tasks.originRunnerId} = ${runnerId}, false)`), desc(tasks.priority), asc(tasks.attempt), asc(tasks.createdAt))
      .limit(1)
      .for('update', { skipLocked: true });
    // 2) then dashboard tasks (no computer) whose creator has no runner online, for profiles I may use (admin: any)
    if (!t) {
      [t] = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.status, 'queued'), ...claimableForOthers(user, runnerId)))
        .orderBy(desc(tasks.priority), asc(tasks.attempt), asc(tasks.createdAt))
        .limit(1)
        .for('update', { skipLocked: true });
    }
    if (!t) return null;
    const [u] = await tx
      .update(tasks)
      .set({
        status: 'running',
        step: 'claimed',
        runnerId,
        leaseUntil: leaseUntil(),
        attempt: t.attempt + 1,
        fixUsed: false,
        startedAt: t.startedAt ?? new Date()
      })
      .where(and(eq(tasks.id, t.id), eq(tasks.status, 'queued')))
      .returning();
    return u ?? null;
  });
  await db
    .update(runners)
    .set({ lastSeenAt: new Date(), state: claimed ? 'running' : 'idle', currentTaskId: claimed?.id ?? null })
    .where(eq(runners.id, runnerId));
  if (!claimed) return null;
  await addEvent(claimed.id, 'claimed', `Attempt ${claimed.attempt} of ${claimed.maxAttempts}`);
  const [info] = await db
    .select({ title: jobs.title, company: jobs.company, profileName: profiles.name })
    .from(jobs)
    .innerJoin(profiles, eq(profiles.id, claimed.profileId))
    .where(eq(jobs.id, claimed.jobId));
  return {
    id: claimed.id,
    prompt: claimed.prompt,
    attempt: claimed.attempt,
    maxAttempts: claimed.maxAttempts,
    timeoutMs: LIMITS.resumeTimeoutMs,
    title: info?.title ?? '',
    company: info?.company ?? '',
    profileName: info?.profileName ?? ''
  };
}

async function loadRunnerTask(runnerId: string, taskId: string): Promise<TaskRow | { stop: TaskStatus }> {
  const [t] = await getDb().select().from(tasks).where(eq(tasks.id, taskId));
  if (!t) throw new AppError('NOT_FOUND', 'Task not found.');
  if (t.status === 'cancelled') return { stop: 'cancelled' };
  if (t.status !== 'running' || t.runnerId !== runnerId) {
    throw new AppError('CONFLICT', 'This task is not leased to this runner any more.');
  }
  return t;
}

export async function heartbeat(
  user: UserRow,
  input: { runnerId: string; taskId?: string | null; state: string; deepseek?: string; events?: RunnerEventIn[] }
) {
  await requireRunner(user, input.runnerId);
  const db = getDb();
  await db
    .update(runners)
    .set({ lastSeenAt: new Date(), state: input.state, ...(input.deepseek ? { deepseek: input.deepseek } : {}) })
    .where(eq(runners.id, input.runnerId));
  if (!input.taskId) return { cancel: false };
  const [t] = await db.select().from(tasks).where(eq(tasks.id, input.taskId));
  if (!t || t.status !== 'running' || t.runnerId !== input.runnerId) return { cancel: true };
  const last = input.events?.[input.events.length - 1];
  await db
    .update(tasks)
    .set({ leaseUntil: leaseUntil(), ...(last ? { step: last.step } : {}) })
    .where(eq(tasks.id, t.id));
  await addRunnerEvents(t.id, input.events);
  return { cancel: false };
}

type AnswerNext =
  | { next: 'pdf'; html: string; resumeVersionId: string }
  | { next: 'fix'; prompt: string }
  | { next: 'retry'; attempt: number }
  | { next: 'stop'; status: TaskStatus; error?: { code: ErrorCode; message: string } };

async function retryOrFail(t: TaskRow, code: ErrorCode, message: string): Promise<AnswerNext> {
  const db = getDb();
  if (t.attempt < t.maxAttempts) {
    await db
      .update(tasks)
      .set({ attempt: t.attempt + 1, fixUsed: false, step: 'retry', leaseUntil: leaseUntil(), lastErrorCode: code, lastError: message })
      .where(eq(tasks.id, t.id));
    await addEvent(t.id, 'retry', `${code}: ${message} -> attempt ${t.attempt + 1} of ${t.maxAttempts} in a new chat`);
    return { next: 'retry', attempt: t.attempt + 1 };
  }
  await db
    .update(tasks)
    .set({ status: 'failed', step: 'failed', leaseUntil: null, finishedAt: new Date(), lastErrorCode: code, lastError: message })
    .where(eq(tasks.id, t.id));
  await db.update(runners).set({ currentTaskId: null, state: 'idle' }).where(eq(runners.id, t.runnerId!));
  await addEvent(t.id, 'failed', `${code}: ${message}`);
  return { next: 'stop', status: 'failed', error: { code, message } };
}

async function badAnswer(t: TaskRow, code: ErrorCode, message: string): Promise<AnswerNext> {
  if (!t.fixUsed) {
    await getDb()
      .update(tasks)
      .set({ fixUsed: true, step: 'fix', leaseUntil: leaseUntil(), lastErrorCode: code, lastError: message })
      .where(eq(tasks.id, t.id));
    await addEvent(t.id, 'fix', `${code}: ${message} -> asking DeepSeek to fix the JSON in the same chat`);
    return { next: 'fix', prompt: FIX_JSON_PROMPT };
  }
  return retryOrFail(t, code, message);
}

async function allocateFolder(base: string): Promise<string> {
  const db = getDb();
  const storage = getStorage();
  return uniqueName(base, async (candidate) => {
    const [row] = await db.select({ id: resumeVersions.id }).from(resumeVersions).where(eq(resumeVersions.folder, candidate));
    return !!row || (await storage.exists(candidate));
  });
}

/** The heart of the pipeline: answer text -> checked JSON -> HTML + DOCX. */
export async function processAnswer(
  user: UserRow,
  taskId: string,
  input: { runnerId: string; text: string; codeBlocks: string[]; isFix: boolean; durationMs?: number; events?: RunnerEventIn[] }
): Promise<AnswerNext> {
  await requireRunner(user, input.runnerId);
  const loaded = await loadRunnerTask(input.runnerId, taskId);
  if ('stop' in loaded) return { next: 'stop', status: loaded.stop };
  const t = loaded;
  const db = getDb();
  await addRunnerEvents(t.id, input.events);
  await db.update(tasks).set({ lastAnswer: input.text.slice(0, 500_000), leaseUntil: leaseUntil() }).where(eq(tasks.id, t.id));
  await addEvent(
    t.id,
    'answer',
    `${input.isFix ? 'Fix answer' : 'Answer'} received: ${input.text.length} characters${input.durationMs ? ` in ${Math.round(input.durationMs / 1000)} s` : ''}`
  );

  const extracted = extractResumeJson(input.text, input.codeBlocks);
  if (!extracted.ok) return badAnswer(t, extracted.code, extracted.detail);
  const valid = validateResume(extracted.json);
  if (!valid.ok) return badAnswer(t, 'SCHEMA_INVALID', valid.problems.slice(0, 5).join('; '));

  const [profile] = await db.select().from(profiles).where(eq(profiles.id, t.profileId));
  const [job] = await db.select().from(jobs).where(eq(jobs.id, t.jobId));
  let data: ResumeData = cleanResume(valid.data);
  data = overrideContact(data, profileContact(profile!));

  const differences = checkFacts(data, profile!.experience);
  if (differences.length && t.attempt < t.maxAttempts) {
    return retryOrFail(t, 'FACTS_MISMATCH', differences.join(' '));
  }
  const warnings: string[] = differences.map((d) => `Fact check: ${d}`);
  if (extracted.repaired) warnings.push('The JSON had small errors and was repaired automatically.');

  // the HTML is only sent to the runner to print the PDF: it is never stored (it can be made again from the JSON)
  const html = renderResumeHtml(data);
  const folder = await allocateFolder(resumeFolder(profile!.slug, job!.company, job!.title));
  const base = resumeFileBase(data.resume.contact.name);
  const docx = await buildResumeDocx(data);
  const docxFile = await saveFile(`${folder}/${base}.docx`, docx, MIME.docx, profile!.id);

  const [rv] = await db
    .insert(resumeVersions)
    .values({
      taskId: t.id,
      jobId: t.jobId,
      profileId: t.profileId,
      json: data,
      folder,
      docxFileId: docxFile.id,
      warnings,
      needsReview: differences.length > 0,
      promptVersion: t.promptVersion
    })
    .returning();
  await db.update(tasks).set({ resumeVersionId: rv!.id, step: 'pdf', warnings, leaseUntil: leaseUntil() }).where(eq(tasks.id, t.id));
  await markHistory(t.jobId, t.profileId, 'resumed');
  await addEvent(t.id, 'docx', `JSON OK. DOCX saved (${folder}). Waiting for the PDF from the runner.`);
  return { next: 'pdf', html, resumeVersionId: rv!.id };
}

export async function uploadPdf(user: UserRow, taskId: string, input: { runnerId: string; pdfBase64: string }) {
  await requireRunner(user, input.runnerId);
  const loaded = await loadRunnerTask(input.runnerId, taskId);
  if ('stop' in loaded) return { status: loaded.stop };
  const t = loaded;
  if (!t.resumeVersionId) throw new AppError('CONFLICT', 'No resume is waiting for a PDF.');
  const pdf = Buffer.from(input.pdfBase64, 'base64');
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new AppError('VALIDATION', 'The uploaded file is not a PDF.');
  const db = getDb();
  const [rv] = await db.select().from(resumeVersions).where(eq(resumeVersions.id, t.resumeVersionId));
  const json = rv!.json as ResumeData;
  const pageCount = countPdfPages(pdf);
  const file = await saveFile(`${rv!.folder}/${resumeFileBase(json.resume.contact.name)}.pdf`, pdf, MIME.pdf, t.profileId);
  const warnings = [...rv!.warnings];
  if (pageCount > 2) warnings.push(`The PDF has ${pageCount} pages (more than 2).`);
  await db.update(resumeVersions).set({ pdfFileId: file.id, pageCount, warnings }).where(eq(resumeVersions.id, rv!.id));
  const status: TaskStatus = rv!.needsReview ? 'needs_review' : 'ready';
  await db
    .update(tasks)
    .set({ status, step: 'done', warnings, leaseUntil: null, finishedAt: new Date(), lastErrorCode: null, lastError: null })
    .where(eq(tasks.id, t.id));
  await db.update(runners).set({ currentTaskId: null, state: 'idle' }).where(eq(runners.id, input.runnerId));
  await addEvent(t.id, 'done', `PDF saved (${pageCount} page${pageCount === 1 ? '' : 's'}). Status: ${status}.`);
  return { status, pdfFileId: file.id, docxFileId: rv!.docxFileId, pageCount, warnings };
}

export async function failTask(user: UserRow, taskId: string, input: { runnerId: string; code: string; message: string; events?: RunnerEventIn[] }) {
  await requireRunner(user, input.runnerId);
  const loaded = await loadRunnerTask(input.runnerId, taskId);
  if ('stop' in loaded) return { next: 'stop' as const, status: loaded.stop };
  const t = loaded;
  await addRunnerEvents(t.id, input.events);
  const code: ErrorCode = isErrorCode(input.code) ? input.code : 'UNKNOWN';
  const message = input.message || errorMessage(code);
  const db = getDb();
  await db.update(runners).set({ currentTaskId: null, state: 'idle', lastError: `${code}: ${message}` }).where(eq(runners.id, input.runnerId));
  if (code === 'ABORTED') {
    await db.update(tasks).set({ status: 'cancelled', step: 'cancelled', leaseUntil: null, finishedAt: new Date() }).where(eq(tasks.id, t.id));
    await addEvent(t.id, 'cancelled', 'Stopped by the user in the extension.');
    return { next: 'stop' as const, status: 'cancelled' as TaskStatus };
  }
  const result = await requeueOrFail(t, code, message);
  return { next: result === 'requeued' ? ('requeued' as const) : ('stop' as const), status: (result === 'requeued' ? 'queued' : 'failed') as TaskStatus };
}

export async function listRunners(user: UserRow) {
  const rows = await getDb()
    .select({
      id: runners.id,
      name: runners.name,
      userId: runners.userId,
      state: runners.state,
      deepseek: runners.deepseek,
      currentTaskId: runners.currentTaskId,
      lastError: runners.lastError,
      lastSeenAt: runners.lastSeenAt
    })
    .from(runners)
    .where(user.role === 'admin' ? undefined : eq(runners.userId, user.id))
    .orderBy(desc(runners.lastSeenAt));
  const now = Date.now();
  return rows.map((r) => ({ ...r, online: now - r.lastSeenAt.getTime() < LIMITS.runnerOfflineMs }));
}

// ================================================================= maintenance

export async function expireLeases(now = new Date()) {
  const stale = await getDb()
    .select()
    .from(tasks)
    .where(and(eq(tasks.status, 'running'), isNotNull(tasks.leaseUntil), lt(tasks.leaseUntil, now)));
  let requeued = 0;
  let failed = 0;
  for (const t of stale) {
    const r = await requeueOrFail(t, 'LEASE_EXPIRED', errorMessage('LEASE_EXPIRED'));
    if (r === 'requeued') requeued += 1;
    else failed += 1;
  }
  return { requeued, failed };
}

